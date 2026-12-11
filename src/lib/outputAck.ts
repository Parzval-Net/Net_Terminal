// Control de flujo de la salida (guía «Flow Control» de xterm.js, variante con confirmaciones).
// Con la conexión a la vista, el backend deja de leerla cuando la interfaz tiene más de 2 MB sin
// procesar (src-tauri/src/connection.rs, `Flow`; oculta, no pausa: ver `flow_visible` en
// TerminalView). La terminal confirma los bytes que xterm ya procesó (callback de `term.write`),
// contados como llegaron por el canal: el resaltado puede cambiar el largo del texto, pero lo que se
// confirma son los bytes originales. Se confirma en lotes para no generar una llamada por fragmento;
// lo que queda bajo el lote (menos de 256 KB) nunca alcanza para pausar, porque el backend reanuda
// bajo 512 KB.

/** Tamaño del lote de confirmación (debe ser menor que la marca baja del backend, 512 KB). */
export const ACK_BATCH = 256 * 1024;

/**
 * Acumula bytes procesados y llama `send` cada vez que juntan un lote. Un acumulador por conexión:
 * los bytes de una conexión anterior nunca se confirman a la nueva.
 */
export function ackBatcher(send: (bytes: number) => void, batch = ACK_BATCH) {
  let pending = 0;
  return {
    /** `bytes` ya procesados por xterm. */
    add(bytes: number) {
      pending += bytes;
      if (pending >= batch) {
        const n = pending;
        pending = 0;
        send(n);
      }
    },
    /** Lo acumulado y aún no enviado (para pruebas). */
    get pending() {
      return pending;
    },
  };
}

/**
 * Marca de salida omitida en pantalla (mismo texto que `omitted_note` del backend). CAN (0x18) anula
 * una secuencia de escape que haya quedado partida en el corte y el SGR 0 limpia sus atributos.
 */
export function omittedNote(bytes: number, logged: boolean): string {
  const size = bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1).replace(".", ",")} MB`;
  return `\x18\x1b[0m\r\n\x1b[2m… salida omitida en pantalla: ${size}${logged ? "; está completa en el log" : ""}\x1b[0m\r\n`;
}

/** Caracteres entregados al resaltador y a xterm sin procesar aún (los escribe por tramos). */
export const QUEUE_WINDOW = 2 << 20;
/** Tope de la cola propia; al pasarlo se omite lo más antiguo hasta la mitad, con una marca. */
export const QUEUE_MAX = 32 << 20;

type Item =
  | { kind: "data"; text: string; bytes: number; ack: (bytes: number) => void }
  | { kind: "note"; bytes: number }
  | { kind: "then"; fn: () => void };

/**
 * Cola entre el canal y la terminal. xterm descarta en silencio lo que pasa de 50 MB pendientes («write
 * data discarded»); una ráfaga entregada de golpe (webview restaurado tras estar suspendido) lo
 * superaba. Aquí se escribe por tramos según el callback (`window` en vuelo) y, si la cola pasa de
 * `max`, se omite lo más antiguo de forma explícita: una marca en la terminal dice cuánto. El log y el
 * espejo del backend ya lo tienen todo. Lo omitido se confirma al omitirse (el backend no lo espera).
 */
export class OutputQueue {
  private items: Item[] = [];
  private head = 0;
  private queued = 0;
  private inflight = 0;
  private pumping = false;
  private disposed = false;

  private write: (text: string, done: () => void) => void;
  private logged: () => boolean;
  private window: number;
  private max: number;

  constructor(write: (text: string, done: () => void) => void, logged: () => boolean = () => false, window = QUEUE_WINDOW, max = QUEUE_MAX) {
    this.write = write;
    this.logged = logged;
    this.window = window;
    this.max = max;
  }

  /** Texto recibido; `ack(bytes)` se llama una vez, cuando xterm lo procesó o al omitirse. */
  push(text: string, bytes: number, ack: (bytes: number) => void) {
    if (this.disposed) return;
    this.items.push({ kind: "data", text, bytes, ack });
    this.queued += text.length;
    if (this.queued > this.max) this.trim();
    this.pump();
  }

  /** `fn` corre cuando todo lo anterior ya se entregó a la terminal (aviso de cierre, mensajes). */
  then(fn: () => void) {
    if (this.disposed) return;
    this.items.push({ kind: "then", fn });
    this.pump();
  }

  /** Caracteres en cola (sin contar lo que está en vuelo). */
  get size() {
    return this.queued;
  }

  dispose() {
    this.disposed = true;
    this.items = [];
    this.head = 0;
    this.queued = 0;
  }

  private pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.disposed && this.head < this.items.length && this.inflight < this.window) {
        const it = this.items[this.head++];
        if (it.kind === "then") {
          it.fn();
          continue;
        }
        const text = it.kind === "note" ? omittedNote(it.bytes, this.logged()) : it.text;
        if (it.kind === "data") this.queued -= text.length;
        this.inflight += text.length;
        const ack = it.kind === "data" ? it.ack : null;
        const bytes = it.kind === "data" ? it.bytes : 0;
        this.write(text, () => {
          this.inflight -= text.length;
          ack?.(bytes);
          this.pump();
        });
      }
      // Compacta lo ya entregado para que el arreglo no crezca sin fin.
      if (this.head > 1024 || this.head === this.items.length) {
        this.items = this.items.slice(this.head);
        this.head = 0;
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Omite datos desde lo más antiguo hasta dejar la cola en la mitad del tope; una marca los resume. */
  private trim() {
    const rest: Item[] = [];
    let note: { kind: "note"; bytes: number } | null = null;
    const target = this.max / 2;
    for (let i = this.head; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.kind === "data" && this.queued > target) {
        this.queued -= it.text.length;
        it.ack(it.bytes);
        if (!note) {
          // Una marca pendiente justo antes se reutiliza: varias omisiones seguidas, un solo aviso.
          const prev = rest[rest.length - 1];
          note = prev?.kind === "note" ? prev : { kind: "note", bytes: 0 };
          if (note !== prev) rest.push(note);
        }
        note.bytes += it.bytes;
        continue;
      }
      // Lo que sigue a un aviso (cierre, mensaje) va en su propia marca, detrás de él.
      if (it.kind === "then") note = null;
      rest.push(it);
    }
    this.items = rest;
    this.head = 0;
  }
}
