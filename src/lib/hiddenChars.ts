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
