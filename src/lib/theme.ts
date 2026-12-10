import { useEffect, useState } from "react";
import type { ITheme } from "@xterm/xterm";
import { canonicalThemeId } from "./themeAlias";

export { RETIRED_PRESETS, canonicalThemeId } from "./themeAlias";

export interface TermPreset {
  id: string;
  name: string;
  dark: boolean;
  theme: ITheme;
}

/** Arma un ITheme a partir de fondo, texto, cursor, selección y los 16 colores ANSI. */
function t(bg: string, fg: string, cursor: string, sel: string, ansi: string[]): ITheme {
  const [black, red, green, yellow, blue, magenta, cyan, white] = ansi;
  const [bBlack, bRed, bGreen, bYellow, bBlue, bMagenta, bCyan, bWhite] = ansi.slice(8);
  return {
    background: bg,
    foreground: fg,
    cursor,
    cursorAccent: bg,
    selectionBackground: sel,
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack: bBlack,
    brightRed: bRed,
    brightGreen: bGreen,
    brightYellow: bYellow,
    brightBlue: bBlue,
    brightMagenta: bMagenta,
    brightCyan: bCyan,
    brightWhite: bWhite,
  };
}

const solarizedAnsi = [
  "#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198", "#eee8d5",
  "#586e75", "#cb4b16", "#586e75", "#657b83", "#839496", "#6c71c4", "#93a1a1", "#fdf6e3",
];

