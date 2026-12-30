//! Cambio de identifier: `cl.netterminal.app` → `cl.netterminal.desktop`.
//!
//! macOS trata como aplicación cualquier carpeta cuyo nombre termina en `.app`, así que las carpetas de
//! datos del identifier anterior aparecían como apps dañadas. El identifier también da nombre a las
//! carpetas de Windows y Linux, por lo que la copia corre en los tres sistemas.
//!
//! Se **copia** al primer arranque; la carpeta anterior nunca se modifica ni se borra. La copia se arma
//! en una carpeta temporal vecina y se renombra al final: la carpeta nueva existe completa o no existe.
//! Corre antes de crear la ventana, porque el webview abre su almacenamiento (localStorage) al crearse.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Identifier hasta la 0.9.30.
pub const OLD_IDENTIFIER: &str = "cl.netterminal.app";

/// Marca de las carpetas temporales de copia (`<carpeta nueva>.migrando-<uuid>`).
const STAGING: &str = ".migrando-";

/// Archivos del Finder: no son datos. `Icon\r` es el ícono propio de una carpeta.
const FINDER_FILES: [&str; 2] = ["Icon\r", ".DS_Store"];

/// Cachés y bloqueos del webview (WebView2 y WebKitGTK), que se regeneran solos. Solo se omiten en el
/// almacenamiento del webview, nunca en los datos del usuario.
const WEBVIEW_SKIP: [&str; 9] =
    ["Cache", "Code Cache", "GPUCache", "GrShaderCache", "ShaderCache", "DawnGraphiteCache", "DawnWebGPUCache", "WebKitCache", "lockfile"];

#[derive(Debug, PartialEq)]
enum CopyResult {
    /// No hay carpeta anterior con datos.
    NothingToCopy,
    /// La carpeta nueva ya tiene contenido: no se toca.
    AlreadyThere,
    Copied,
}

/// Carpetas anterior y nueva de los datos y del almacenamiento del webview.
struct Dirs {
    data: Option<(PathBuf, PathBuf)>,
    webview: Option<(PathBuf, PathBuf)>,
}

#[derive(Default)]
pub struct Outcome {
    /// Si los datos no se pudieron copiar, la carpeta anterior: se sigue usando en esta ejecución y se
    /// reintenta en el próximo arranque. Partir con la nueva vacía parecería una pérdida de datos.
    pub use_old: Option<PathBuf>,
    pub warning: Option<String>,
}

/// Copia los datos del identifier anterior si hace falta. En modo portable los datos viven junto a la
/// app: solo se copia el almacenamiento del webview.
pub fn run(identifier: &str, portable: bool) -> Outcome {
    let pair = |base: Option<PathBuf>| base.map(|b| (b.join(OLD_IDENTIFIER), b.join(identifier)));
    // Las mismas bases que usa Tauri (`app_config_dir` y `app_local_data_dir`). En macOS el webview
    // guarda en ~/Library/WebKit/<identifier>, fuera del control de Tauri.
    let webview = if cfg!(target_os = "macos") { dirs::home_dir().map(|h| h.join("Library/WebKit")) } else { dirs::data_local_dir() };
    migrate(&Dirs { data: if portable { None } else { pair(dirs::config_dir()) }, webview: pair(webview) })
}

fn migrate(dirs: &Dirs) -> Outcome {
    let mut out = Outcome::default();
    if let Some((old, new)) = &dirs.data {
        match copy_once(old, new, &[]) {
            Ok(CopyResult::Copied) => eprintln!("NetTerminal: datos copiados a {}; los originales siguen en {}", new.display(), old.display()),
            Ok(_) => {}
            Err(e) => {
                out.warning = Some(format!(
                    "No se pudieron copiar tus datos a la carpeta nueva ({e}). NetTerminal sigue usando la anterior, {}, y lo intentará otra vez al volver a abrir. No se perdió nada.",
                    old.display()
                ));
                out.use_old = Some(old.clone());
            }
        }
    }
    if let Some((old, new)) = &dirs.webview {
        // Al actualizar en Windows, los procesos de WebView2 pueden tardar en soltar sus archivos.
        let mut res = copy_once(old, new, &WEBVIEW_SKIP);
        for _ in 0..3 {
            if res.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(300));
            res = copy_once(old, new, &WEBVIEW_SKIP);
        }
        // Son preferencias de la ventana (anchos, paneles, historial de sugerencias): sin ellas la app
        // parte con los valores por defecto.
        if let Err(e) = res {
            eprintln!("NetTerminal: no se pudieron copiar las preferencias de la ventana desde {}: {e}", old.display());
        }
    }
    out
}

