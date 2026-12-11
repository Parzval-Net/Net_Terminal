// Pruebas del resaltado en flujo con ráfagas grandes: `node scripts/tests/hlStream.test.mjs` (Node 22.15+).
// Una ráfaga se resalta por tramos (la interfaz responde entre ellos) sin perder ni reordenar texto,
// aunque lleguen más datos, un eco o un cierre mientras queda parte pendiente.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// highlight.ts importa sin extensión (como lo resuelve Vite): se completa con .ts.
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
// StreamHighlighter usa window.setTimeout (corre en el navegador).
globalThis.window ??= globalThis;

const H = await import("../../src/lib/highlight.ts");
const rules = H.compile(H.effectiveRules({ enabled: true, schemes: ["cisco", "common"], custom: [] }));
assert.ok(rules.length > 0);
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const burst = (n, tag = "") =>
  Array.from({ length: n }, (_, i) => `${tag}GigabitEthernet1/0/${i % 48} 192.0.2.${i % 254} up up 00:1a:2b:3c:4d:${(i % 256).toString(16).padStart(2, "0")}\r\n`).join("");

// Ráfaga de ~400 KB: se escribe en varios tramos, todos terminados en línea completa, con el mismo texto.
{
  const out = [];
  const hl = new H.StreamHighlighter((s) => out.push(s), () => rules, () => false);
  const big = burst(6000);
  hl.push(big);
  const first = out.length;
  for (let i = 0; i < 400 && strip(out.join("")).length < big.length; i++) await sleep(1);
  assert.equal(strip(out.join("")), big, "mismo texto y en orden");
  assert.ok(out.length > 1, `varios tramos (${out.length})`);
  assert.ok(first >= 1, "el primer tramo sale de inmediato");
  assert.ok(out.every((s) => s.endsWith("\n")), "cada tramo termina en línea completa");
  hl.dispose();
}

// Datos nuevos durante la continuación: esperan detrás de lo pendiente; un eco o flush() lo vacía todo en orden.
{
  const out = [];
  const hl = new H.StreamHighlighter((s) => out.push(s), () => rules, () => false);
  const a = burst(6000, "a");
  const b = burst(50, "b");
  hl.push(a);
  hl.push(b);
  hl.push("core-sw01#");
  hl.push("s"); // eco de una tecla: sale tras todo lo anterior
  assert.equal(strip(out.join("")), a + b + "core-sw01#s", "el eco vacía la ráfaga pendiente sin reordenar");
  await sleep(20);
  assert.equal(strip(out.join("")), a + b + "core-sw01#s", "la continuación cancelada no repite nada");
  hl.dispose();
}

// Una línea más larga que el tramo no se corta a la mitad.
{
  const out = [];
  const hl = new H.StreamHighlighter((s) => out.push(s), () => rules, () => false);
  const long = "x".repeat(40 * 1024) + "\r\n" + burst(3000);
  hl.push(long);
  for (let i = 0; i < 400 && strip(out.join("")).length < long.length; i++) await sleep(1);
  assert.equal(strip(out.join("")), long);
  assert.ok(out.every((s) => s.endsWith("\n")));
  hl.dispose();
}

// dispose() durante la continuación: no escribe nada más.
{
  const out = [];
  const hl = new H.StreamHighlighter((s) => out.push(s), () => rules, () => false);
  hl.push(burst(8000));
  const n = out.length;
  hl.dispose();
  await sleep(30);
  assert.equal(out.length, n, "sin escrituras después de cerrar");
}

// Sin reglas (o pantalla completa): la ráfaga también va en trozos, sin cambiar el texto.
{
  const out = [];
  const hl = new H.StreamHighlighter((s) => out.push(s), () => [], () => false);
  const big = burst(6000);
  hl.push(big);
  assert.equal(out.join(""), big);
  assert.ok(out.length > 1 && out.every((s) => s.length <= 32 * 1024), `trozos (${out.length})`);
  hl.dispose();
}

