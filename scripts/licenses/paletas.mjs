// Origen y licencia de las paletas de color de terminal (src/lib/theme.ts) para THIRD_PARTY_NOTICES.md.
// Las licencias y líneas de copyright se leyeron del archivo LICENSE de cada repositorio. Al agregar un
// preset con paleta de terceros, se agrega aquí su fila: `node scripts/licenses/generar-avisos.mjs --solo-paletas`.

/** @type {{ presets: string, repo: string, license: string, copyright: string, nota?: string }[]} */
export const PALETAS = [
  { presets: "Dracula", repo: "https://github.com/dracula/dracula-theme", license: "MIT", copyright: "Copyright (c) 2023 Dracula Theme" },
  { presets: "Nord", repo: "https://github.com/nordtheme/nord", license: "MIT", copyright: "Copyright © 2016-present Sven Greb" },
  { presets: "One Dark", repo: "https://github.com/atom/one-dark-syntax", license: "MIT", copyright: "Copyright (c) 2016 GitHub Inc." },
  { presets: "Gruvbox", repo: "https://github.com/morhetz/gruvbox", license: "MIT/X11", copyright: "ver el archivo LICENSE del repositorio" },
  {
    presets: "Tokyo Night",
    repo: "https://github.com/folke/tokyonight.nvim",
    license: "Apache-2.0",
    copyright: "sin titular en el texto de la licencia del repositorio",
    nota: "No es MIT: Apache-2.0 (texto en la sección «Textos de licencia»).",
  },
  { presets: "Catppuccin Mocha", repo: "https://github.com/catppuccin/catppuccin", license: "MIT", copyright: "Copyright (c) 2021 Catppuccin" },
  { presets: "GitHub Dark", repo: "https://github.com/primer/github-vscode-theme", license: "MIT", copyright: "Copyright (c) 2020 Primer" },
  { presets: "Rosé Pine", repo: "https://github.com/rose-pine/alacritty", license: "MIT", copyright: "Copyright (c) Rosé Pine" },
  { presets: "Solarized oscuro", repo: "https://github.com/altercation/solarized", license: "MIT", copyright: "Copyright (c) 2011 Ethan Schoonover" },
  {
    presets: "Everforest oscuro",
    repo: "https://github.com/sainnhe/everforest",
    license: "MIT",
    copyright: "Copyright (c) 2019 sainnhe",
    nota: "Colores de palette.md (contraste medio). La asignación a los 16 colores ANSI es de NetTerminal.",
  },
  {
    presets: "Monokai",
    repo: "https://github.com/alacritty/alacritty-theme (themes/monokai.toml)",
    license: "sin licencia verificada",
    copyright: "—",
    nota: "El repositorio de origen es Apache-2.0 pero no declara la licencia de cada tema, y no se encontró una licencia propia de la paleta Monokai. Pendiente de decisión.",
  },
];

/** Sin tercero: paletas de NetTerminal. */
export const PROPIAS = "NetTerminal oscuro y claro, Papel, Crema, Niebla, Menta, Clásico, Fósforo verde, Ámbar, Producción y Laboratorio";

export const TITULO = "## Paletas de color";

/** Sección «Paletas de color» de THIRD_PARTY_NOTICES.md. */
export function bloquePaletas() {
  const esc = (s) => s.replace(/\|/g, "\\|");
  return [
    TITULO,
    "",
    "Los temas de terminal incluidos reproducen paletas publicadas (solo los valores de color) en los repositorios siguientes. La licencia y el copyright se tomaron del archivo LICENSE de cada uno; el texto de MIT y de Apache-2.0 está en «Textos de licencia».",
    "",
    "| Tema | Origen | Licencia | Copyright |",
    "| --- | --- | --- | --- |",
    ...PALETAS.map((p) => `| ${esc(p.presets)} | ${esc(p.repo)} | ${esc(p.license)} | ${esc(p.copyright)} |`),
    "",
    ...PALETAS.filter((p) => p.nota).map((p) => `- **${p.presets}:** ${p.nota}`),
    `- **Paletas propias de NetTerminal:** ${PROPIAS}.`,
    "",
  ].join("\n");
}
