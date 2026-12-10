// Cuándo NO reconectar solo tras un cierre (reconexión automática de la pestaña). Reintentar tras
// un `exit` deliberado devolvía la sesión una y otra vez; con la llave del equipo cambiada, ssh
// rechaza igual en cada intento.

/** ssh: la llave guardada del equipo no coincide (known_hosts). */
export const HOSTKEY_CHANGED = /remote host identification has changed|host key verification failed|host key for \S+ has changed/i;

/** El proceso (ssh, shell local) terminó con código 0: el backend lo informa así (src-tauri/src/connection.rs). */
const CLEAN_EXIT = /^Sesión finalizada$/;
/** Código de salida de un proceso que terminó con error. */
const EXIT_CODE = /^Proceso terminado \(código (-?\d+)\)$/;
/** El equipo cerró la conexión Telnet/TCP (FIN). También pasa con `reload`, `exec-timeout` o un servidor de consola que libera el puerto. */
const REMOTE_FIN = /^Conexión cerrada por el host remoto$/;

/** Comandos de salida (y sus abreviaturas habituales en equipos de red). */
const EXIT_WORDS = ["exit", "exi", "logout", "logou", "logo", "logoff", "quit", "bye"];
const EXIT_PREFIX_MAX = Math.max(...EXIT_WORDS.map((w) => w.length));

/**
 * Un comando de salida explica el cierre solo si se envió hace poco (desde el Enter): el `exit` de un
 * submodo de configuración o de un salto anidado hecho antes no justifica dejar de reconectar.
 */
export const EXIT_WINDOW_MS = 5_000;

/**
 * Estado por conexión, sin guardar lo tecleado (tras `enable` la línea suele ser una contraseña):
 * solo si la línea en curso todavía puede ser un comando de salida y cuándo se envió el último.
 */
interface Tap {
  /** Comienzo de un comando de salida con que empieza la línea en curso (a lo más 6 letras de esa lista, nunca otro texto). */
  cand: string;
  /** Caracteres escritos después que impiden que la línea sea un comando de salida (se descuentan con Retroceso). */
  extra: number;
  /** Espacios después de la candidata. */
  sp: number;
  /** Momento del Enter de un comando de salida enviado solo (0 si la última línea no lo fue). */
  exitAt: number;
  /** Secuencia de escape en curso (flechas, teclas de función), que no es texto de la línea: 1 tras ESC, 2 dentro de CSI/SS3. */
  esc: 0 | 1 | 2;
}
const taps = new Map<string, Tap>();
const MAX_TAPS = 64;

const isExitPrefix = (s: string) => EXIT_WORDS.some((w) => w.startsWith(s));
const resetLine = (t: Tap) => {
  t.cand = "";
  t.extra = 0;
  t.sp = 0;
};

/** Registra lo escrito a la conexión `id` (lo llama la cola de escritura, src/lib/connWrite.ts). */
export function noteSent(id: string, data: string, now = Date.now()) {
  let t = taps.get(id);
  if (!t) {
    if (taps.size >= MAX_TAPS) taps.delete(taps.keys().next().value!);
    t = { cand: "", extra: 0, sp: 0, exitAt: 0, esc: 0 };
    taps.set(id, t);
  }
  // Líneas no vacías completadas en esta escritura: un `exit` al final de un bloque pegado (p. ej. una
  // configuración que corta la gestión) no es una salida deliberada.
  let lines = 0;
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
      const empty = t.cand === "" && t.extra === 0;
      const exit = t.extra === 0 && EXIT_WORDS.includes(t.cand);
      resetLine(t);
      if (empty) continue;
      lines++;
      t.exitAt = exit && lines === 1 ? now : 0;
    } else if (ch === "\x7f" || ch === "\b") {
      if (t.extra > 0) t.extra--;
      else if (t.sp > 0) t.sp--;
      else t.cand = t.cand.slice(0, -1);
    } else if (ch === "\x15" || ch === "\x03") resetLine(t); // Ctrl+U, Ctrl+C
    else if (ch === "\x04" && t.cand === "" && t.extra === 0) {
      // Ctrl+D en una línea vacía: fin de sesión en un shell.
      t.exitAt = now;
    } else if (ch >= " ") {
      if (t.extra > 0) t.extra++;
      else if (ch === " ") {
        if (t.cand !== "") t.sp++; // los espacios iniciales no cuentan
      } else {
        const next = t.cand + ch.toLowerCase();
        if (t.sp === 0 && next.length <= EXIT_PREFIX_MAX && isExitPrefix(next)) t.cand = next;
        else t.extra = 1;
      }
    }
  }
}

/** Cuándo se envió un comando de salida como última línea de la conexión (null si la última no lo fue). */
export function lastExit(id: string): number | null {
  const t = taps.get(id);
  return t && t.exitAt ? t.exitAt : null;
}

export type NoRetry = "hostkey" | "normal" | "exit" | null;

/**
 * Por qué no se reconecta solo tras el cierre `reason` (con `tail`, lo último que mostró el equipo),
 * o null si se reintenta. Solo con evidencia de una salida deliberada: el proceso terminó con código 0,
 * o se envió `exit`/`logout`/`quit` hace pocos segundos y el cierre fue ordenado (un código de ssh que no
 * es 255, o el FIN del equipo en Telnet/TCP). Una caída, un `reload` o un `exec-timeout` se reintentan.
 */
export function noRetryReason(reason: string, tail: string, exitAt: number | null, now = Date.now()): NoRetry {
  if (HOSTKEY_CHANGED.test(tail)) return "hostkey";
  const r = reason.trim();
  if (CLEAN_EXIT.test(r)) return "normal";
  const recentExit = exitAt !== null && now >= exitAt && now - exitAt <= EXIT_WINDOW_MS;
  if (!recentExit) return null;
  const code = EXIT_CODE.exec(r);
  // 255: ssh no pudo seguir (conexión perdida), no lo devolvió el equipo.
  if (code && Number(code[1]) !== 255) return "exit";
  if (REMOTE_FIN.test(r)) return "exit";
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

/** Copia del estado guardado de una conexión (para pruebas: verificar que no queda lo tecleado). */
export function tapState(id: string): Readonly<Tap> | null {
  const t = taps.get(id);
  return t ? { ...t } : null;
}