// Paletas tomadas de las especificaciones públicas de cada tema.
export const presets: TermPreset[] = [
  {
    id: "nt-dark",
    name: "NetTerminal oscuro",
    dark: true,
    theme: t("#0e1116", "#d6dae0", "#7aa7ff", "rgba(122,167,255,0.30)", [
      "#1f242c", "#ef6b73", "#7ccf8a", "#e6c06b", "#6ea8fe", "#c49bf2", "#5fc8d6", "#d6dae0",
      "#5c6470", "#ff8a91", "#98e2a4", "#f2d38c", "#92bfff", "#d8b6ff", "#83dbe6", "#ffffff",
    ]),
  },
  {
    id: "nt-light",
    name: "NetTerminal claro",
    dark: false,
    theme: t("#ffffff", "#24292f", "#2563eb", "rgba(37,99,235,0.20)", [
      "#24292f", "#cf222e", "#116329", "#8a6100", "#0550ae", "#8250df", "#1b7c83", "#6e7781",
      "#535c66", "#a40e26", "#1a7f37", "#9f6c0c", "#0969da", "#7140cd", "#0e6c81", "#606872",
    ]),
  },
  {
    id: "classic",
    name: "Clásico",
    dark: true,
    theme: t("#000000", "#c0c0c0", "#c0c0c0", "rgba(192,192,192,0.35)", [
      "#000000", "#cd0000", "#00cd00", "#cdcd00", "#0000ee", "#cd00cd", "#00cdcd", "#e5e5e5",
      "#7f7f7f", "#ff0000", "#00ff00", "#ffff00", "#5c5cff", "#ff00ff", "#00ffff", "#ffffff",
    ]),
  },
  {
    id: "phosphor",
    name: "Fósforo verde",
    dark: true,
    theme: t("#0a0f0a", "#33ff66", "#33ff66", "rgba(51,255,102,0.25)", [
      "#0a0f0a", "#ff5555", "#33ff66", "#ccff66", "#33cc99", "#99ff99", "#66ffcc", "#33ff66",
      "#1f7a3a", "#ff7777", "#66ff88", "#ddff88", "#55ddaa", "#bbffbb", "#88ffdd", "#ccffcc",
    ]),
  },
  {
    // Monocromo ámbar (monitores de fósforo P3): todos los ANSI son tonos naranja/ámbar con
    // luminancia distinta para que el resaltado se distinga. Texto 9,0:1 sobre el fondo (WCAG AA).
    id: "amber",
    name: "Ámbar",
    dark: true,
    theme: t("#1a1208", "#ff9f1c", "#ff9f1c", "rgba(255,159,28,0.25)", [
      "#2b1d0c", "#ff6a3d", "#e0a030", "#ffc85c", "#c47a1c", "#f0885a", "#ffb84a", "#ffd79a",
      "#a67c3c", "#ff8a65", "#f5b547", "#ffe08a", "#d99b3a", "#ffa07a", "#ffcf6e", "#fff0d0",
    ]),
  },
  {
    id: "dracula",
    name: "Dracula",
    dark: true,
    theme: t("#282a36", "#f8f8f2", "#f8f8f2", "#44475a", [
      "#21222c", "#ff5555", "#50fa7b", "#f1fa8c", "#bd93f9", "#ff79c6", "#8be9fd", "#f8f8f2",
      "#6272a4", "#ff6e6e", "#69ff94", "#ffffa5", "#d6acff", "#ff92df", "#a4ffff", "#ffffff",
    ]),
  },
  {
    id: "nord",
    name: "Nord",
    dark: true,
    theme: t("#2e3440", "#d8dee9", "#d8dee9", "#434c5e", [
      "#3b4252", "#bf616a", "#a3be8c", "#ebcb8b", "#81a1c1", "#b48ead", "#88c0d0", "#e5e9f0",
      "#4c566a", "#bf616a", "#a3be8c", "#ebcb8b", "#81a1c1", "#b48ead", "#8fbcbb", "#eceff4",
    ]),
  },
  {
    id: "one-dark",
    name: "One Dark",
    dark: true,
    theme: t("#282c34", "#abb2bf", "#528bff", "#3e4451", [
      "#3f4451", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
      "#5c6370", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#ffffff",
    ]),
  },
  {
    id: "gruvbox",
    name: "Gruvbox",
    dark: true,
    theme: t("#282828", "#ebdbb2", "#ebdbb2", "#504945", [
      "#282828", "#cc241d", "#98971a", "#d79921", "#458588", "#b16286", "#689d6a", "#a89984",
      "#928374", "#fb4934", "#b8bb26", "#fabd2f", "#83a598", "#d3869b", "#8ec07c", "#ebdbb2",
    ]),
  },
  {
    // https://github.com/folke/tokyonight.nvim (extras/alacritty/tokyonight_night.toml)
    id: "tokyo-night",
    name: "Tokyo Night",
    dark: true,
    theme: t("#1a1b26", "#c0caf5", "#c0caf5", "#33467c", [
      "#15161e", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#a9b1d6",
      "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5",
    ]),
  },
  {
    // https://github.com/catppuccin/alacritty (catppuccin-mocha.toml)
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    dark: true,
    theme: t("#1e1e2e", "#cdd6f4", "#f5e0dc", "#585b70", [
      "#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de",
      "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8",
    ]),
  },
  {
    // Paleta propia de NetTerminal: fondo pardo oscuro y colores cálidos saturados, con contraste AA (4,5:1)
    // en el texto y en los ANSI de color. Conserva el id "monokai" (el preset al que reemplaza, cuya
    // paleta no tiene licencia verificable) para que quien lo tenía elegido no pierda su ajuste.
    id: "monokai",
    name: "Cálido oscuro",
    dark: true,
    theme: t("#26231e", "#f2ede1", "#f5e6c8", "#4a4337", [
      "#3a352d", "#f2607a", "#a8d65a", "#eec07a", "#5fc9e0", "#b994f5", "#8fe0d0", "#e8e2d4",
      "#968e7a", "#ff7d93", "#bfe57a", "#f7d397", "#85d7ea", "#cdb0f8", "#aeeadf", "#faf7ef",
    ]),
  },
  {
    // https://github.com/primer/github-vscode-theme (GitHub Dark Default, colores terminal.ansi*)
    id: "github-dark",
    name: "GitHub Dark",
    dark: true,
    theme: t("#0d1117", "#e6edf3", "#58a6ff", "rgba(56,139,253,0.40)", [
      "#484f58", "#ff7b72", "#3fb950", "#d29922", "#58a6ff", "#bc8cff", "#39c5cf", "#b1bac4",
      "#6e7681", "#ffa198", "#56d364", "#e3b341", "#79c0ff", "#d2a8ff", "#56d4dd", "#f0f6fc",
    ]),
  },
  {
    // https://github.com/rose-pine/alacritty (rose-pine.toml)
    id: "rose-pine",
    name: "Rosé Pine",
    dark: true,
    theme: t("#191724", "#e0def4", "#524f67", "#403d52", [
      "#26233a", "#eb6f92", "#31748f", "#f6c177", "#9ccfd8", "#c4a7e7", "#ebbcba", "#e0def4",
      "#6e6a86", "#eb6f92", "#31748f", "#f6c177", "#9ccfd8", "#c4a7e7", "#ebbcba", "#e0def4",
    ]),
  },
  {
    // Colores oficiales de https://github.com/sainnhe/everforest (palette.md, contraste medio), MIT. Everforest no
    // define los 16 ANSI: la asignación (rojo, verde, amarillo, azul, púrpura y aqua a sus ANSI) es de NetTerminal.
    id: "everforest-dark",
    name: "Everforest oscuro",
    dark: true,
    theme: t("#2d353b", "#d3c6aa", "#d3c6aa", "#543a48", [
      "#475258", "#e67e80", "#a7c080", "#dbbc7f", "#7fbbb3", "#d699b6", "#83c092", "#d3c6aa",
      "#859289", "#e67e80", "#a7c080", "#dbbc7f", "#7fbbb3", "#d699b6", "#83c092", "#d3c6aa",
    ]),
  },
  {
    id: "solarized-dark",
    name: "Solarized oscuro",
    dark: true,
    theme: t("#002b36", "#839496", "#93a1a1", "#073642", solarizedAnsi),
  },
  {
    // Paleta propia de NetTerminal (tono Papel); colores de texto ajustados con fitScheme (4,5:1 o más contra el fondo).
    id: "papel",
    name: "Papel",
    dark: false,
    theme: t("#f7f7f5", "#2b2d33", "#2e6ed5", "#d9dde6", [
      "#2b2d33", "#cc3e40", "#338121", "#956a08", "#2f71cb", "#a650a9", "#037e89", "#6e7178",
      "#555860", "#b63136", "#217102", "#825c00", "#2461b7", "#934297", "#106e75", "#4a4d53",
    ]),
  },
  {
    // Paleta propia de NetTerminal (tono Crema); colores de texto ajustados con fitScheme (4,5:1 o más contra el fondo).
    id: "crema",
    name: "Crema",
    dark: false,
    theme: t("#fbf5e6", "#3b3a33", "#a0522d", "#ebdfbd", [
      "#3b3a33", "#c5452c", "#597b00", "#926a04", "#3d6fa8", "#a0527c", "#1d7e6e", "#747164",
      "#5b584d", "#b1361c", "#4d6b00", "#815c01", "#2f5f96", "#8f436e", "#046e5f", "#504d41",
    ]),
  },
  {
    // Paleta propia de NetTerminal (tono Niebla); colores de texto ajustados con fitScheme (4,5:1 o más contra el fondo).
    id: "niebla",
    name: "Niebla",
    dark: false,
    theme: t("#e9eef3", "#26323f", "#3269c7", "#cbd7e5", [
      "#26323f", "#bc3d5a", "#0f7a5c", "#826900", "#3269c7", "#7e57bc", "#0f7495", "#626d7a",
      "#485561", "#a7304f", "#086a51", "#705c08", "#275ab2", "#7049a6", "#04657f", "#404953",
    ]),
  },
  {
    // Paleta propia de NetTerminal (tono Menta); colores de texto ajustados con fitScheme (4,5:1 o más contra el fondo).
    id: "menta",
    name: "Menta",
    dark: false,
    theme: t("#eef7f1", "#22332b", "#048141", "#cde5d6", [
      "#22332b", "#bf4842", "#048141", "#846f0c", "#3373b3", "#9d5797", "#077e78", "#65746c",
      "#4b5d53", "#ab3a36", "#007039", "#736100", "#2564a0", "#8b4a86", "#0c6d6a", "#43514a",
    ]),
  },
  {
    // Paleta propia de NetTerminal para distinguir de un vistazo las pestañas de producción: fondo rojo
    // oscuro. Texto y colores ANSI con 4,5:1 o más contra el fondo (WCAG AA; lo comprueba una prueba).
    id: "produccion",
    name: "Producción",
    dark: true,
    theme: t("#2a1014", "#f7e9e9", "#ffd0d0", "#6a2a34", [
      "#4a2229", "#ff9393", "#8fe3a0", "#f2d27a", "#92b9ff", "#e8a3ea", "#80dcdc", "#f0dede",
      "#b38990", "#ffb0b0", "#b0f0bd", "#ffe6a0", "#b3cfff", "#f4c2f5", "#a6eded", "#ffffff",
    ]),
  },
  {
    // Paleta propia de NetTerminal para laboratorio y pruebas: fondo verde oscuro, mismo criterio de contraste.
    id: "laboratorio",
    name: "Laboratorio",
    dark: true,
    theme: t("#0e2a1d", "#e5f4ea", "#b8f5cf", "#25583d", [
      "#1d4a33", "#ff9b9b", "#8ae89d", "#efd47e", "#8fbaff", "#dfa6f0", "#7fe0d4", "#dcefe2",
      "#6fa085", "#ffb7b7", "#aef5bd", "#ffe7a3", "#b2d0ff", "#ecc4f7", "#a5f0e6", "#ffffff",
    ]),
  },
];

