//! Respaldos de configuración en `<datos>/backups/<equipo>/<AAAA-MM-DD_HHMMSS>.txt`.
//! Nombres saneados (nunca salen de la carpeta), carpetas 700 y archivos 600.

use crate::datacrypt as dfs;
use regex::Regex;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Tope por respaldo: una configuración real rara vez supera unos pocos MB.
const MAX_BYTES: usize = 20 * 1024 * 1024;

#[derive(Serialize)]
pub struct BackupFile {
    pub name: String,
    pub size: u64,
    pub modified: u64,
}

#[derive(Serialize)]
pub struct DeviceBackups {
    pub device: String,
    pub files: Vec<BackupFile>,
}

pub fn root(data_dir: &Path) -> PathBuf {
    data_dir.join("backups")
}

/// Nombre de carpeta seguro para el equipo: letras, números, `-`, `_` y `.`; el resto se
/// reemplaza por `_`. Sin rutas, sin `..` y con largo acotado.
pub fn sanitize_device(name: &str) -> Result<String, String> {
    let mapped: String = name
        .trim()
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .take(64)
        .collect();
    let clean = mapped.trim_matches(|c| c == '.' || c == '_').to_string();
    if clean.is_empty() {
        return Err("Nombre de equipo inválido".into());
    }
    // La carpeta de datos es portable: CON, NUL, COM1... no se pueden crear en Windows.
    if crate::servers::reserved_device_name(&clean) {
        return Ok(format!("_{clean}"));
    }
    Ok(clean)
}

pub(crate) fn file_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\d{4}-\d{2}-\d{2}_\d{6}(-\d{1,3})?\.txt$").unwrap())
}

/// Ruta de un respaldo existente; solo acepta nombres con el formato de la app.
fn file_path(data_dir: &Path, device: &str, file: &str) -> Result<PathBuf, String> {
    let dev = sanitize_device(device)?;
    if dev != device || !file_re().is_match(file) {
        return Err("Respaldo inválido".into());
    }
    Ok(root(data_dir).join(dev).join(file))
}

/// Palabras tras las que viene un secreto (contraseñas, llaves, comunidades SNMP).
const SECRET_WORDS: &[&str] = &[
    "password",
    "passwd",
    "secret",
    "community",
    "key-string",
    "psksecret",
    "pre-shared-key",
    "authentication-key",
    "message-digest-key",
    "encrypted-password",
    "auth-password",
    "priv-password",
    "passphrase",
    "shared-secret",
    "ascii-text",
    "hexadecimal",
    "cipher",
    "irreversible-cipher",
    // Check Point Gaia: "set user admin password-hash $6$…" y "set expert-password-hash $1$…".
    "password-hash",
    "expert-password-hash",
];

/// Indicadores de tipo/cifrado entre la palabra clave y el valor.
fn is_type_token(tok: &str) -> bool {
    let t = tok.to_ascii_lowercase();
    (t.len() <= 3 && t.chars().all(|c| c.is_ascii_digit()))
        || is_sha(&t)
        || matches!(
            t.as_str(),
            "enc" | "cipher" | "irreversible-cipher" | "simple" | "plain" | "encrypted" | "ascii-text" | "hexadecimal" | "md5" | "scrypt" | "hidden"
        )
}

/// "sha", "sha1", "sha256", "sha512"… (Arista: "secret sha512 $6$…").
fn is_sha(t: &str) -> bool {
    t.strip_prefix("sha").is_some_and(|n| n.chars().all(|c| c.is_ascii_digit()))
}

/// Algoritmos de SNMPv3 entre "auth"/"priv" y la clave.
fn is_snmp_alg(tok: &str) -> bool {
    let t = tok.to_ascii_lowercase();
    is_type_token(&t)
        || matches!(t.as_str(), "des" | "3des" | "des56" | "aes" | "aes128" | "aes192" | "aes256" | "aes-128" | "aes-192" | "aes-256" | "aes-cfb-128")
}

