// Pruebas del ajuste de legibilidad de esquemas (schemeFit.ts), de los esquemas claros de la galería y de los
// alias de esquemas retirados: `node scripts/tests/schemeFit.test.mjs` (Node 22.15+ con tipos TS).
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

const F = await import("../../src/lib/schemeFit.ts");
const H = await import("../../src/lib/hlPalette.ts");
const K = await import("../../src/lib/termSchemes.ts");
const T = await import("../../src/lib/theme.ts");
const A = await import("../../src/lib/themeAlias.ts");
const S = await import("../../src/lib/settings.ts");
const B = await import("../../src/lib/bundle.ts");

const MIN = 4.5;
const hue = (c) => H.lch(c)[2];
const hueDist = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
const flat = (theme) => Object.fromEntries(K.COLOR_KEYS.map((k) => [k, K.toHex(theme[k])]));
const mk = (bg, fg, cursor, ansi) => ({ background: bg, foreground: fg, cursor, selectionBackground: "#00000020", ...Object.fromEntries(K.ANSI_KEYS.map((k, i) => [k, ansi[i]])) });

// Paletas retiradas de la galería, como entrada de prueba (valores publicados de cada proyecto).
const LATTE = mk("#eff1f5", "#4c4f69", "#dc8a78", ["#5c5f77", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#acb0be", "#6c6f85", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#bcc0cc"]);
const SOLAR = mk("#fdf6e3", "#657b83", "#586e75", ["#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198", "#eee8d5", "#586e75", "#cb4b16", "#586e75", "#657b83", "#839496", "#6c71c4", "#93a1a1", "#fdf6e3"]);
const EVERF = mk("#fdf6e3", "#5c6a72", "#5c6a72", ["#5c6a72", "#f85552", "#8da101", "#dfa000", "#3a94c5", "#df69ba", "#35a77c", "#e6e2cc", "#939f91", "#f85552", "#8da101", "#dfa000", "#3a94c5", "#df69ba", "#35a77c", "#f4f0d9"]);
// Fondo oscuro: el mismo ajuste, hacia el otro lado.
const DARKISH = mk("#1e1e2e", "#cdd6f4", "#f5e0dc", ["#2a2b3c", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#45475a", "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8"]);

const TEXT = ["foreground", ...K.ANSI_KEYS];
const worst = (th) => Math.min(...TEXT.map((k) => H.contrast(th[k], th.background)));

// ---------- 1. La función de ajuste ----------
for (const [name, raw] of [["Latte", LATTE], ["Solarized claro", SOLAR], ["Everforest claro", EVERF], ["oscuro", DARKISH]]) {
  const out = F.fitScheme(raw);
  assert.ok(worst(raw) < MIN || name === "oscuro", `${name}: la entrada de prueba no cumple`);
  for (const k of TEXT) assert.ok(H.contrast(out[k], out.background) >= MIN - 0.005, `${name}: ${k} ${out[k]} ${H.contrast(out[k], out.background).toFixed(2)}`);
  assert.ok(H.contrast(out.cursor, out.background) >= MIN - 0.005, `${name}: cursor`);
  assert.equal(out.background, raw.background, "el fondo no se toca");
  assert.equal(out.selectionBackground, raw.selectionBackground, "la selección no se toca");
  assert.deepEqual(F.fitScheme(out), out, `${name}: idempotente`);
  assert.deepEqual(F.lowContrast(out), [], `${name}: lowContrast vacío tras el ajuste`);
  // Mínimo cambio: lo que ya cumplía y no choca con otra regla queda igual (el texto, el rojo de Latte).
  if (name === "Latte") {
    for (const k of ["foreground", "red"]) assert.equal(out[k], raw[k], `Latte: ${k} no cambia`);
  }
  // Conserva el tono: los colores cromáticos cambian de luminosidad, no de tono (hasta 40° solo para separar tonos parecidos).
  for (const k of ["red", "green", "yellow", "blue", "magenta", "cyan", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan"]) {
    assert.ok(hueDist(hue(raw[k]), hue(out[k])) <= 12, `${name}: ${k} cambió de tono (${hue(raw[k]).toFixed(0)} a ${hue(out[k]).toFixed(0)})`);
  }
}
// Fondo claro: el texto se oscurece; fondo oscuro: se aclara.
assert.ok(H.lightness(F.fitScheme(LATTE).yellow) < H.lightness(LATTE.yellow));
assert.ok(H.lightness(F.fitScheme(DARKISH).black) > H.lightness(DARKISH.black));
// Blanco y brillante legibles en fondo claro, distintos entre sí y del texto normal; los cuatro grises distintos.
for (const raw of [LATTE, SOLAR, EVERF]) {
  const o = F.fitScheme(raw);
  assert.ok(H.deltaE(o.white, o.brightWhite) >= 0.05 - 0.002, "white y brightWhite distintos");
  assert.ok(H.deltaE(o.white, o.foreground) >= 0.05 - 0.002 && H.deltaE(o.brightWhite, o.foreground) >= 0.05 - 0.002, "white y brightWhite distintos del texto");
  const g = [o.black, o.brightBlack, o.white, o.brightWhite];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) assert.ok(H.deltaE(g[i], g[j]) >= 0.04 - 0.002, `grises ${i}/${j}`);
  for (let i = 0; i < 8; i++) assert.ok(H.deltaE(o[K.ANSI_KEYS[i]], o[K.ANSI_KEYS[i + 8]]) >= 0.05 - 0.002, `${K.ANSI_KEYS[i]} y su brillante`);
}
// Opciones: un mínimo mayor se cumple; 1 no cambia nada de lo que ya pasa.
assert.ok(worst(F.fitScheme(LATTE, { min: 7 })) >= 7 - 0.01);
assert.equal(F.fitScheme(LATTE, { min: 1 }).yellow, LATTE.yellow);
// Entradas raras: sin color de texto o con claves extra, no falla.
assert.deepEqual(F.fitScheme({ background: "#ffffff" }), { background: "#ffffff" });
assert.equal(F.fitScheme({ ...LATTE, extra: "x" }).extra, "x");
assert.deepEqual(F.lowContrast({ background: "#ffffff", foreground: "#cccccc" }).map((r) => r.key), ["foreground"]);

// ---------- 2. Esquemas claros de la galería ----------
const light = T.presets.filter((p) => !p.dark);
assert.ok(light.length >= 4 && light.length <= 6, `entre 4 y 6 esquemas claros (hay ${light.length})`);
assert.ok(light.some((p) => p.id === "nt-light"));
for (const p of light) {
  const th = flat(p.theme);
  // Sin excepciones: ni siquiera black (en fondo claro es un gris oscuro).
  for (const k of TEXT) assert.ok(H.contrast(th[k], th.background) >= MIN - 0.005, `${p.id}: ${k} ${th[k]} ${H.contrast(th[k], th.background).toFixed(2)} < ${MIN}`);
  assert.ok(H.contrast(th.cursor, th.background) >= MIN - 0.005, `${p.id}: cursor`);
  // Quedó como la dejó la función (se calcularon con ella y se guardan ya calculadas).
  assert.deepEqual(F.fitScheme(th), th, `${p.id}: no coincide con fitScheme (recalcular el preset)`);
  const hues = ["red", "green", "yellow", "blue", "magenta", "cyan"];
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) assert.ok(H.deltaE(th[hues[i]], th[hues[j]]) >= 0.06 - 0.002, `${p.id}: ${hues[i]}/${hues[j]} se confunden`);
  assert.ok(H.lightness(th.background) > 0.85, `${p.id}: fondo claro`);
}
assert.equal(new Set(light.map((p) => p.name)).size, light.length);
// Ningún preset de la galería usa el nombre de uno retirado.
for (const p of T.presets) assert.ok(!(p.id in A.RETIRED_PRESETS) && !/latte|solarized claro|everforest claro|legible/i.test(p.name), p.id);
// Variados: al menos un fondo neutro, uno cálido y uno frío.
const hb = light.map((p) => H.lch(K.toHex(p.theme.background))).map(([l, c, h]) => [l, c, ((h % 360) + 360) % 360]);
assert.ok(hb.some(([, c]) => c < 0.012), "un fondo neutro");
assert.ok(hb.some(([, c, h]) => c > 0.012 && (h < 110 || h > 340)), "un fondo cálido");
assert.ok(hb.some(([, c, h]) => c > 0.008 && h > 200 && h < 290), "un fondo frío");

// ---------- 3. Alias de esquemas retirados ----------
{
  const ids = new Set(T.presets.map((p) => p.id));
  assert.deepEqual(Object.keys(A.RETIRED_PRESETS).sort(), ["catppuccin-latte", "everforest-light", "solarized-light"]);
  for (const [old, now] of Object.entries(A.RETIRED_PRESETS)) {
    assert.ok(ids.has(now) && !T.presets.find((p) => p.id === now).dark, `${old} pasa a un claro (${now})`);
    assert.ok(!(now in A.RETIRED_PRESETS), "el reemplazo no está retirado");
    assert.ok(!ids.has(old), `${old} ya no está en la galería`);
    assert.equal(A.canonicalThemeId(old), now);
    // Ajuste global, pareja claro/oscuro y esquema de sesión.
    assert.equal(T.resolvePreset(old, true).id, now, "terminalTheme");
    assert.equal(T.resolvePreset("auto", false, [], { light: old, dark: "auto" }).id, now, "terminalThemeLight");
    assert.equal(T.resolvePreset("auto", true, [], { light: "auto", dark: old }).id, now, "terminalThemeDark: nunca un oscuro por defecto");
    assert.equal(T.sessionPreset(old, T.presets[0]).id, now, "term_theme de una sesión");
    // Al cargar ajustes antiguos y al importar un .ntx.
    assert.equal(S.mergeSettings({ terminalTheme: old }).terminalTheme, now);
    assert.equal(S.mergeSettings({ terminalThemeLight: old, terminalThemeDark: old }).terminalThemeDark, now);
    const patch = (k) => B.settingsPatch(S.defaultSettings, { sessions: [], folders: [], settings: { [k]: old }, macros: null, highlight: null }, { settings: true, macros: false, highlight: false, dest: "" });
    assert.deepEqual(patch("terminalTheme"), { terminalTheme: now });
    assert.deepEqual(patch("terminalThemeLight"), { terminalThemeLight: now });
    // Un esquema propio no puede usar un id retirado (el alias quedaría ambiguo).
    assert.equal(K.validScheme({ id: old, name: "X", theme: { background: "#ffffff", foreground: "#000000" } }), null);
  }
  assert.equal(A.canonicalThemeId("dracula"), "dracula");
  assert.equal(A.canonicalThemeId(undefined), undefined);
  assert.equal(A.canonicalThemeId("constructor"), "constructor", "sin heredar de Object.prototype");
  assert.equal(T.resolvePreset("auto", false).id, "nt-light", "sin cambios para quien no usa alias");
}

console.log("schemeFit: OK");