// Control de flujo: cada aviso de push() se cumple una vez, en orden, y recién cuando todo su texto
// ya se escribió (y la escritura se procesó). Se cuenta la entrada, no el texto con colores.
{
  const { ackBatcher, ACK_BATCH } = await import("../../src/lib/outputAck.ts");
  // xterm simulado: procesa las escrituras en orden, en otra tarea, y luego llama su callback.
  const fakeTerm = () => {
    const out = [];
    const queue = [];
    let busy = false;
    const pump = () => {
      busy = false;
      for (const [s, cb] of queue.splice(0)) {
        out.push(s);
        cb?.();
      }
    };
    return {
      out,
      write: (s, cb) => {
        queue.push([s, cb]);
        if (!busy) (busy = true), setTimeout(pump, 0);
      },
    };
  };
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  const pieces = ["", "a", "\r\n", "core-sw01#", "\x1b[K", "s", "Gi1/0/1 down\r\n", "%LINK-3-UPDOWN: x\r\n"];
  for (const withRules of [true, false]) {
    for (let round = 0; round < 30; round++) {
      const t = fakeTerm();
      const hl = new H.StreamHighlighter(t.write, () => (withRules ? rules : []), () => false);
      const sent = [];
      const done = [];
      let all = "";
      const n = 20 + rnd(60);
      for (let i = 0; i < n; i++) {
        const k = rnd(10);
        const text = k < 7 ? pieces[rnd(pieces.length)] : k < 9 ? burst(1 + rnd(400), String(i)) : burst(3000 + rnd(3000), String(i));
        all += text;
        sent.push(all.length);
        const at = i;
        hl.push(text, () => {
          // Todo el texto hasta este push ya llegó a la terminal, en orden.
          const seen = strip(t.out.join(""));
          assert.ok(seen.length >= sent[at] && seen.startsWith(all.slice(0, sent[at])), `aviso ${at} antes de su texto`);
          done.push(at);
        });
        if (rnd(4) === 0) await sleep(rnd(3));
      }
      for (let i = 0; i < 500 && done.length < n; i++) await sleep(2);
      assert.deepEqual(done, [...Array(n).keys()], `avisos completos y en orden (reglas: ${withRules})`);
      assert.equal(strip(t.out.join("")), all, "mismo texto");
      hl.dispose();
    }
  }
  // Un fragmento vacío (solo parte de un carácter UTF-8) se confirma detrás de lo anterior.
  {
    const t = fakeTerm();
    const hl = new H.StreamHighlighter(t.write, () => rules, () => false);
    const order = [];
    hl.push("show run\r\n", () => order.push(1));
    hl.push("", () => order.push(2));
    await sleep(5);
    assert.deepEqual(order, [1, 2]);
    hl.dispose();
  }
  // Una línea retenida (prompt sin salto) no se confirma hasta escribirse.
  {
    const t = fakeTerm();
    const hl = new H.StreamHighlighter(t.write, () => rules, () => false);
    let ok = false;
    hl.push("Building configuration...", () => (ok = true));
    await sleep(2);
    assert.equal(ok, false, "retenida: aún no se confirma");
    await sleep(30);
    assert.equal(ok, true, "se confirma al escribirse");
    hl.dispose();
  }
  // dispose(): los avisos pendientes no se cumplen.
  {
    const t = fakeTerm();
    const hl = new H.StreamHighlighter(t.write, () => rules, () => false);
    let called = 0;
    hl.push(burst(20000), () => called++);
    hl.dispose();
    await sleep(30);
    assert.equal(called, 0);
  }
  // Lotes: se envía al juntar ACK_BATCH; la suma enviada más lo pendiente es exacta.
  {
    const sent = [];
    const a = ackBatcher((n) => sent.push(n));
    let total = 0;
    for (let i = 0; i < 5000; i++) {
      const n = 1 + ((i * 7919) % 70000);
      total += n;
      a.add(n);
    }
    assert.ok(sent.length > 10 && sent.every((n) => n >= ACK_BATCH));
    assert.equal(sent.reduce((x, y) => x + y, 0) + a.pending, total);
    assert.ok(a.pending < ACK_BATCH);
    // Debe quedar bajo la marca baja del backend (512 KB) para que lo no enviado nunca pause.
    assert.ok(ACK_BATCH < 512 * 1024);
  }
}

console.log("hlStream: ok");