/// Posiciones (en `words`) de secretos SNMP que no siguen a una palabra clave: la comunidad de
/// "snmp-server host <ip> [informs|traps] [vrf X] [version 1|2c] <comunidad> …" y las claves de
/// "snmp-server user … auth <alg> <clave> priv <alg> <clave>". Con "version 3" el token es el
/// usuario, no un secreto.
fn snmp_secret_words(toks: &[String]) -> Vec<usize> {
    let lower: Vec<String> = toks.iter().map(|t| t.to_ascii_lowercase()).collect();
    if lower.len() < 3 || lower[0] != "snmp-server" {
        return Vec::new();
    }
    match lower[1].as_str() {
        "host" => {
            let mut j = 3;
            while j < lower.len() {
                match lower[j].as_str() {
                    "informs" | "traps" => j += 1,
                    "vrf" | "use-vrf" | "filter-vrf" | "source-interface" | "udp-port" => j += 2,
                    "version" => {
                        if lower.get(j + 1).map(String::as_str) == Some("3") {
                            return Vec::new();
                        }
                        j += 2;
                    }
                    _ => return vec![j],
                }
            }
            Vec::new()
        }
        "user" => {
            let mut out = Vec::new();
            let mut j = 2;
            while j < lower.len() {
                if lower[j] == "auth" || lower[j] == "priv" {
                    let mut v = j + 1;
                    while v < lower.len() && is_snmp_alg(&lower[v]) {
                        v += 1;
                    }
                    if v < lower.len() && lower[v] != "priv" && lower[v] != "localizedkey" {
                        out.push(v);
                    }
                    j = v;
                }
                j += 1;
            }
            out
        }
        _ => Vec::new(),
    }
}

/// Valor de " key <valor>" en una línea de dos palabras: descarta números (" key 1" de key chain) y
/// palabras de comandos que no llevan secreto.
fn is_bare_key_value(tok: &str) -> bool {
    let t = tok.to_ascii_lowercase();
    !t.chars().all(|c| c.is_ascii_digit()) && !matches!(t.as_str(), "chain" | "config-key" | "generate" | "zeroize" | "import" | "export" | "pubkey-chain")
}

fn forti_set_secret(tok: &str) -> bool {
    let t = tok.to_ascii_lowercase();
    ["password", "passwd", "pwd", "secret", "key", "passphrase"].iter().any(|s| t.ends_with(s))
}

/// Reemplaza por `****` los valores secretos de una línea, conservando la estructura
/// (palabra clave, tipo y lo que sigue al valor) para que las comparaciones sigan sirviendo.
pub fn mask_line(line: &str) -> String {
    mask_line_secrets(line, &mut Vec::new())
}

