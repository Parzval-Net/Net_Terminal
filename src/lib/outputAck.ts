// Control de flujo de la salida (guía «Flow Control» de xterm.js, variante con confirmaciones).
// Con la conexión a la vista, el backend deja de leerla cuando la interfaz tiene más de 2 MB sin
// procesar (src-tauri/src/connection.rs, `Flow`; oculta, no pausa: ver `flow_visible` en TerminalView). La terminal confirma los bytes que xterm ya procesó
// (callback de `term.write`), contados como llegaron por el canal: el resaltado puede cambiar el
// largo del texto, pero lo que se confirma son los bytes originales. Se confirma en lotes para no
// generar una llamada por fragmento; lo que queda bajo el lote (menos de 256 KB) nunca alcanza
// para pausar, porque el backend reanuda bajo 512 KB.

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
