/**
 * Caracteres que no se ven o cambian lo que se ve, por categoría Unicode: formato (Cf: ancho cero,
 * dirección, guion virtual, «tag»…), separadores de línea y párrafo (Zl, Zp), uso privado (Co),
 * sustitutos sueltos (Cs), selectores de variante y rellenos que se dibujan vacíos. Es la misma regla
 * que `invisible_char` de src-tauri/src/mcp.rs (prueba de paridad: scripts/tests/hiddenChars.test.mjs).
 */
export const INVISIBLE = /[\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}\u034F\u115F\u1160\u180B-\u180D\u180F\u3164\uFE00-\uFE0F\uFFA0\u{E0100}-\u{E01EF}]/u;
/** Invisible o de control (Cc): lo que no puede ir en un nombre de nota ni en un valor de una línea (`hidden_char` en Rust). */
export const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}\u034F\u115F\u1160\u180B-\u180D\u180F\u3164\uFE00-\uFE0F\uFFA0\u{E0100}-\u{E01EF}]/u;
export const hasHidden = (s: string) => HIDDEN.test(s);

/** Emoji y pictogramas (misma tabla que `PICTOGRAPHIC` en mcp.rs). */
export const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

/**
 * Primer carácter oculto de un texto libre que el usuario ve completo (contenido de una nota), o
 * undefined: la regla estricta salvo salto de línea, tabulador, un selector de variante (U+FE0E/FE0F)
 * tras un carácter visible y el ZWJ (U+200D) entre dos partes de una secuencia de emoji. Misma regla
 * que `hidden_in_text` en src-tauri/src/mcp.rs.
 */
export function hiddenInText(text: string): string | undefined {
  const cs = [...text];
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (c === "\n" || c === "\t" || !HIDDEN.test(c)) continue;
    const prev = cs[i - 1];
    const next = cs[i + 1];
    const cp = prev?.codePointAt(0) ?? 0;
    const ok =
      c === "\uFE0E" || c === "\uFE0F"
        ? prev !== undefined && !HIDDEN.test(prev)
        : c === "\u200D"
          ? prev !== undefined && (PICTOGRAPHIC.test(prev) || prev === "\uFE0F" || (cp >= 0x1f3fb && cp <= 0x1f3ff)) && next !== undefined && PICTOGRAPHIC.test(next)
          : false;
    if (!ok) return c;
  }
  return undefined;
}
