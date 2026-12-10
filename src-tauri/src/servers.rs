//! Servidores locales para el trabajo con equipos: TFTP (RFC 1350 + blksize/tsize),
//! HTTP de solo lectura y Syslog (UDP). Apagados por defecto; escuchan solo mientras
//! el usuario los mantiene activos.

use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::srvguard::{Emit, Guard, GuardStats, Resolved, ServerOpts};

#[derive(Default)]
pub struct Servers {
    flags: Mutex<HashMap<&'static str, Arc<AtomicBool>>>,
    /// Escritura habilitada (TFTP y FTP): se cambia en caliente, sin reiniciar el servidor,
    /// así no se cortan transferencias en curso ni cambian las credenciales FTP.
    writes: Mutex<HashMap<&'static str, Arc<AtomicBool>>>,
    http: Mutex<Option<Arc<tiny_http::Server>>>,
    /// Filtro de clientes, rechazos e inactividad de cada servidor en marcha.
    guards: Mutex<HashMap<&'static str, Arc<Guard>>>,
}

#[derive(Serialize, Clone)]
struct TransferEvent {
    id: String,
    proto: &'static str,
    client: String,
    file: String,
    dir: &'static str, // "get" (equipo descarga) | "put" (equipo sube)
    bytes: u64,
    total: Option<u64>,
    done: bool,
    error: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct SyslogMsg {
    ts: i64,
    src: String,
    severity: u8,
    facility: u8,
    msg: String,
}

/// ¿Es un nombre que Windows trata como dispositivo (CON, PRN, AUX, NUL, COM0-9, LPT0-9, CONIN$,
/// CONOUT$), con o sin extensión ("nul.txt", "COM1.bin"), o que termina en punto o espacio
/// (Windows los recorta: "ios.bin." es "ios.bin")? Abrir un dispositivo bloquea o escribe en
/// él en vez de en un archivo. Se rechazan en todas las plataformas: una carpeta compartida
/// se copia entre sistemas y un archivo así no se podría usar en Windows.
pub fn reserved_device_name(name: &str) -> bool {
    if name.ends_with('.') || name.ends_with(' ') {
        return true;
    }
    // El dispositivo se determina por lo que va antes del primer punto, sin espacios finales.
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ').to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || ["COM", "LPT"].iter().any(|p| stem.strip_prefix(p).is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit()))
}

/// Ruta segura dentro de `root`: sin "..", sin rutas absolutas ni unidades y sin nombres de
/// dispositivo de Windows (ver `reserved_device_name`).
pub fn safe_path(root: &Path, requested: &str) -> Option<PathBuf> {
    let req = requested.replace('\\', "/");
    let mut out = root.to_path_buf();
    for comp in Path::new(req.trim_start_matches('/')).components() {
        match comp {
            // En Windows un ":" en medio ("a/C:/x") es una unidad que reemplaza toda la ruta
            // al hacer push, o un flujo alternativo NTFS ("ios.bin:oculto").
            Component::Normal(c) if cfg!(windows) && c.to_string_lossy().contains(':') => return None,
            Component::Normal(c) if reserved_device_name(&c.to_string_lossy()) => return None,
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            _ => return None, // ParentDir, RootDir, Prefix (C:\)
        }
    }
    (out != root).then_some(out)
}

/// Nombre para la carpeta compartida que el equipo pueda usar en un comando: letras, números, punto,
/// guion y guion bajo (como `backupName`). "cat9k image 17.9.bin" pasa a "cat9k_image_17.9.bin": con
/// espacios, "copy tftp://ip/cat9k image 17.9.bin flash:" toma argumentos de más. Tampoco empieza con
/// punto (oculto, como los temporales .part) ni es un nombre de dispositivo de Windows.
pub fn shared_name(original: &str) -> String {
    let mut out = String::with_capacity(original.len());
    for c in original.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
            out.push(c);
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    let trimmed = out.trim_start_matches(['.', '_']).trim_end_matches(['.', '_']);
    let name = if trimmed.is_empty() { "archivo".to_string() } else { trimmed.to_string() };
    if reserved_device_name(&name) {
        format!("_{name}")
    } else {
        name
    }
}

/// Archivo agregado a la carpeta compartida: el nombre con que quedó y el original.
#[derive(Serialize, Debug, PartialEq)]
pub struct Added {
    pub name: String,
    pub original: String,
    /// Ya estaba en la carpeta (el mismo archivo o uno idéntico): no se copió.
    pub existing: bool,
}

/// Contenido idéntico (mismo largo y mismos bytes).
fn same_content(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (fs::metadata(a), fs::metadata(b)) else { return false };
    if ma.len() != mb.len() {
        return false;
    }
    let (Ok(mut fa), Ok(mut fb)) = (File::open(a), File::open(b)) else { return false };
    let (mut ba, mut bb) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    loop {
        let n = read_full(&mut fa, &mut ba);
        if n != read_full(&mut fb, &mut bb) || ba[..n] != bb[..n] {
            return false;
        }
        if n == 0 {
            return true;
        }
    }
}

/// Copia `src` a la carpeta compartida `dir` sin pisar nada. Si `src` ya es ese archivo (el diálogo
/// abierto en la misma carpeta, o un enlace a él) no se copia: `fs::copy` sobre sí mismo lo dejaba
/// en 0 bytes. Si existe otro archivo con ese nombre y distinto contenido, se guarda como
/// nombre_2.ext, nombre_3.ext...
pub fn add_shared(src: &Path, dir: &Path) -> Result<Added, String> {
    let original = src.file_name().ok_or("Ruta inválida")?.to_string_lossy().into_owned();
    if !src.is_file() {
        return Err(format!("{original} no es un archivo"));
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let real = src.canonicalize().map_err(|e| e.to_string())?;
    let name = shared_name(&original);
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name.as_str(), ""),
    };
    for n in 1..1000 {
        let candidate = if n == 1 { name.clone() } else { format!("{stem}_{n}{ext}") };
        let dest = dir.join(&candidate);
        if dest.exists() || dest.is_symlink() {
            if dest.canonicalize().is_ok_and(|d| d == real) || same_content(src, &dest) {
                return Ok(Added { name: candidate, original, existing: true });
            }
            continue;
        }
        fs::copy(src, &dest).map_err(|e| e.to_string())?;
        return Ok(Added { name: candidate, original, existing: false });
    }
    Err(format!("Hay demasiados archivos llamados {name} en la carpeta compartida"))
}

/// Origen de un archivo a compartir por TFTP/HTTP: no puede ser un archivo interno de la carpeta de
/// datos (bóveda, sesiones, ajustes, notas...) fuera de la propia carpeta compartida, porque al
/// copiarlo quedaría servido sin autenticación.
pub fn check_share_source(src: &Path, data_dir: &Path) -> Result<(), String> {
    let (Ok(real), Ok(data)) = (src.canonicalize(), data_dir.canonicalize()) else { return Ok(()) };
    if real.starts_with(&data) && !real.starts_with(data.join("tftp")) {
        return Err("No se puede compartir un archivo interno de la carpeta de datos de NetTerminal".into());
    }
    Ok(())
}

/// Verifica que la ruta real (tras resolver enlaces) siga dentro de `root`.
pub(crate) fn inside_root(root: &Path, path: &Path) -> bool {
    let Ok(root) = root.canonicalize() else { return false };
    // Un enlace colgante (exists() = false) se resuelve igual: canonicalize falla y se rechaza,
    // en vez de validar solo su carpeta y seguir el enlace al escribir.
    let target = if path.exists() || path.is_symlink() { path.canonicalize() } else { path.parent().map(|p| p.canonicalize()).unwrap_or(Err(std::io::ErrorKind::NotFound.into())) };
    target.map(|t| t.starts_with(&root)).unwrap_or(false)
}

impl Servers {
    pub(crate) fn flag(&self, name: &'static str) -> Arc<AtomicBool> {
        let f = Arc::new(AtomicBool::new(true));
        if let Some(old) = self.flags.lock().unwrap().insert(name, f.clone()) {
            old.store(false, Ordering::SeqCst);
        }
        f
    }

    /// Bandera de escritura de un servidor que se inicia (reemplaza la anterior).
    pub(crate) fn write_flag(&self, name: &'static str, allow: bool) -> Arc<AtomicBool> {
        let f = Arc::new(AtomicBool::new(allow));
        self.writes.lock().unwrap().insert(name, f.clone());
        f
    }

    /// Escritura del servidor en marcha (None si no está activo).
    pub fn write_allowed(&self, name: &str) -> Option<bool> {
        if !self.flags.lock().unwrap().contains_key(name) {
            return None;
        }
        self.writes.lock().unwrap().get(name).map(|f| f.load(Ordering::SeqCst))
    }

    /// Habilita o quita la escritura sin reiniciar. Devuelve el valor anterior.
    pub fn set_write(&self, name: &str, allow: bool) -> Result<bool, String> {
        if !self.flags.lock().unwrap().contains_key(name) {
            return Err("El servidor no está activo".into());
        }
        let writes = self.writes.lock().unwrap();
        let f = writes.get(name).ok_or("Este servidor no admite subidas")?;
        Ok(f.swap(allow, Ordering::SeqCst))
    }

    pub fn stop(&self, name: &str) {
        if let Some(f) = self.flags.lock().unwrap().remove(name) {
            f.store(false, Ordering::SeqCst);
        }
        self.cleanup(name);
    }

    fn cleanup(&self, name: &str) {
        self.writes.lock().unwrap().remove(name);
        self.guards.lock().unwrap().remove(name);
        if name == "http" {
            if let Some(s) = self.http.lock().unwrap().take() {
                s.unblock();
            }
        }
    }

    /// Detención por inactividad: solo si `flag` sigue siendo la del servidor registrado (si el
    /// usuario lo reinició mientras tanto, no se toca el nuevo).
    pub(crate) fn release(&self, name: &str, flag: &Arc<AtomicBool>) {
        let mut flags = self.flags.lock().unwrap();
        if flags.get(name).is_some_and(|f| Arc::ptr_eq(f, flag)) {
            flags.remove(name);
            drop(flags);
            self.cleanup(name);
        }
    }

    pub fn running(&self) -> Vec<String> {
        self.flags.lock().unwrap().keys().map(|k| k.to_string()).collect()
    }

    /// Rechazos y límites de los servidores en marcha.
    pub fn guard_stats(&self) -> Vec<GuardStats> {
        self.guards.lock().unwrap().values().map(|g| g.stats()).collect()
    }

