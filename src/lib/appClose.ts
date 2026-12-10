// Confirmación al cerrar la app (⌘Q, la X de la ventana, Alt+F4, menú Salir). El backend detiene
// el cierre y envía "app-close-requested"; aquí se acusa recibo de inmediato (si no llega a tiempo,
// el backend deja salir a la solicitud siguiente) y se pasa al manejador que registra App. Sin
// manejador (pantalla de desbloqueo de la carpeta cifrada, pantalla de error) se sale directo.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CloseSummary } from "./closeAll";

/** Lo que corre en el backend y se corta al salir. */
export interface BackendActivity {
  servers: string[];
  monitors: number;
  jobs: number;
  scripts: number;
}

export interface CloseRequest {
  seq: number;
  activity: BackendActivity;
}

type Handler = (req: CloseRequest) => void;
let handler: Handler | null = null;

/** Registra quién decide el cierre; devuelve la función que lo quita. */
export function setAppCloseHandler(h: Handler): () => void {
  handler = h;
  return () => {
    if (handler === h) handler = null;
  };
}

export const quitApp = () => invoke("app_quit").catch(() => {});
export const cancelAppClose = (seq: number) => invoke("app_close_cancel", { seq }).catch(() => {});

let installed = false;
/** Se llama una vez al arrancar, antes de montar la app. */
export function installAppClose() {
  if (installed) return;
  installed = true;
  void listen<CloseRequest>("app-close-requested", (e) => {
    void invoke("app_close_ack", { seq: e.payload.seq }).catch(() => {});
    const h = handler;
    if (!h) return void quitApp();
    try {
      h(e.payload);
    } catch {
      void quitApp();
    }
  }).catch(() => {});
}

/** Otras tareas de la interfaz que se cortan al salir. */
export interface UiActivity {
  broadcast: boolean;
  lab: boolean;
}

/** Hay algo que se corta al salir: sesiones remotas, transferencias, servidores, monitoreo, herramientas, scripts o envíos. */
export function quitHasActivity(s: CloseSummary, b: BackendActivity, ui: UiActivity): boolean {
  return (
    s.connected.length > 0 ||
    s.transfers > 0 ||
    b.servers.length > 0 ||
    b.monitors > 0 ||
    b.jobs > 0 ||
    b.scripts > 0 ||
    ui.broadcast ||
    ui.lab
  );
}

/**
 * Si se pregunta antes de salir. Mismo criterio que "Confirmar al cerrar": con el ajuste encendido se
 * pregunta cuando algo activo se corta; sin nada activo se sale directo. Las conexiones rápidas sin
 * guardar se avisan siempre, como al cerrar su pestaña.
 */
export function shouldAskOnQuit(s: CloseSummary, b: BackendActivity, ui: UiActivity, confirmClose: boolean): boolean {
  if (s.quick > 0) return true;
  return confirmClose && quitHasActivity(s, b, ui);
}