fn is_finder_file(name: &std::ffi::OsStr) -> bool {
    FINDER_FILES.iter().any(|f| name == *f)
}

/// true si la carpeta existe y tiene algo más que archivos del Finder.
fn has_content(dir: &Path) -> io::Result<bool> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    for e in entries {
        if !is_finder_file(&e?.file_name()) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn copy_once(old: &Path, new: &Path, skip: &[&str]) -> io::Result<CopyResult> {
    if has_content(new)? {
        return Ok(CopyResult::AlreadyThere);
    }
    if !has_content(old)? {
        return Ok(CopyResult::NothingToCopy);
    }
    clean_stale_staging(new, Duration::from_secs(3600));
    let mut name = new.as_os_str().to_owned();
    name.push(format!("{STAGING}{}", uuid::Uuid::new_v4().simple()));
    let staging = PathBuf::from(name);
    let res = copy_dir(old, &staging, skip).and_then(|()| {
        // La carpeta nueva puede existir vacía; en Windows no se puede renombrar sobre ella.
        if new.exists() {
            for f in FINDER_FILES {
                let _ = fs::remove_file(new.join(f));
            }
            let _ = fs::remove_dir(new);
        }
        fs::rename(&staging, new)
    });
    match res {
        Ok(()) => {
            #[cfg(unix)]
            if let Some(parent) = new.parent() {
                let _ = fs::File::open(parent).and_then(|d| d.sync_all());
            }
            Ok(CopyResult::Copied)
        }
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            // Otra instancia abierta a la vez terminó primero.
            if has_content(new).unwrap_or(false) {
                return Ok(CopyResult::AlreadyThere);
            }
            Err(e)
        }
    }
}

