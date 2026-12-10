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

// ---------- 2. Zoom con Ctrl+rueda ----------
{
  const W = await import("../../src/lib/wheelZoom.ts");
  assert.deepEqual([W.ZOOM_MIN, W.ZOOM_MAX], [9, 28], "mismo rango que el control de tamaño");
  assert.equal(W.clampZoom(28, 1), 28);
  assert.equal(W.clampZoom(9, -1), 9);
  assert.equal(W.clampZoom(13, 1), 14);
  // Muesca de ratón = 1 paso; el trackpad acumula; arriba (deltaY < 0) agranda.
  assert.deepEqual(W.wheelSteps(-100, 0, 0), { steps: 1, acc: 0 });
  assert.deepEqual(W.wheelSteps(100, 0, 0), { steps: -1, acc: 0 });
  let acc = 0;
  let total = 0;
  for (let i = 0; i < 25; i++) {
    const r = W.wheelSteps(-10, 0, acc);
    acc = r.acc;
    total += r.steps;
  }
  assert.equal(total, 2, "25 eventos de 10 px: dos pasos y el resto queda acumulado");
  assert.equal(W.wheelSteps(-1000, 0, 0).steps, 3, "un giro brusco se limita a 3 pasos por evento");
  assert.equal(W.wheelSteps(-1, 1, 0).steps, 0, "modo líneas: 16 px");

  /** Blanco que anota los listeners de rueda con su opción `passive`. */
  class Target extends EventTarget {
    wheel = [];
    addEventListener(type, fn, opts) {
      if (type === "wheel") this.wheel.push(opts);
      super.addEventListener(type, fn, opts);
    }
    removeEventListener(type, fn, opts) {
      if (type === "wheel") this.wheel.pop();
      super.removeEventListener(type, fn, opts);
    }
  }
  const ev = (type, init = {}) => Object.assign(new Event(type, { cancelable: true, bubbles: true }), { ctrlKey: false, metaKey: false, altKey: false, deltaY: 0, deltaMode: 0, ...init });
  const setup = (isMac, blocked = false) => {
    const host = new Target();
    const win = new Target();
    const steps = [];
    const off = W.attachWheelZoom(host, win, { isMac, blocked: () => blocked, onStep: (d) => steps.push(d) });
    return { host, win, steps, off };
  };

  // Sin modificador no hay listener de rueda (el scroll normal no pasa por aquí) y la rueda no se cancela.
  let t = setup(false);
  assert.equal(t.host.wheel.length, 0, "sin Ctrl: ningún listener passive:false");
  let w = ev("wheel", { deltaY: -100 });
  t.host.dispatchEvent(w);
  assert.equal(w.defaultPrevented, false);
  assert.deepEqual(t.steps, []);
  // Con Ctrl: se registra con passive:false, agranda o achica y cancela el zoom del navegador.
  t.win.dispatchEvent(ev("keydown", { key: "Control", ctrlKey: true }));
  assert.deepEqual(t.host.wheel, [{ passive: false, capture: true }]);
  w = ev("wheel", { ctrlKey: true, deltaY: -100 });
  t.host.dispatchEvent(w);
  assert.equal(w.defaultPrevented, true);
  t.host.dispatchEvent(ev("wheel", { ctrlKey: true, deltaY: 100 }));
  assert.deepEqual(t.steps, [1, -1]);
  // Al soltarlo se retira (y no queda registrado dos veces).
  t.win.dispatchEvent(ev("keydown", { key: "a", ctrlKey: true }));
  assert.equal(t.host.wheel.length, 1);
  t.win.dispatchEvent(ev("keyup", { key: "Control" }));
  assert.equal(t.host.wheel.length, 0);
  w = ev("wheel", { deltaY: -100 });
  t.host.dispatchEvent(w);
  assert.equal(w.defaultPrevented, false);
  // Presionado antes de enfocar la ventana: el movimiento del puntero lo detecta; perder el foco lo retira.
  t.host.dispatchEvent(ev("pointermove", { ctrlKey: true }));
  assert.equal(t.host.wheel.length, 1);
  t.win.dispatchEvent(ev("blur"));
  assert.equal(t.host.wheel.length, 0);
  t.host.dispatchEvent(ev("pointermove", { ctrlKey: true }));
  t.off();
  assert.equal(t.host.wheel.length, 0, "al desmontar no queda nada");
  // Alt con Ctrl no es zoom; deltaY 0 (rueda horizontal) tampoco.
  t = setup(false);
  t.win.dispatchEvent(ev("keydown", { key: "Alt", ctrlKey: true, altKey: true }));
  assert.equal(t.host.wheel.length, 0);
  t.win.dispatchEvent(ev("keydown", { key: "Control", ctrlKey: true }));
  w = ev("wheel", { ctrlKey: true, deltaY: 0 });
  t.host.dispatchEvent(w);
  assert.equal(w.defaultPrevented, false);
  // Con reporte de ratón de la aplicación (vim, tmux, htop): no se toca la rueda.
  t = setup(false, true);
  t.win.dispatchEvent(ev("keydown", { key: "Control", ctrlKey: true }));
  w = ev("wheel", { ctrlKey: true, deltaY: -100 });
  t.host.dispatchEvent(w);
  assert.equal(w.defaultPrevented, false, "la rueda llega a la aplicación");
  assert.deepEqual(t.steps, []);
  // macOS: ⌘ y no Ctrl.
  t = setup(true);
  t.win.dispatchEvent(ev("keydown", { key: "Control", ctrlKey: true }));
  assert.equal(t.host.wheel.length, 0, "Ctrl no arma el zoom en macOS");
  t.win.dispatchEvent(ev("keydown", { key: "Meta", metaKey: true }));
  assert.equal(t.host.wheel.length, 1);
  t.host.dispatchEvent(ev("wheel", { metaKey: true, deltaY: -100 }));
  assert.deepEqual(t.steps, [1]);
}

console.log("termAppearance: OK");
