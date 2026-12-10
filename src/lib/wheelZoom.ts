/**
 * Zoom de la fuente con Ctrl+rueda (⌘+rueda en macOS) sobre la terminal.
 *
 * Un listener de `wheel` con `passive: false` obliga al navegador a esperar al manejador antes de
 * desplazar, así que solo existe mientras el modificador está presionado: sin él, el scroll normal
 * no pasa por aquí. El estado del modificador se sigue con teclas (window) y con el movimiento del
 * puntero sobre la terminal (cubre el caso de presionarlo antes de que la ventana tuviera el foco).
 * Si la aplicación del equipo pidió reporte de ratón (`blocked`), la rueda le pertenece y no se toca.
 */
export const ZOOM_MIN = 9;
export const ZOOM_MAX = 28;
export const ZOOM_DEFAULT = 13;

/** Tamaño de fuente tras `delta` pasos, dentro del rango permitido. */
export const clampZoom = (size: number, delta: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(size) + delta));

/** Desplazamiento de una muesca de rueda de ratón (Chromium informa 100 px); un trackpad suma de a poco. */
const NOTCH = 100;
/** Pasos máximos por evento: un giro brusco no salta todo el rango. */
const MAX_STEPS = 3;

/** Pasos de zoom (+1 agranda) que acumula `deltaY` sobre `acc` (el resto fraccionario se arrastra). */
export function wheelSteps(deltaY: number, deltaMode: number, acc: number): { steps: number; acc: number } {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  let total = acc - px;
  const raw = Math.trunc(total / NOTCH);
  const steps = Math.max(-MAX_STEPS, Math.min(MAX_STEPS, raw));
  total -= raw * NOTCH;
  return { steps, acc: total };
}

export interface WheelZoomOptions {
  isMac: boolean;
  /** true: la rueda es de la aplicación (reporte de ratón activo) y no se usa para el zoom. */
  blocked: () => boolean;
  /** +1 agranda y -1 achica la fuente. */
  onStep: (dir: 1 | -1) => void;
}

/** Engancha el zoom con rueda a `host`; `win` recibe las teclas del modificador. Devuelve la función que lo retira. */
export function attachWheelZoom(host: EventTarget, win: EventTarget, o: WheelZoomOptions): () => void {
  let armed = false;
  let acc = 0;
  const holds = (e: { ctrlKey: boolean; metaKey: boolean; altKey?: boolean }) => (o.isMac ? e.metaKey : e.ctrlKey) && !e.altKey;

  const onWheel = (e: Event) => {
    const w = e as WheelEvent;
    if (!holds(w) || w.deltaY === 0 || o.blocked()) return;
    w.preventDefault();
    w.stopPropagation();
    const r = wheelSteps(w.deltaY, w.deltaMode, acc);
    acc = r.acc;
    for (let i = 0; i < Math.abs(r.steps); i++) o.onStep(r.steps > 0 ? 1 : -1);
  };
  const arm = () => {
    if (armed) return;
    armed = true;
    host.addEventListener("wheel", onWheel, { passive: false, capture: true });
  };
  const disarm = () => {
    if (!armed) return;
    armed = false;
    acc = 0;
    host.removeEventListener("wheel", onWheel, { capture: true });
  };
  const sync = (e: Event) => (holds(e as KeyboardEvent | PointerEvent) ? arm() : disarm());
  const onKey = (e: Event) => sync(e);

  win.addEventListener("keydown", onKey, true);
  win.addEventListener("keyup", onKey, true);
  win.addEventListener("blur", disarm);
  host.addEventListener("pointermove", sync, { passive: true });
  return () => {
    disarm();
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("keyup", onKey, true);
    win.removeEventListener("blur", disarm);
    host.removeEventListener("pointermove", sync);
  };
}
