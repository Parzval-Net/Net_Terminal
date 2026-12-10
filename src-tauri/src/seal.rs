//! Piezas criptográficas compartidas por la bóveda de credenciales y las notas protegidas:
//! derivación Argon2id, cifrado XChaCha20-Poly1305 con la cabecera como AAD, escritura
//! atómica con permisos 600 y espera exponencial tras contraseñas incorrectas.

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use std::path::Path;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

/// Parámetros de Argon2id (memoria en KiB).
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Kdf {
    pub m: u32,
    pub t: u32,
    pub p: u32,
}

/// Recomendación OWASP para Argon2id con 64 MiB (m=64 MiB, t=3, p=1).
pub const KDF_DEFAULT: Kdf = Kdf { m: 64 * 1024, t: 3, p: 1 };

impl Kdf {
    /// Límites al leer un archivo: uno manipulado no debe pedir gigas de memoria.
    pub fn sane(&self) -> bool {
        (8..=1024 * 1024).contains(&self.m) && (1..=10).contains(&self.t) && (1..=8).contains(&self.p)
    }

    pub fn encode(&self, out: &mut [u8]) {
        out[..4].copy_from_slice(&self.m.to_le_bytes());
        out[4..8].copy_from_slice(&self.t.to_le_bytes());
        out[8..12].copy_from_slice(&self.p.to_le_bytes());
    }

    pub fn decode(b: &[u8]) -> Kdf {
        let u = |i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        Kdf { m: u(0), t: u(4), p: u(8) }
    }
}

/// Llena `buf` con bytes del RNG del sistema (getrandom). Igual que el `OsRng` anterior, una
/// falla del RNG del sistema detiene la app: no se cifra ni se crea una llave con datos predecibles.
pub fn fill_random(buf: &mut [u8]) {
    getrandom::fill(buf).expect("RNG del sistema no disponible");
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    fill_random(&mut b);
    b
}

pub fn derive(password: &str, salt: &[u8], kdf: Kdf) -> Result<Zeroizing<[u8; 32]>, String> {
    let params = Params::new(kdf.m, kdf.t, kdf.p, Some(32)).map_err(|e| e.to_string())?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, key.as_mut())
        .map_err(|e| e.to_string())?;
    Ok(key)
}

/// Cifra `plain` autenticando también `aad` (la cabecera, que incluye el nonce).
pub fn encrypt(key: &[u8; 32], nonce: &[u8; 24], plain: &[u8], aad: &[u8]) -> Result<Vec<u8>, String> {
    XChaCha20Poly1305::new(Key::cast_from_core(key))
        .encrypt(XNonce::cast_from_core(nonce), Payload { msg: plain, aad })
        .map_err(|_| "No se pudo cifrar".to_string())
}

/// Descifra; Err(()) si la llave es incorrecta o el archivo fue alterado (no se distinguen).
pub fn decrypt(key: &[u8; 32], nonce: &[u8; 24], ct: &[u8], aad: &[u8]) -> Result<Zeroizing<Vec<u8>>, ()> {
    XChaCha20Poly1305::new(Key::cast_from_core(key))
        .decrypt(XNonce::cast_from_core(nonce), Payload { msg: ct, aad })
        .map(Zeroizing::new)
        .map_err(|_| ())
}

