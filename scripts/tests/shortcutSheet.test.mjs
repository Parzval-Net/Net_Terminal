// Pruebas de la hoja de atajos generada desde `shortcutFor`: `node scripts/tests/shortcutSheet.test.mjs`
// (Node 22.15+ con tipos TS).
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

const P = await import("../../src/lib/platform.ts");
const S = await import("../../src/lib/shortcutSheet.ts");

const flat = (mac) => Object.fromEntries(S.shortcutSheet(mac).flatMap((g) => g.rows.map((r) => [r.label, r.keys])));
const win = flat(false);
const mac = flat(true);

// Windows y Linux.
assert.equal(win["Ajustes"], "Ctrl+,");
assert.equal(win["Buscar sesión o acción"], "Ctrl+Shift+K · Ctrl+Shift+P");
assert.equal(win["Cerrar pestaña"], "Ctrl+Shift+W");
assert.equal(win["Cerrar todas las pestañas"], "Ctrl+Shift+Alt+W");
assert.equal(win["Modo foco"], "Ctrl+Shift+M");
assert.equal(win["Marcador anterior"], "Ctrl+Shift+↑");
assert.equal(win["Pestaña siguiente"], "Ctrl+Tab");
assert.equal(win["Pestaña anterior"], "Ctrl+Shift+Tab");
assert.equal(win["Ir a la pestaña 1 a 9"], undefined, "⌘1…9 es solo de macOS");
assert.equal(win["Aumentar tamaño de fuente"], "Ctrl+Shift+Más", "el atajo de zoom no se lee «Ctrl+Shift++»");
assert.equal(win["Reducir tamaño de fuente"], "Ctrl+Shift+Menos");
assert.equal(win["Restablecer tamaño de fuente"], "Ctrl+Shift+0");
// macOS.
assert.equal(mac["Ajustes"], "⌘,");
assert.equal(mac["Buscar sesión o acción"], "⌘K · ⌘P");
assert.equal(mac["Cerrar pestaña"], "⌘W");
assert.equal(mac["Cerrar todas las pestañas"], "⌘⇧W");
assert.equal(mac["Modo foco"], "⌘⇧M");
assert.equal(mac["Resaltar texto o expresión regular"], "⌘⇧R");
assert.equal(mac["Ir a la pestaña 1 a 9"], "⌘1 a 9");
assert.equal(mac["Aumentar tamaño de fuente"], "⌘+");
assert.equal(mac["Reducir tamaño de fuente"], "⌘-");
assert.equal(mac["Pestaña siguiente"], "⌃Tab");
assert.equal(mac["Historial de comandos enviados"], "⌘Y");

// Coincide con las etiquetas que la interfaz ya muestra en esta plataforma (Node no es macOS).
assert.equal(P.isMac, false);
assert.equal(win["Modo foco"], P.focusLabel);
assert.equal(win["Cerrar todas las pestañas"], P.closeAllLabel);
assert.equal(win["Historial de comandos enviados"], P.historyLabel);
assert.equal(win["Resaltar texto o expresión regular"], P.highlightLabel);
assert.equal(win["Marcar aquí"], P.markHereLabel);
assert.equal(win["Marcador anterior"], P.prevMarkLabel);
assert.equal(win["Marcador siguiente"], P.nextMarkLabel);
assert.equal(win["Aumentar tamaño de fuente"], P.zoomInLabel);
assert.equal(win["Reducir tamaño de fuente"], P.zoomOutLabel);
assert.equal(win["Restablecer tamaño de fuente"], P.zoomResetLabel);

// Cada acción de la hoja existe en shortcutFor en alguna plataforma, y cada acción de la app aparece en la hoja.
for (const mode of [false, true]) {
  const found = S.discoverShortcuts(mode);
  const ids = new Set([...found.keys()].map((k) => (/^tab\d$/.test(k) ? "tab" : k)));
  for (const id of ids) assert.ok(S.SHEET_ACTIONS.includes(id), `acción sin fila en la hoja (${mode ? "macOS" : "Windows/Linux"}): ${id}`);
}
for (const id of S.SHEET_ACTIONS) {
  const some = [false, true].some((m) => {
    const f = S.discoverShortcuts(m);
    return id === "tab" ? f.has("tab1") : f.has(id);
  });
  assert.ok(some, `la hoja lista «${id}» pero shortcutFor no la devuelve`);
}

// Sin combinaciones repetidas entre acciones distintas (cada combinación hace una sola cosa).
for (const mode of [false, true]) {
  const seen = new Map();
  for (const [id, list] of S.discoverShortcuts(mode)) for (const c of list) {
    assert.ok(!seen.has(c), `«${c}» está en ${seen.get(c)} y en ${id}`);
    seen.set(c, id);
  }
}

// Todos los grupos tienen filas y ningún texto vacío.
for (const g of S.shortcutSheet(false).concat(S.shortcutSheet(true))) {
  assert.ok(g.rows.length > 0, g.title);
  for (const r of g.rows) assert.ok(r.label && r.keys, `${g.title}: fila vacía`);
}

console.log("shortcutSheet: OK");