/// Como `mask_line`, y deja en `found` los valores que reemplazó (para su huella, nunca para guardarlos).
pub fn mask_line_secrets(line: &str, found: &mut Vec<String>) -> String {
    // Fragmentos alternados de espacio y texto, para reconstruir la línea tal cual.
    let mut parts: Vec<(bool, String)> = Vec::new();
    for c in line.chars() {
        let ws = c.is_whitespace();
        match parts.last_mut() {
            Some((w, s)) if *w == ws => s.push(c),
            _ => parts.push((ws, c.to_string())),
        }
    }
    // Credenciales dentro de una URL (ftp://usuario:clave@host/…): se enmascara la clave.
    let url_re = crate::logfile::url_cred_regex();
    for (ws, s) in parts.iter_mut() {
        if *ws || !s.contains("://") {
            continue;
        }
        for c in url_re.captures_iter(s.as_bytes()) {
            if let Some(pass) = c.get(3) {
                found.push(String::from_utf8_lossy(pass.as_bytes()).into_owned());
            }
        }
        let masked = url_re.replace_all(s.as_bytes(), &b"${1}${2}:****@"[..]);
        if let std::borrow::Cow::Owned(v) = masked {
            *s = String::from_utf8_lossy(&v).into_owned();
        }
    }
    let words: Vec<usize> = parts.iter().enumerate().filter(|(_, (w, _))| !w).map(|(i, _)| i).collect();
    if words.is_empty() {
        return line.to_string();
    }
    let toks: Vec<String> = words.iter().map(|&i| parts[i].1.clone()).collect();
    for j in snmp_secret_words(&toks) {
        found.push(std::mem::replace(&mut parts[words[j]].1, "****".to_string()));
    }
    let first = parts[words[0]].1.to_ascii_lowercase();
    let mut k = 0;
    while k < words.len() {
        let tok = parts[words[k]].1.to_ascii_lowercase();
        let tok = tok.trim_end_matches(';');
        let prev = if k > 0 { parts[words[k - 1]].1.to_ascii_lowercase() } else { String::new() };
        let trigger = SECRET_WORDS.contains(&tok)
            || tok == "wpa-psk"
            || (tok == "key"
                && (prev == "isakmp"
                    || first == "pre-shared-key"
                    || first.starts_with("tacacs")
                    || first.starts_with("radius")
                    || first.starts_with("aaa-server")
                    || first == "server"
                    // " key 7 <valor>" dentro de un bloque tacacs/radius; " key 1" (key chain) no.
                    || (k == 0
                        && words.len() >= 3
                        && parts[words[1]].1.chars().all(|c| c.is_ascii_digit()))
                    // " key <valor>" (bloque tacacs/radius server o aaa-server de ASA, sin tipo).
                    || (k == 0 && words.len() == 2 && is_bare_key_value(&parts[words[1]].1))));
        let trigger = trigger || (k == 1 && first == "set" && forti_set_secret(tok));
        if !trigger {
            k += 1;
            continue;
        }
        // Salta los indicadores de tipo; si no queda valor, el último "tipo" era el secreto.
        let mut j = k + 1;
        if tok == "pre-shared-key" {
            // IOS: "pre-shared-key local|remote [0|6] <valor>"; keyring: "pre-shared-key address <ip> key <valor>".
            let w = |i: usize| parts[words[i]].1.to_ascii_lowercase();
            if j < words.len() && matches!(w(j).as_str(), "address" | "hostname") {
                k = j;
                continue;
            }
            while j < words.len() && matches!(w(j).as_str(), "local" | "remote") {
                j += 1;
            }
        } else if tok == "wpa-psk" {
            while j < words.len() && matches!(parts[words[j]].1.to_ascii_lowercase().as_str(), "ascii" | "hex") {
                j += 1;
            }
        }
        if tok == "community" {
            // Huawei: "community read cipher <valor>"; el valor Cisco va enseguida.
            while j < words.len()
                && matches!(parts[words[j]].1.to_ascii_lowercase().as_str(), "read" | "write" | "cipher" | "simple")
            {
                j += 1;
            }
        } else {
            while j < words.len() && is_type_token(&parts[words[j]].1) {
                j += 1;
            }
            if j == words.len() && j > k + 1 {
                j -= 1;
            }
        }
        if j >= words.len() {
            break;
        }
        // Un valor entre comillas puede tener espacios: se enmascara hasta la comilla final.
        let start = words[j];
        let mut end = start;
        let first_val = &parts[start].1;
        if first_val.starts_with('"') && !(first_val.len() > 1 && first_val.trim_end_matches(';').ends_with('"')) {
            let mut m = j + 1;
            while m < words.len() {
                end = words[m];
                if parts[words[m]].1.trim_end_matches(';').ends_with('"') {
                    break;
                }
                m += 1;
            }
            j = m;
        }
        let tail = if parts[end].1.ends_with(';') { ";" } else { "" };
        let value: String = parts[start..=end].iter().map(|p| p.1.as_str()).collect();
        found.push(value.strip_suffix(tail).unwrap_or(&value).to_string());
        parts[start].1 = format!("****{tail}");
        for p in parts.iter_mut().take(end + 1).skip(start + 1) {
            p.1.clear();
        }
        k = j + 1;
    }
    parts.into_iter().map(|(_, s)| s).collect()
}

pub fn mask(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    for (i, line) in content.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        out.push_str(&mask_line(line));
    }
    out
}

