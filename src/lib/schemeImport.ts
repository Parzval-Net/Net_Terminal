/**
 * Importación de esquemas de color de la terminal desde archivos de otros programas:
 *  - iTerm2 (`.itermcolors`, XML plist),
 *  - Windows Terminal (JSON de un esquema, un arreglo o `settings.json` con `schemes[]`; admite comentarios),
 *  - Xresources (`*.color0: #rrggbb`, `#define`),
 *  - base16 / tinted-theming (YAML simple con `base00` a `base0F`).
 *
 * La entrada no es de confianza (un archivo bajado o pegado): tope de tamaño, ningún `DOMParser` (el plist
 * se lee con un lector propio que no expande entidades ni abre recursos externos: un `<!ENTITY` se rechaza),
 * nada de `eval`, y todo valor que no sea un color hexadecimal rechaza el esquema. Cada formato produce
 * solo colores; el resultado pasa por `completeTheme` y el id lo asigna quien importa.
 */
import { type ColorKey, ANSI_KEYS, MAX_SCHEMES, cleanName, colorForKey, completeTheme, isDarkColor, normHex, wtKey } from "./termSchemes";

/** Tope del texto a analizar (un esquema real pesa de 1 a 20 KB). */
export const MAX_IMPORT_BYTES = 256 * 1024;
const MAX_LINES = 20_000;
/** Las líneas de un esquema son cortas: una más larga se ignora (y acota el costo de las expresiones por línea). */
const MAX_LINE = 500;
const MAX_TOKENS = 100_000;
const MAX_DEPTH = 24;

export type SchemeFormat = "iterm2" | "windows-terminal" | "xresources" | "base16";

export interface ImportedScheme {
  name: string;
  dark: boolean;
  /** Tema completo (las claves que el archivo no traía salen de NetTerminal oscuro o claro). */
  theme: Record<ColorKey, string>;
}

export interface ImportResult {
  format: SchemeFormat;
  schemes: ImportedScheme[];
  warnings: string[];
}

export class SchemeImportError extends Error {}
const fail = (msg: string): never => {
  throw new SchemeImportError(msg);
};

type Partial16 = Partial<Record<ColorKey, string>>;

/** Color en hexadecimal (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rrggbb` de base16 o `rgb:rr/gg/bb` de X11); null si no lo es. */
function hexColor(raw: string): string | null {
  const s = raw.trim();
  const direct = normHex(s);
  if (direct) return direct;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toLowerCase()}`;
  const x11 = /^rgb:([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{2})$/i.exec(s);
  if (x11) return `#${x11[1]}${x11[2]}${x11[3]}`.toLowerCase();
  return null;
}

/** Arma el esquema: valida cada color presente (uno que no sea hexadecimal rechaza el esquema) y completa el resto. */
function build(name: string, raw: Record<string, unknown>, label: string, dark?: boolean): ImportedScheme {
  const colors: Partial16 = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    const c = typeof v === "string" ? hexColor(v) : null;
    if (!c) return fail(`${label}: «${k}» no es un color hexadecimal (#rrggbb)`);
    // El alfa solo vale en la selección: en el texto, el fondo o los ANSI se quita.
    colors[k as ColorKey] = colorForKey(k as ColorKey, c);
  }
  if (!colors.background || !colors.foreground) return fail(`${label}: faltan el fondo o el color de texto`);
  const isDark = dark ?? isDarkColor(colors.background);
  return { name: cleanName(name) || label, dark: isDark, theme: completeTheme(colors, isDark) };
}

// ---------- iTerm2 (plist XML) ----------

type PNode = { t: "dict"; v: Map<string, PNode> } | { t: "array"; v: PNode[] } | { t: "leaf"; tag: string; v: string };