    /// Crea y registra la guardia de un servidor: avisa a la interfaz de rechazos y detenciones
    /// y, al vencer el plazo sin actividad, libera el servidor.
    pub(crate) fn guard(&self, app: &AppHandle, kind: &'static str, r: &Resolved, flag: &Arc<AtomicBool>) -> Arc<Guard> {
        let emitter = app.clone();
        let emit: Emit = Arc::new(move |ev, payload| {
            let _ = emitter.emit(ev, payload);
        });
        let (h, f) = (app.clone(), flag.clone());
        let g = Guard::new(kind, r, emit, Box::new(move || h.state::<crate::AppState>().servers.release(kind, &f)));
        self.guards.lock().unwrap().insert(kind, g.clone());
        g
    }

    // ---------- TFTP ----------

    pub fn start_tftp(&self, app: AppHandle, root: PathBuf, port: u16, allow_write: bool, opts: &ServerOpts) -> Result<String, String> {
        let r = opts.resolve()?;
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        self.stop("tftp");
        let sock = bind_udp(r.bind, port).map_err(|e| bind_error("TFTP", port, e))?;
        sock.set_read_timeout(Some(Duration::from_millis(400))).ok();
        let flag = self.flag("tftp");
        let allow_write = self.write_flag("tftp", allow_write);
        let guard = self.guard(&app, "tftp", &r, &flag);
        let env = TftpEnv { bind: r.bind, flag: flag.clone(), guard: guard.clone() };
        std::thread::spawn(move || {
            tftp_loop(sock, flag, guard, move |peer, req| {
                tftp_session(app.clone(), root.clone(), allow_write.load(Ordering::SeqCst), &env, peer, req);
            });
        });
        Ok(format!("TFTP escuchando en UDP {}", listen_label(r.bind, port)))
    }

    // ---------- HTTP ----------

    pub fn start_http(&self, app: AppHandle, root: PathBuf, port: u16, opts: &ServerOpts) -> Result<String, String> {
        let r = opts.resolve()?;
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        self.stop("http");
        let server = Arc::new(tiny_http::Server::http(SocketAddr::new(r.bind, port)).map_err(|e| format!("No se pudo abrir el puerto HTTP {port}: {e}"))?);
        *self.http.lock().unwrap() = Some(server.clone());
        let flag = self.flag("http");
        let guard = self.guard(&app, "http", &r, &flag);
        std::thread::spawn(move || {
            let g = guard.clone();
            http_loop(server, flag, guard, move |req| http_serve(app.clone(), root.clone(), g.clone(), req));
        });
        Ok(format!("HTTP escuchando en TCP {} (solo lectura)", listen_label(r.bind, port)))
    }

    // ---------- Syslog ----------

    pub fn start_syslog(&self, app: AppHandle, port: u16, save_dir: Option<PathBuf>, opts: &ServerOpts) -> Result<String, String> {
        let r = opts.resolve()?;
        self.stop("syslog");
        let sock = bind_udp(r.bind, port).map_err(|e| bind_error("Syslog", port, e))?;
        sock.set_read_timeout(Some(Duration::from_millis(200))).ok();
        let flag = self.flag("syslog");
        let guard = self.guard(&app, "syslog", &r, &flag);
        std::thread::spawn(move || {
            syslog_loop(sock, flag, guard, save_dir, move |batch| {
                let _ = app.emit("syslog", batch);
            });
        });
        Ok(format!("Syslog escuchando en UDP {}", listen_label(r.bind, port)))
    }

    // ---------- Receptor de traps SNMP ----------

    /// Muestra los traps e informs que llegan (v1, v2c y cabecera de v3). Responde los
    /// informs v2c para que el equipo no los reintente. La community nunca se muestra.
    pub fn start_snmptrap(&self, app: AppHandle, addr: SocketAddr, usm: Option<crate::snmp::V3Creds>) -> Result<String, String> {
        self.stop("snmptrap");
        let port = addr.port();
        let mut sock = UdpSocket::bind(addr);
        for _ in 0..10 {
            match &sock {
                Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
                    std::thread::sleep(Duration::from_millis(150));
                    sock = UdpSocket::bind(addr);
                }
                _ => break,
            }
        }
        let sock = sock.map_err(|e| bind_error("Traps SNMP", port, e))?;
        sock.set_read_timeout(Some(Duration::from_millis(200))).ok();
        let flag = self.flag("snmptrap");
        let mut usm = usm.map(crate::snmp::TrapUsm::new);
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 65535];
            let mut batch: Vec<crate::snmp::Trap> = Vec::new();
            let mut last_flush = Instant::now();
            while flag.load(Ordering::SeqCst) {
                if let Ok((n, peer)) = sock.recv_from(&mut buf) {
                    // Tope por lote: una ráfaga no debe congelar la interfaz.
                    if batch.len() < 500 {
                        match crate::snmp::decode_trap(&buf[..n], peer, usm.as_mut()) {
                            Ok((trap, reply)) => {
                                if let Some(r) = reply {
                                    let _ = sock.send_to(&r, peer);
                                }
                                batch.push(trap);
                            }
                            Err(e) => batch.push(crate::snmp::Trap::invalid(peer, e)),
                        }
                    }
                }
                if !batch.is_empty() && last_flush.elapsed() > Duration::from_millis(250) {
                    let _ = app.emit("snmp-trap", std::mem::take(&mut batch));
                    last_flush = Instant::now();
                }
            }
        });
        Ok(format!("Receptor de traps escuchando en {addr} (UDP)"))
    }
}

/// "puerto (todas las interfaces)" o "IP:puerto", para el mensaje de inicio.
pub(crate) fn listen_label(ip: IpAddr, port: u16) -> String {
    if ip.is_unspecified() {
        format!("{port} (todas las interfaces)")
    } else {
        SocketAddr::new(ip, port).to_string()
    }
}

/// Recepción de TFTP: ignora pedidos de orígenes no permitidos, retransmisiones del mismo equipo
/// (un RRQ repetido abriría dos envíos en paralelo) y lo que exceda el tope de sesiones (flood
/// UDP). `session` atiende el pedido en un hilo propio y es quien marca la actividad válida en
/// la guardia (`Guard::busy`) cuando el pedido es una transferencia real: recibir datagramas, aun de
/// un origen permitido, no mantiene vivo el servidor.
fn tftp_loop(sock: UdpSocket, flag: Arc<AtomicBool>, guard: Arc<Guard>, session: impl Fn(SocketAddr, Vec<u8>) + Send + Sync + 'static) {
    let mut buf = [0u8; 2048];
    let active: Arc<Mutex<std::collections::HashSet<SocketAddr>>> = Arc::default();
    let session = Arc::new(session);
    while flag.load(Ordering::SeqCst) && guard.pulse(&flag) {
        let Ok((n, peer)) = sock.recv_from(&mut buf) else { continue };
        if !guard.admit(peer.ip()) {
            continue;
        }
        {
            let mut set = active.lock().unwrap();
            if set.contains(&peer) || set.len() >= TFTP_MAX_SESSIONS {
                continue;
            }
            set.insert(peer);
        }
        let req = buf[..n].to_vec();
        let (active, session) = (active.clone(), session.clone());
        std::thread::spawn(move || {
            session(peer, req);
            active.lock().unwrap().remove(&peer);
        });
    }
}

/// Recepción de HTTP con espera acotada (así revisa rechazos e inactividad sin hilos extra). El
/// `handler` marca la actividad válida (`Guard::busy`) solo al servir una respuesta 2xx/3xx.
fn http_loop(server: Arc<tiny_http::Server>, flag: Arc<AtomicBool>, guard: Arc<Guard>, handler: impl Fn(tiny_http::Request) + Send + Sync + 'static) {
    let active = Arc::new(AtomicUsize::new(0));
    let handler = Arc::new(handler);
    while flag.load(Ordering::SeqCst) && guard.pulse(&flag) {
        let req = match server.recv_timeout(Duration::from_millis(500)) {
            Ok(Some(r)) => r,
            Ok(None) => continue,
            Err(_) => break,
        };
        if !req.remote_addr().is_some_and(|a| guard.admit(a.ip())) {
            let _ = req.respond(tiny_http::Response::empty(403));
            continue;
        }
        let h = handler.clone();
        if let Err(req) = spawn_limited(&active, HTTP_MAX_CLIENTS, req, move |req| h(req)) {
            let _ = req.respond(tiny_http::Response::empty(503));
        }
    }
}

/// Tope de cada archivo diario de syslog. UDP/514 acepta a cualquier cliente por defecto y el origen
/// se puede falsificar: sin tope, una ráfaga de mensajes de 4000 caracteres llenaría el disco del PC.
const SYSLOG_FILE_MAX: u64 = 200 * 1024 * 1024;

/// Archivo diario de syslog (syslog_AAAA-MM-DD.log) con tope de tamaño: al alcanzarlo deja de
/// escribir hasta el día siguiente y avisa una sola vez. Escribe con búfer: `syslog_loop` llama a
/// `flush` con cada lote enviado a la vista y al salir; cerrar el archivo (cambio de día o tope) también
/// lo vacía.
struct DailyLog {
    dir: PathBuf,
    max: u64,
    /// Día, archivo abierto y bytes escritos (incluye lo que ya tenía al abrirlo).
    file: Option<(String, BufWriter<File>, u64)>,
    /// Día en que se alcanzó el tope (no se escribe más ese día).
    full: Option<String>,
}

impl DailyLog {
    fn new(dir: PathBuf, max: u64) -> Self {
        DailyLog { dir, max, file: None, full: None }
    }

    /// Escribe una línea en el archivo de `day`. Devuelve el aviso para la vista la primera vez que
    /// se alcanza el tope de ese día.
    fn write(&mut self, day: &str, line: &str) -> Option<String> {
        if self.full.as_deref() == Some(day) {
            return None;
        }
        if self.file.as_ref().is_none_or(|(d, _, _)| d != day) {
            let _ = fs::create_dir_all(&self.dir);
            self.file = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.dir.join(format!("syslog_{day}.log")))
                .ok()
                .map(|f| {
                    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
                    (day.to_string(), BufWriter::with_capacity(SYSLOG_BUF, f), len)
                });
        }
        let (_, f, len) = self.file.as_mut()?;
        let bytes = line.len() as u64 + 1;
        if *len + bytes > self.max {
            self.file = None;
            self.full = Some(day.to_string());
            return Some(format!(
                "NetTerminal: el archivo syslog_{day}.log llegó al tope de {} MB y no se guardan más mensajes hoy. La vista sigue recibiendo. Revisa qué equipo envía tanto o limita los clientes permitidos.",
                self.max / (1024 * 1024)
            ));
        }
        if writeln!(f, "{line}").is_ok() {
            *len += bytes;
        }
        None
    }

    /// Lleva al disco lo que quedó en el búfer (lote enviado a la vista o fin del servidor).
    fn flush(&mut self) {
        if let Some((_, f, _)) = self.file.as_mut() {
            let _ = f.flush();
        }
    }
}