/// Guarda un respaldo y devuelve el nombre del archivo creado.
pub fn save(data_dir: &Path, device: &str, content: &str, masked: bool) -> Result<String, String> {
    if content.len() > MAX_BYTES {
        return Err("El respaldo supera 20 MB".into());
    }
    let dev = sanitize_device(device)?;
    let base = root(data_dir);
    let dir = base.join(&dev);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    crate::session_store::restrict(&base);
    crate::session_store::restrict(&dir);
    let stamp = jiff::ZonedDateTime::now().strftime("%Y-%m-%d_%H%M%S").to_string();
    let mut name = format!("{stamp}.txt");
    let mut n = 2;
    while dfs::exists(&dir.join(&name)) {
        if n > 999 {
            return Err("Demasiados respaldos en el mismo segundo".into());
        }
        name = format!("{stamp}-{n}.txt");
        n += 1;
    }
    let body = if masked { mask(content) } else { content.to_string() };
    let path = dir.join(&name);
    // Atómico, con permisos 600 desde la creación (cifrado en una carpeta cifrada).
    dfs::write_atomic(&path, body.as_bytes())?;
    // Huellas de los secretos enmascarados: la comparación avisa "secreto cambiado" sin
    // guardar ni mostrar el secreto. Si falla, el respaldo igual queda guardado.
    if masked {
        if let Ok(key) = device_key(&dir) {
            let marks = secret_marks(&key, content);
            if !marks.is_empty() {
                let sidecar = dir.join(secrets_name(&name));
                let _ = dfs::write_atomic(&sidecar, &serde_json::to_vec(&marks).unwrap_or_default());
            }
        }
    }
    Ok(name)
}

/// Archivo oculto con las huellas de un respaldo (no aparece en el listado).
fn secrets_name(file: &str) -> String {
    format!(".{file}.secrets.json")
}

/// Llave aleatoria por equipo (32 bytes, archivo 600): las huellas de dos respaldos del mismo
/// equipo se pueden comparar, pero no sirven fuera de esta carpeta ni entre equipos.
fn device_key(dir: &Path) -> Result<Vec<u8>, String> {
    let path = dir.join(".secret-key");
    if let Ok(k) = dfs::read(&path) {
        if k.len() == 32 {
            return Ok(k);
        }
    }
    let mut k = vec![0u8; 32];
    crate::seal::fill_random(&mut k);
    dfs::write_atomic(&path, &k)?;
    Ok(k)
}

/// Huella de cada secreto por número de línea (base 0): HMAC-SHA256 con la llave del equipo
/// sobre la línea enmascarada y el valor, recortada a 64 bits. Incluir la línea evita que dos
/// líneas distintas con la misma contraseña muestren la misma huella.
pub fn secret_marks(key: &[u8], content: &str) -> std::collections::BTreeMap<usize, Vec<String>> {
    use hmac::{Hmac, KeyInit, Mac};
    let mut out = std::collections::BTreeMap::new();
    for (i, line) in content.split('\n').enumerate() {
        let mut found = Vec::new();
        let masked = mask_line_secrets(line, &mut found);
        if found.is_empty() {
            continue;
        }
        let marks = found
            .iter()
            .map(|v| {
                let mut m = <Hmac<sha2::Sha256> as KeyInit>::new_from_slice(key).expect("HMAC acepta cualquier largo");
                m.update(masked.as_bytes());
                m.update(b"\0");
                m.update(v.as_bytes());
                m.finalize().into_bytes()[..8].iter().map(|b| format!("{b:02x}")).collect::<String>()
            })
            .collect();
        out.insert(i, marks);
    }
    out
}

/// Huellas guardadas de un respaldo (vacío si no tiene secretos o es anterior a esta función).
pub fn read_secrets(data_dir: &Path, device: &str, file: &str) -> Result<std::collections::BTreeMap<usize, Vec<String>>, String> {
    let path = file_path(data_dir, device, file)?;
    let side = path.with_file_name(secrets_name(file));
    Ok(dfs::read(&side).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default())
}

pub fn list(data_dir: &Path) -> Vec<DeviceBackups> {
    let mut out: Vec<DeviceBackups> = dfs::read_dir(&root(data_dir))
        .into_iter()
        .flatten()
        .filter(|e| e.is_dir())
        .filter_map(|e| {
            let device = e.name.clone();
            if sanitize_device(&device).ok()? != device {
                return None;
            }
            let mut files: Vec<BackupFile> = dfs::read_dir(&e.path)
                .into_iter()
                .flatten()
                .filter_map(|f| {
                    let name = f.name.clone();
                    if !file_re().is_match(&name) {
                        return None;
                    }
                    let meta = f.metadata().ok()?;
                    let modified = meta
                        .modified()
                        .ok()
                        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    Some(BackupFile { name, size: meta.len(), modified })
                })
                .collect();
            // El nombre lleva la fecha: orden descendente = más reciente primero.
            files.sort_by(|a, b| b.name.cmp(&a.name));
            (!files.is_empty()).then_some(DeviceBackups { device, files })
        })
        .collect();
    out.sort_by_key(|a| a.device.to_lowercase());
    out
}

