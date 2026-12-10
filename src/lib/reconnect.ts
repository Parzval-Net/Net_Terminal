// Cuándo NO reconectar solo tras un cierre (reconexión automática de la pestaña). Reintentar tras
// un `exit` deliberado devolvía la sesión una y otra vez; con la llave del equipo cambiada, ssh
// rechaza igual en cada intento.

/** ssh: la llave guardada del equipo no coincide (known_hosts). */
export const HOSTKEY_CHANGED = /remote host identification has changed|host key verification failed|host key for \S+ has changed/i;

/**
 * Cierres normales que informa el backend (src-tauri/src/connection.rs): el proceso (ssh, shell)
 * terminó con código 0, o el equipo cerró la conexión Telnet/TCP de forma ordenada.
 */
const NORMAL_CLOSE = /^(?:Sesión finalizada|Conexión cerrada por el host remoto)$/;

/** Comandos de salida (y sus abreviaturas habituales en equipos de red). */
const EXIT_CMD = /^(?:exit|exi|logout|logou|logo|logoff|quit|bye)$/i;

/** Un comando de salida enviado hace más de esto ya no explica el cierre (p. ej. el `exit` de un salto anidado). */
export const EXIT_WINDOW_MS = 60_000;

/** Última línea enviada a cada conexión, armada con lo escrito (teclas, pegado, botones…). */
interface Tap {
  buf: string;
  last: string;
  at: number;
  /** Secuencia de escape en curso (flechas, teclas de función), que no es texto de la línea: 1 tras ESC, 2 dentro de CSI/SS3. */
  esc: 0 | 1 | 2;
}
const taps = new Map<string, Tap>();
const MAX_TAPS = 64;
const MAX_LINE = 200;

/** Registra lo escrito a la conexión `id` (lo llama la cola de escritura, src/lib/connWrite.ts). */
export function noteSent(id: string, data: string, now = Date.now()) {
  let t = taps.get(id);
  if (!t) {
    if (taps.size >= MAX_TAPS) taps.delete(taps.keys().next().value!);
    t = { buf: "", last: "", at: 0, esc: 0 };
    taps.set(id, t);
  }
  for (const ch of data) {
    if (t.esc === 1) {
      t.esc = ch === "[" || ch === "O" ? 2 : 0;
      continue;
    }
    if (t.esc === 2) {
      if (/[A-Za-z~]/.test(ch)) t.esc = 0;
      continue;
    }
    if (ch === "\x1b") t.esc = 1;
    else if (ch === "\r" || ch === "\n") {
      // Un Enter vacío (o el LF de un CR LF) no reemplaza la última línea.
      const line = t.buf.trim();
      t.buf = "";
      if (!line) continue;
      t.last = line;
      t.at = now;
    } else if (ch === "\x7f" || ch === "\b") t.buf = t.buf.slice(0, -1);
    else if (ch === "\x15" || ch === "\x03") t.buf = ""; // Ctrl+U, Ctrl+C
    else if (ch === "\x04" && t.buf === "") {
      // Ctrl+D en una línea vacía: fin de sesión en un shell.
      t.last = "exit";
      t.at = now;
    } else if (ch >= " " && t.buf.length < MAX_LINE) t.buf += ch;
  }
}

/** Última línea completa enviada a la conexión y cuándo. */
export function lastSent(id: string): { line: string; at: number } | null {
  const t = taps.get(id);
  return t && t.at ? { line: t.last, at: t.at } : null;
}

export type NoRetry = "hostkey" | "normal" | "exit" | null;

/**
 * Por qué no se reconecta solo tras el cierre `reason` (con `tail`, lo último que mostró el equipo),
 * o null si se puede reintentar.
 */
export function noRetryReason(reason: string, tail: string, sent: { line: string; at: number } | null, now = Date.now()): NoRetry {
  if (HOSTKEY_CHANGED.test(tail)) return "hostkey";
  if (NORMAL_CLOSE.test(reason.trim())) return "normal";
  if (sent && EXIT_CMD.test(sent.line) && now - sent.at <= EXIT_WINDOW_MS) return "exit";
  return null;
}

/** Aviso para la llave de equipo cambiada, con el remedio. */
export function hostKeyMessage(host: string, port?: number | null): string {
  const h = host.trim().replace(/^.*@/, "").replace(/^\[(.*)\]$/, "$1");
  const target = port && port !== 22 ? `[${h}]:${port}` : h;
  return (
    "La llave del equipo no coincide con la guardada (known_hosts): no se reconecta solo. " +
    `Si el cambio es esperado (equipo reemplazado o reinstalado), quita la llave antigua con «ssh-keygen -R ${target}» y presiona Enter para reconectar; ` +
    "si no lo es, puede ser un ataque de intermediario: confírmalo con el administrador antes de conectar"
  );
}
