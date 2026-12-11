// Piso de macOS para el WebView: `node scripts/tests/webkitFloor.test.mjs`.
// La interfaz usa lookbehind en expresiones regulares (literales en el bundle principal, patrones de
// resaltado, packs y Topología). WebKit lo soporta desde Safari 16.4 (macOS 13.3); con uno anterior
// el bundle no se analiza y la ventana queda en blanco. Si hay lookbehind en src, tauri.conf.json
// debe exigir macOS 13.3 o superior (el sistema avisa al abrir en vez de una ventana en blanco).
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const usesLookbehind = walk(join(root, "src")).some((f) => /\.(tsx?|json)$/.test(f) && /\(\?<[=!]/.test(readFileSync(f, "utf8")));

const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const min = conf.bundle?.macOS?.minimumSystemVersion ?? "10.13";
const [maj, minor = 0] = min.split(".").map(Number);
if (usesLookbehind) assert.ok(maj > 13 || (maj === 13 && minor >= 3), `minimumSystemVersion ${min}: con lookbehind en src se requiere 13.3 o superior`);
assert.match(readFileSync(join(root, "README.md"), "utf8"), new RegExp(`macOS ${min.replace(".", "\\.")}`), "README documenta el mínimo de macOS");

console.log(`webkitFloor: OK (lookbehind: ${usesLookbehind}, macOS mínimo ${min})`);