/** Valores del contraste mínimo de la terminal (`minimumContrastRatio` de xterm): 1 lo desactiva. */
export const MIN_CONTRAST_VALUES = [1, 3, 4.5, 7] as const;

/** Esquema que se usa con la interfaz clara y con la oscura cuando el tema es «auto» ("auto" = el de siempre). */
export interface AutoPair {
  light: string;
  dark: string;
}

/**
 * "auto" sigue el modo de la interfaz: con `pair`, el esquema elegido para ese modo (si ya no existe o es "auto",
 * el predeterminado del modo). Un id fijo ignora `pair`.
 */
export function resolvePreset(id: string, appDark: boolean, custom: readonly TermPreset[] = [], pair?: AutoPair): TermPreset {
  const fallback = presets[appDark ? 0 : 1];
  const want = canonicalThemeId(id === "auto" ? (appDark ? pair?.dark : pair?.light) : id);
  if (!want || want === "auto") return fallback;
  return presets.find((p) => p.id === want) ?? custom.find((p) => p.id === want) ?? fallback;
}

/**
 * Esquema de la terminal de una sesión: el suyo si `termTheme` es el id de un esquema que existe; si no
 * (sin valor, borrado o desconocido), el global. Devuelve siempre un objeto estable (los de `presets`).
 */
export function sessionPreset(termTheme: string | undefined, fallback: TermPreset, custom: readonly TermPreset[] = []): TermPreset {
  if (!termTheme) return fallback;
  const id = canonicalThemeId(termTheme);
  return presets.find((p) => p.id === id) ?? custom.find((p) => p.id === id) ?? fallback;
}

/** Sigue el modo claro/oscuro del sistema operativo. */
export function useSystemDark(): boolean {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return dark;
}

export const monoFont =
  'ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';

export function fontStack(family: string): string {
  const f = family.trim().replace(/"/g, "");
  return f ? `"${f}", ${monoFont}` : monoFont;
}