pub fn read(data_dir: &Path, device: &str, file: &str) -> Result<String, String> {
    let bytes = dfs::read(&file_path(data_dir, device, file)?).map_err(|e| e.to_string())?;
    Ok(String::from_utf8(bytes).unwrap_or_else(|e| e.into_bytes().iter().map(|&b| b as char).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_names_reserved_in_windows_get_a_prefix() {
        assert_eq!(sanitize_device("CON").unwrap(), "_CON");
        assert_eq!(sanitize_device("nul.lab").unwrap(), "_nul.lab");
        assert_eq!(sanitize_device("core-sw01").unwrap(), "core-sw01");
    }

    #[test]
    fn secret_marks_detect_changes_without_storing_secrets() {
        let key = [7u8; 32];
        let a = "hostname sw1\nenable secret 5 $1$abc$xyz\nusername admin privilege 15 secret 9 $9$uno\nsnmp-server community publica RO";
        let b = "hostname sw1\nenable secret 5 $1$abc$xyz\nusername admin privilege 15 secret 9 $9$dos\nsnmp-server community publica RO";
        let (ma, mb) = (secret_marks(&key, a), secret_marks(&key, b));
        assert_eq!(ma.keys().copied().collect::<Vec<_>>(), [1, 2, 3]);
        assert_eq!(ma[&1], mb[&1], "mismo secreto, misma huella");
        assert_ne!(ma[&2], mb[&2], "contraseña cambiada");
        assert_eq!(ma[&3], mb[&3]);
        // Formato guardado: HMAC-SHA256(llave, línea enmascarada || 0 || valor), 64 bits en hex.
        // Valor fijo contrastado con hashlib: cambiar la primitiva no puede mover las huellas guardadas.
        assert_eq!(ma[&2], ["827f8d67ab5fa547"]);
        // La huella no contiene el secreto y depende de la llave del equipo.
        let json = serde_json::to_string(&ma).unwrap();
        assert!(!json.contains("abc") && !json.contains("uno") && !json.contains("publica"));
        assert_ne!(secret_marks(&[8u8; 32], a)[&1], ma[&1]);
        // Mismo valor en dos líneas distintas: huellas distintas.
        let same = secret_marks(&key, "username a secret 0 igual\nusername b secret 0 igual");
        assert_ne!(same[&0], same[&1]);
    }

    #[test]
    fn saves_secret_marks_next_to_masked_backups_only() {
        let d = std::env::temp_dir().join(format!("nt-bk-{}", uuid::Uuid::new_v4()));
        let n1 = save(&d, "core", "enable secret 0 uno\n", true).unwrap();
        let n2 = save(&d, "core", "enable secret 0 dos\n", true).unwrap();
        let n3 = save(&d, "core", "enable secret 0 dos\n", false).unwrap();
        let (s1, s2) = (read_secrets(&d, "core", &n1).unwrap(), read_secrets(&d, "core", &n2).unwrap());
        assert_ne!(s1[&0], s2[&0]);
        assert!(read_secrets(&d, "core", &n3).unwrap().is_empty(), "sin enmascarar no hay huellas");
        assert_eq!(read(&d, "core", &n1).unwrap(), "enable secret 0 ****\n");
        assert_eq!(list(&d)[0].files.len(), 3, "las huellas y la llave no aparecen como respaldos");
        assert!(read_secrets(&d, "core", "../x").is_err());
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn sanitizes_device_names() {
        assert_eq!(sanitize_device("core-sw01").unwrap(), "core-sw01");
        assert_eq!(sanitize_device("../../etc/passwd").unwrap(), "etc_passwd");
        assert_eq!(sanitize_device("..").ok(), None);
        assert_eq!(sanitize_device("  / ").ok(), None);
        assert_eq!(sanitize_device("sw acceso:norte").unwrap(), "sw_acceso_norte");
        assert_eq!(sanitize_device(r"C:\Windows").unwrap(), "C__Windows");
        assert_eq!(sanitize_device(&"x".repeat(200)).unwrap().len(), 64);
    }

    #[test]
    fn rejects_paths_outside_backups() {
        let d = Path::new("/tmp/nt");
        assert!(file_path(d, "core", "2026-01-02_030405.txt").is_ok());
        assert!(file_path(d, "core", "2026-01-02_030405-2.txt").is_ok());
        assert!(file_path(d, "core", "../sessions.json").is_err());
        assert!(file_path(d, "core", "2026-01-02_030405.txt/../../x").is_err());
        assert!(file_path(d, "../core", "2026-01-02_030405.txt").is_err());
        assert!(file_path(d, "core/..", "2026-01-02_030405.txt").is_err());
    }

    #[test]
    fn masks_secrets_by_vendor() {
        let cases = [
            ("enable secret 9 $9$abc$def", "enable secret 9 ****"),
            ("username admin privilege 15 secret 5 $1$xyz", "username admin privilege 15 secret 5 ****"),
            ("username ops password 0 Cl4ve", "username ops password 0 ****"),
            ("enable password 12345", "enable password ****"),
            ("snmp-server community PUBLICO RO 10", "snmp-server community **** RO 10"),
            ("snmp-server community 123 RW", "snmp-server community **** RW"),
            (" key 7 0822455D0A16", " key 7 ****"),
            ("tacacs-server host 192.0.2.5 key 7 ABCD", "tacacs-server host 192.0.2.5 key 7 ****"),
            ("crypto isakmp key S3creto address 192.0.2.9", "crypto isakmp key **** address 192.0.2.9"),
            (" ip ospf message-digest-key 12 md5 7 XYZ", " ip ospf message-digest-key 12 md5 7 ****"),
            (" key-string 7 1234ABCD", " key-string 7 ****"),
            (" local-user admin password irreversible-cipher $1a$xx$", " local-user admin password irreversible-cipher ****"),
            ("snmp-agent community read cipher %^%#abc%^%# acl 2000", "snmp-agent community read cipher **** acl 2000"),
            (
                "set system root-authentication encrypted-password \"$6$abc\"",
                "set system root-authentication encrypted-password ****",
            ),
            (
                "set security ike policy P1 pre-shared-key ascii-text \"$9$a b\"",
                "set security ike policy P1 pre-shared-key ascii-text ****",
            ),
            ("        set password ENC SH2abc==", "        set password ENC ****"),
            ("        set psksecret ENC xyz", "        set psksecret ENC ****"),
            ("    encrypted-password \"$6$x\"; ## SECRET-DATA", "    encrypted-password ****; ## SECRET-DATA"),
            // Arista: el algoritmo va entre la palabra clave y el hash.
            ("username admin role network-admin secret sha512 $6$abc$def", "username admin role network-admin secret sha512 ****"),
            ("enable password sha512 $6$abc", "enable password sha512 ****"),
            ("aaa root secret sha512 $6$abc", "aaa root secret sha512 ****"),
            ("username u secret scrypt $abc", "username u secret scrypt ****"),
            // Check Point Gaia.
            ("set user admin password-hash $6$abc$def", "set user admin password-hash ****"),
            ("set expert-password-hash $1$abc", "set expert-password-hash ****"),
            // Comunidad SNMP en snmp-server host (IOS, NX-OS, Arista).
            ("snmp-server host 192.0.2.1 version 2c COMUNIDAD", "snmp-server host 192.0.2.1 version 2c ****"),
            ("snmp-server host 192.0.2.1 COMUNIDAD", "snmp-server host 192.0.2.1 ****"),
            ("snmp-server host 192.0.2.1 traps version 2c COMUNIDAD udp-port 162", "snmp-server host 192.0.2.1 traps version 2c **** udp-port 162"),
            ("snmp-server host 192.0.2.1 vrf MGMT version 2c COMUNIDAD", "snmp-server host 192.0.2.1 vrf MGMT version 2c ****"),
            ("snmp-server host 192.0.2.1 informs version 1 COMUNIDAD bgp", "snmp-server host 192.0.2.1 informs version 1 **** bgp"),
            // Claves de usuarios SNMPv3 (NX-OS, Arista).
            (
                "snmp-server user admin network-admin auth md5 0xAB12 priv 0xCD34 localizedkey",
                "snmp-server user admin network-admin auth md5 **** priv **** localizedkey",
            ),
            ("snmp-server user u g v3 localized 8000 auth sha 1A2B priv aes 128 3C4D", "snmp-server user u g v3 localized 8000 auth sha **** priv aes 128 ****"),
        ];
        for (input, want) in cases {
            assert_eq!(mask_line(input), want, "entrada: {input}");
        }
        // Credenciales dentro de una URL (copy ftp:// con la clave efímera del FTP integrado).
        for (input, want) in [
            ("copy running-config ftp://nt:k7h3m9x2qa@192.0.2.10/core.cfg", "copy running-config ftp://nt:****@192.0.2.10/core.cfg"),
            ("archive path scp://ops:Cl4ve@[2001:db8::1]:22/bk", "archive path scp://ops:****@[2001:db8::1]:22/bk"),
            ("kron policy-list x url \"https://u:p@h/x\";", "kron policy-list x url \"https://u:****@h/x\";"),
        ] {
            assert_eq!(mask_line(input), want, "entrada: {input}");
        }
        let mut found = Vec::new();
        mask_line_secrets("boot ftp://nt:k7h3m9x2qa@192.0.2.10/fw.bin", &mut found);
        assert_eq!(found, vec!["k7h3m9x2qa".to_string()], "la huella se calcula sobre la clave, no se guarda");
        // Sin credenciales o con puerto/IPv6: sin cambios.
        for keep in ["copy tftp://192.0.2.10/fw.bin flash:", "url http://host:8080/ruta@x", "url ftp://[2001:db8::1]:21/x", "url ftp://nt@192.0.2.10/fw.bin"] {
            assert_eq!(mask_line(keep), keep);
        }
        // Líneas sin secretos quedan intactas.
        for keep in [
            "interface GigabitEthernet1/0/1",
            "service password-encryption",
            "key chain OSPF",
            " key 1",
            "crypto key generate rsa modulus 2048",
            "        set keepalive 10",
            // SNMPv3: después de "version 3" va el usuario, no un secreto; sin comunidad, nada que enmascarar.
            "snmp-server host 192.0.2.1 version 3 priv usuario",
            "snmp-server host 192.0.2.1 use-vrf management",
            "",
        ] {
            assert_eq!(mask_line(keep), keep);
        }
    }

    /// Mismos casos que scripts/tests/maskParity.test.mjs (maskLine de auditParse.ts): ambos lados
    /// enmascaran igual.
    #[test]
    fn mask_fixture_parity() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../../scripts/tests/fixtures/mask-cases.json")).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        assert!(cases.len() > 40);
        for c in cases {
            let (input, want) = (c[0].as_str().unwrap(), c[1].as_str().unwrap());
            assert_eq!(mask_line(input), want, "entrada: {input}");
        }
        for keep in fixture["keep"].as_array().unwrap() {
            let keep = keep.as_str().unwrap();
            assert_eq!(mask_line(keep), keep, "debe quedar intacta: {keep}");
        }
    }

    #[test]
    fn saves_lists_and_reads() {
        let dir = std::env::temp_dir().join(format!("nt-backups-{}", std::process::id()));
        let a = save(&dir, "../core sw", "hostname core\nenable secret 5 abc\n", true).unwrap();
        let b = save(&dir, "../core sw", "hostname core\n", false).unwrap();
        assert_ne!(a, b);
        let l = list(&dir);
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].device, "core_sw");
        assert_eq!(l[0].files.len(), 2);
        assert_eq!(read(&dir, "core_sw", &a).unwrap(), "hostname core\nenable secret 5 ****\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(root(&dir).join("core_sw").join(&a)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(read(&dir, "core_sw", "../../x.txt").is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
