// Genera las capturas del README con datos ficticios, controlando Chrome por DevTools Protocol.
// Uso: `npx vite --port 1430` en otra terminal y luego `node scripts/screenshots/shoot.mjs`.
// Variables opcionales: PORT (puerto de vite), OUT (carpeta de salida), CHROME (binario).
// Chrome guarda PNG sin optimizar: después conviene reducirlos a 256 colores (pngquant, o PIL quantize con
// MEDIANCUT y kmeans) para que docs/ no crezca; la diferencia no se nota en la interfaz.
// Cada captura: [archivo, escena, tema, { query?, hover?, type?, keys?, wait?, motion? }]; `hover` es un selector CSS
// sobre el que se deja el mouse antes de capturar (estados hover, p. ej. la X de una pestaña);
// `type` se escribe tecla por tecla en la terminal ("\n" es Enter), `keys` son teclas especiales ("ctrl+period") y
// `eval` es una expresión (puede devolver una promesa) que se ejecuta en la página tras teclear, para dejar la escena a punto.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = process.env.BASE ?? `http://localhost:${process.env.PORT ?? 1430}/scripts/screenshots/demo.html`;
const OUT = process.env.OUT ?? fileURLToPath(new URL("../../docs/screenshots/", import.meta.url));
const SHOTS = [
  // Todas en modo claro para que sean uniformes; el modo oscuro y los temas van aparte.
  ["terminal", "terminal", "light"],
  ["notas", "notes", "light"],
  ["monitoreo", "monitor", "light"],
  ["topologia", "topology", "light"],
  ["topologia-cambios", "compare", "light"],
  ["topologia-fuentes", "topology-mac", "light", { query: "&topoOpen=fuentes,sugerencias" }],
  // La tasa necesita dos lecturas de contadores (intervalo mínimo 15 s): se espera más.
  ["topologia-trafico", "topology-traffic", "light", { query: "&topoPanel=0&topoOpen=leyenda", wait: 19000, motion: true }],
  ["comandos-so", "oscmds", "light"],
  ["subredes", "subnet", "light"],
  ["velocidad", "speed", "light"],
  ["ajustes", "settings", "light"],
  ["packs", "packs", "light"],
  ["acerca", "about", "light"],
  ["vista-dividida", "split", "light"],
  ["respaldos", "backup", "light"],
  ["difusion", "broadcast", "light"],
  ["alertas", "alerts", "light"],
  ["importar", "import", "light"],
  ["pestanas-verticales", "vertical", "light"],
  ["credenciales", "credentials", "light"],
  ["cifrado-activar", "data-enable", "light", { query: "&vault=portable" }],
  ["cifrado-desbloqueo", "data-unlock", "light", { query: "&data=encrypted" }],
  ["notas-protegidas", "secure-note", "light"],
  ["snmp", "snmp", "light"],
  ["transferencias", "transfer", "light"],
  ["snmp-generador", "snmpgen", "light"],
  ["modo-oscuro", "terminal", "dark"],
  ["pestanas-verticales-oscuro", "vertical", "dark"],
  ["modo-oscuro-dividida", "split", "dark"],
  ["conexion-rapida", "quick", "light"],
  ["conexion-rapida-serial", "quickserial", "dark"],
  ["conexion-rapida-pestana", "quicktab", "light"],
  ["conexion-rapida-pestana-oscuro", "quicktab", "dark"],
  ["ajustes-oscuro", "settings", "dark"],
  ["ajustes-logs", "logs", "light", { query: "&logsdir=1" }],
  ["acerca-oscuro", "about", "dark"],
  ["tema-ambar", "settings", "dark", { query: "&term=amber" }],
  ["tema-ambar-terminal", "terminal", "dark", { query: "&term=amber" }],
  ["pestanas-x-oscuro", "terminal", "dark", { hover: '[title^="core-sw01"]' }],
  ["pestanas-x-oscuro-tema-claro", "terminal", "dark", { query: "&term=nt-light", hover: '[title^="core-sw01"]' }],
  ["pestanas-verticales-x-oscuro", "vertical", "dark", { hover: '[role="tab"][data-id="t3"]' }],
  // Sugerencia en color con la ayuda «Tab o → acepta · Esc descarta» (primeras líneas por plataforma).
  ["sugerencias-comandos", "suggest", "light", { query: "&video=1", type: "sh ip int b" }],
  ["sugerencias-lista", "suggest", "light", { query: "&video=1", type: "sh ip int", keys: ["ctrl+period"] }],
  // Modo configuración de interfaz: `sh` sería `shutdown`, así que no hay texto gris; la tecla de
  // lista explica cómo pedir sugerencias, y con `do ` vuelven.
  ["sugerencias-config", "suggest-config", "light", { query: "&video=1", type: "sh", keys: ["ctrl+period"] }],
  ["sugerencias-config-do", "suggest-config", "dark", { query: "&video=1&term=solarized-dark", type: "do sh ip int b" }],
  // Funciones de la terminal y las herramientas nuevas (datos ficticios; ver las escenas "new-*" de mock.js).
  ["buscar-logs", "new-logsearch", "light", { wait: 8000 }],
  ["exportar-cifrado", "new-bundle-export", "light"],
  ["pegado-seguro", "new-paste", "light"],
  // Marcas de comando automáticas (Ajustes › Terminal) y resaltado al vuelo: se teclean comandos y se abre Marcadores.
  ["terminal-resaltado", "new-term", "light", { query: "&video=1&automark=1", type: "show clock\nshow ip interface brief\nshow logging | include LINK\n", wait: 4500, eval: "window.__newScene.highlight()" }],
  ["marcadores", "new-term", "light", { query: "&video=1&automark=1", type: "show clock\nshow ip interface brief\nshow logging | include LINK\n", wait: 4500, eval: "window.__newScene.marks()" }],
  ["solo-lectura", "new-readonly", "light"],
  ["solo-lectura-oscuro", "new-readonly", "dark"],
  ["servidores-acceso", "new-servers", "light", { wait: 6000 }],
  // Auditoría de seguridad: hallazgos de FortiGate y Cisco, plan de corrección y biblioteca de reglas.
  ["auditoria", "audit", "light"],
  ["auditoria-cisco", "audit-cisco", "light"],
  ["auditoria-plan", "audit-plan", "light"],
  ["auditoria-biblioteca", "audit-library", "light"],
  ["auditoria-oscuro", "audit", "dark"],
  // Transferencias: prueba de alcance hacia una sucursal y recuperación de un FortiGate desde el arranque.
  ["transferencias-alcance", "transfer-reach", "light", { query: "&ping=1", wait: 6500 }],
  ["transferencias-recuperacion", "transfer-recover", "light"],
  // Esquemas de color de la terminal: por sesión, propios, importar y editor de paleta; buscador de Ajustes, hoja de atajos.
  ["esquema-por-sesion", "new-termtheme", "light"],
  ["esquema-sesion-dialogo", "new-sessiontheme", "light"],
  ["esquemas-propios", "new-schemes-use", "light"],
  ["esquema-importar", "new-schemeimport", "light"],
  ["esquema-editor", "new-schemeedit", "light"],
  ["esquema-ajuste-aa-antes", "new-schemefit", "light"],
  ["esquema-ajuste-aa", "new-schemefit", "light", { eval: "[...document.querySelectorAll('button')].find((b) => b.textContent === 'Ajustar a contraste AA')?.click()" }],
  ["esquemas-claros", "ansi16", "light", { query: "&term=niebla" }],
  ["ajustes-buscador", "new-settingsearch", "light"],
  ["atajos", "new-shortcuts", "light"],
  ["atajos-oscuro", "new-shortcuts", "dark"],
  // Paleta de comandos, pantalla de inicio "Conectar a…" y medidor de fluidez (FPS).
  ["paleta", "palette", "light"],
  ["conectar-a", "empty", "light"],
  ["medidor-fluidez", "perf", "light", { wait: 6500, motion: true }],
];
/** Teclas especiales para `keys`: [key, code, keyCode, modificadores CDP (2 = Ctrl)]. */
const KEYS = { enter: ["Enter", "Enter", 13, 0], "ctrl+space": [" ", "Space", 32, 2], "ctrl+period": [".", "Period", 190, 2], right: ["ArrowRight", "ArrowRight", 39, 0], down: ["ArrowDown", "ArrowDown", 40, 0], tab: ["Tab", "Tab", 9, 0], esc: ["Escape", "Escape", 27, 0] };
const only = process.argv.slice(2);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "nt-shots-"));
// Puerto de DevTools propio por ejecución: dos scripts a la vez no se pisan la misma pestaña.
const port = Number(process.env.CDP_PORT ?? 9333);
// Como root (contenedores Linux) Chrome exige desactivar el sandbox; en macOS no cambia nada.
const sandbox = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
const chrome = spawn(CHROME, [...sandbox, "--headless=new", "--hide-scrollbars", "--window-size=1440,880", "--force-device-scale-factor=2", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });

