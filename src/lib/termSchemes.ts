/**
 * Esquemas de color propios de la terminal (Ajustes › Apariencia). Un esquema es `{ id, name, dark, theme }`
 * como los presets de theme.ts, pero guardado en settings.json (`terminalSchemes`) y por eso validado de forma
 * estricta: solo colores `#rrggbb` (`#rrggbbaa` solo en la selección), claves conocidas, nombre e id acotados y un
 * máximo de 50.
 * Lo mismo se aplica al leer settings.json y al importar un archivo .ntx (el archivo no es de confianza).
 */
import type { ITheme } from "@xterm/xterm";
import { type TermPreset, presets } from "./theme";
import { RETIRED_PRESETS } from "./themeAlias";
import { luminance, parseColor } from "./hlPalette";

export const MAX_SCHEMES = 50;
export const MAX_SCHEME_NAME = 40;
export const SCHEME_ID_RE = /^[\w.-]{1,64}$/;
const HEX_RE = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/;

/** Los 16 colores ANSI en el orden de xterm (0 a 15). */
export const ANSI_KEYS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;
/** Todas las claves de color que acepta un esquema propio. */
export const COLOR_KEYS = ["background", "foreground", "cursor", "cursorAccent", "selectionBackground", ...ANSI_KEYS] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
/**
 * Claves en que xterm mezcla el color con lo de abajo y el alfa tiene sentido. En el resto (texto, fondo, cursor,
 * ANSI) un alfa bajo deja la terminal ilegible: `#ffffff00` como texto no se ve.
 */
const ALPHA_KEYS: ReadonlySet<ColorKey> = new Set(["selectionBackground"]);

/** Color para la clave `k`: el alfa se conserva solo donde se admite y en el resto se quita (sin rechazar el esquema). */
export function colorForKey(k: ColorKey, hex: string): string {
  return hex.length === 9 && !ALPHA_KEYS.has(k) ? hex.slice(0, 7) : hex;
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/** `#rrggbb` o `#rrggbbaa` en minúsculas; null si el valor no es exactamente eso. */
export function normHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return HEX_RE.test(s) ? s : null;
}

/** Color de un preset (`#rgb`, `#rrggbb`, `rgb()` o `rgba()`) en hexadecimal; null si no se entiende. */
export function toHex(c: string | undefined): string | null {
  if (!c) return null;
  const s = c.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgba = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (rgba) {
    const base = `#${hex2(+rgba[1])}${hex2(+rgba[2])}${hex2(+rgba[3])}`;
    return rgba[4] !== undefined && +rgba[4] < 1 ? base + hex2(+rgba[4] * 255) : base;
  }
  return normHex(s);
}

/** Nombre sin caracteres de control, con espacios colapsados y acotado. */
export function cleanName(v: unknown): string {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_SCHEME_NAME);
}

/** El fondo es oscuro (luminancia relativa baja). */
export function isDarkColor(c: string): boolean {
  const rgb = parseColor(c);
  return rgb ? luminance(rgb) < 0.4 : true;
}

/**
 * Tema completo a partir de uno parcial: lo que falta sale de NetTerminal oscuro o claro (según `dark`);
 * el cursor sigue al texto, su acento al fondo y la selección es el texto con 30 % de opacidad.
 */
export function completeTheme(partial: Partial<Record<ColorKey, string>>, dark: boolean): Record<ColorKey, string> {
  const base = presets[dark ? 0 : 1].theme as Record<string, string | undefined>;
  const bg = partial.background ?? toHex(base.background) ?? "#000000";
  const fg = partial.foreground ?? toHex(base.foreground) ?? "#ffffff";
  const out = {} as Record<ColorKey, string>;
  for (const k of COLOR_KEYS) {
    out[k] =
      partial[k] ??
      (k === "background" ? bg : k === "foreground" ? fg : k === "cursor" ? fg : k === "cursorAccent" ? bg : k === "selectionBackground" ? fg.slice(0, 7) + "4d" : toHex(base[k]) ?? fg);
  }
  return out;
}

/**
 * Esquema validado: `x` debe ser `{ id, name, theme }` con id `^[\w.-]{1,64}$` (que no choque con un preset ni
 * con «auto»), nombre no vacío, `background` y `foreground` en hexadecimal y, si hay otras claves de color, también
 * en hexadecimal. Claves desconocidas se ignoran; las que faltan se completan. null si algo no cumple.
 */
export function validScheme(x: unknown): TermPreset | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  if (typeof o.id !== "string" || !SCHEME_ID_RE.test(o.id) || o.id === "auto" || Object.hasOwn(RETIRED_PRESETS, o.id) || presets.some((p) => p.id === o.id)) return null;
  const name = cleanName(o.name);
  if (!name || !o.theme || typeof o.theme !== "object" || Array.isArray(o.theme)) return null;
  const t = o.theme as Record<string, unknown>;
  const partial: Partial<Record<ColorKey, string>> = {};
  for (const k of COLOR_KEYS) {
    if (!Object.hasOwn(t, k) || t[k] === undefined) continue;
    const c = normHex(t[k]);
    if (!c) return null;
    partial[k] = colorForKey(k, c);
  }
  if (!partial.background || !partial.foreground) return null;
  const dark = typeof o.dark === "boolean" ? o.dark : isDarkColor(partial.background);
  return { id: o.id, name, dark, theme: completeTheme(partial, dark) as ITheme };
}