/** Lector mínimo de plist: etiquetas, texto y nada más (sin entidades, sin DTD, sin recursos externos). */
function parsePlist(text: string): PNode {
  if (/<!ENTITY/i.test(text)) fail("El plist declara entidades (<!ENTITY): no se admiten");
  type Tok = { k: "open" | "close" | "empty" | "text"; name: string; text: string };
  const toks: Tok[] = [];
  // Recorrido lineal con indexOf (sin expresiones regulares sobre todo el texto: una entrada hostil con
  // miles de «<» sin cerrar no puede hacerlo cuadrático).
  let pos = 0;
  while (pos < text.length) {
    if (toks.length > MAX_TOKENS) fail("El archivo tiene demasiadas etiquetas");
    if (text[pos] !== "<") {
      const e = text.indexOf("<", pos);
      const end = e < 0 ? text.length : e;
      const body = text.slice(pos, end).trim();
      if (body) toks.push({ k: "text", name: "", text: body });
      pos = end;
    } else if (text.startsWith("<!--", pos)) {
      const e = text.indexOf("-->", pos + 4);
      if (e < 0) fail("Plist mal formado: comentario sin cerrar");
      pos = e + 3;
    } else if (text.startsWith("<?", pos)) {
      const e = text.indexOf("?>", pos + 2);
      if (e < 0) fail("Plist mal formado: instrucción sin cerrar");
      pos = e + 2;
    } else {
      const e = text.indexOf(">", pos);
      if (e < 0) fail("Plist mal formado: etiqueta sin cerrar");
      const tag = text.slice(pos + 1, e);
      pos = e + 1;
      if (/^!DOCTYPE/i.test(tag)) continue;
      // Los atributos (<plist version="1.0">) se ignoran: nada de ellos se usa.
      const m = /^(\/?)([A-Za-z][A-Za-z0-9]*)/.exec(tag);
      const rest = m ? tag.slice(m[0].length) : "x";
      if (!m || !(rest === "" || /^[\s/]/.test(rest))) fail("El plist tiene etiquetas que no se reconocen");
      toks.push({ k: tag.endsWith("/") ? "empty" : m![1] ? "close" : "open", name: m![2].toLowerCase(), text: "" });
    }
  }
  let i = 0;
  const next = () => toks[i++];
  const expectClose = (name: string) => {
    const t = next();
    if (!t || t.k !== "close" || t.name !== name) fail(`Plist mal formado: se esperaba </${name}>`);
  };
  const value = (depth: number): PNode => {
    if (depth > MAX_DEPTH) return fail("Plist demasiado anidado");
    const t = next();
    if (!t || (t.k !== "open" && t.k !== "empty")) return fail("Plist mal formado: se esperaba un valor");
    if (t.k === "empty") return t.name === "dict" ? { t: "dict", v: new Map() } : t.name === "array" ? { t: "array", v: [] } : { t: "leaf", tag: t.name, v: "" };
    if (t.name === "dict") {
      const map = new Map<string, PNode>();
      for (;;) {
        const k = next();
        if (!k) return fail("Plist mal formado: dict sin cerrar");
        if (k.k === "close" && k.name === "dict") break;
        if (k.k !== "open" || k.name !== "key") return fail("Plist mal formado: se esperaba <key>");
        const kt = toks[i];
        const key = kt?.k === "text" ? (i++, kt.text) : "";
        expectClose("key");
        map.set(key, value(depth + 1));
      }
      return { t: "dict", v: map };
    }
    if (t.name === "array") {
      const arr: PNode[] = [];
      while (toks[i] && !(toks[i].k === "close" && toks[i].name === "array")) arr.push(value(depth + 1));
      expectClose("array");
      return { t: "array", v: arr };
    }
    const bt = toks[i];
    const body = bt?.k === "text" ? (i++, bt.text) : "";
    expectClose(t.name);
    return { t: "leaf", tag: t.name, v: body };
  };
  // <plist version="1.0"> <dict>…</dict> </plist>
  while (toks[i] && toks[i].k === "text") i++;
  if (toks[i]?.k === "open" && toks[i].name === "plist") {
    i++;
    const root = value(0);
    return root;
  }
  return value(0);
}

const ITERM_KEYS: [string, ColorKey][] = [
  ["Background Color", "background"],
  ["Foreground Color", "foreground"],
  ["Cursor Color", "cursor"],
  ["Cursor Text Color", "cursorAccent"],
  ["Selection Color", "selectionBackground"],
  ...ANSI_KEYS.map((k, n): [string, ColorKey] => [`Ansi ${n} Color`, k]),
];

function itermColor(n: PNode | undefined): string | null {
  if (!n || n.t !== "dict") return null;
  const comp = (name: string) => {
    const c = n.v.get(name);
    if (!c || c.t !== "leaf" || !/^-?\d+(?:\.\d+)?(?:e-?\d+)?$/i.test(c.v)) return null;
    const x = Number(c.v);
    return Number.isFinite(x) && x >= -0.001 && x <= 1.001 ? x : null;
  };
  const [r, g, b] = ["Red Component", "Green Component", "Blue Component"].map(comp);
  if (r === null || g === null || b === null) return null;
  const h = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function fromIterm(text: string, hint: string): ImportedScheme[] {
  const root = parsePlist(text);
  if (root.t !== "dict") fail("El plist de iTerm2 no es un diccionario de colores");
  const dict = (root as Extract<PNode, { t: "dict" }>).v;
  const raw: Record<string, unknown> = {};
  for (const [key, ck] of ITERM_KEYS) {
    if (!dict.has(key)) continue;
    const c = itermColor(dict.get(key));
    if (!c) return fail(`iTerm2: «${key}» no tiene componentes de color válidos`);
    raw[ck] = c;
  }
  return [build(hint || "iTerm2", raw, hint || "iTerm2")];
}

// ---------- Windows Terminal (JSON, con comentarios y comas finales) ----------

/** Quita comentarios de línea y de bloque y comas finales sin tocar el contenido de las cadenas. */
export function stripJsonc(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      out += " ";
    } else out += c;
  }
  // Comas finales: `,` seguida (con espacios) de `}` o `]`, fuera de cadenas.
  let res = "";
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (c === '"') {
      let j = i + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === "\\" ? 2 : 1;
      res += out.slice(i, j + 1);
      i = j;
    } else if (c === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
      res += c;
    } else res += c;
  }
  return res;
}