try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) pending.get(m.id)(m), pending.delete(m.id);
  });
  const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });

  await send("Page.enable");
  // Área visible fija (1440x793 a 2x = 2880x1586, lo que declara docs/index.html): el alto de la ventana
  // headless cambia entre versiones de Chrome. HEIGHT permite otro alto.
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: Number(process.env.HEIGHT ?? 793), deviceScaleFactor: 2, mobile: false });
  // Sin foco real la terminal no recibe teclas en headless.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Runtime.enable");
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === "Runtime.exceptionThrown") console.error("ERROR en página:", m.params.exceptionDetails?.exception?.description?.split("\n")[0]);
    if (m.method === "Runtime.consoleAPICalled" && (m.params.type === "error" || (m.params.type === "warning" && String(m.params.args?.[0]?.value).startsWith("escena:")))) console.error("console.error:", m.params.args?.map((a) => a.value ?? a.description).join(" ").slice(0, 200));
  });
  mkdirSync(OUT, { recursive: true });
  for (const [name, scene, theme, extra = {}] of SHOTS) {
    if (only.length && !only.includes(name)) continue;
    // `motion`: sin "reducir movimiento" (Chrome headless lo informa activo), para ver animaciones.
    const motion = extra.motion ? [{ name: "prefers-reduced-motion", value: "no-preference" }] : [];
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, ...motion] });
    await send("Page.navigate", { url: `${BASE}?scene=${scene}&theme=${theme}${extra.query ?? ""}` });
    await sleep(extra.wait ?? 5000);
    if (extra.hover) {
      const { result: r } = await send("Runtime.evaluate", {
        expression: `(() => { const e = document.querySelector(${JSON.stringify(extra.hover)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`,
        returnByValue: true,
      });
      const at = r.result?.value;
      if (at) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0], y: at[1] });
      else console.warn(`${name}: no se encontró ${extra.hover}`);
      await sleep(400);
    }
    for (const ch of extra.type ?? "") {
      if (ch === "\n") {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
        await sleep(700);
        continue;
      }
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
      await sleep(80);
    }
    for (const k of extra.keys ?? []) {
      const [key, code, vk, modifiers] = KEYS[k];
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
      await sleep(150);
    }
    if (extra.type || extra.keys) await sleep(600);
    if (extra.eval) {
      const r = await send("Runtime.evaluate", { expression: extra.eval, awaitPromise: true });
      if (r.result?.exceptionDetails) console.warn(`${name}: eval falló`, r.result.exceptionDetails.exception?.description?.split("\n")[0]);
      await sleep(600);
    }
    const { result } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(result.data, "base64"));
    console.log(`${name}.png`);
  }
  ws.close();
} finally {
  chrome.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