/// Búfer del archivo de syslog: una ráfaga de mensajes es una escritura por lote, no una por línea.
const SYSLOG_BUF: usize = 64 * 1024;

/// Recepción de Syslog (UDP): los mensajes de orígenes no permitidos no se procesan ni se guardan.
fn syslog_loop(sock: UdpSocket, flag: Arc<AtomicBool>, guard: Arc<Guard>, save_dir: Option<PathBuf>, emit: impl Fn(Vec<SyslogMsg>)) {
    let mut buf = [0u8; 8192];
    let mut batch: Vec<SyslogMsg> = Vec::new();
    let mut last_flush = Instant::now();
    let mut log = save_dir.map(|d| DailyLog::new(d, SYSLOG_FILE_MAX));
    while flag.load(Ordering::SeqCst) && guard.pulse(&flag) {
        if let Ok((n, peer)) = sock.recv_from(&mut buf) {
            if guard.admit(peer.ip()) && buf[..n].iter().any(|b| !b.is_ascii_whitespace() && *b != 0) {
                // Mensaje aceptado: único tráfico de syslog que cuenta como actividad.
                guard.touch();
                let msg = parse_syslog(&String::from_utf8_lossy(&buf[..n]), peer);
                let mut notice = None;
                if let Some(log) = log.as_mut() {
                    let now = jiff::ZonedDateTime::now();
                    let line = format!("{} {} <{}.{}> {}", now.strftime("%H:%M:%S"), msg.src, msg.facility, msg.severity, one_line(&msg.msg));
                    notice = log.write(&now.strftime("%Y-%m-%d").to_string(), &line);
                }
                batch.push(msg);
                // Aviso en la vista como mensaje propio (facility 5, syslog interno; severidad 4, warning).
                if let Some(text) = notice {
                    batch.push(SyslogMsg { ts: jiff::Timestamp::now().as_millisecond(), src: "este PC".into(), severity: 4, facility: 5, msg: text });
                }
            }
        }
        // Envío por lotes para no saturar la interfaz con ráfagas de logs. El archivo se vacía con el
        // mismo lote: lo que la vista muestra ya está en disco.
        if !batch.is_empty() && (last_flush.elapsed() > Duration::from_millis(250) || batch.len() >= 500) {
            if let Some(log) = log.as_mut() {
                log.flush();
            }
            emit(std::mem::take(&mut batch));
            last_flush = Instant::now();
        }
    }
    if let Some(log) = log.as_mut() {
        log.flush();
    }
    if !batch.is_empty() {
        emit(batch);
    }
}

/// Descargas HTTP simultáneas como máximo (un hilo por cliente).
const HTTP_MAX_CLIENTS: usize = 32;

/// Atiende `item` en un hilo propio si hay cupo; si no, lo devuelve para rechazarlo. Evita
/// que una ráfaga de peticiones cree hilos sin límite.
pub fn spawn_limited<T: Send + 'static>(
    active: &Arc<AtomicUsize>,
    max: usize,
    item: T,
    f: impl FnOnce(T) + Send + 'static,
) -> Result<(), T> {
    if active.fetch_add(1, Ordering::SeqCst) >= max {
        active.fetch_sub(1, Ordering::SeqCst);
        return Err(item);
    }
    struct Slot(Arc<AtomicUsize>);
    impl Drop for Slot {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }
    let slot = Slot(active.clone());
    std::thread::spawn(move || {
        let _slot = slot;
        f(item);
    });
    Ok(())
}

/// Al reiniciar un servidor, el hilo anterior suelta el puerto en hasta ~400 ms.
fn bind_udp(ip: IpAddr, port: u16) -> std::io::Result<UdpSocket> {
    let mut last = None;
    for _ in 0..10 {
        match UdpSocket::bind((ip, port)) {
            Ok(s) => return Ok(s),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
                last = Some(e);
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap())
}

/// Puerto sin privilegios sugerido para cada servicio (el mismo que indica la interfaz).
pub(crate) fn unprivileged_port(port: u16) -> u16 {
    match port {
        69 => 1069,
        80 => 8080,
        21 => 2121,
        514 => 1514,
        162 => 1162,
        p => p.saturating_add(1000).max(1025),
    }
}

pub(crate) fn bind_error(what: &str, port: u16, e: std::io::Error) -> String {
    if e.kind() == std::io::ErrorKind::PermissionDenied && port < 1024 {
        format!("{what}: el puerto {port} requiere privilegios en este sistema. Usa un puerto mayor a 1024 (ej. {}).", unprivileged_port(port))
    } else if e.kind() == std::io::ErrorKind::AddrInUse {
        format!("{what}: el puerto {port} ya está en uso por otra aplicación")
    } else {
        format!("{what}: {e}")
    }
}

pub fn parse_syslog(raw: &str, peer: SocketAddr) -> SyslogMsg {
    let raw = raw.trim_end_matches(['\n', '\r', '\0']);
    let (pri, rest) = raw
        .strip_prefix('<')
        .and_then(|r| r.split_once('>'))
        .and_then(|(p, rest)| p.parse::<u16>().ok().filter(|p| *p <= 191).map(|p| (p, rest)))
        .unwrap_or((13, raw)); // user.notice por defecto (RFC 3164)
    SyslogMsg {
        ts: jiff::Timestamp::now().as_millisecond(),
        src: peer.ip().to_string(),
        severity: (pri & 7) as u8,
        facility: (pri >> 3) as u8,
        msg: rest.trim().chars().take(4000).collect(),
    }
}

/// Una línea por mensaje en el archivo: un salto de línea dentro del mensaje (UDP sin
/// autenticación) permitiría agregar entradas falsas con otra hora e IP de origen.
fn one_line(msg: &str) -> String {
    msg.chars().map(|c| if c.is_control() && c != '\t' { ' ' } else { c }).collect()
}

// ---------- TFTP: una transferencia ----------

const OP_RRQ: u16 = 1;
const OP_WRQ: u16 = 2;
const OP_DATA: u16 = 3;
const OP_ACK: u16 = 4;
const OP_ERROR: u16 = 5;
const OP_OACK: u16 = 6;
const RETRIES: u32 = 5;

fn tftp_error(sock: &UdpSocket, peer: SocketAddr, code: u16, msg: &str) {
    let mut p = vec![0, OP_ERROR as u8];
    p.extend(code.to_be_bytes());
    p.extend(msg.as_bytes());
    p.push(0);
    let _ = sock.send_to(&p, peer);
}

/// Sesiones TFTP simultáneas como máximo.
const TFTP_MAX_SESSIONS: usize = 16;
/// Timeout máximo (s) que se acepta en la opción "timeout" de un cliente TFTP.
const TFTP_MAX_TIMEOUT: u64 = 30;
/// Tamaño máximo de un archivo recibido por TFTP (imágenes de firmware grandes incluidas).
pub(crate) const TFTP_MAX_UPLOAD: u64 = 8 * 1024 * 1024 * 1024;
/// Búfer de escritura de una subida TFTP.
const TFTP_WRITE_BUF: usize = 256 * 1024;

/// Contexto fijo de las sesiones TFTP de un servidor en marcha.
struct TftpEnv {
    bind: IpAddr,
    flag: Arc<AtomicBool>,
    guard: Arc<Guard>,
}

fn tftp_session(app: AppHandle, root: PathBuf, allow_write: bool, env: &TftpEnv, peer: SocketAddr, req: Vec<u8>) {
    let TftpEnv { bind, flag, guard } = env;
    let bind = *bind;
    // El socket de la transferencia sale por la misma IP que recibió el pedido (RFC 1350: el
    // cliente espera la respuesta de esa dirección); con todas las interfaces, la del sistema.
    let Ok(sock) = UdpSocket::bind((bind, 0)) else { return };
    if req.len() < 4 {
        return;
    }
    let op = u16::from_be_bytes([req[0], req[1]]);
    let fields: Vec<String> = req[2..].split(|b| *b == 0).map(|s| String::from_utf8_lossy(s).into_owned()).collect();
    let (Some(name), Some(mode)) = (fields.first().cloned(), fields.get(1)) else { return };
    if !mode.eq_ignore_ascii_case("octet") && !mode.eq_ignore_ascii_case("netascii") {
        return tftp_error(&sock, peer, 0, "Modo no soportado");
    }
    let mut opts: HashMap<String, String> = HashMap::new();
    let mut i = 2;
    while i + 1 < fields.len() {
        if !fields[i].is_empty() {
            opts.insert(fields[i].to_lowercase(), fields[i + 1].clone());
        }
        i += 2;
    }

    let id = uuid::Uuid::new_v4().to_string();
    let Some(path) = safe_path(&root, &name) else {
        return tftp_error(&sock, peer, 2, "Ruta no permitida");
    };
    let blksize = opts.get("blksize").and_then(|v| v.parse::<usize>().ok()).map(|b| b.clamp(8, 65464));
    // RFC 2349 permite hasta 255 s, pero con 5 reintentos un pedido falso retendría una de
    // las 16 sesiones por ~21 min. Fuera de 1..=30 la opción se ignora (sin OACK) y rige 3 s.
    let timeout = opts.get("timeout").and_then(|v| v.parse::<u64>().ok()).filter(|t| (1..=TFTP_MAX_TIMEOUT).contains(t));
    sock.set_read_timeout(Some(Duration::from_secs(timeout.unwrap_or(3)))).ok();
    let block = blksize.unwrap_or(512);

    let report = |bytes: u64, total: Option<u64>, done: bool, error: Option<String>, dir: &'static str| {
        let _ = app.emit(
            "transfer",
            TransferEvent { id: id.clone(), proto: "tftp", client: peer.to_string(), file: name.clone(), dir, bytes, total, done, error },
        );
    };

    match op {
        OP_RRQ => {
            if !path.is_file() || !inside_root(&root, &path) {
                report(0, None, true, Some("Archivo no encontrado".into()), "get");
                return tftp_error(&sock, peer, 1, "Archivo no encontrado");
            }
            let Ok(mut file) = File::open(&path) else {
                return tftp_error(&sock, peer, 2, "Acceso denegado");
            };
            // Transferencia válida de un cliente permitido: recién aquí cuenta como actividad.
            let _act = guard.busy();
            let total = file.metadata().map(|m| m.len()).ok();
            // Opciones aceptadas -> OACK y esperar ACK 0
            let mut oack = Vec::new();
            if let Some(b) = blksize {
                oack.push(("blksize".to_string(), b.to_string()));
            }
            if opts.contains_key("tsize") {
                oack.push(("tsize".to_string(), total.unwrap_or(0).to_string()));
            }
            if let Some(t) = timeout {
                oack.push(("timeout".to_string(), t.to_string()));
            }
            if !oack.is_empty() && !send_oack(&sock, peer, &oack, 0) {
                return report(0, total, true, Some("El cliente no confirmó opciones".into()), "get");
            }
            let mut buf = vec![0u8; block];
            let mut blockno: u16 = 1;
            let mut sent: u64 = 0;
            let mut last_report = Instant::now();
            loop {
                if !flag.load(Ordering::SeqCst) {
                    tftp_error(&sock, peer, 0, "Servidor detenido");
                    return report(sent, total, true, Some("Servidor detenido".into()), "get");
                }
                let n = read_full(&mut file, &mut buf);
                let mut pkt = vec![0, OP_DATA as u8];
                pkt.extend(blockno.to_be_bytes());
                pkt.extend(&buf[..n]);
                if !send_and_wait_ack(&sock, peer, &pkt, blockno) {
                    return report(sent, total, true, Some("Tiempo agotado esperando al equipo".into()), "get");
                }
                sent += n as u64;
                if last_report.elapsed() > Duration::from_millis(300) {
                    report(sent, total, false, None, "get");
                    last_report = Instant::now();
                }
                if n < block {
                    return report(sent, total, true, None, "get");
                }
                blockno = blockno.wrapping_add(1);
            }
        }
        OP_WRQ => {
            if !allow_write {
                report(0, None, true, Some("Escritura deshabilitada".into()), "put");
                return tftp_error(&sock, peer, 2, "Escritura deshabilitada en el servidor");
            }
            if let Some(parent) = path.parent() {
                // Antes de crear carpetas: un enlace simbólico dentro de la carpeta no debe
                // permitir crearlas fuera de ella.
                let existing = parent.ancestors().find(|a| a.exists() || a.is_symlink()).unwrap_or(&root);
                if !inside_root(&root, existing) {
                    return tftp_error(&sock, peer, 2, "Ruta no permitida");
                }
                let _ = fs::create_dir_all(parent);
            }
            if !inside_root(&root, &path) {
                return tftp_error(&sock, peer, 2, "Ruta no permitida");
            }
            let total = opts.get("tsize").and_then(|v| v.parse::<u64>().ok());
            if total.is_some_and(|t| t > TFTP_MAX_UPLOAD) {
                return tftp_error(&sock, peer, 3, "Archivo demasiado grande");
            }
            // Temporal único: dos subidas a la vez (ios.bin e ios.txt) no deben pisarse.
            let fname = path.file_name().and_then(|f| f.to_str()).unwrap_or("archivo");
            let tmp = path.with_file_name(format!(".{fname}.{}.part", uuid::Uuid::new_v4().simple()));
            let Ok(file) = File::create(&tmp) else {
                report(0, total, true, Some("No se pudo crear el archivo en la carpeta compartida".into()), "put");
                return tftp_error(&sock, peer, 2, "No se pudo crear el archivo");
            };
            // Con búfer: un bloque de 512 B ya no es una escritura al disco por ACK. `tftp_receive` lo
            // vacía antes del ACK final y avisa al equipo si falla; recién entonces se renombra.
            let mut file = BufWriter::with_capacity(TFTP_WRITE_BUF, file);
            let _act = guard.busy();
            let mut oack = Vec::new();
            if let Some(b) = blksize {
                oack.push(("blksize".to_string(), b.to_string()));
            }
            if let Some(t) = total {
                oack.push(("tsize".to_string(), t.to_string()));
            }
            let first_ack = if oack.is_empty() {
                let _ = sock.send_to(&[0, OP_ACK as u8, 0, 0], peer);
                true
            } else {
                let mut p = vec![0, OP_OACK as u8];
                for (k, v) in &oack {
                    p.extend(k.as_bytes());
                    p.push(0);
                    p.extend(v.as_bytes());
                    p.push(0);
                }
                sock.send_to(&p, peer).is_ok()
            };
            if !first_ack {
                drop(file);
                let _ = fs::remove_file(&tmp);
                return;
            }
            // Datagramas basura o bloques repetidos no cuentan como avance: sin este tope, un
            // tercero que conozca el puerto mantendría la sesión abierta para siempre.
            let stall = Duration::from_secs(timeout.unwrap_or(3) * (RETRIES as u64 + 1));
            let res = tftp_receive(&sock, peer, &mut file, block, stall, flag, |got| report(got, total, false, None, "put"));
            drop(file);
            // Un error de escritura o de renombre se informa como fin con error: antes la fila quedaba
            // "En curso" para siempre y el .part oculto se quedaba en la carpeta compartida.
            let saved = res.map_err(|(got, why)| (got, why.to_string())).and_then(|got| {
                fs::rename(&tmp, &path).map(|_| got).map_err(|e| (got, format!("No se pudo guardar el archivo: {e}")))
            });
            match saved {
                Ok(got) => report(got, total, true, None, "put"),
                Err((got, why)) => {
                    let _ = fs::remove_file(&tmp);
                    report(got, total, true, Some(why), "put");
                }
            }
        }
        _ => tftp_error(&sock, peer, 4, "Operación TFTP no válida"),
    }
}