const WT_COLORS: [string, ColorKey][] = [
  ["background", "background"],
  ["foreground", "foreground"],
  ["cursorColor", "cursor"],
  ["selectionBackground", "selectionBackground"],
  ...ANSI_KEYS.map((k): [string, ColorKey] => [wtKey(k), k]),
];

function wtScheme(o: unknown, idx: number, hint: string): ImportedScheme {
  const label = `Esquema ${idx + 1}`;
  if (!o || typeof o !== "object" || Array.isArray(o)) return fail(`${label}: no es un objeto`);
  const obj = o as Record<string, unknown>;
  const raw: Record<string, unknown> = {};
  for (const [wk, ck] of WT_COLORS) {
    if (!Object.hasOwn(obj, wk) || obj[wk] === undefined) continue;
    raw[ck] = obj[wk];
  }
  const name = typeof obj.name === "string" ? obj.name : hint;
  return build(name, raw, name || label);
}

function fromWindowsTerminal(text: string, hint: string, warnings: string[]): ImportedScheme[] {
  let data: unknown;
  try {
    data = JSON.parse(stripJsonc(text));
  } catch {
    return fail("El JSON no es válido");
  }
  let list: unknown[];
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).schemes)) list = (data as { schemes: unknown[] }).schemes;
  else if (data && typeof data === "object" && (Object.hasOwn(data, "background") || Object.hasOwn(data, "foreground"))) list = [data];
  else return fail("No hay esquemas en el JSON (se espera un esquema, un arreglo o `schemes`)");
  if (!list.length) return fail("La lista de esquemas está vacía");
  if (list.length > MAX_SCHEMES) {
    warnings.push(`Se leen los primeros ${MAX_SCHEMES} de ${list.length} esquemas`);
    list = list.slice(0, MAX_SCHEMES);
  }
  const out: ImportedScheme[] = [];
  list.forEach((x, i) => {
    try {
      out.push(wtScheme(x, i, hint));
    } catch (e) {
      // En una lista, un esquema malo no tira los demás; en un solo esquema el error es del archivo.
      if (list.length === 1 || !(e instanceof SchemeImportError)) throw e;
      warnings.push(e.message);
    }
  });
  if (!out.length) return fail("Ningún esquema del JSON es válido");
  return out;
}

// ---------- Xresources ----------

