/**
 * Apoyo del editor de paleta (Ajustes › Apariencia › Editar colores): razón de contraste de cada color contra el
 * fondo, cuáles quedan bajo el mínimo y el borrador que se edita. Usa las funciones de contraste de hlPalette.ts
 * (WCAG 2.x), las mismas del resaltado.
 */
import { MIN_CONTRAST, contrast, parseColor } from "./hlPalette";
import { type ColorKey, ANSI_KEYS, normHex } from "./termSchemes";

/** Colores que se editan: fondo, texto, cursor, selección y los 16 ANSI, en el orden en que se muestran. */
export const EDIT_BASE: readonly ColorKey[] = ["background", "foreground", "cursor", "selectionBackground"];
export { ANSI_KEYS };

/** Nombre de cada color para el usuario. */
export const COLOR_LABEL: Record<ColorKey, string> = {
  background: "Fondo",
  foreground: "Texto",
  cursor: "Cursor",
  cursorAccent: "Texto bajo el cursor",
  selectionBackground: "Selección",
  black: "Negro",
  red: "Rojo",
  green: "Verde",
  yellow: "Amarillo",
  blue: "Azul",
  magenta: "Magenta",
  cyan: "Cian",
  white: "Blanco",
  brightBlack: "Negro brillante",
  brightRed: "Rojo brillante",
  brightGreen: "Verde brillante",
  brightYellow: "Amarillo brillante",
  brightBlue: "Azul brillante",
  brightMagenta: "Magenta brillante",
  brightCyan: "Cian brillante",
  brightWhite: "Blanco brillante",
};

/** Color `#rrggbb(aa)` mezclado sobre un fondo opaco (la selección suele llevar transparencia). */
export function over(color: string, bg: string): string {
  const c = parseColor(color);
  const b = parseColor(bg);
  const a = /^#[0-9a-f]{8}$/i.test(color) ? parseInt(color.slice(7, 9), 16) / 255 : 1;
  if (!c || !b || a >= 1) return color.slice(0, 7);
  return "#" + [0, 1, 2].map((i) => Math.round(c[i] * a + b[i] * (1 - a)).toString(16).padStart(2, "0")).join("");
}

/**
 * Razón de contraste que se muestra junto a cada color: contra el fondo (texto, cursor y los 16 ANSI) o, en la
 * selección, la del texto normal sobre la selección ya mezclada con el fondo. El fondo no tiene razón (null).
 */
export function ratioFor(key: ColorKey, theme: Record<ColorKey, string>): number | null {
  if (key === "background") return null;
  if (key === "selectionBackground") return contrast(theme.foreground, over(theme.selectionBackground, theme.background));
  return contrast(over(theme[key], theme.background), theme.background);
}

/** Colores cuya razón queda bajo `min` (4,5:1 por defecto, WCAG AA para texto). */
export function belowMin(theme: Record<ColorKey, string>, min = MIN_CONTRAST): ColorKey[] {
  const keys = [...EDIT_BASE, ...ANSI_KEYS] as ColorKey[];
  return keys.filter((k) => {
    const r = ratioFor(k, theme);
    return r !== null && r < min - 0.005;
  });
}

/** Razón con coma decimal y un decimal: «4,5:1» (el contraste es máximo 21). */
export const ratioText = (r: number) => `${(Math.floor(r * 10) / 10).toFixed(1).replace(".", ",")}:1`;

/**
 * Valor tecleado en un campo hexadecimal: acepta `#rgb`, `#rrggbb` y `#rrggbbaa` (con o sin `#`) y devuelve
 * `#rrggbb(aa)` en minúsculas; null si no es un color.
 */
export function parseHexInput(text: string): string | null {
  const t = text.trim().replace(/^#?/, "#").toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(t);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return normHex(t);
}

/** Valor del selector de color (`#rrggbb`) conservando el alfa que tenía el color (`#rrggbbaa`). */
export function withAlphaOf(picked: string, previous: string): string {
  const p = normHex(picked);
  if (!p) return previous;
  return /^#[0-9a-f]{8}$/.test(previous) ? p.slice(0, 7) + previous.slice(7) : p.slice(0, 7);
}
