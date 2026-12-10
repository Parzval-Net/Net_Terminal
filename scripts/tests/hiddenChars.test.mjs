// Paridad de la regla de caracteres invisibles entre Rust (HIDDEN_RANGES de src-tauri/src/mcp.rs) y la
// interfaz (src/lib/hiddenChars.ts, categorías \\p{…} de Node): `node scripts/tests/hiddenChars.test.mjs`.
// Se recorre cada punto de código. Si Node trae una versión de Unicode con caracteres de formato nuevos,
// esta prueba falla: hay que agregarlos a la tabla de Rust.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const H = await import("../../src/lib/hiddenChars.ts");
const rs = readFileSync(new URL("../../src-tauri/src/mcp.rs", import.meta.url), "utf8");
const block = rs.match(/\/\/ HIDDEN_RANGES:inicio([\s\S]*?)\/\/ HIDDEN_RANGES:fin/);
assert.ok(block, "HIDDEN_RANGES en mcp.rs");
const ranges = [...block[1].matchAll(/\((0x[0-9A-Fa-f]+), (0x[0-9A-Fa-f]+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
assert.ok(ranges.length > 20);
const inRust = (c) => ranges.some(([a, b]) => c >= a && c <= b);

const diff = [];
for (let c = 0; c <= 0x10ffff; c++) {
  if (c >= 0xd800 && c <= 0xdfff) continue; // Cs: no existe en `char` de Rust; la interfaz los rechaza igual.
  const js = H.INVISIBLE.test(String.fromCodePoint(c));
  if (js !== inRust(c)) diff.push(c.toString(16));
  if (diff.length > 20) break;
}
assert.deepEqual(diff, [], `distintos entre Rust y la interfaz (Unicode ${process.versions.unicode})`);

// Los del hallazgo B3 y los clásicos, en las dos reglas; letras, tildes, espacio y guion normales no.
for (const c of ["\u061C", "\u2060", "\u2061", "\u2064", "\u00AD", "\u180E", "\uFE0F", "\u{E0041}", "\u{E0100}", "\u200B", "\u202E", "\u2066", "\uFEFF", "\u2028", "\uE000", "\uD800"]) {
  assert.ok(H.INVISIBLE.test(c) && H.hasHidden(`a${c}b`), c.codePointAt(0).toString(16));
}
for (const c of ["\n", "\r", "\t", "\u001b", "\u007f", "\u0085"]) assert.ok(H.hasHidden(c) && !H.INVISIBLE.test(c), JSON.stringify(c));
for (const s of ["Configuración", "vlan-20_voz", "año 2026", "ſ", "ÿ"]) assert.ok(!H.hasHidden(s), s);

// N4: emoji en el texto de una nota. Tabla PICTOGRAPHIC de Rust = \p{Extended_Pictographic} de Node.
const pblock = rs.match(/\/\/ PICTOGRAPHIC:inicio([\s\S]*?)\/\/ PICTOGRAPHIC:fin/);
assert.ok(pblock, "PICTOGRAPHIC en mcp.rs");
const pranges = [...pblock[1].matchAll(/\((0x[0-9A-Fa-f]+), (0x[0-9A-Fa-f]+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
const pdiff = [];
for (let c = 0; c <= 0x10ffff; c++) {
  if (c >= 0xd800 && c <= 0xdfff) continue;
  if (H.PICTOGRAPHIC.test(String.fromCodePoint(c)) !== pranges.some(([a, b]) => c >= a && c <= b)) pdiff.push(c.toString(16));
  if (pdiff.length > 20) break;
}
assert.deepEqual(pdiff, [], `pictogramas distintos entre Rust y la interfaz (Unicode ${process.versions.unicode})`);
// Mismos casos que note_text_allows_emoji_but_not_hidden_tricks en mcp.rs.
for (const ok of ["⚠️ revisar", "❤️", "👩\u200D💻 turno", "👩\u200D❤\uFE0F\u200D👨", "1\uFE0F\u20E3", "texto ✔︎ listo", "a\tb\nc"]) assert.equal(H.hiddenInText(ok), undefined, ok);
for (const bad of ["👋🏽\u200D", "\uFE0Fal inicio", "a\uFE0F\uFE0F", "a\u200Db", "\u200D👨", "⚠\u202E", "x\u{E0041}", "x\u200By", "x\u2066y", "a\nb\uFE0F\u200Dc", "\u001b[2K"]) {
  assert.ok(H.hiddenInText(bad) !== undefined, JSON.stringify(bad));
}
// La regla estricta (nombres, valores, comandos) sigue rechazando el selector de variante.
assert.ok(H.hasHidden("⚠️"));

console.log("hiddenChars OK");