/// Escritura atómica con permisos 600 desde la creación (Unix). El temporal es único por
/// escritura (`<archivo>.<aleatorio>.tmp`, en la misma carpeta para que el rename sea atómico):
/// dos guardados simultáneos no se pisan, y un corte de energía deja el archivo anterior intacto
/// (se sincroniza el archivo antes del rename y la carpeta después).
pub fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let tmp = path.with_file_name(temp_name(path.file_name().unwrap_or_default()));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let result = (|| {
        let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(data).and_then(|_| f.sync_all()).map_err(|e| e.to_string())?;
        drop(f);
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())?;
        // El rename queda en disco solo cuando se sincroniza la carpeta (ext4/APFS ante un corte).
        #[cfg(unix)]
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            let _ = std::fs::File::open(dir).and_then(|d| d.sync_all());
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Error de `write_new` cuando el destino ya existe (también si el sistema de archivos lo considera el
/// mismo nombre: mayúsculas o normalización Unicode en APFS y NTFS).
pub const ALREADY_EXISTS: &str = "Ya existe un archivo con ese nombre";

/// Crea un archivo nuevo sin reemplazar nunca uno existente, con permisos 600. Escribe y sincroniza un
/// temporal único y lo enlaza con `hard_link`, que falla si el destino existe (así ni una carrera ni el
/// plegado de nombres del sistema de archivos sobrescriben). Donde no hay enlaces duros (FAT/exFAT del
/// modo portable) se crea el destino con `create_new` y se escribe ahí: tampoco reemplaza, pero un
/// corte a mitad de escritura puede dejar el archivo nuevo incompleto. Nunca hace `rename` sobre el destino.
pub fn write_new(path: &Path, data: &[u8]) -> Result<(), String> {
    use std::io::{ErrorKind, Write};
    let open_new = |p: &Path| {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        opts.open(p)
    };
    let sync_dir = || {
        #[cfg(unix)]
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            let _ = std::fs::File::open(dir).and_then(|d| d.sync_all());
        }
    };
    let tmp = path.with_file_name(temp_name(path.file_name().unwrap_or_default()));
    let written = open_new(&tmp).and_then(|mut f| f.write_all(data).and_then(|_| f.sync_all()));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    let linked = std::fs::hard_link(&tmp, path);
    let _ = std::fs::remove_file(&tmp);
    match linked {
        Ok(()) => {
            sync_dir();
            Ok(())
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Err(ALREADY_EXISTS.into()),
        Err(_) => {
            // Sin enlaces duros: se crea el destino en exclusiva.
            let mut f = open_new(path).map_err(|e| if e.kind() == ErrorKind::AlreadyExists { ALREADY_EXISTS.to_string() } else { e.to_string() })?;
            let r = f.write_all(data).and_then(|_| f.sync_all());
            drop(f);
            if let Err(e) = r {
                let _ = std::fs::remove_file(path);
                return Err(e.to_string());
            }
            sync_dir();
            Ok(())
        }
    }
}

/// Nombre del temporal de una escritura: `<archivo>.<16 hex en minúsculas>.tmp`.
fn temp_name(base: &std::ffi::OsStr) -> std::ffi::OsString {
    let mut name = base.to_os_string();
    let unique: [u8; 8] = random();
    name.push(format!(".{}.tmp", unique.iter().map(|b| format!("{b:02x}")).collect::<String>()));
    name
}

/// Un nombre es un temporal de `write_atomic`: `<archivo>.<16 hex en minúsculas>.tmp` con `<archivo>`
/// no vacío. Cualquier otro patrón (un `.tmp` del usuario) no calza.
fn is_atomic_temp(name: &str) -> bool {
    let Some(rest) = name.strip_suffix(".tmp") else { return false };
    let Some((base, hex)) = rest.rsplit_once('.') else { return false };
    !base.is_empty() && hex.len() == 16 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Borra los temporales huérfanos de `write_atomic` (un corte entre crear y renombrar) con más de
/// `min_age` de antigüedad, solo en las carpetas dadas y sin recorrer subcarpetas. Nunca toca un
/// archivo que no calce exactamente con el patrón ni un enlace simbólico. Devuelve cuántos borró.
pub fn cleanup_orphan_temps(dirs: &[&Path], min_age: Duration) -> usize {
    let mut removed = 0;
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else { continue };
        for e in entries.flatten() {
            let name = e.file_name();
            if !name.to_str().is_some_and(is_atomic_temp) {
                continue;
            }
            let Ok(meta) = std::fs::symlink_metadata(e.path()) else { continue };
            let old = meta.modified().ok().and_then(|m| m.elapsed().ok()).is_some_and(|age| age >= min_age);
            if meta.is_file() && old && std::fs::remove_file(e.path()).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

/// Espera exponencial tras intentos fallidos de contraseña (1, 2, 4… hasta 60 s).
#[derive(Default)]
pub struct Throttle {
    failures: u32,
    pub(crate) retry_at: Option<Instant>,
}

impl Throttle {
    pub fn check(&self) -> Result<(), String> {
        if let Some(at) = self.retry_at {
            let now = Instant::now();
            if now < at {
                return Err(format!("Demasiados intentos. Espera {} s", (at - now).as_secs() + 1));
            }
        }
        Ok(())
    }

    pub fn fail(&mut self) {
        self.failures = self.failures.saturating_add(1);
        let secs = 1u64 << (self.failures - 1).min(6);
        self.retry_at = Some(Instant::now() + Duration::from_secs(secs.min(60)));
    }

    pub fn reset(&mut self) {
        self.failures = 0;
        self.retry_at = None;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn unhex(s: &str) -> Vec<u8> {
        let s: String = s.split_whitespace().collect();
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    // Vectores fijos para detectar cualquier cambio de salida al actualizar argon2 o
    // chacha20poly1305. Los valores esperados se verificaron con una implementación
    // independiente (OpenSSL vía `crypto.argon2Sync` y `chacha20-poly1305` de Node 24).
    const PW: &str = "correct horse battery staple";
    const SALT: [u8; 16] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

    #[test]
    fn argon2id_output_is_pinned() {
        let k = derive(PW, &SALT, KDF_DEFAULT).unwrap();
        assert_eq!(k.as_ref(), unhex("0d1a3c6523c8f06e4e0af9c515aa5b5448cfebd6838f2d52c3d8b6ef8ddc3c2e").as_slice());
        let k = derive(PW, &SALT, Kdf { m: 64, t: 1, p: 1 }).unwrap();
        assert_eq!(k.as_ref(), unhex("92dc5d67019623868bde079275e522f4b7e8213d3414ed85cbc2ac8a41117288").as_slice());
        assert_eq!(KDF_DEFAULT, Kdf { m: 65536, t: 3, p: 1 }, "parámetros por defecto: m=64 MiB, t=3, p=1");
        // Parámetros inválidos: error, sin pánico.
        assert!(derive(PW, &SALT, Kdf { m: 0, t: 0, p: 0 }).is_err());
        assert!(derive(PW, &[0u8; 4], Kdf { m: 64, t: 1, p: 1 }).is_err(), "sal demasiado corta");
    }

    /// Vector A.3.1 de draft-irtf-cfrg-xchacha (XChaCha20-Poly1305 con AAD).
    #[test]
    fn xchacha20poly1305_output_is_pinned() {
        let key: [u8; 32] = std::array::from_fn(|i| 0x80 + i as u8);
        let nonce: [u8; 24] = std::array::from_fn(|i| 0x40 + i as u8);
        let aad = unhex("50515253c0c1c2c3c4c5c6c7");
        let plain = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
        let expected = unhex(
            "bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b4522f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff921f9664c97637da9768812f615c68b13b52e
             c0875924c1c7987947deafd8780acf49",
        );
        let ct = encrypt(&key, &nonce, plain, &aad).unwrap();
        assert_eq!(ct, expected);
        assert_eq!(decrypt(&key, &nonce, &ct, &aad).unwrap().as_slice(), plain);
        // AAD, nonce, llave o texto cifrado alterados: Err, sin pánico.
        assert!(decrypt(&key, &nonce, &ct, b"otra").is_err());
        let mut n2 = nonce;
        n2[23] ^= 1;
        assert!(decrypt(&key, &n2, &ct, &aad).is_err());
        let mut k2 = key;
        k2[0] ^= 1;
        assert!(decrypt(&k2, &nonce, &ct, &aad).is_err());
        let mut c2 = ct.clone();
        c2[0] ^= 1;
        assert!(decrypt(&key, &nonce, &c2, &aad).is_err());
        // Texto cifrado más corto que la etiqueta o vacío.
        assert!(decrypt(&key, &nonce, &ct[..5], &aad).is_err());
        assert!(decrypt(&key, &nonce, &[], &aad).is_err());
    }

    #[test]
    fn write_atomic_concurrent_writes_stay_intact() {
        let dir = std::env::temp_dir().join(format!("nt-atomic-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("datos.json");
        // Cada hilo escribe muchas veces un contenido grande y distinguible.
        let handles: Vec<_> = (0..8u8)
            .map(|i| {
                let f = file.clone();
                std::thread::spawn(move || {
                    let body = vec![b'a' + i; 200_000];
                    for _ in 0..25 {
                        write_atomic(&f, &body).unwrap();
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        // El resultado es exactamente el contenido de UNA escritura (nunca mezcla ni parcial).
        let got = std::fs::read(&file).unwrap();
        assert_eq!(got.len(), 200_000);
        assert!(got.iter().all(|b| *b == got[0]));
        // Sin temporales huérfanos.
        let names: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["datos.json".to_string()], "{names:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn write_atomic_replaces_and_cleans_up_on_error() {
        let dir = std::env::temp_dir().join(format!("nt-atomic-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.json");
        write_atomic(&file, b"uno").unwrap();
        write_atomic(&file, b"dos").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"dos");
        // Destino que es una carpeta: el rename falla y el temporal se elimina.
        let as_dir = dir.join("carpeta");
        std::fs::create_dir_all(&as_dir).unwrap();
        assert!(write_atomic(&as_dir, b"x").is_err());
        let tmps = std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
        assert_eq!(tmps, 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn cleanup_removes_only_old_orphan_temps() {
        let dir = std::env::temp_dir().join(format!("nt-orphan-{}", uuid::Uuid::new_v4()));
        let sub = dir.join("notes");
        std::fs::create_dir_all(&sub).unwrap();
        let hex = "0123456789abcdef";
        let old = [dir.join(format!("settings.json.{hex}.tmp")), sub.join(format!("nota.txt.{hex}.tmp"))];
        let recent = dir.join(format!("sessions.json.{hex}.tmp"));
        let keep = [
            dir.join("usuario.tmp"),
            dir.join("backup.tmp"),
            dir.join(format!("x.{}.tmp", "0123456789abcde")),
            dir.join(format!("x.{}.tmp", "0123456789abcdef0")),
            dir.join(format!("x.{}.tmp", "0123456789ABCDEF")),
            dir.join(format!("x.{}.tmpx", hex)),
            dir.join(format!(".{hex}.tmp")),
            dir.join("datos.json"),
        ];
        let long_ago = std::time::SystemTime::now() - Duration::from_secs(3 * 3600);
        for f in old.iter().chain(keep.iter()) {
            std::fs::write(f, b"x").unwrap();
            std::fs::File::options().write(true).open(f).unwrap().set_modified(long_ago).unwrap();
        }
        std::fs::write(&recent, b"x").unwrap();
        // Una carpeta con nombre de temporal no se borra.
        let fake_dir = dir.join(format!("carpeta.{hex}.tmp"));
        std::fs::create_dir_all(&fake_dir).unwrap();
        std::fs::File::open(&fake_dir).unwrap().set_modified(long_ago).unwrap();

        let n = cleanup_orphan_temps(&[&dir, &sub, &dir.join("no-existe")], Duration::from_secs(3600));
        assert_eq!(n, 2);
        assert!(old.iter().all(|f| !f.exists()));
        assert!(recent.exists(), "reciente: puede ser una escritura en curso");
        assert!(keep.iter().all(|f| f.exists()));
        assert!(fake_dir.exists());
        // Sin recursión: un huérfano en una subcarpeta no listada se conserva.
        let deep = sub.join("deep");
        std::fs::create_dir_all(&deep).unwrap();
        let f = deep.join(format!("a.{hex}.tmp"));
        std::fs::write(&f, b"x").unwrap();
        std::fs::File::options().write(true).open(&f).unwrap().set_modified(long_ago).unwrap();
        assert_eq!(cleanup_orphan_temps(&[&dir, &sub], Duration::from_secs(3600)), 0);
        assert!(f.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn temp_pattern_matches_what_write_atomic_creates() {
        for _ in 0..50 {
            let n = temp_name(std::ffi::OsStr::new("a.json"));
            assert!(is_atomic_temp(n.to_str().unwrap()), "{n:?}");
        }
        assert!(!is_atomic_temp("a.json"));
    }

    #[test]
    fn random_is_not_constant() {
        let (a, b) = (random::<24>(), random::<24>());
        assert_ne!(a, b);
        assert_ne!(a, [0u8; 24]);
    }

    #[test]
    fn throttle_grows_exponentially() {
        let mut t = Throttle::default();
        let wait = |t: &Throttle| t.retry_at.unwrap().saturating_duration_since(Instant::now()).as_secs_f64();
        assert!(t.check().is_ok());
        t.fail();
        assert!(t.check().unwrap_err().contains("Espera"));
        assert!((0.5..=1.0).contains(&wait(&t)));
        t.fail();
        t.fail();
        assert!((3.5..=4.0).contains(&wait(&t)));
        for _ in 0..20 {
            t.fail();
        }
        assert!((59.5..=60.0).contains(&wait(&t)), "tope de 60 s");
        t.reset();
        assert!(t.check().is_ok());
    }
}
