// Pruebas de los ajustes de apariencia de la terminal (contraste mínimo, zoom con rueda, esquemas, peso de fuente):
// `node scripts/tests/termAppearance.test.mjs` (Node 22.15+ con tipos TS).
import assert from "node:assert/strict";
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

const S = await import("../../src/lib/settings.ts");
const B = await import("../../src/lib/bundle.ts");

const base = { ...S.defaultSettings };
const ch = (imp) => B.settingsPatch(base, { sessions: [], folders: [], settings: imp, macros: null, highlight: null }, { settings: true, macros: false, highlight: false, dest: "" });

// ---------- 1. Contraste mínimo ----------
{
  assert.equal(S.defaultSettings.terminalMinContrast, 1, "desactivado por defecto");
  for (const v of [3, 4.5, 7]) assert.deepEqual(ch({ terminalMinContrast: v }), { terminalMinContrast: v });
  for (const v of [0, 2, 21, "4.5", null, NaN]) assert.deepEqual(ch({ terminalMinContrast: v }), {}, `se rechaza ${v}`);
  assert.equal(S.mergeSettings({ terminalMinContrast: "alto" }).terminalMinContrast, 1, "tipo distinto: vuelve al valor por defecto");
  assert.equal(S.mergeSettings({ terminalMinContrast: 7 }).terminalMinContrast, 7);
}

console.log("termAppearance: OK");