/// Recibe los bloques DATA de una subida TFTP y los escribe en `out`, con ACK por bloque. Devuelve
/// los bytes recibidos o, si se corta, los recibidos hasta ahí y el motivo para la interfaz (al
/// equipo ya se le avisó con un ERROR cuando corresponde). `progress` recibe el avance cada 300 ms.
/// `out` se vacía (`flush`) antes del ACK del último bloque: con un búfer, un error de disco llega al
/// equipo como ERROR y no como una subida confirmada.
fn tftp_receive(sock: &UdpSocket, peer: SocketAddr, out: &mut impl Write, block: usize, stall: Duration, flag: &AtomicBool, mut progress: impl FnMut(u64)) -> Result<u64, (u64, &'static str)> {
    let mut expected: u16 = 1;
    let mut got: u64 = 0;
    let mut buf = vec![0u8; block + 4];
    let mut last_report = Instant::now();
    let mut retries = 0;
    let mut last_progress = Instant::now();
    loop {
        if last_progress.elapsed() > stall {
            tftp_error(sock, peer, 0, "Tiempo agotado");
            return Err((got, "Transferencia interrumpida"));
        }
        match sock.recv_from(&mut buf) {
            Ok((n, from)) if from == peer && n >= 4 && u16::from_be_bytes([buf[0], buf[1]]) == OP_DATA => {
                let bno = u16::from_be_bytes([buf[2], buf[3]]);
                if bno == expected {
                    if out.write_all(&buf[4..n]).is_err() {
                        tftp_error(sock, peer, 3, "Disco lleno o error de escritura");
                        return Err((got, "Disco lleno o error de escritura en este PC"));
                    }
                    got += (n - 4) as u64;
                    if got > TFTP_MAX_UPLOAD {
                        tftp_error(sock, peer, 3, "Archivo demasiado grande");
                        return Err((got, "Archivo demasiado grande"));
                    }
                    expected = expected.wrapping_add(1);
                    retries = 0;
                    last_progress = Instant::now();
                    if n - 4 < block && out.flush().is_err() {
                        tftp_error(sock, peer, 3, "Disco lleno o error de escritura");
                        return Err((got, "Disco lleno o error de escritura en este PC"));
                    }
                }
                let mut ack = vec![0, OP_ACK as u8];
                ack.extend(bno.to_be_bytes());
                let _ = sock.send_to(&ack, peer);
                if last_report.elapsed() > Duration::from_millis(300) {
                    progress(got);
                    last_report = Instant::now();
                }
                if n - 4 < block && bno.wrapping_add(1) == expected {
                    return Ok(got);
                }
            }
            Ok(_) => {}
            Err(_) => {
                retries += 1;
                if retries > RETRIES || !flag.load(Ordering::SeqCst) {
                    return Err((got, "Transferencia interrumpida"));
                }
            }
        }
    }
}

fn read_full(file: &mut File, buf: &mut [u8]) -> usize {
    let mut n = 0;
    while n < buf.len() {
        match file.read(&mut buf[n..]) {
            Ok(0) | Err(_) => break,
            Ok(r) => n += r,
        }
    }
    n
}

fn send_oack(sock: &UdpSocket, peer: SocketAddr, opts: &[(String, String)], expect_ack: u16) -> bool {
    let mut p = vec![0, OP_OACK as u8];
    for (k, v) in opts {
        p.extend(k.as_bytes());
        p.push(0);
        p.extend(v.as_bytes());
        p.push(0);
    }
    send_and_wait_ack(sock, peer, &p, expect_ack)
}