/// Borra copias a medias de un arranque interrumpido. Solo carpetas reales con la marca propia y sin
/// cambios en `min_age` (una más reciente puede ser de otra instancia que está copiando).
fn clean_stale_staging(new: &Path, min_age: Duration) {
    let (Some(parent), Some(name)) = (new.parent(), new.file_name().and_then(|n| n.to_str())) else { return };
    let prefix = format!("{name}{STAGING}");
    let Ok(entries) = fs::read_dir(parent) else { return };
    for e in entries.flatten() {
        if !e.file_name().to_str().is_some_and(|n| n.starts_with(&prefix)) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(e.path()) else { continue };
        let old = meta.modified().ok().and_then(|m| m.elapsed().ok()).is_some_and(|age| age >= min_age);
        if meta.is_dir() && old {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// Copia recursiva con permisos y fechas de archivo. Los enlaces simbólicos se recrean sin seguirlos y
/// lo que no es archivo, carpeta ni enlace (sockets, tuberías) se omite.
fn copy_dir(from: &Path, to: &Path, skip: &[&str]) -> io::Result<()> {
    fs::create_dir(to)?;
    // Privada mientras se copia; al final toma los permisos de la original.
    crate::session_store::restrict(to);
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if is_finder_file(&name) || skip.iter().any(|s| name == *s) {
            continue;
        }
        let (src, dst) = (entry.path(), to.join(&name));
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            copy_link(&src, &dst)?;
        } else if kind.is_dir() {
            copy_dir(&src, &dst, skip)?;
        } else if kind.is_file() {
            copy_file(&src, &dst)?;
        }
    }
    fs::set_permissions(to, fs::metadata(from)?.permissions())
}

fn copy_file(src: &Path, dst: &Path) -> io::Result<()> {
    let modified: Option<SystemTime> = fs::metadata(src)?.modified().ok();
    fs::copy(src, dst)?;
    // La fecha decide la rotación de respaldos; el fsync evita archivos vacíos tras un corte de energía.
    // Un archivo de solo lectura no se puede abrir para escribir: conserva la fecha de la copia.
    if let Ok(f) = fs::OpenOptions::new().write(true).open(dst) {
        if let Some(m) = modified {
            let _ = f.set_modified(m);
        }
        f.sync_all()?;
    }
    Ok(())
}

#[cfg(unix)]
fn copy_link(src: &Path, dst: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(fs::read_link(src)?, dst)
}

#[cfg(windows)]
fn copy_link(src: &Path, dst: &Path) -> io::Result<()> {
    let target = fs::read_link(src)?;
    if fs::metadata(src).is_ok_and(|m| m.is_dir()) {
        std::os::windows::fs::symlink_dir(target, dst)
    } else {
        std::os::windows::fs::symlink_file(target, dst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    const NEW: &str = "cl.netterminal.desktop";

    struct Tmp(PathBuf);
    impl Tmp {
        fn new() -> Self {
            let d = std::env::temp_dir().join(format!("nt-idmig-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&d).unwrap();
            Tmp(d)
        }
        fn dirs(&self) -> Dirs {
            let pair = |b: &str| Some((self.0.join(b).join(OLD_IDENTIFIER), self.0.join(b).join(NEW)));
            Dirs { data: pair("config"), webview: pair("webview") }
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn put(dir: &Path, rel: &str, body: &[u8]) {
        let p = dir.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    /// Ruta relativa → (contenido, fecha): para comprobar que los originales no cambian.
    fn snapshot(dir: &Path) -> BTreeMap<PathBuf, (Vec<u8>, SystemTime)> {
        fn walk(base: &Path, d: &Path, out: &mut BTreeMap<PathBuf, (Vec<u8>, SystemTime)>) {
            for e in fs::read_dir(d).unwrap().flatten() {
                let (p, m) = (e.path(), fs::symlink_metadata(e.path()).unwrap());
                let body = if m.is_file() { fs::read(&p).unwrap() } else { Vec::new() };
                out.insert(p.strip_prefix(base).unwrap().into(), (body, m.modified().unwrap()));
                if m.is_dir() {
                    walk(base, &p, out);
                }
            }
        }
        let mut out = BTreeMap::new();
        walk(dir, dir, &mut out);
        out
    }

    fn sample(d: &Dirs) {
        let (data, web) = (&d.data.as_ref().unwrap().0, &d.webview.as_ref().unwrap().0);
        put(data, "sessions.json", b"[]");
        put(data, "settings.json", b"{\"schemaVersion\":1}");
        put(data, "credentials.vault", &[0, 1, 2, 255]);
        put(data, "notes/ficticia.txt", "ñandú".as_bytes());
        put(data, "Cache/del-usuario.txt", b"x");
        put(web, "WebsiteData/Default/localstorage.sqlite3", b"ficticio");
        put(web, "EBWebView/Default/Cache/f_000001", b"cache");
        for dir in [data, web] {
            put(dir, "Icon\r", b"");
            put(dir, ".DS_Store", b"x");
        }
        fs::create_dir_all(data.join("command-packs")).unwrap();
        let old = SystemTime::now() - Duration::from_secs(90_000);
        fs::File::options().write(true).open(data.join("sessions.json")).unwrap().set_modified(old).unwrap();
    }

    #[test]
    fn configured_identifier_is_not_an_app_bundle_name() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let id = v["identifier"].as_str().unwrap();
        assert_eq!(id, NEW);
        assert!(!id.ends_with(".app"));
        // El instalador de Windows toma el fabricante del segundo segmento: si cambia, no reconoce la
        // instalación anterior.
        assert_eq!(id.split('.').nth(1), OLD_IDENTIFIER.split('.').nth(1));
    }

    #[test]
    fn copies_everything_and_leaves_originals_intact() {
        let t = Tmp::new();
        let d = t.dirs();
        sample(&d);
        let ((data, new_data), (web, new_web)) = (d.data.clone().unwrap(), d.webview.clone().unwrap());
        let before = (snapshot(&data), snapshot(&web));
        let out = migrate(&d);
        assert!(out.use_old.is_none() && out.warning.is_none());
        assert_eq!((snapshot(&data), snapshot(&web)), before);

        let (copied, copied_web) = (snapshot(&new_data), snapshot(&new_web));
        for (p, (body, date)) in &before.0 {
            if p.file_name().is_some_and(is_finder_file) {
                assert!(!copied.contains_key(p), "{p:?}");
                continue;
            }
            assert_eq!(&copied[p].0, body, "{p:?}");
            if new_data.join(p).is_file() {
                assert_eq!(&copied[p].1, date, "{p:?}");
            }
        }
        assert!(copied_web.contains_key(Path::new("WebsiteData/Default/localstorage.sqlite3")));
        assert!(copied_web.contains_key(Path::new("EBWebView/Default")));
        assert!(!copied_web.contains_key(Path::new("EBWebView/Default/Cache")));
        // No quedan carpetas temporales.
        assert_eq!(fs::read_dir(t.0.join("config")).unwrap().count(), 2);
    }

    #[test]
    fn second_start_never_overwrites_newer_data() {
        let t = Tmp::new();
        let d = t.dirs();
        sample(&d);
        migrate(&d);
        let (old, new) = d.data.clone().unwrap();
        fs::write(new.join("sessions.json"), b"[1]").unwrap();
        fs::remove_file(new.join("settings.json")).unwrap();
        fs::write(old.join("sessions.json"), b"[2]").unwrap();
        migrate(&d);
        assert_eq!(fs::read(new.join("sessions.json")).unwrap(), b"[1]");
        assert!(!new.join("settings.json").exists());
        assert_eq!(copy_once(&old, &new, &[]).unwrap(), CopyResult::AlreadyThere);
    }

    #[test]
    fn nothing_to_copy_creates_nothing() {
        let t = Tmp::new();
        let d = t.dirs();
        let out = migrate(&d);
        assert!(out.use_old.is_none() && out.warning.is_none());
        assert_eq!(fs::read_dir(&t.0).unwrap().count(), 0);
        // Solo el ícono del Finder: tampoco es una carpeta con datos.
        let (old, new) = d.data.clone().unwrap();
        put(&old, "Icon\r", b"");
        assert_eq!(copy_once(&old, &new, &[]).unwrap(), CopyResult::NothingToCopy);
        assert!(!new.exists());
    }

    #[test]
    fn empty_new_folder_is_filled() {
        let t = Tmp::new();
        let d = t.dirs();
        sample(&d);
        let (old, new) = d.data.clone().unwrap();
        put(&new, ".DS_Store", b"x");
        assert_eq!(copy_once(&old, &new, &[]).unwrap(), CopyResult::Copied);
        assert!(new.join("notes/ficticia.txt").is_file());
    }

    #[test]
    fn only_stale_staging_folders_are_removed() {
        let t = Tmp::new();
        let d = t.dirs();
        sample(&d);
        let new = d.data.clone().unwrap().1;
        let base = new.parent().unwrap();
        let (mine, other) = (base.join(format!("{NEW}{STAGING}abc")), base.join("otra-app"));
        fs::create_dir_all(&mine).unwrap();
        fs::create_dir_all(&other).unwrap();
        clean_stale_staging(&new, Duration::from_secs(3600));
        assert!(mine.exists());
        clean_stale_staging(&new, Duration::ZERO);
        assert!(!mine.exists() && other.exists() && d.data.unwrap().0.exists());
    }

    #[cfg(unix)]
    #[test]
    fn keeps_permissions_and_links() {
        use std::os::unix::fs::PermissionsExt;
        let t = Tmp::new();
        let d = t.dirs();
        sample(&d);
        let (old, new) = d.data.clone().unwrap();
        fs::set_permissions(old.join("credentials.vault"), fs::Permissions::from_mode(0o600)).unwrap();
        fs::set_permissions(&old, fs::Permissions::from_mode(0o700)).unwrap();
        std::os::unix::fs::symlink("no-existe", old.join("enlace")).unwrap();
        assert_eq!(copy_once(&old, &new, &[]).unwrap(), CopyResult::Copied);
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&new), mode(&new.join("credentials.vault"))), (0o700, 0o600));
        assert_eq!(fs::read_link(new.join("enlace")).unwrap(), PathBuf::from("no-existe"));
    }

    /// Una copia que falla a medias no deja carpeta nueva: la app sigue con la anterior y avisa.
    #[cfg(unix)]
    #[test]
    fn failed_copy_keeps_using_the_old_folder() {
        use std::os::unix::fs::PermissionsExt;
        let t = Tmp::new();
        let d = t.dirs();
        sample(&d);
        let (old, new) = d.data.clone().unwrap();
        let locked = old.join("notes/ficticia.txt");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&locked).is_ok() {
            return; // root ignora los permisos
        }
        let out = migrate(&d);
        assert_eq!(out.use_old.as_deref(), Some(old.as_path()));
        assert!(out.warning.unwrap().contains("No se perdió nada"));
        assert!(!new.exists());
        assert_eq!(fs::read_dir(old.parent().unwrap()).unwrap().count(), 1);
        // Corregido el problema, el siguiente arranque copia.
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(migrate(&d).use_old.is_none());
        assert!(new.join("notes/ficticia.txt").is_file());
    }
}
