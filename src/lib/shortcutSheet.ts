/**
 * Hoja de atajos (solo lectura). Las combinaciones no se escriben a mano: se recorren las teclas y modificadores
 * posibles, se pasa cada una por `shortcutFor` (la misma función que atiende el teclado) y se agrupa lo que
 * devuelve por acción. Así la hoja no puede quedar distinta de lo que hace la aplicación.
 */
import { type AppAction, isMac, shortcutFor } from "./platform";

export interface ShortcutRow {
  label: string;
  /** Combinaciones ya con el formato de la plataforma (varias se separan con « · »). */
  keys: string;
}
export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

interface Mods {
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

/** De menos a más modificadores: de una misma tecla y acción se conserva la combinación más simple. */
const MODS: Mods[] = [
  { ctrl: true },
  { meta: true },
  { ctrl: true, shift: true },
  { meta: true, shift: true },
  { ctrl: true, alt: true },
  { meta: true, alt: true },
  { ctrl: true, shift: true, alt: true },
  { meta: true, shift: true, alt: true },
];

interface Key {
  key: string;
  code: string;
}
const KEYS: Key[] = [
  ...[..."abcdefghijklmnopqrstuvwxyz"].map((c) => ({ key: c, code: `Key${c.toUpperCase()}` })),
  ...[..."0123456789"].map((c) => ({ key: c, code: `Digit${c}` })),
  { key: ",", code: "Comma" },
  { key: "=", code: "Equal" },
  { key: "+", code: "Equal" },
  { key: "-", code: "Minus" },
  { key: "Tab", code: "Tab" },
  { key: "ArrowUp", code: "ArrowUp" },
  { key: "ArrowDown", code: "ArrowDown" },
];

const actionId = (a: AppAction) => (typeof a === "object" ? `tab${a.tab + 1}` : a);

function keyName(k: Key, mac: boolean): string {
  if (k.key === "+" || k.key === "=") return mac ? "+" : "Más";
  if (k.key === "-") return mac ? "-" : "Menos";
  if (k.key === "ArrowUp") return "↑";
  if (k.key === "ArrowDown") return "↓";
  return k.key.length === 1 ? k.key.toUpperCase() : k.key;
}

function format(m: Mods, k: Key, mac: boolean): string {
  const name = keyName(k, mac);
  if (mac) return `${m.ctrl ? "⌃" : ""}${m.alt ? "⌥" : ""}${m.meta ? "⌘" : ""}${m.shift ? "⇧" : ""}${name}`;
  return [m.ctrl && "Ctrl", m.shift && "Shift", m.alt && "Alt", m.meta && "Meta", name].filter(Boolean).join("+");
}

/** Combinaciones de cada acción en la plataforma, según `shortcutFor`. */
export function discoverShortcuts(mac: boolean): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const taken = new Set<string>(); // acción + tecla ya vista con menos modificadores
  for (const m of MODS) {
    for (const k of KEYS) {
      const ev = { type: "keydown", key: k.key, code: k.code, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt, metaKey: !!m.meta } as KeyboardEvent;
      const a = shortcutFor(ev, mac);
      if (!a) continue;
      const id = actionId(a);
      const tag = `${id}|${k.code}`;
      if (taken.has(tag)) continue;
      taken.add(tag);
      const list = out.get(id) ?? [];
      const text = format(m, k, mac);
      if (!list.includes(text)) list.push(text);
      out.set(id, list);
    }
  }
  return out;
}

/** Filas por acción: [id de la acción, título]. El orden es el de la hoja. */
const LAYOUT: { title: string; rows: [string, string][] }[] = [
  {
    title: "Pestañas y sesiones",
    rows: [
      ["palette", "Buscar sesión o acción"],
      ["quickConnect", "Conexión rápida sin guardar"],
      ["newSession", "Nueva sesión guardada"],
      ["newTab", "Nueva terminal local"],
      ["duplicateTab", "Duplicar pestaña"],
      ["closeTab", "Cerrar pestaña"],
      ["closeAll", "Cerrar todas las pestañas"],
      ["nextTab", "Pestaña siguiente"],
      ["prevTab", "Pestaña anterior"],
      ["tab", "Ir a la pestaña 1 a 9"],
    ],
  },
  {
    title: "Paneles",
    rows: [
      ["settings", "Ajustes"],
      ["toggleSidebar", "Mostrar u ocultar la barra de sesiones"],
      ["tools", "Herramientas de red"],
      ["notes", "Notas"],
      ["commands", "Catálogo de comandos"],
      ["cliLab", "CLI Lab"],
      ["focusMode", "Modo foco"],
      ["history", "Historial de comandos enviados"],
    ],
  },
  {
    title: "Terminal",
    rows: [
      ["find", "Buscar en la terminal"],
      ["highlight", "Resaltar texto o expresión regular"],
      ["markHere", "Marcar aquí"],
      ["prevMark", "Marcador anterior"],
      ["nextMark", "Marcador siguiente"],
      ["zoomIn", "Aumentar tamaño de fuente"],
      ["zoomOut", "Reducir tamaño de fuente"],
      ["zoomReset", "Restablecer tamaño de fuente"],
    ],
  },
];

/** Acciones que `shortcutFor` devuelve y la hoja muestra (la prueba revisa que no falte ninguna). */
export const SHEET_ACTIONS = LAYOUT.flatMap((g) => g.rows.map(([id]) => id));

/** «⌘1 a 9»: las nueve combinaciones de «ir a la pestaña N» en una sola. */
function tabRange(found: Map<string, string[]>): string[] {
  const first = found.get("tab1")?.[0];
  const last = found.get("tab9")?.[0];
  return first && last ? [`${first} a ${last.slice(-1)}`] : [];
}

/**
 * Hoja completa para una plataforma. Lleva además las teclas que no pasan por `shortcutFor` (atajos de la
 * terminal, del editor de Notas y de las sugerencias), que se escriben aquí porque no hay una función que las
 * decida en un solo lugar.
 */
export function shortcutSheet(mac: boolean = isMac): ShortcutGroup[] {
  const found = discoverShortcuts(mac);
  const groups: ShortcutGroup[] = LAYOUT.map((g) => ({
    title: g.title,
    rows: g.rows
      .map(([id, label]): ShortcutRow | null => {
        const keys = id === "tab" ? tabRange(found) : (found.get(id) ?? []);
        return keys.length ? { label, keys: keys.join(" · ") } : null;
      })
      .filter((r): r is ShortcutRow => r !== null),
  }));
  const term = groups.find((g) => g.title === "Terminal")!;
  term.rows.push(
    { label: "Zoom con la rueda del mouse", keys: mac ? "⌘+rueda" : "Ctrl+rueda" },
    { label: "Copiar / pegar", keys: mac ? "⌘C / ⌘V" : "Ctrl+Shift+C / Ctrl+Shift+V" },
  );
  groups.push({
    title: "Otros",
    rows: [
      { label: "Notas: enviar línea o selección / todo", keys: mac ? "⌘↵ / ⌘⇧↵" : "Ctrl+Enter / Ctrl+Shift+Enter" },
      { label: "Sugerencias: aceptar / una palabra / descartar", keys: mac ? "Tab o → / ⌥→ / Esc" : "Tab o → / Ctrl+→ / Esc" },
      { label: "Sugerencias: abrir la lista", keys: "Ctrl+." },
    ],
  });
  return groups;
}