function fromXresources(text: string, hint: string): ImportedScheme[] {
  const defs = new Map<string, string>();
  const raw: Record<string, unknown> = {};
  const lines = text.split(/\r?\n/);
  if (lines.length > MAX_LINES) fail("El archivo tiene demasiadas líneas");
  const keyRe = /^\s*(?:[\w-]*[.*])*(background|foreground|cursorColor|color(\d{1,2}))\s*:\s*(\S+)\s*$/;
  for (const line of lines) {
    if (line.length > MAX_LINE) continue;
    const d = /^\s*#define\s+(\w+)\s+(\S+)/.exec(line);
    if (d) {
      defs.set(d[1], d[2]);
      continue;
    }
    if (/^\s*[!#]/.test(line)) continue;
    const m = keyRe.exec(line);
    if (!m) continue;
    let ck: ColorKey | undefined;
    if (m[1] === "background") ck = "background";
    else if (m[1] === "foreground") ck = "foreground";
    else if (m[1] === "cursorColor") ck = "cursor";
    else {
      const n = Number(m[2]);
      if (n < 16) ck = ANSI_KEYS[n];
    }
    if (ck) raw[ck] = defs.get(m[3]) ?? m[3];
  }
  if (!Object.keys(raw).length) return fail("No hay colores (*.color0, *.background…) en el archivo");
  return [build(hint || "Xresources", raw, hint || "Xresources")];
}

// ---------- base16 / tinted-theming (YAML simple) ----------

const BASE16: Record<string, ColorKey[]> = {
  base00: ["background", "black"],
  base08: ["red", "brightRed"],
  base0B: ["green", "brightGreen"],
  base0A: ["yellow", "brightYellow"],
  base0D: ["blue", "brightBlue"],
  base0E: ["magenta", "brightMagenta"],
  base0C: ["cyan", "brightCyan"],
  base05: ["foreground", "cursor", "white"],
  base03: ["brightBlack"],
  base07: ["brightWhite"],
  base02: ["selectionBackground"],
};

/**
 * Valor de una línea `clave: valor` de YAML simple: entre comillas (seguido solo de espacios o un comentario),
 * un color `#rrggbb` o `rrggbb`, o el texto hasta el primer `#` (comentario). Recorrido lineal, sin
 * expresiones regulares con retroceso (antes una línea con espacios, `#` y U+2028 tomaba segundos).
 */
function yamlValue(rest: string): string {
  const s = rest.trim();
  const q = s[0];
  if (q === '"' || q === "'") {
    const end = s.indexOf(q, 1);
    if (end > 0) {
      const tail = s.slice(end + 1).trimStart();
      if (tail === "" || tail[0] === "#") return s.slice(1, end);
    }
  }
  const hex = /^#?[0-9a-f]{6}/i.exec(s);
  if (hex) {
    const tail = s.slice(hex[0].length);
    const after = tail.trimStart();
    if (tail === "" || (after !== tail && (after === "" || after[0] === "#"))) return hex[0];
  }
  const hash = s.indexOf("#");
  return (hash < 0 ? s : s.slice(0, hash)).trimEnd();
}

function fromBase16(text: string, hint: string): ImportedScheme[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > MAX_LINES) fail("El archivo tiene demasiadas líneas");
  const vals = new Map<string, string>();
  let name = "";
  let variant = "";
  // Solo la clave va por expresión regular (sin cuantificadores que compitan); el valor se separa en código.
  const keyRe = /^\s*(base0[0-9a-f]|scheme|name|variant)\s*:/i;
  for (const line of lines) {
    if (line.length > MAX_LINE || /^\s*#/.test(line)) continue;
    const m = keyRe.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const v = yamlValue(line.slice(m[0].length));
    if (key === "scheme" || key === "name") name ||= v;
    else if (key === "variant") variant = v.toLowerCase();
    else vals.set(key.replace(/base0([a-f])/, (_, c: string) => `base0${c.toUpperCase()}`), v);
  }
  const raw: Record<string, unknown> = {};
  for (const [bk, targets] of Object.entries(BASE16)) {
    const v = vals.get(bk);
    if (v === undefined) continue;
    for (const t of targets) raw[t] = v;
  }
  if (!raw.background || !raw.foreground) return fail("base16: faltan base00 (fondo) o base05 (texto)");
  return [build(name || hint || "base16", raw, hint || "base16", variant === "light" ? false : variant === "dark" ? true : undefined)];
}

// ---------- Entrada ----------

/** Detecta el formato por el contenido (el nombre del archivo solo sirve de nombre del esquema). */
export function detectFormat(text: string): SchemeFormat | null {
  const head = text.replace(/^﻿/, "").trimStart();
  if (/^(?:<\?xml|<!DOCTYPE\s+plist|<plist)/i.test(head)) return "iterm2";
  if (head.startsWith("{") || head.startsWith("[") || head.startsWith("//") || head.startsWith("/*")) return "windows-terminal";
  if (/^[ \t]*base0[0-9a-f][ \t]*:/im.test(head) || /^[ \t]*(?:scheme|system|palette)[ \t]*:/im.test(head)) return "base16";
  if (/(?:^|[.*])(?:color\d{1,2}|foreground|background)\s*:/im.test(head)) return "xresources";
  return null;
}

/**
 * Esquemas de un texto pegado o de un archivo. Lanza `SchemeImportError` con un mensaje para el usuario si no es
 * un formato conocido, es demasiado grande o tiene colores que no son hexadecimales.
 * `nameHint`: nombre del archivo, sin extensión, que se usa si el formato no trae nombre.
 */
export function importSchemes(text: string, nameHint = ""): ImportResult {
  if (typeof text !== "string" || !text.trim()) fail("No hay texto para importar");
  if (text.length > MAX_IMPORT_BYTES) fail(`El archivo supera ${MAX_IMPORT_BYTES / 1024} KB: no parece un esquema de color`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 4096))) fail("El archivo no es texto");
  const clean = text.replace(/^﻿/, "");
  const hint = cleanName(nameHint.replace(/\.[A-Za-z0-9]{1,12}$/, ""));
  const format = detectFormat(clean);
  if (!format) return fail("Formato no reconocido: se admiten iTerm2 (.itermcolors), Windows Terminal (JSON), Xresources y base16 (YAML)");
  const warnings: string[] = [];
  const schemes =
    format === "iterm2" ? fromIterm(clean, hint) : format === "windows-terminal" ? fromWindowsTerminal(clean, hint, warnings) : format === "xresources" ? fromXresources(clean, hint) : fromBase16(clean, hint);
  return { format, schemes, warnings };
}

export const FORMAT_LABEL: Record<SchemeFormat, string> = {
  iterm2: "iTerm2",
  "windows-terminal": "Windows Terminal",
  xresources: "Xresources",
  base16: "base16",
};
