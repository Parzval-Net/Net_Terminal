// Promesas rechazadas sin `catch`: se registran en la consola sin el texto del error, que puede traer
// datos de la sesión (comandos, salida del equipo, rutas, credenciales de una URL). Queda el tipo y
// dónde ocurrió, suficiente para encontrar la llamada que falta manejar.

/** Descripción segura de un rechazo: tipo de error y primera ubicación de la pila, sin el mensaje. */
export function describeRejection(reason: unknown): string {
  if (reason instanceof Error) {
    const at = (reason.stack ?? "")
      .split("\n")
      .map((l) => l.trim())
      // Líneas de pila de Chromium ("at fn (url:l:c)") o WebKit ("fn@url:l:c"); el mensaje no calza.
      .find((l) => /^at\s.*:\d+:\d+\)?$/.test(l) || /^[^\s@]*@\S+:\d+:\d+$/.test(l));
    // Solo archivo, línea y columna (sin parámetros de URL).
    const where = at?.match(/([\w.-]+\.(?:[cm]?[jt]sx?))(?:\?[^:\s)]*)?:(\d+):(\d+)/);
    return `${reason.name || "Error"}${where ? ` en ${where[1]}:${where[2]}:${where[3]}` : ""}`;
  }
  if (reason === null) return "null";
  if (Array.isArray(reason)) return "array";
  return typeof reason;
}

let installed = false;
/** Instala el registro (una vez, al arrancar). */
export function installUnhandledRejection(target: Pick<Window, "addEventListener"> = window, log: (msg: string) => void = console.error) {
  if (installed) return;
  installed = true;
  target.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => {
    log(`NetTerminal: promesa rechazada sin manejar (${describeRejection(e.reason)})`);
    // El detalle ya quedó resumido arriba: el navegador no vuelve a imprimir el error completo.
    e.preventDefault();
  });
}
