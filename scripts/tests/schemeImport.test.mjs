// Pruebas de los esquemas de color propios: validador estricto (src/lib/termSchemes.ts), importación desde
// iTerm2, Windows Terminal, Xresources y base16 (src/lib/schemeImport.ts), exportación y combinación en el .ntx.
// `node scripts/tests/schemeImport.test.mjs` (Node 22.15+ con tipos TS).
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

const I = await import("../../src/lib/schemeImport.ts");
const K = await import("../../src/lib/termSchemes.ts");
const T = await import("../../src/lib/theme.ts");
const S = await import("../../src/lib/settings.ts");
const B = await import("../../src/lib/bundle.ts");

const fx = (name) => readFileSync(new URL(`./fixtures/schemes/${name}`, import.meta.url), "utf8");
const ANSI = ["#1b2430", "#e5707a", "#7fc98f", "#e0c070", "#6fa3e8", "#c08fe0", "#63c7c0", "#d5dbe3", "#4b5a6e", "#f28b94", "#9be0a9", "#f0d38c", "#8fbcf5", "#d6a9f0", "#85ddd7", "#f5f8fc"];
const same = (sch, label) => {
  const t = sch.theme;
  assert.equal(t.background, "#101820", `${label}: fondo`);
  assert.equal(t.foreground, "#d5dbe3", `${label}: texto`);
  K.ANSI_KEYS.forEach((k, i) => assert.equal(t[k], ANSI[i], `${label}: ${k}`));
};
const throwsImport = (text, re, label) => assert.throws(() => I.importSchemes(text, "x"), (e) => e instanceof I.SchemeImportError && re.test(e.message), label);

// ---------- Formatos válidos ----------
{
  let r = I.importSchemes(fx("oceano-de-prueba.itermcolors"), "oceano-de-prueba.itermcolors");
  assert.equal(r.format, "iterm2");
  assert.equal(r.schemes.length, 1);
  assert.equal(r.schemes[0].name, "oceano-de-prueba", "el nombre sale del archivo sin extensión");
  same(r.schemes[0], "iTerm2");
  assert.equal(r.schemes[0].theme.cursor, "#6fa3e8");
  assert.equal(r.schemes[0].theme.selectionBackground, "#2a3c52");
  assert.equal(r.schemes[0].dark, true);

  r = I.importSchemes(fx("oceano-wt.json"));
  assert.equal(r.format, "windows-terminal");
  assert.equal(r.schemes[0].name, "Oceano de prueba");
  same(r.schemes[0], "Windows Terminal (un esquema)");
  assert.equal(r.schemes[0].theme.cursor, "#6fa3e8");

  r = I.importSchemes(fx("wt-settings.json"));
  assert.equal(r.schemes.length, 2, "settings.json con comentarios, comas finales y schemes[]");
  assert.deepEqual(r.schemes.map((s) => s.name), ["Oceano de prueba", "Faro de prueba"]);
  same(r.schemes[0], "Windows Terminal (schemes[])");
  assert.equal(r.schemes[1].dark, false, "fondo claro: esquema claro");
  assert.equal(I.importSchemes(JSON.stringify([JSON.parse(fx("oceano-wt.json"))])).schemes.length, 1, "arreglo de esquemas");

  r = I.importSchemes(fx("oceano.Xresources"), "oceano.Xresources");
  assert.equal(r.format, "xresources");
  same(r.schemes[0], "Xresources (con #define)");
  assert.equal(r.schemes[0].theme.cursor, "#6fa3e8");

  r = I.importSchemes(fx("oceano-base16.yaml"));
  assert.equal(r.format, "base16");
  assert.equal(r.schemes[0].name, "Oceano base16 de prueba");
  const t = r.schemes[0].theme;
  assert.equal(t.background, "#101820");
  assert.equal(t.foreground, "#d5dbe3");
  assert.equal(t.red, "#e5707a");
  assert.equal(t.green, "#7fc98f");
  assert.equal(t.yellow, "#e0c070");
  assert.equal(t.blue, "#6fa3e8");
  assert.equal(t.magenta, "#c08fe0");
  assert.equal(t.cyan, "#63c7c0");
  assert.equal(t.brightBlack, "#4b5a6e");
  assert.equal(t.brightWhite, "#f5f8fc");
  assert.equal(t.selectionBackground, "#2a3c52");
  // Variante tinted-theming: palette anidada, name y valores con #.
  const tinted = I.importSchemes('system: "base16"\nname: "Claro de prueba"\nvariant: "light"\npalette:\n  base00: "#fafafa"\n  base05: "#383838"\n  base08: "#aa3731"\n', "x");
  assert.equal(tinted.schemes[0].name, "Claro de prueba");
  assert.equal(tinted.schemes[0].dark, false);
  assert.equal(tinted.schemes[0].theme.red, "#aa3731");

  // Formatos abreviados: #rgb y rgb:rr/gg/bb.
  assert.equal(I.importSchemes('{"background":"#012","foreground":"#EEE"}').schemes[0].theme.background, "#001122");
  assert.equal(I.importSchemes("*background: rgb:10/18/20\n*foreground: rgb:d5/db/e3\n").schemes[0].theme.background, "#101820");
}