/** Lista validada: descarta lo inválido y los ids repetidos (queda el primero) y corta en 50. */
export function validSchemes(list: unknown): TermPreset[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: TermPreset[] = [];
  for (const x of list) {
    const s = validScheme(x);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
    if (out.length >= MAX_SCHEMES) break;
  }
  return out;
}

function randomTag(): string {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Id nuevo para un esquema propio que no choca con los existentes. */
export function newSchemeId(taken: Iterable<string>): string {
  const used = new Set(taken);
  let id: string;
  do id = `u-${randomTag()}`;
  while (used.has(id));
  return id;
}

/** Nombre que no repite ninguno de `names` (sin distinguir mayúsculas): «X», «X (2)», «X (3)»… dentro del largo máximo. */
export function uniqueName(base: string, names: Iterable<string>): string {
  const taken = new Set([...names].map((n) => n.toLowerCase()));
  const clean = cleanName(base) || "Esquema";
  let out = clean;
  for (let i = 2; taken.has(out.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    out = clean.slice(0, MAX_SCHEME_NAME - suffix.length) + suffix;
  }
  return out;
}

/** Copia de un esquema (preset o propio) como esquema propio con colores hexadecimales. */
export function schemeFromPreset(p: TermPreset, id: string, name: string): TermPreset {
  const src = p.theme as Record<string, string | undefined>;
  const partial: Partial<Record<ColorKey, string>> = {};
  for (const k of COLOR_KEYS) {
    const c = toHex(src[k]);
    if (c) partial[k] = c;
  }
  const t = completeTheme(partial, p.dark);
  return { id, name: cleanName(name) || "Esquema", dark: p.dark, theme: t as ITheme };
}

/** Combina por id: los de `incoming` reemplazan a los del mismo id; el total se corta en 50. */
export function mergeSchemes(current: TermPreset[], incoming: TermPreset[]): TermPreset[] {
  const ids = new Set(incoming.map((x) => x.id));
  return [...current.filter((x) => !ids.has(x.id)), ...incoming].slice(0, MAX_SCHEMES);
}

// ---------- Exportación: JSON de un esquema de Windows Terminal ----------

const WT_NAMES: Record<string, string> = { magenta: "purple", brightMagenta: "brightPurple", cursor: "cursorColor" };
/** Nombre de la clave en Windows Terminal (`purple` es nuestro magenta). */
export const wtKey = (k: string) => WT_NAMES[k] ?? k;

/** Esquema como objeto de Windows Terminal (`#RRGGBB`: sin transparencia, que ese formato no lleva). */
export function schemeToWindowsTerminal(s: TermPreset): Record<string, string> {
  const t = s.theme as Record<string, string | undefined>;
  const out: Record<string, string> = { name: s.name };
  for (const k of COLOR_KEYS) {
    if (k === "cursorAccent") continue;
    const c = toHex(t[k]);
    if (c) out[wtKey(k)] = c.slice(0, 7).toUpperCase();
  }
  return out;
}

/** Texto JSON de un esquema de Windows Terminal, listo para pegar en `schemes` de settings.json. */
export function schemeToWindowsTerminalJson(s: TermPreset): string {
  return JSON.stringify(schemeToWindowsTerminal(s), null, 2) + "\n";
}

/**
 * Esquemas importados como propios nuevos: id nuevo, nombre que no repite ninguno (ni de los incluidos) y
 * como máximo hasta completar 50 entre los que ya hay y los nuevos. Devuelve solo los agregados.
 */
export function addImported(current: readonly TermPreset[], imported: readonly { name: string; dark: boolean; theme: Partial<Record<ColorKey, string>> }[]): TermPreset[] {
  const taken = new Set([...presets, ...current].map((p) => p.id));
  const names = [...presets, ...current].map((p) => p.name);
  const room = Math.max(0, MAX_SCHEMES - current.length);
  const add: TermPreset[] = [];
  for (const sc of imported) {
    if (add.length >= room) break;
    const id = newSchemeId(taken);
    taken.add(id);
    const v = validScheme({ id, name: uniqueName(sc.name, names), dark: sc.dark, theme: sc.theme });
    if (!v) continue;
    names.push(v.name);
    add.push(v);
  }
  return add;
}

/**
 * Ajustes que cambian al borrar un esquema propio: sale de la lista y, si era el elegido, Ajustes vuelve al
 * automático (las sesiones que lo usaban pasan solas al esquema global: `sessionPreset` no encuentra el id).
 */
export function removeScheme(s: { terminalSchemes: TermPreset[]; terminalTheme: string }, id: string): { terminalSchemes: TermPreset[]; terminalTheme?: string } {
  const out: { terminalSchemes: TermPreset[]; terminalTheme?: string } = { terminalSchemes: s.terminalSchemes.filter((x) => x.id !== id) };
  if (s.terminalTheme === id) out.terminalTheme = "auto";
  return out;
}