fn send_and_wait_ack(sock: &UdpSocket, peer: SocketAddr, pkt: &[u8], blockno: u16) -> bool {
    let mut buf = [0u8; 516];
    for _ in 0..RETRIES {
        if sock.send_to(pkt, peer).is_err() {
            return false;
        }
        let deadline = Instant::now() + sock.read_timeout().ok().flatten().unwrap_or(Duration::from_secs(3));
        while Instant::now() < deadline {
            match sock.recv_from(&mut buf) {
                Ok((n, from)) if from == peer && n >= 4 => {
                    let op = u16::from_be_bytes([buf[0], buf[1]]);
                    if op == OP_ERROR {
                        return false;
                    }
                    if op == OP_ACK && u16::from_be_bytes([buf[2], buf[3]]) == blockno {
                        return true;
                    }
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
    }
    false
}

// ---------- HTTP de solo lectura ----------

/// Qué hacer con una petición HTTP.
#[derive(Debug, PartialEq)]
enum Route {
    Index,
    File(PathBuf),
    /// Respuesta sin cuerpo (405, 404).
    Status(u16),
}

/// Decide la respuesta de una petición (método y URL), sin tocar la red.
fn http_route(root: &Path, method: &tiny_http::Method, url: &str) -> (Route, String) {
    if *method != tiny_http::Method::Get && *method != tiny_http::Method::Head {
        return (Route::Status(405), String::new());
    }
    let decoded = percent_decode(url.split('?').next().unwrap_or("/"));
    if decoded == "/" {
        return (Route::Index, decoded);
    }
    match safe_path(root, &decoded) {
        Some(p) if p.is_file() && inside_root(root, &p) => (Route::File(p), decoded),
        _ => (Route::Status(404), decoded),
    }
}

/// Atiende una petición. Solo las respuestas 2xx (índice o archivo servido) cuentan como
/// actividad en `guard`; un 404, 405 o 403 (escáner) no mantiene vivo el servidor.
fn http_serve(app: AppHandle, root: PathBuf, guard: Arc<Guard>, req: tiny_http::Request) {
    let peer = req.remote_addr().map(|a| a.to_string()).unwrap_or_default();
    let (route, decoded) = http_route(&root, req.method(), req.url());
    let path = match route {
        Route::Status(code) => {
            let _ = req.respond(tiny_http::Response::empty(code));
            return;
        }
        Route::File(p) => p,
        Route::Index => {
            http_index(&root, &guard, req);
            return;
        }
    };
    let Ok(file) = File::open(&path) else {
        let _ = req.respond(tiny_http::Response::empty(403));
        return;
    };
    http_send_file(&app, &guard, req, file, &decoded, peer);
}

fn http_index(root: &Path, guard: &Arc<Guard>, req: tiny_http::Request) {
    let _act = guard.busy();
    let mut names: Vec<String> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    let items: String = names
        .iter()
        .map(|n| {
            let esc = n.replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;");
            format!("<li><a href=\"/{}\">{esc}</a></li>", percent_encode(n))
        })
        .collect();
    let html = format!("<!doctype html><meta charset=utf-8><title>NetTerminal</title><h3>Archivos</h3><ul>{items}</ul>");
    let resp = tiny_http::Response::from_string(html).with_header(tiny_http::Header::from_bytes("Content-Type", "text/html; charset=utf-8").unwrap());
    let _ = req.respond(resp);
}

fn http_send_file(app: &AppHandle, guard: &Arc<Guard>, req: tiny_http::Request, file: File, decoded: &str, peer: String) {
    let _act = guard.busy();
    let total = file.metadata().map(|m| m.len()).ok();
    let id = uuid::Uuid::new_v4().to_string();
    let name = decoded.trim_start_matches('/').to_string();
    let _ = app.emit(
        "transfer",
        TransferEvent { id: id.clone(), proto: "http", client: peer.clone(), file: name.clone(), dir: "get", bytes: 0, total, done: false, error: None },
    );
    let resp = tiny_http::Response::from_file(file)
        .with_header(tiny_http::Header::from_bytes("Content-Type", "application/octet-stream").unwrap());
    let result = req.respond(resp);
    let _ = app.emit(
        "transfer",
        TransferEvent {
            id,
            proto: "http",
            client: peer,
            file: name,
            dir: "get",
            bytes: if result.is_ok() { total.unwrap_or(0) } else { 0 },
            total,
            done: true,
            error: result.err().map(|e| e.to_string()),
        },
    );
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    // Se decodifica sobre bytes: cortar `s` en i + 1..i + 3 puede caer en medio de un
    // carácter UTF-8 ("%aé") y ese pánico cerraría la app entera (panic = "abort").
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if let (Some(h), Some(l)) = (bytes.get(i + 1).copied().and_then(hex), bytes.get(i + 2).copied().and_then(hex)) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_flag_changes_without_restart() {
        let s = Servers::default();
        assert!(s.set_write("tftp", true).is_err(), "sin servidor activo");
        assert_eq!(s.write_allowed("tftp"), None);
        let run = s.flag("tftp");
        let w = s.write_flag("tftp", false);
        assert_eq!(s.write_allowed("tftp"), Some(false));
        assert_eq!(s.set_write("tftp", true), Ok(false), "devuelve el valor anterior");
        assert!(w.load(Ordering::SeqCst), "la sesión en marcha ve el cambio");
        assert!(run.load(Ordering::SeqCst), "sin reiniciar: el servidor sigue activo");
        s.stop("tftp");
        assert_eq!(s.write_allowed("tftp"), None);
        assert!(s.set_write("syslog", true).is_err());
    }

    #[test]
    fn suggests_the_same_unprivileged_ports_as_the_ui() {
        assert_eq!([69, 80, 21, 514, 162].map(unprivileged_port), [1069, 8080, 2121, 1514, 1162]);
        assert!(bind_error("FTP", 21, std::io::ErrorKind::PermissionDenied.into()).contains("2121"));
    }

    #[test]
    fn safe_path_blocks_traversal() {
        let root = Path::new("/srv/tftp");
        assert_eq!(safe_path(root, "ios.bin"), Some(root.join("ios.bin")));
        assert_eq!(safe_path(root, "/flash/ios.bin"), Some(root.join("flash/ios.bin")));
        assert_eq!(safe_path(root, "../etc/passwd"), None);
        assert_eq!(safe_path(root, "a/../../x"), None);
        assert_eq!(safe_path(root, "..\\..\\windows\\win.ini"), None);
        assert_eq!(safe_path(root, ""), None);
    }

    #[test]
    fn percent_decode_handles_hostile_input() {
        assert_eq!(percent_decode("/a%20b"), "/a b");
        assert_eq!(percent_decode("%41"), "A");
        assert_eq!(percent_decode("%2e%2E/x"), "../x");
        // Antes: pánico al cortar el &str en medio de "é" (cierre de la app).
        assert_eq!(percent_decode("%aé"), "%aé");
        for raw in ["%", "%4", "%zz", "%+1", "%%41", "€%", "%€"] {
            let _ = percent_decode(raw);
        }
        assert_eq!(percent_decode("%+1"), "%+1");
        let mut rng = crate::snmp::tests::Rng(0xDEAD_BEEF_1234_5678);
        let alphabet = ['%', 'a', 'F', '0', '9', 'é', '/', '.', '\\', '€', 'z', '\u{0}'];
        for _ in 0..20_000 {
            let s: String = (0..rng.below(16)).map(|_| alphabet[rng.below(alphabet.len())]).collect();
            let _ = percent_decode(&s);
        }
    }

    #[test]
    fn fuzz_safe_path_stays_inside_root() {
        let root = Path::new("/srv/tftp");
        let pieces = ["..", ".", "a", "fw.bin", "/", "\\", "C:", "c:\\", "%2e%2e", "", "...", "//", "~", ":", "\\\\?\\", "NUL"];
        let mut rng = crate::snmp::tests::Rng(0x0123_4567_89AB_CDEF);
        for _ in 0..20_000 {
            let raw: String = (0..1 + rng.below(8)).map(|_| pieces[rng.below(pieces.len())]).collect();
            // Igual que el servidor HTTP: primero se decodifica y luego se valida.
            for req in [raw.clone(), percent_decode(&raw)] {
                if let Some(p) = safe_path(root, &req) {
                    assert!(p.starts_with(root) && p != root, "{req:?} -> {p:?}");
                    assert!(p.components().all(|c| !matches!(c, Component::ParentDir | Component::Prefix(_))), "{req:?}");
                }
            }
        }
        assert_eq!(safe_path(root, "%2e%2e/x"), Some(root.join("%2e%2e/x")));
        assert_eq!(safe_path(root, &percent_decode("%2e%2e/x")), None);
        assert_eq!(safe_path(root, "/../x"), None);
        assert_eq!(safe_path(root, "\\..\\x"), None);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_inside_root_does_not_escape() {
        let base = std::env::temp_dir().join(format!("nt-root-{}", uuid::Uuid::new_v4()));
        let (root, outside) = (base.join("root"), base.join("fuera"));
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secreto.txt"), b"x").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("enlace")).unwrap();
        // Lectura: la ruta léxica es válida, pero la real sale de la carpeta.
        let p = safe_path(&root, "enlace/secreto.txt").unwrap();
        assert!(p.is_file() && !inside_root(&root, &p));
        // Escritura (WRQ): el ancestro existente más cercano se valida antes de crear carpetas.
        let p = safe_path(&root, "enlace/nueva/x.bin").unwrap();
        let existing = p.parent().unwrap().ancestors().find(|a| a.exists()).unwrap();
        assert!(!inside_root(&root, existing));
        let p = safe_path(&root, "propia/x.bin").unwrap();
        let existing = p.parent().unwrap().ancestors().find(|a| a.exists()).unwrap();
        assert!(inside_root(&root, existing));
        fs::remove_dir_all(base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn dangling_symlink_is_rejected() {
        let base = std::env::temp_dir().join(format!("nt-dangling-{}", uuid::Uuid::new_v4()));
        let root = base.join("root");
        fs::create_dir_all(&root).unwrap();
        // El destino aún no existe: escribir por el enlace crearía el archivo fuera de la carpeta.
        std::os::unix::fs::symlink(base.join("fuera.bin"), root.join("x.bin")).unwrap();
        let p = safe_path(&root, "x.bin").unwrap();
        assert!(!p.exists() && !inside_root(&root, &p));
        // Un enlace colgante a una carpeta tampoco sirve de ancestro válido.
        std::os::unix::fs::symlink(base.join("no-existe"), root.join("dir")).unwrap();
        let p = safe_path(&root, "dir/nueva/x.bin").unwrap();
        let existing = p.parent().unwrap().ancestors().find(|a| a.exists() || a.is_symlink()).unwrap();
        assert!(!inside_root(&root, existing));
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn internal_data_files_cannot_be_shared() {
        let data = std::env::temp_dir().join(format!("nt-share-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(data.join("tftp")).unwrap();
        fs::write(data.join("sessions.json"), b"{}").unwrap();
        fs::write(data.join("tftp").join("fw.bin"), b"x").unwrap();
        let outside = std::env::temp_dir().join(format!("nt-share-out-{}.bin", uuid::Uuid::new_v4()));
        fs::write(&outside, b"x").unwrap();
        assert!(check_share_source(&data.join("sessions.json"), &data).is_err());
        assert!(check_share_source(&data.join("tftp").join("fw.bin"), &data).is_ok());
        assert!(check_share_source(&outside, &data).is_ok());
        fs::remove_dir_all(&data).unwrap();
        fs::remove_file(&outside).unwrap();
    }

    #[test]
    fn spawn_limited_caps_concurrency() {
        let active = Arc::new(AtomicUsize::new(0));
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let rx = Arc::new(Mutex::new(rx));
        for i in 0..3 {
            let rx = rx.clone();
            assert!(spawn_limited(&active, 3, i, move |_| {
                let _ = rx.lock().unwrap().recv();
            })
            .is_ok());
        }
        assert_eq!(spawn_limited(&active, 3, 99, |_| {}), Err(99));
        for _ in 0..3 {
            tx.send(()).unwrap();
        }
        for _ in 0..100 {
            if active.load(Ordering::SeqCst) == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(spawn_limited(&active, 3, 1, |_| {}).is_ok());
    }

    #[test]
    fn parses_syslog_priority() {
        let peer: SocketAddr = "10.0.0.1:514".parse().unwrap();
        let m = parse_syslog("<187>%LINK-3-UPDOWN: Interface Gi0/1, changed state to down\n", peer);
        assert_eq!((m.facility, m.severity), (23, 3));
        assert_eq!(m.src, "10.0.0.1");
        let raw = parse_syslog("sin prioridad", peer);
        assert_eq!(raw.severity, 5);
        let forged = parse_syslog("<14>hola\n10:00:00 10.9.9.9 <4.0> falso", peer);
        assert!(!one_line(&forged.msg).contains('\n'));
    }

    #[test]
    fn tftp_end_to_end_read_with_blksize() {
        // Servidor real en un puerto efímero y cliente TFTP mínimo.
        let dir = std::env::temp_dir().join(format!("nt-tftp-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let data: Vec<u8> = (0..20_000u32).map(|i| (i % 251) as u8).collect();
        fs::write(dir.join("fw.bin"), &data).unwrap();

        let server = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let root = dir.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 600];
            let (n, peer) = server.recv_from(&mut buf).unwrap();
            // Igual que tftp_session pero sin AppHandle: se prueba el núcleo de envío.
            let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
            sock.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let fields: Vec<String> = buf[2..n].split(|b| *b == 0).map(|s| String::from_utf8_lossy(s).into_owned()).collect();
            let path = safe_path(&root, &fields[0]).unwrap();
            let mut f = File::open(path).unwrap();
            assert!(send_oack(&sock, peer, &[("blksize".into(), "1428".into())], 0));
            let mut b = vec![0u8; 1428];
            let mut no: u16 = 1;
            loop {
                let n = read_full(&mut f, &mut b);
                let mut pkt = vec![0, 3];
                pkt.extend(no.to_be_bytes());
                pkt.extend(&b[..n]);
                assert!(send_and_wait_ack(&sock, peer, &pkt, no));
                if n < 1428 {
                    break;
                }
                no += 1;
            }
        });

        let client = UdpSocket::bind("127.0.0.1:0").unwrap();
        client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut rrq = vec![0, 1];
        rrq.extend(b"fw.bin\0octet\0blksize\x001428\0");
        client.send_to(&rrq, addr).unwrap();
        let mut got: Vec<u8> = Vec::new();
        let mut buf = vec![0u8; 1432];
        loop {
            let (n, from) = client.recv_from(&mut buf).unwrap();
            let op = u16::from_be_bytes([buf[0], buf[1]]);
            let no = u16::from_be_bytes([buf[2], buf[3]]);
            if op == 6 {
                client.send_to(&[0, 4, 0, 0], from).unwrap();
                continue;
            }
            assert_eq!(op, 3);
            got.extend(&buf[4..n]);
            let mut ack = vec![0, 4];
            ack.extend(no.to_be_bytes());
            client.send_to(&ack, from).unwrap();
            if n - 4 < 1428 {
                break;
            }
        }
        assert_eq!(got, data);
        let _ = fs::remove_dir_all(dir);
    }

    // ---------- Filtro de clientes, interfaz de escucha e inactividad ----------

    fn loop_guard(allow: &[&str], idle_ms: Option<u64>) -> Arc<Guard> {
        crate::srvguard::test_guard(allow, idle_ms)
    }

    #[test]
    fn syslog_drops_messages_from_disallowed_sources_and_counts_them() {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = sock.local_addr().unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        let dir = std::env::temp_dir().join(format!("nt-syslog-{}", uuid::Uuid::new_v4()));
        let guard = loop_guard(&["10.9.8.0/24"], None);
        let flag = Arc::new(AtomicBool::new(true));
        let got: Arc<Mutex<Vec<SyslogMsg>>> = Arc::default();
        let (g, f, sink, d) = (guard.clone(), flag.clone(), got.clone(), dir.clone());
        let t = std::thread::spawn(move || syslog_loop(sock, f, g, Some(d), move |b| sink.lock().unwrap().extend(b)));
        let client = UdpSocket::bind("127.0.0.1:0").unwrap();
        for _ in 0..3 {
            client.send_to(b"<14>no debe verse", addr).unwrap();
        }
        // Espera a que los tres se procesen (tope amplio) en vez de un sleep fijo.
        let t0 = std::time::Instant::now();
        while guard.stats().rejected < 3 && t0.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(10));
        }
        flag.store(false, Ordering::SeqCst);
        t.join().unwrap();
        assert!(got.lock().unwrap().is_empty(), "no se procesa nada de orígenes no permitidos");
        assert!(!dir.exists(), "tampoco se guarda en archivo");
        assert_eq!(guard.stats().rejected, 3);
    }

    #[test]
    fn shared_names_are_safe_for_device_commands() {
        assert_eq!(shared_name("cat9k image 17.9.bin"), "cat9k_image_17.9.bin");
        assert_eq!(shared_name("FGT 100F.out"), "FGT_100F.out");
        assert_eq!(shared_name("c2960-lanbasek9-mz.152-7.E9.bin"), "c2960-lanbasek9-mz.152-7.E9.bin");
        assert_eq!(shared_name("respaldo (1)  final.cfg"), "respaldo_1_final.cfg");
        assert_eq!(shared_name("configuración.txt"), "configuraci_n.txt");
        assert_eq!(shared_name(".oculto"), "oculto");
        assert_eq!(shared_name("ios.bin."), "ios.bin");
        assert_eq!(shared_name("nul.txt"), "_nul.txt");
        assert_eq!(shared_name("   "), "archivo");
    }

    #[test]
    fn adding_a_file_never_truncates_or_overwrites() {
        let base = std::env::temp_dir().join(format!("nt-add-{}", uuid::Uuid::new_v4()));
        let (shared, outside) = (base.join("tftp"), base.join("descargas"));
        fs::create_dir_all(&shared).unwrap();
        fs::create_dir_all(&outside).unwrap();
        // El archivo ya está en la carpeta compartida (el diálogo se abrió ahí): antes quedaba en 0 bytes.
        fs::write(shared.join("respaldo.cfg"), b"hostname sw1\n").unwrap();
        let r = add_shared(&shared.join("respaldo.cfg"), &shared).unwrap();
        assert_eq!(r, Added { name: "respaldo.cfg".into(), original: "respaldo.cfg".into(), existing: true });
        assert_eq!(fs::read(shared.join("respaldo.cfg")).unwrap(), b"hostname sw1\n");
        // Nombre con espacios: se guarda con un nombre seguro.
        fs::write(outside.join("cat9k image.bin"), b"imagen").unwrap();
        let r = add_shared(&outside.join("cat9k image.bin"), &shared).unwrap();
        assert_eq!((r.name.as_str(), r.original.as_str(), r.existing), ("cat9k_image.bin", "cat9k image.bin", false));
        assert_eq!(fs::read(shared.join("cat9k_image.bin")).unwrap(), b"imagen");
        // Otro archivo con el mismo nombre: no pisa el que había.
        fs::write(outside.join("respaldo.cfg"), b"hostname sw2\n").unwrap();
        let r = add_shared(&outside.join("respaldo.cfg"), &shared).unwrap();
        assert_eq!((r.name.as_str(), r.existing), ("respaldo_2.cfg", false));
        assert_eq!(fs::read(shared.join("respaldo.cfg")).unwrap(), b"hostname sw1\n");
        assert_eq!(fs::read(shared.join("respaldo_2.cfg")).unwrap(), b"hostname sw2\n");
        // El mismo contenido otra vez: no se duplica.
        let r = add_shared(&outside.join("respaldo.cfg"), &shared).unwrap();
        assert_eq!((r.name.as_str(), r.existing), ("respaldo_2.cfg", true));
        #[cfg(unix)]
        {
            // Un enlace en la carpeta que apunta al archivo elegido: copiar sobre él lo truncaría.
            fs::write(outside.join("fw.bin"), b"firmware").unwrap();
            std::os::unix::fs::symlink(outside.join("fw.bin"), shared.join("fw.bin")).unwrap();
            let r = add_shared(&outside.join("fw.bin"), &shared).unwrap();
            assert!(r.existing);
            assert_eq!(fs::read(outside.join("fw.bin")).unwrap(), b"firmware");
        }
        assert!(add_shared(&outside, &shared).is_err(), "una carpeta no se agrega");
        let _ = fs::remove_dir_all(base);
    }

    /// Cliente TFTP mínimo que envía `data` en bloques de 512 y devuelve el último paquete recibido.
    fn tftp_put_blocks(client: UdpSocket, to: SocketAddr, data: &[u8]) -> Vec<u8> {
        client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut last = Vec::new();
        let tail: Option<&[u8]> = if data.len().is_multiple_of(512) { Some(&[]) } else { None };
        for (i, chunk) in data.chunks(512).chain(tail).enumerate() {
            let mut pkt = vec![0, OP_DATA as u8];
            pkt.extend(((i + 1) as u16).to_be_bytes());
            pkt.extend(chunk);
            client.send_to(&pkt, to).unwrap();
            let mut buf = [0u8; 600];
            let (n, _) = client.recv_from(&mut buf).unwrap();
            last = buf[..n].to_vec();
            if u16::from_be_bytes([last[0], last[1]]) == OP_ERROR {
                break;
            }
        }
        last
    }

    #[test]
    fn tftp_receive_reports_write_errors_instead_of_hanging() {
        struct Full;
        impl Write for Full {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("disco lleno"))
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let flag = AtomicBool::new(true);
        let pair = || {
            let server = UdpSocket::bind("127.0.0.1:0").unwrap();
            server.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
            let client = UdpSocket::bind("127.0.0.1:0").unwrap();
            let peer = client.local_addr().unwrap();
            (server, client, peer)
        };
        // Escritura que falla: se avisa al equipo (ERROR 3) y vuelve con el motivo para la interfaz.
        let (sock, client, peer) = pair();
        let addr = sock.local_addr().unwrap();
        let t = std::thread::spawn(move || tftp_put_blocks(client, addr, &[7u8; 700]));
        let r = tftp_receive(&sock, peer, &mut Full, 512, Duration::from_secs(5), &flag, |_| {});
        assert_eq!(r, Err((0, "Disco lleno o error de escritura en este PC")));
        let last = t.join().unwrap();
        assert_eq!((u16::from_be_bytes([last[0], last[1]]), last[3]), (OP_ERROR, 3), "el equipo recibe el error");
        // Escritura correcta: devuelve los bytes y el contenido completo.
        let (sock, client, peer) = pair();
        let addr = sock.local_addr().unwrap();
        let data: Vec<u8> = (0..1300u32).map(|i| (i % 251) as u8).collect();
        let sent = data.clone();
        let t = std::thread::spawn(move || tftp_put_blocks(client, addr, &sent));
        let mut out = Vec::new();
        assert_eq!(tftp_receive(&sock, peer, &mut out, 512, Duration::from_secs(5), &flag, |_| {}), Ok(1300));
        assert_eq!(out, data);
        let last = t.join().unwrap();
        assert_eq!((u16::from_be_bytes([last[0], last[1]]), last[3]), (OP_ACK, 3), "ACK del último bloque");
    }

    /// Subida TFTP con el búfer de `tftp_session`: el archivo queda idéntico y completo en disco antes
    /// de volver (antes del rename), y un error de disco que aparece al vaciar el búfer llega al equipo
    /// como ERROR 3 en vez del ACK final.
    #[test]
    fn tftp_receive_with_buffer_writes_the_same_file_and_reports_flush_errors() {
        struct FailsOnFlush;
        impl Write for FailsOnFlush {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("disco lleno"))
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Err(std::io::Error::other("disco lleno"))
            }
        }
        let flag = AtomicBool::new(true);
        let pair = || {
            let server = UdpSocket::bind("127.0.0.1:0").unwrap();
            server.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
            let client = UdpSocket::bind("127.0.0.1:0").unwrap();
            let peer = client.local_addr().unwrap();
            (server, client, peer)
        };
        let dir = std::env::temp_dir().join(format!("nt-tftp-buf-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        // Tamaños: menor que un bloque, múltiplo exacto de 512 (bloque final vacío) y mayor que el búfer.
        for len in [100usize, 512 * 4, TFTP_WRITE_BUF + 1000] {
            let (sock, client, peer) = pair();
            let addr = sock.local_addr().unwrap();
            let data: Vec<u8> = (0..len as u32).map(|i| (i.wrapping_mul(31) % 251) as u8).collect();
            let sent = data.clone();
            let t = std::thread::spawn(move || tftp_put_blocks(client, addr, &sent));
            let path = dir.join(format!("subida-{len}.bin"));
            let mut out = BufWriter::with_capacity(TFTP_WRITE_BUF, File::create(&path).unwrap());
            assert_eq!(tftp_receive(&sock, peer, &mut out, 512, Duration::from_secs(5), &flag, |_| {}), Ok(len as u64));
            // Antes de soltar el BufWriter (como antes del rename): todo ya está en disco.
            assert_eq!(fs::read(&path).unwrap(), data, "{len} bytes");
            drop(out);
            let last = t.join().unwrap();
            assert_eq!(u16::from_be_bytes([last[0], last[1]]), OP_ACK, "ACK final ({len} bytes)");
        }
        // El disco falla al vaciar el búfer en el último bloque: ERROR al equipo, sin ACK final.
        let (sock, client, peer) = pair();
        let addr = sock.local_addr().unwrap();
        let t = std::thread::spawn(move || tftp_put_blocks(client, addr, &[7u8; 700]));
        let mut out = BufWriter::with_capacity(TFTP_WRITE_BUF, FailsOnFlush);
        let r = tftp_receive(&sock, peer, &mut out, 512, Duration::from_secs(5), &flag, |_| {});
        assert_eq!(r, Err((700, "Disco lleno o error de escritura en este PC")));
        let last = t.join().unwrap();
        assert_eq!((u16::from_be_bytes([last[0], last[1]]), last[3]), (OP_ERROR, 3), "el equipo recibe el error");
        drop(out); // su Drop reintenta vaciar el búfer e ignora el error, como en tftp_session
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn syslog_daily_file_stops_at_its_cap_and_warns_once() {
        let dir = std::env::temp_dir().join(format!("nt-syslog-cap-{}", uuid::Uuid::new_v4()));
        let mut log = DailyLog::new(dir.clone(), 100);
        let line = "x".repeat(39); // 40 bytes con el salto de línea
        assert_eq!(log.write("2026-11-21", &line), None);
        assert_eq!(log.write("2026-11-21", &line), None);
        let warn = log.write("2026-11-21", &line).expect("aviso al pasar el tope");
        assert!(warn.contains("syslog_2026-11-21.log") && warn.contains("tope"), "{warn}");
        assert_eq!(log.write("2026-11-21", &line), None, "se avisa una sola vez");
        assert_eq!(fs::metadata(dir.join("syslog_2026-11-21.log")).unwrap().len(), 80, "no se escribe más ese día");
        // Al día siguiente vuelve a guardar (con búfer: en disco tras el flush del lote).
        assert_eq!(log.write("2026-11-22", &line), None);
        log.flush();
        assert_eq!(fs::metadata(dir.join("syslog_2026-11-22.log")).unwrap().len(), 40);
        // El tope cuenta lo que el archivo ya tenía (servidor reiniciado el mismo día).
        let mut again = DailyLog::new(dir.clone(), 100);
        assert_eq!(again.write("2026-11-22", &line), None);
        assert!(again.write("2026-11-22", &line).is_some());
        assert_eq!(fs::metadata(dir.join("syslog_2026-11-22.log")).unwrap().len(), 80);
        let _ = fs::remove_dir_all(dir);
    }

    /// Con búfer el archivo queda idéntico al de antes (una línea por mensaje, sin pérdidas): se vacía
    /// con cada lote mientras el servidor sigue en marcha y al detenerse.
    #[test]
    fn syslog_file_is_flushed_per_batch_and_on_exit() {
        // DailyLog: mismo contenido que escribir línea por línea sin búfer.
        let dir = std::env::temp_dir().join(format!("nt-syslog-buf-{}", uuid::Uuid::new_v4()));
        let lines: Vec<String> = (0..3000).map(|i| format!("12:00:{:02} 10.0.0.{} <1.6> mensaje número {i} ñ", i % 60, i % 250)).collect();
        let mut log = DailyLog::new(dir.clone(), SYSLOG_FILE_MAX);
        for l in &lines {
            assert_eq!(log.write("2026-11-21", l), None);
        }
        log.flush();
        let expected: String = lines.iter().map(|l| format!("{l}\n")).collect();
        assert_eq!(fs::read_to_string(dir.join("syslog_2026-11-21.log")).unwrap(), expected);
        drop(log);
        let _ = fs::remove_dir_all(&dir);

        // syslog_loop: cada lote enviado a la vista ya está en disco; lo último, al salir.
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = sock.local_addr().unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        let guard = loop_guard(&["127.0.0.0/8"], None);
        let flag = Arc::new(AtomicBool::new(true));
        let got: Arc<Mutex<Vec<SyslogMsg>>> = Arc::default();
        let (g, f, sink, d) = (guard.clone(), flag.clone(), got.clone(), dir.clone());
        let t = std::thread::spawn(move || syslog_loop(sock, f, g, Some(d), move |b| sink.lock().unwrap().extend(b)));
        let client = UdpSocket::bind("127.0.0.1:0").unwrap();
        let day_file = || {
            let day = jiff::ZonedDateTime::now().strftime("%Y-%m-%d").to_string();
            fs::read_to_string(dir.join(format!("syslog_{day}.log"))).unwrap_or_default()
        };
        for i in 0..5 {
            client.send_to(format!("<14>primero {i}").as_bytes(), addr).unwrap();
        }
        let start = Instant::now();
        while got.lock().unwrap().len() < 5 && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(got.lock().unwrap().len(), 5, "lote entregado");
        assert_eq!(day_file().lines().count(), 5, "el lote ya está en disco con el servidor en marcha");
        for i in 0..3 {
            client.send_to(format!("<14>último {i}").as_bytes(), addr).unwrap();
        }
        std::thread::sleep(Duration::from_millis(100));
        flag.store(false, Ordering::SeqCst);
        t.join().unwrap();
        let text = day_file();
        assert_eq!(text.lines().count(), 8, "{text}");
        assert!(text.lines().last().unwrap().ends_with("último 2"), "{text}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn syslog_accepts_allowed_sources_and_stops_when_idle() {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = sock.local_addr().unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        let guard = loop_guard(&["127.0.0.0/8"], Some(400));
        let flag = Arc::new(AtomicBool::new(true));
        let got: Arc<Mutex<Vec<SyslogMsg>>> = Arc::default();
        let (g, f, sink) = (guard.clone(), flag.clone(), got.clone());
        let t = std::thread::spawn(move || syslog_loop(sock, f, g, None, move |b| sink.lock().unwrap().extend(b)));
        UdpSocket::bind("127.0.0.1:0").unwrap().send_to(b"<187>hola", addr).unwrap();
        // Se detiene sola tras el plazo y entrega lo pendiente antes de salir.
        t.join().unwrap();
        assert!(!flag.load(Ordering::SeqCst));
        let msgs = got.lock().unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!((msgs[0].src.as_str(), msgs[0].severity, msgs[0].msg.as_str()), ("127.0.0.1", 3, "hola"));
        assert_eq!(guard.stats().rejected, 0);
    }

    fn run_tftp_loop(allow: &[&str]) -> (SocketAddr, Arc<AtomicBool>, Arc<Guard>, Arc<AtomicUsize>, std::thread::JoinHandle<()>) {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = sock.local_addr().unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        let guard = loop_guard(allow, None);
        let flag = Arc::new(AtomicBool::new(true));
        let seen = Arc::new(AtomicUsize::new(0));
        let (g, f, n) = (guard.clone(), flag.clone(), seen.clone());
        let t = std::thread::spawn(move || {
            tftp_loop(sock, f, g, move |_, _| {
                n.fetch_add(1, Ordering::SeqCst);
            })
        });
        (addr, flag, guard, seen, t)
    }

    #[test]
    fn tftp_loop_filters_sources_and_serves_allowed_ones() {
        let rrq = b"\0\x01fw.bin\0octet\0";
        let client = UdpSocket::bind("127.0.0.1:0").unwrap();

        let (addr, flag, guard, seen, t) = run_tftp_loop(&["10.9.8.0/24"]);
        client.send_to(rrq, addr).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!((seen.load(Ordering::SeqCst), guard.stats().rejected), (0, 1));
        flag.store(false, Ordering::SeqCst);
        t.join().unwrap();

        // Con el origen en la lista, el pedido llega a la sesión.
        let (addr, flag, guard, seen, t) = run_tftp_loop(&["127.0.0.1"]);
        client.send_to(rrq, addr).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!((seen.load(Ordering::SeqCst), guard.stats().rejected), (1, 0));
        flag.store(false, Ordering::SeqCst);
        t.join().unwrap();
    }

    #[test]
    fn tftp_loop_stops_when_idle() {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        let flag = Arc::new(AtomicBool::new(true));
        let (g, f) = (loop_guard(&[], Some(200)), flag.clone());
        std::thread::spawn(move || tftp_loop(sock, f, g, |_, _| {})).join().unwrap();
        assert!(!flag.load(Ordering::SeqCst));
    }

    fn http_get(addr: SocketAddr) -> String {
        use std::io::BufRead;
        let mut c = std::net::TcpStream::connect(addr).unwrap();
        c.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        c.write_all(b"GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(c).read_line(&mut line).unwrap();
        line
    }

    #[test]
    fn http_loop_answers_403_to_disallowed_clients() {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let addr = server.server_addr().to_ip().unwrap();
        let flag = Arc::new(AtomicBool::new(true));
        let guard = loop_guard(&["10.9.8.0/24"], None);
        let (f, g) = (flag.clone(), guard.clone());
        let t = std::thread::spawn(move || {
            http_loop(server, f, g, |req| {
                let _ = req.respond(tiny_http::Response::from_string("ok"));
            })
        });
        assert!(http_get(addr).contains("403"));
        assert_eq!(guard.stats().rejected, 1);
        flag.store(false, Ordering::SeqCst);
        t.join().unwrap();
    }

    #[test]
    fn http_loop_serves_allowed_clients_then_stops_when_idle() {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let addr = server.server_addr().to_ip().unwrap();
        let flag = Arc::new(AtomicBool::new(true));
        let (f, g) = (flag.clone(), loop_guard(&["127.0.0.1"], Some(1500)));
        let t = std::thread::spawn(move || {
            http_loop(server, f, g, |req| {
                let _ = req.respond(tiny_http::Response::from_string("ok"));
            })
        });
        assert!(http_get(addr).contains("200"));
        t.join().unwrap();
        assert!(!flag.load(Ordering::SeqCst));
    }

    /// Servidor HTTP de prueba con la misma política de actividad que `http_serve`: solo el
    /// índice y los archivos (2xx) llaman a `guard.busy()`.
    fn run_http_policy(root: PathBuf, idle_ms: u64) -> (SocketAddr, Arc<AtomicBool>, std::thread::JoinHandle<()>) {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let addr = server.server_addr().to_ip().unwrap();
        let flag = Arc::new(AtomicBool::new(true));
        let guard = loop_guard(&["127.0.0.1"], Some(idle_ms));
        let (f, g) = (flag.clone(), guard.clone());
        let t = std::thread::spawn(move || {
            http_loop(server, f, guard, move |req| match http_route(&root, req.method(), req.url()) {
                (Route::Status(code), _) => {
                    let _ = req.respond(tiny_http::Response::empty(code));
                }
                _ => {
                    let _act = g.busy();
                    let _ = req.respond(tiny_http::Response::from_string("ok"));
                }
            })
        });
        (addr, flag, t)
    }

    /// Primera línea de la respuesta; vacía si el servidor ya no atiende.
    fn http_status(addr: SocketAddr, path: &str) -> String {
        use std::io::BufRead;
        let Ok(mut c) = std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else { return String::new() };
        let _ = c.set_read_timeout(Some(Duration::from_secs(3)));
        let _ = c.write_all(format!("GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").as_bytes());
        let mut line = String::new();
        let _ = std::io::BufReader::new(c).read_line(&mut line);
        line
    }

    #[test]
    fn http_404_scanner_does_not_keep_the_server_alive_but_a_served_file_does() {
        let root = std::env::temp_dir().join(format!("nt-http-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("fw.bin"), b"x").unwrap();
        // Escáner: pide rutas inexistentes cada 150 ms; el plazo de 700 ms vence igual.
        let (addr, flag, t) = run_http_policy(root.clone(), 700);
        let t0 = Instant::now();
        while flag.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_secs(4) {
            let st = http_status(addr, "/no-existe.bin");
            assert!(st.is_empty() || st.contains("404"), "{st}");
            std::thread::sleep(Duration::from_millis(150));
        }
        t.join().unwrap();
        assert!(!flag.load(Ordering::SeqCst), "las peticiones 404 no mantienen vivo el servidor");
        assert!(t0.elapsed() < Duration::from_secs(3), "se detuvo en {:?}", t0.elapsed());

        // Cliente legítimo: pide el archivo (200) cada 200 ms durante 2,5 s: sigue activo pasado el plazo.
        // El plazo (1,5 s) deja más de un segundo de holgura entre peticiones para máquinas lentas.
        let (addr, flag, t) = run_http_policy(root.clone(), 1500);
        let t0 = Instant::now();
        while t0.elapsed() < Duration::from_millis(2500) {
            assert!(http_status(addr, "/fw.bin").contains("200"), "servido");
            std::thread::sleep(Duration::from_millis(200));
        }
        assert!(flag.load(Ordering::SeqCst), "peticiones servidas mantienen el servidor");
        t.join().unwrap();
        assert!(!flag.load(Ordering::SeqCst), "sin más peticiones se detiene");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn http_route_decisions() {
        let root = std::env::temp_dir().join(format!("nt-route-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("fw.bin"), b"x").unwrap();
        let get = tiny_http::Method::Get;
        assert_eq!(http_route(&root, &get, "/").0, Route::Index);
        assert_eq!(http_route(&root, &get, "/fw.bin?x=1").0, Route::File(root.join("fw.bin")));
        assert_eq!(http_route(&root, &get, "/no.bin").0, Route::Status(404));
        assert_eq!(http_route(&root, &get, "/%2e%2e/etc/passwd").0, Route::Status(404));
        assert_eq!(http_route(&root, &tiny_http::Method::Post, "/fw.bin").0, Route::Status(405));
        // Nombres de dispositivo de Windows: se rechazan aunque existan (404).
        assert_eq!(http_route(&root, &get, "/NUL").0, Route::Status(404));
        assert_eq!(http_route(&root, &get, "/com1.txt").0, Route::Status(404));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn reserved_device_names_are_rejected_everywhere() {
        for n in [
            "CON", "con", "PRN", "Aux", "NUL", "nul.txt", "COM1", "com9.bin", "LPT1", "lpt9.cfg", "COM0", "LPT0", "CONIN$", "conout$", "CON.tar.gz", "nul .txt", "x.", "x ", "a.b.", "...", "ios.bin ",
        ] {
            assert!(reserved_device_name(n), "{n:?} debía rechazarse");
        }
        for n in ["console", "COM10", "COMx", "LPT", "ios.bin", "nul-1.txt", "xcon", "a.con", ".hidden", "icom1", "co", "config.txt", "COM1x"] {
            assert!(!reserved_device_name(n), "{n:?} no debía rechazarse");
        }
        let root = Path::new("/srv/tftp");
        // En lectura y escritura (TFTP y HTTP usan safe_path), en cualquier nivel de la ruta.
        for p in ["NUL", "nul.txt", "flash/COM1", "con/x.bin", "a/lpt3.log", "ios.bin.", "ios.bin ", "dir/aux", "\\prn"] {
            assert_eq!(safe_path(root, p), None, "{p:?}");
        }
        assert_eq!(safe_path(root, "flash/ios.bin"), Some(root.join("flash/ios.bin")));
        assert_eq!(safe_path(root, "console.log"), Some(root.join("console.log")));
    }

    #[test]
    fn syslog_blank_datagrams_do_not_keep_the_server_alive() {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = sock.local_addr().unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
        let guard = loop_guard(&["127.0.0.0/8"], Some(500));
        let flag = Arc::new(AtomicBool::new(true));
        let got: Arc<Mutex<Vec<SyslogMsg>>> = Arc::default();
        let (g, f, sink) = (guard.clone(), flag.clone(), got.clone());
        let t = std::thread::spawn(move || syslog_loop(sock, f, g, None, move |b| sink.lock().unwrap().extend(b)));
        let client = UdpSocket::bind("127.0.0.1:0").unwrap();
        let t0 = Instant::now();
        while flag.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_secs(4) {
            let _ = client.send_to(b" \r\n\0", addr);
            std::thread::sleep(Duration::from_millis(100));
        }
        t.join().unwrap();
        assert!(!flag.load(Ordering::SeqCst), "datagramas vacíos no mantienen vivo el servidor");
        assert!(got.lock().unwrap().is_empty());
        assert!(t0.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn tftp_datagrams_alone_do_not_keep_the_server_alive() {
        // Un escáner permitido que manda pedidos que la sesión descarta (sin transferencia válida).
        let (addr, flag, _guard, seen, t) = {
            let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
            let addr = sock.local_addr().unwrap();
            sock.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
            let guard = loop_guard(&["127.0.0.1"], Some(500));
            let flag = Arc::new(AtomicBool::new(true));
            let seen = Arc::new(AtomicUsize::new(0));
            let (g, f, n) = (guard.clone(), flag.clone(), seen.clone());
            let t = std::thread::spawn(move || {
                tftp_loop(sock, f, g, move |_, _| {
                    n.fetch_add(1, Ordering::SeqCst);
                })
            });
            (addr, flag, guard, seen, t)
        };
        let t0 = Instant::now();
        let mut n = 0u16;
        while flag.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_secs(4) {
            // Origen distinto en cada pedido (puerto efímero nuevo).
            let c = UdpSocket::bind("127.0.0.1:0").unwrap();
            let _ = c.send_to(b"\0\x01basura\0octet\0", addr);
            n += 1;
            std::thread::sleep(Duration::from_millis(100));
        }
        t.join().unwrap();
        assert!(n > 0 && seen.load(Ordering::SeqCst) > 0, "los pedidos sí llegaron a la sesión");
        assert!(!flag.load(Ordering::SeqCst));
        assert!(t0.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn binds_only_to_the_chosen_ip() {
        let s = bind_udp(IpAddr::from([127, 0, 0, 1]), 0).unwrap();
        assert_eq!(s.local_addr().unwrap().ip(), IpAddr::from([127, 0, 0, 1]));
        let all = bind_udp(IpAddr::from([0, 0, 0, 0]), 0).unwrap();
        assert!(all.local_addr().unwrap().ip().is_unspecified());
        assert_eq!(listen_label(IpAddr::from([0, 0, 0, 0]), 69), "69 (todas las interfaces)");
        assert_eq!(listen_label(IpAddr::from([127, 0, 0, 1]), 69), "127.0.0.1:69");
    }

    #[test]
    fn release_only_stops_the_registered_server() {
        let s = Servers::default();
        let old = s.flag("tftp");
        let new = s.flag("tftp"); // reinicio: el anterior queda apagado
        s.write_flag("tftp", true);
        s.release("tftp", &old);
        assert_eq!(s.running(), vec!["tftp".to_string()], "una liberación tardía no toca el servidor nuevo");
        s.release("tftp", &new);
        assert!(s.running().is_empty());
        assert_eq!(s.write_allowed("tftp"), None);
    }
}
