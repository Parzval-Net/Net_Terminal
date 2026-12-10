// Pruebas del buscador de ajustes individuales y de las etiquetas de atajos de zoom:
// `node scripts/tests/settingsIndex.test.mjs` (Node 22.15+ con tipos TS).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith(".ts")) {
      try {
        return next(`${specifier}.ts`, context);
      } catch {
        /* sigue con la resolución normal */
      }
    }
    return next(specifier, context);
  },
});

const X = await import("../../src/lib/settingsIndex.ts");
const read = (f) => readFileSync(new URL(`../../src/components/${f}`, import.meta.url), "utf8");

// ---------- Búsqueda ----------
{
  assert.deepEqual(X.searchSettings(""), []);
  assert.deepEqual(X.searchSettings("t"), [], "un solo carácter no busca");
  assert.equal(X.fold("Tamaño Ñandú"), "tamano nandu");
  assert.equal(X.searchSettings("tamano")[0].label, "Tamaño", "sin tildes ni eñes");
  assert.equal(X.searchSettings("TAMAÑO")[0].section, "appearance");
  assert.equal(X.searchSettings("grosor").length, 2, "texto y negrita");
  assert.equal(X.searchSettings("scrollback")[0].section, "terminal");
  assert.equal(X.searchSettings("puerto")[0].section, "ai");
  // Por sinónimo (palabra clave), después de los que la tienen en el título.
  const r = X.searchSettings("zoom");
  assert.equal(r[0].label, "Tamaño");
  const mix = X.searchSettings("sugerencia");
  assert.ok(mix.length >= 5 && mix.every((e) => e.section === "terminal"), "varias filas de sugerencias");
  assert.ok(X.searchSettings("mcp", undefined, 3).length === 3, "respeta el tope");
  assert.deepEqual(X.searchSettings("zzzzqq"), []);
  const titleFirst = X.searchSettings("cursor");
  assert.ok(titleFirst[0].label.toLowerCase().includes("cursor"), "primero los del título");
}

// ---------- El índice coincide con las filas reales ----------
{
  const files = ["SettingsModal.tsx", "CredentialSettings.tsx", "DataCryptSettings.tsx", "AiSettings.tsx", "HighlightSettings.tsx"];
  const rows = new Set();
  for (const f of files) for (const m of read(f).matchAll(/<(?:Item|Row)\b[^>]*?\blabel="([^"]+)"/gs)) rows.add(m[1]);
  for (const m of read("SettingsModal.tsx").matchAll(/^\s*\["\w+", "([^"]+)", "/gm)) rows.add(m[1]); // módulos
  rows.add("Tema de terminal"); // galería (useSettingFocus)
  assert.ok(read("SchemeManager.tsx").includes('useSettingFocus("Tema de terminal")'));
  const labels = X.SETTING_ENTRIES.map((e) => e.label);
  for (const l of labels) assert.ok(rows.has(l), `el índice apunta a una fila que no existe: «${l}»`);
  for (const l of rows) assert.ok(labels.includes(l), `ajuste sin entrada en el índice: «${l}»`);
  assert.equal(new Set(X.SETTING_ENTRIES.map((e) => `${e.section}|${e.label}`)).size, X.SETTING_ENTRIES.length, "sin duplicados");
  const sections = new Set(["appearance", "highlight", "terminal", "alerts", "modules", "ai", "credentials", "data", "sessions", "about"]);
  for (const e of X.SETTING_ENTRIES) assert.ok(sections.has(e.section), e.label);
}

// ---------- Ayudas completas (sin line-clamp en Ajustes) ----------
{
  assert.ok(!/line-clamp/.test(read("controls.tsx")), "las ayudas de las filas no se cortan");
  assert.ok(!/line-clamp/.test(read("SettingsModal.tsx")));
}

// ---------- Atajos de zoom legibles ----------
{
  const P = await import("../../src/lib/platform.ts");
  for (const l of [P.zoomInLabel, P.zoomOutLabel, P.zoomResetLabel, P.wheelZoomLabel]) assert.ok(!/\+\+|\+-/.test(l), `«${l}» se lee mal`);
  if (!P.isMac) assert.deepEqual([P.zoomInLabel, P.zoomOutLabel, P.zoomResetLabel], ["Ctrl+Shift+Más", "Ctrl+Shift+Menos", "Ctrl+Shift+0"]);
}

console.log("settingsIndex: OK");