// ---------- Exportar como Windows Terminal y volver a importar ----------
{
  const sch = I.importSchemes(fx("oceano-de-prueba.itermcolors"), "Oceano").schemes[0];
  const preset = { id: "u-abc", name: sch.name, dark: sch.dark, theme: sch.theme };
  const json = K.schemeToWindowsTerminalJson(preset);
  const obj = JSON.parse(json);
  assert.equal(obj.name, "Oceano");
  assert.equal(obj.purple, "#C08FE0", "el magenta de NetTerminal es purple en Windows Terminal");
  assert.equal(obj.brightPurple, "#D6A9F0");
  assert.equal(obj.cursorColor, "#6FA3E8");
  assert.ok(Object.values(obj).every((v) => typeof v === "string") && !("cursorAccent" in obj));
  const back = I.importSchemes(json).schemes[0];
  K.ANSI_KEYS.forEach((k) => assert.equal(back.theme[k], preset.theme[k], `ida y vuelta ${k}`));
  assert.equal(back.theme.background, preset.theme.background);
  // Un preset con rgba() (selección translúcida) se exporta sin transparencia.
  const nt = K.schemeFromPreset(T.presets[0], "u-1", "Copia");
  assert.match(nt.theme.selectionBackground, /^#[0-9a-f]{8}$/, "rgba(...) pasa a #rrggbbaa");
  assert.match(K.schemeToWindowsTerminal(nt).selectionBackground, /^#[0-9A-F]{6}$/);
}

// ---------- Entrada hostil o mal formada ----------
{
  const iterm = fx("oceano-de-prueba.itermcolors");
  throwsImport("", /No hay texto/, "vacío");
  throwsImport("   \n", /No hay texto/, "solo espacios");
  throwsImport("hola mundo", /Formato no reconocido/, "texto cualquiera");
  throwsImport("a".repeat(I.MAX_IMPORT_BYTES + 1), /supera/, "tamaño");
  throwsImport("{\u0000\u0001 binario", /no es texto/, "binario");
  // iTerm2
  throwsImport(iterm.slice(0, iterm.length - 200), /mal formado|Plist/, "plist truncado");
  throwsImport(iterm.replace("<dict>", '<!DOCTYPE plist [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><dict>'), /entidades/, "entidad externa");
  throwsImport('<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><plist><dict></dict></plist>', /entidades/, "entidades anidadas (billion laughs)");
  // La 1.ª <real> es el alfa (no se lee); la 2.ª es el azul del primer color.
  const nthReal = (n, val) => { let i = 0; return iterm.replace(/<real>[^<]*<\/real>/g, (m) => (++i === n ? `<real>${val}</real>` : m)); };
  throwsImport(nthReal(2, "rojo"), /componentes|válid/, "componente no numérico");
  throwsImport(nthReal(2, "7"), /componentes|válid/, "componente fuera de 0..1");
  throwsImport("<plist><array><string>x</string></array></plist>", /no es un diccionario/, "raíz que no es un dict");
  throwsImport("<plist><dict><key>Ansi 0 Color</key><string>x</string></dict></plist>", /Ansi 0/, "color que no es dict");
  throwsImport("<plist><dict><key>Background Color</key>".repeat(1) + "<dict>".repeat(60), /anidado|mal formado/, "anidamiento excesivo");
  throwsImport("<plist><dict><!-- sin cerrar", /sin cerrar/, "comentario sin cerrar");
  throwsImport("<plist><dict><key>x", /sin cerrar|mal formado/, "etiqueta sin cerrar");
  throwsImport("<plist><dict><script>x</script></dict></plist>", /mal formado|válid|Plist/, "etiquetas ajenas");
  // JSON
  throwsImport("{no es json", /Formato no reconocido|JSON/, "JSON roto");
  throwsImport('{"background":"red","foreground":"#fff"}', /hexadecimal/, "color con nombre");
  throwsImport('{"background":"#101820"}', /faltan/, "sin color de texto");
  throwsImport('{"background":"#101820","foreground":"url(javascript:alert(1))"}', /hexadecimal/, "valor que no es color");
  throwsImport('{"background":"#101820","foreground":"#ffffff","red":12}', /hexadecimal/, "número en un color");
  throwsImport('{"nada":1}', /No hay esquemas/, "objeto sin esquemas");
  throwsImport('{"schemes":[]}', /vacía/, "lista vacía");
  throwsImport('{"schemes":[{"background":"x","foreground":"y"}]}', /hexadecimal/, "un solo esquema malo en una lista de uno");
  {
    // En una lista, el esquema malo se omite con aviso y los demás pasan.
    const r = I.importSchemes('{"schemes":[{"name":"Bueno","background":"#000000","foreground":"#ffffff"},{"name":"Malo","background":"azul","foreground":"#fff"}]}');
    assert.deepEqual(r.schemes.map((s) => s.name), ["Bueno"]);
    assert.equal(r.warnings.length, 1);
    // Más de 50: se leen 50 y se avisa.
    const many = JSON.stringify({ schemes: Array.from({ length: 80 }, (_, i) => ({ name: `E${i}`, background: "#000000", foreground: "#ffffff" })) });
    const m = I.importSchemes(many);
    assert.equal(m.schemes.length, 50);
    assert.ok(m.warnings.some((w) => /50 de 80/.test(w)));
  }
  // Claves peligrosas del JSON: no contaminan nada y se ignoran.
  I.importSchemes('{"__proto__":{"polluted":true},"constructor":{"x":1},"background":"#000000","foreground":"#ffffff"}');
  assert.equal({}.polluted, undefined);
  // Xresources y base16
  throwsImport("*.color0: rojo\n*.background: #000000\n*.foreground: #ffffff", /hexadecimal/, "Xresources con color con nombre");
  throwsImport("*.color0: #000000\n", /faltan/, "Xresources sin fondo");
  throwsImport("*.foo: bar\n*.baz: #fff\n! nada\n", /Formato no reconocido|No hay colores/, "Xresources sin colores");
  throwsImport('scheme: "x"\nbase00: "zzzzzz"\nbase05: "ffffff"\n', /hexadecimal|faltan/, "base16 con valor no hex");
  throwsImport('scheme: "x"\nbase00: "101820"\n', /faltan/, "base16 sin base05");
  // Un #include o una línea gigantesca no se siguen ni se evalúan.
  throwsImport("#include \"/etc/passwd\"\n*.color0: #000\n", /faltan/, "#include se ignora");
  const longLine = "*.background: " + "#".repeat(300_000 - 20) + "\n";
  throwsImport(longLine.slice(0, 250_000) + "*.color0: #000000\n", /faltan|No hay colores/, "línea gigante ignorada");
}

// ---------- Rendimiento con entradas adversarias (acotado y lineal) ----------
{
  const fast = (label, fn, ms = 400) => {
    const t0 = performance.now();
    try {
      fn();
    } catch (e) {
      assert.ok(e instanceof I.SchemeImportError, `${label}: error inesperado ${e}`);
    }
    const dt = performance.now() - t0;
    assert.ok(dt < ms, `${label}: ${dt.toFixed(0)} ms`);
  };
  const N = I.MAX_IMPORT_BYTES - 10;
  fast("miles de < sin cerrar (plist)", () => I.importSchemes("<plist>" + "<".repeat(N)));
  fast("miles de <!-- sin cerrar", () => I.importSchemes("<plist>" + "<!--".repeat(N / 4)));
  fast("miles de <? sin cerrar", () => I.importSchemes("<plist>" + "<?".repeat(N / 2)));
  fast("tags vacíos", () => I.importSchemes("<plist>" + "<a/>".repeat(N / 4)));
  fast("saltos de línea (detección)", () => I.importSchemes("\n".repeat(N)));
  fast("espacios en una línea (base16)", () => I.importSchemes("base00: " + " ".repeat(N)));
  fast("muchas líneas (Xresources)", () => I.importSchemes("*.color0: #000\n".repeat(N / 15)));
  fast("[ anidados (JSON)", () => I.importSchemes("[".repeat(N)));
  fast("comillas sin cerrar (JSON)", () => I.importSchemes('{"a":"' + "\\".repeat(N)));
  fast("comentarios /* sin cerrar", () => I.importSchemes("/*".repeat(N / 2)));
}

// ReDoS por línea: cada línea al tope de largo con la forma que más retroceso provoca en cada formato
// (espacios que compiten entre valor y comentario, separadores de línea Unicode que `.` no cruza,
// comillas sin cerrar, `#` sin color). 250 KB deben analizarse en < 500 ms (con reintentos ante carga).
{
  const { fastEnough } = await import("./timing.mjs");
  const run = (text) => () => {
    try {
      I.importSchemes(text, "x");
    } catch (e) {
      assert.ok(e instanceof I.SchemeImportError, `error inesperado ${e}`);
    }
  };
  const fill = (line) => (line + "\n").repeat(Math.floor((I.MAX_IMPORT_BYTES - 64) / (line.length + 1)));
  const pad = (head, tail = "", n = 499) => head + " ".repeat(Math.max(0, n - head.length - tail.length)) + tail;
  const cases = [
    ["base16: espacios y # con U+2028", "base05: \"ffffff\"\n" + fill(pad("base00:", "#\u2028"))],
    ["base16: espacios y U+2028 sin #", "base05: \"ffffff\"\n" + fill(pad("base00: a", "\u2028"))],
    ["base16: comilla sin cerrar", "base05: \"ffffff\"\n" + fill(pad('base00: "', "\u2028"))],
    ["base16: color y espacios", "base05: \"ffffff\"\n" + fill(pad("base00: #101820", "x\u2028"))],
    ["base16: nombre con espacios", "base00: 101820\nbase05: ffffff\n" + fill(pad("scheme: a b", "#\u2028"))],
    ["Xresources: espacios antes de :", fill(pad("*.color0", "x"))],
    ["Xresources: valor y espacios", fill(pad("*.color0: #000000", "x\u2028"))],
    ["Xresources: muchos componentes", fill("*." + "a.".repeat(248))],
    ["Xresources: #define largo", fill(pad("#define a", "b c"))],
    ["iTerm2: etiquetas largas", "<plist>" + fill("<" + "a ".repeat(248) + ">")],
    ["Windows Terminal: comas y espacios", "[" + fill("," + " ".repeat(498))],
  ];
  for (const [label, text] of cases) {
    assert.ok(text.length <= I.MAX_IMPORT_BYTES, label);
    fastEnough(label, 500, run(text));
  }
}

// ---------- Validador estricto ----------
{
  // Alfa solo en la selección: en el texto, el fondo, el cursor o los ANSI se quita en vez de dejar la
  // terminal ilegible (y sin rechazar el esquema completo).
  const al = K.validScheme({ id: "alfa-1", name: "Alfa", theme: { background: "#10182080", foreground: "#ffffff00", red: "#e5707a00", cursor: "#ffffff10", selectionBackground: "#2a3c5280" } });
  assert.ok(al, "el esquema se acepta");
  assert.equal(al.theme.foreground, "#ffffff", "sin alfa en el texto");
  assert.equal(al.theme.background, "#101820", "sin alfa en el fondo");
  assert.equal(al.theme.red, "#e5707a", "sin alfa en ANSI");
  assert.equal(al.theme.cursor, "#ffffff", "sin alfa en el cursor");
  assert.equal(al.theme.selectionBackground, "#2a3c5280", "la selección conserva el alfa");
  const wt = I.importSchemes(JSON.stringify({ name: "Con alfa", background: "#101820", foreground: "#d5dbe300", selectionBackground: "#ffffff40" }), "x");
  assert.equal(wt.schemes[0].theme.foreground, "#d5dbe3", "importación: alfa quitado del texto");
  assert.equal(wt.schemes[0].theme.selectionBackground, "#ffffff40", "importación: selección con alfa");

  const ok = { id: "mio-1", name: "  Mi  esquema  ", dark: true, theme: { background: "#101820", foreground: "#D5DBE3", red: "#E5707A", selectionBackground: "#2a3c5280" } };
  const v = K.validScheme(ok);
  assert.ok(v);
  assert.equal(v.name, "Mi esquema", "espacios colapsados");
  assert.equal(v.theme.foreground, "#d5dbe3", "minúsculas");
  assert.equal(v.theme.selectionBackground, "#2a3c5280", "con alfa");
  assert.equal(v.theme.red, "#e5707a");
  assert.match(v.theme.green, /^#[0-9a-f]{6,8}$/, "las claves que faltan se completan");
  assert.equal(v.theme.cursor, "#d5dbe3");
  for (const k of K.COLOR_KEYS) assert.match(v.theme[k], /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/, k);
  const bad = (patch, label) => assert.equal(K.validScheme({ ...ok, ...patch }), null, label);
  const th = (o) => ({ theme: { ...ok.theme, ...o } });
  bad({ id: "con espacio" }, "id con espacio");
  bad({ id: "a/b" }, "id con barra");
  bad({ id: "x".repeat(65) }, "id largo");
  bad({ id: "" }, "id vacío");
  bad({ id: "auto" }, "id reservado");
  bad({ id: "dracula" }, "id de un preset");
  bad({ name: "" }, "sin nombre");
  bad({ name: "\u0001\u0002" }, "nombre de solo controles");
  bad({ theme: null }, "sin tema");
  bad({ theme: [] }, "tema arreglo");
  bad(th({ red: "red" }), "color con nombre");
  bad(th({ red: "rgb(1,2,3)" }), "rgb()");
  bad(th({ red: "#fff" }), "#rgb no se guarda");
  bad(th({ red: "#12345" }), "5 dígitos");
  bad(th({ red: "#gggggg" }), "no hex");
  bad(th({ red: "#e5707a; x" }), "con sufijo");
  bad(th({ red: 5 }), "número");
  bad(th({ red: "var(--x)" }), "var()");
  bad({ theme: { foreground: "#ffffff" } }, "sin fondo");
  assert.equal(K.validScheme({ ...ok, name: "x".repeat(200) }).name.length, K.MAX_SCHEME_NAME, "nombre acotado");
  assert.equal(K.validScheme({ ...ok, name: "a\u0000b‮C" }).name, "a b C", "controles y marcas bidireccionales fuera");
  assert.equal(Object.hasOwn(K.validScheme({ ...ok, theme: { ...ok.theme, inventado: "#000000", __proto__: { x: 1 } } }).theme, "inventado"), false, "claves desconocidas fuera");
  // dark ausente: se deduce del fondo.
  assert.equal(K.validScheme({ id: "c", name: "c", theme: { background: "#ffffff", foreground: "#000000" } }).dark, false);
  // Lista: descarta inválidos y repetidos, máx. 50.
  const list = [ok, { ...ok, name: "Repetido" }, { id: "x y", name: "mal", theme: ok.theme }, 5, null];
  const vl = K.validSchemes(list);
  assert.deepEqual(vl.map((x) => x.name), ["Mi esquema"], "el primero de cada id");
  assert.deepEqual(K.validSchemes("no"), []);
  const big = Array.from({ length: 80 }, (_, i) => ({ id: `e${i}`, name: `E${i}`, theme: { background: "#000000", foreground: "#ffffff" } }));
  assert.equal(K.validSchemes(big).length, 50);
  // Id nuevo y nombre único.
  const id = K.newSchemeId(["u-00000000"]);
  assert.match(id, /^u-[0-9a-f]{8}$/);
  assert.ok(K.SCHEME_ID_RE.test(id));
  assert.equal(K.uniqueName("Mío", ["mío", "Mío (2)"]), "Mío (3)");
  assert.equal(K.uniqueName("x".repeat(40), ["x".repeat(40)]).length, 40, "con sufijo sigue dentro del largo máximo");
  // Importados como propios: ids nuevos, nombres únicos (también frente a los incluidos), tope de 50 en total.
  const imp = (n, name = "Dracula") => Array.from({ length: n }, () => ({ name, dark: true, theme: { background: "#101820", foreground: "#d5dbe3" } }));
  const added = K.addImported([], imp(3));
  assert.deepEqual(added.map((x) => x.name), ["Dracula (2)", "Dracula (3)", "Dracula (4)"], "«Dracula» ya existe entre los incluidos");
  assert.equal(new Set(added.map((x) => x.id)).size, 3);
  assert.ok(added.every((x) => K.validScheme(x)), "todo lo importado pasa el validador");
  assert.equal(K.addImported(K.validSchemes(Array.from({ length: 48 }, (_, i) => ({ id: `q${i}`, name: `Q${i}`, theme: { background: "#000000", foreground: "#ffffff" } }))), imp(5)).length, 2, "completa hasta 50");
  // Eliminar: si estaba elegido, vuelve al automático; si no, no toca el tema.
  const two = K.validSchemes([{ id: "a", name: "A", theme: { background: "#000000", foreground: "#ffffff" } }, { id: "b", name: "B", theme: { background: "#000000", foreground: "#ffffff" } }]);
  assert.deepEqual(K.removeScheme({ terminalSchemes: two, terminalTheme: "a" }, "a"), { terminalSchemes: [two[1]], terminalTheme: "auto" });
  assert.deepEqual(K.removeScheme({ terminalSchemes: two, terminalTheme: "dracula" }, "a"), { terminalSchemes: [two[1]] });
  // Combinación por id.
  const a = K.validSchemes([ok]);
  const b = K.validSchemes([{ ...ok, name: "Nuevo" }, { ...ok, id: "otro" }]);
  const merged = K.mergeSchemes(a, b);
  assert.deepEqual(merged.map((x) => x.id).sort(), ["mio-1", "otro"]);
  assert.equal(merged.find((x) => x.id === "mio-1").name, "Nuevo", "el del archivo reemplaza al del mismo id");
}

// ---------- Ajuste terminalSchemes: lectura, .ntx, resolución ----------
{
  assert.deepEqual(S.defaultSettings.terminalSchemes, [], "sin esquemas propios por defecto");
  const mk = (id, name = id) => ({ id, name, dark: true, theme: { background: "#101820", foreground: "#d5dbe3" } });
  // Al leer settings.json se valida.
  const loaded = S.mergeSettings({ terminalSchemes: [mk("a"), { id: "b", name: "mal", theme: { background: "red", foreground: "#fff" } }, "x"] });
  assert.deepEqual(loaded.terminalSchemes.map((x) => x.id), ["a"]);
  assert.deepEqual(S.mergeSettings({ terminalSchemes: "no" }).terminalSchemes, []);
  assert.deepEqual(S.mergeSettings({ terminalSchemes: null }).terminalSchemes, []);
  // Política del .ntx.
  assert.equal(B.SETTINGS_POLICY.terminalSchemes.kind, "check");
  const base = { ...S.defaultSettings, terminalSchemes: K.validSchemes([mk("a", "Viejo"), mk("b")]) };
  const patch = (imp, cur = base) => B.settingsPatch(cur, { sessions: [], folders: [], settings: imp, macros: null, highlight: null }, { settings: true, macros: false, highlight: false, dest: "" });
  const p = patch({ terminalSchemes: [mk("a", "Nuevo"), mk("c"), { id: "x", name: "x", theme: { background: "#zzz", foreground: "#fff" } }, "basura"] });
  assert.deepEqual(p.terminalSchemes.map((x) => `${x.id}:${x.name}`), ["b:b", "a:Nuevo", "c:c"], "combinado por id; los inválidos se descartan");
  assert.deepEqual(patch({ terminalSchemes: "x" }), {}, "de otro tipo: se ignora");
  assert.deepEqual(patch({ terminalSchemes: [mk("b")] }, { ...base, terminalSchemes: K.validSchemes([mk("b")]) }), {}, "sin cambios: nada que aplicar");
  const bigFile = Array.from({ length: 70 }, (_, i) => mk(`n${i}`));
  assert.equal(patch({ terminalSchemes: bigFile }, { ...S.defaultSettings }).terminalSchemes.length, 50, "tope de 50 con lo que ya hay");
  const full = { ...S.defaultSettings, terminalSchemes: K.validSchemes(Array.from({ length: 50 }, (_, i) => mk(`v${i}`))) };
  assert.deepEqual(patch({ terminalSchemes: [mk("z")] }, full), {}, "con 50 propios, los nuevos del archivo no entran (nunca más de 50)");
  // Resolución: presets y luego propios; un id desconocido vuelve al automático.
  const custom = K.validSchemes([mk("mi-esquema")]);
  assert.equal(T.resolvePreset("mi-esquema", true, custom).id, "mi-esquema");
  assert.equal(T.resolvePreset("dracula", true, custom).id, "dracula");
  assert.equal(T.resolvePreset("mi-esquema", true).id, "nt-dark", "borrado: automático");
  assert.equal(T.resolvePreset("mi-esquema", false, []).id, "nt-light");
  const glob = T.resolvePreset("auto", true);
  assert.equal(T.sessionPreset("mi-esquema", glob, custom).id, "mi-esquema");
  assert.equal(T.sessionPreset("mi-esquema", glob, []), glob, "esquema borrado: el global");
  assert.equal(T.resolvePreset("mi-esquema", true, custom), custom[0], "objeto estable");
  // Pareja claro/oscuro con «Automático».
  assert.equal(S.defaultSettings.terminalThemeLight, "auto");
  assert.equal(S.defaultSettings.terminalThemeDark, "auto");
  const pair = { light: "mi-esquema", dark: "nord" };
  assert.equal(T.resolvePreset("auto", true, custom, pair).id, "nord");
  assert.equal(T.resolvePreset("auto", false, custom, pair).id, "mi-esquema");
  assert.equal(T.resolvePreset("auto", true, custom, { light: "x", dark: "auto" }).id, "nt-dark", "«auto»: el predeterminado");
  assert.equal(T.resolvePreset("auto", false, [], pair).id, "nt-light", "esquema propio borrado: el predeterminado");
  assert.equal(T.resolvePreset("dracula", false, custom, pair).id, "dracula", "un tema fijo ignora la pareja");
  assert.equal(T.resolvePreset("auto", true).id, "nt-dark", "sin pareja: como siempre");
  for (const k of ["terminalThemeLight", "terminalThemeDark"]) {
    assert.deepEqual(B.settingsPatch(S.defaultSettings, { sessions: [], folders: [], settings: { [k]: "nord" }, macros: null, highlight: null }, { settings: true, macros: false, highlight: false, dest: "" }), { [k]: "nord" });
    assert.deepEqual(B.settingsPatch(S.defaultSettings, { sessions: [], folders: [], settings: { [k]: "../x" }, macros: null, highlight: null }, { settings: true, macros: false, highlight: false, dest: "" }), {}, "id inválido");
  }
}

// ---------- Editor de paleta: contraste contra el fondo ----------
{
  const E = await import("../../src/lib/schemeEdit.ts");
  const H = await import("../../src/lib/hlPalette.ts");
  const th = K.completeTheme({ background: "#101820", foreground: "#d5dbe3", red: "#e5707a", blue: "#1a2a40", selectionBackground: "#6fa3e880" }, true);
  assert.equal(E.ratioFor("background", th), null, "el fondo no lleva razón");
  assert.equal(E.ratioFor("red", th), H.contrast("#e5707a", "#101820"));
  assert.ok(E.ratioFor("foreground", th) > 10);
  // La selección compara el texto con la selección ya mezclada con el fondo (alfa).
  const mixed = E.over("#6fa3e880", "#101820");
  assert.match(mixed, /^#[0-9a-f]{6}$/);
  assert.equal(E.ratioFor("selectionBackground", th), H.contrast(th.foreground, mixed));
  // Los que quedan bajo 4,5:1 (azul oscuro sobre fondo oscuro) se marcan; los legibles no.
  const low = E.belowMin(th);
  assert.ok(low.includes("blue"), "azul oscuro sobre fondo oscuro");
  assert.ok(!low.includes("red") && !low.includes("foreground"));
  assert.ok(E.belowMin(th, 1).length === 0, "con mínimo 1 no se marca nada");
  assert.equal(E.ratioText(4.4999), "4,4:1", "se trunca: 4,49 no se muestra como 4,5");
  assert.equal(E.ratioText(21), "21,0:1");
  // Los presets incluidos con contraste AA no marcan ANSI de color (solo el negro y el gris, que son de fondo).
  const pr = T.presets.find((x) => x.id === "produccion");
  const lowPr = E.belowMin(K.completeTheme(Object.fromEntries(K.COLOR_KEYS.map((k) => [k, K.toHex(pr.theme[k])])), true));
  assert.deepEqual(lowPr, ["black"], "Producción: solo el negro (se usa como fondo de color) queda bajo 4,5:1");
  // Campo hexadecimal: acepta #rgb y sin #, rechaza lo demás.
  assert.equal(E.parseHexInput("ABC"), "#aabbcc");
  assert.equal(E.parseHexInput(" #E5707A "), "#e5707a");
  assert.equal(E.parseHexInput("e5707a80"), "#e5707a80");
  for (const bad of ["", "#12", "#12345", "rojo", "#gggggg", "rgb(1,2,3)", "#1234567890"]) assert.equal(E.parseHexInput(bad), null, bad);
  // El selector de color conserva el alfa.
  assert.equal(E.withAlphaOf("#112233", "#6fa3e880"), "#11223380");
  assert.equal(E.withAlphaOf("#112233", "#6fa3e8"), "#112233");
  assert.equal(E.withAlphaOf("basura", "#6fa3e8"), "#6fa3e8");
}

console.log("schemeImport: OK");
