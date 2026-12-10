/**
 * Saltos en curso (destino de cada uno), para que quien cierra Herramientas avise antes de cortarlos:
 * Topología los publica al cambiar y los borra al desmontarse. Solo nombres, nunca credenciales.
 * Vive aparte de hopTab.ts para que App lo use sin cargar hopTab ni topology en el paquete principal;
 * hopTab.ts lo reexporta (mismo módulo, mismo estado).
 */
let running: string[] = [];
export const runningHops = (): string[] => running;
export const setRunningHops = (names: string[]) => {
  running = [...names];
};
/** Frase para el aviso al cerrar Herramientas: los saltos en curso se cortan (vacía si no hay). */
export const hopCloseNote = (names: string[]): string =>
  names.length
    ? `${names.length === 1 ? `Hay un salto en curso hacia ${names[0]}` : `Hay ${names.length} saltos en curso (${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""})`}: al cerrar Herramientas se detiene${names.length === 1 ? "" : "n"} y su pestaña queda en el último equipo alcanzado, sin escribir contraseñas. `
    : "";

/**
 * Pestañas que pasaron por un salto de Topología (están o pudieron quedar en otro equipo). Vive en el
 * módulo, no en la vista: sigue valiendo con Herramientas cerrada, cuando Topología ya no conoce su
 * ruta. Se marca al iniciar un salto y se desmarca solo cuando Topología, montada, ve la ruta de esa
 * pestaña de vuelta en su origen. Ante la duda queda marcada (falla cerrado).
 */
const hopTabs = new Set<string>();
export const HOP_TAB_NOTE = "Esa pestaña pasó por un salto de Topología y puede estar en otro equipo: úsala desde Herramientas › Topología, que conoce su ruta.";
export const markHopTab = (tabId: string) => {
  hopTabs.add(tabId);
};
/**
 * Con Topología montada: cada ruta conocida con pasos marca su pestaña; una de vuelta en el origen
 * (0 pasos) la libera, salvo que tenga un salto en curso (`running`).
 */
export const syncHopTabs = (routes: Record<string, { steps: unknown[] }>, running: readonly string[] = []) => {
  for (const [id, r] of Object.entries(routes)) {
    if (r.steps.length) hopTabs.add(id);
    else if (!running.includes(id)) hopTabs.delete(id);
  }
};
export const isHopTab = (tabId: string) => hopTabs.has(tabId);

/**
 * Por qué no se puede descubrir ahora en una pestaña desde fuera de Topología (herramienta MCP
 * discover_topology): una pestaña que pasó por un salto se rechaza siempre (registro del módulo); con
 * Topología montada se suma su chequeo (salto o descubrimiento en curso, pestaña sin prompt).
 */
let tabGuard: ((tabId: string) => string | undefined) | null = null;
export const setTopoTabGuard = (f: ((tabId: string) => string | undefined) | null) => {
  tabGuard = f;
};
export const topoTabGuard = (tabId: string): string | undefined => (hopTabs.has(tabId) ? HOP_TAB_NOTE : tabGuard?.(tabId));
