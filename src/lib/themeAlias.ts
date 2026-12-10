/**
 * Esquemas de terminal retirados de la galería y el esquema claro que los reemplaza. Los ids retirados siguen
 * siendo válidos donde se guardan (`terminalTheme`, `terminalThemeLight`/`Dark`, `term_theme` de una sesión, un
 * .ntx o un settings.json antiguos): se resuelven al reemplazo, siempre otro esquema claro y de aspecto parecido.
 * Sin importaciones: lo usan theme.ts, settings.ts y bundle.ts sin ciclos.
 *
 * Se retiraron porque su texto y sus colores ANSI no alcanzaban 4,5:1 contra el fondo claro (13 a 15 de 16 bajo
 * ese umbral): Catppuccin Latte (fondo gris azulado, pasa a Niebla), Solarized claro y Everforest claro (fondo
 * crema; pasan a Crema y Menta).
 */
export const RETIRED_PRESETS: Readonly<Record<string, string>> = {
  "catppuccin-latte": "niebla",
  "solarized-light": "crema",
  "everforest-light": "menta",
};

/** Id vigente: el de reemplazo si `id` fue retirado; el mismo en cualquier otro caso. */
export function canonicalThemeId<T extends string | undefined>(id: T): T {
  return (id !== undefined && Object.hasOwn(RETIRED_PRESETS, id) ? RETIRED_PRESETS[id] : id) as T;
}
