// Pruebas de la cola entre el canal y xterm: `node scripts/tests/outputQueue.test.mjs` (Node 22.15+).
// Una ráfaga entregada de golpe (webview restaurado tras estar suspendido) nunca supera el tope interno
// de xterm: se escribe por tramos y, si la cola pasa su tope, se omite lo más antiguo con una marca.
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
globalThis.window ??= globalThis;

const { OutputQueue, omittedNote } = await import("../../src/lib/outputAck.ts");
const H = await import("../../src/lib/highlight.ts");

/** xterm simulado: como el real, lanza «write data discarded» con más de 50 MB pendientes y procesa en otra tarea. */
function fakeXterm(perTick = 4 << 20) {
  const t = { pending: 0, maxPending: 0, out: [], queue: [], busy: false };
  const tick = () => {
    let budget = perTick;
    while (t.queue.length && budget > 0) {
      const { data, cb } = t.queue.shift();
      t.pending -= data.length;
      budget -= data.length;
      t.out.push(data);
      cb?.();
    }
    if (t.queue.length) setImmediate(tick);
    else t.busy = false;
  };
  t.write = (data, cb) => {
    if (t.pending > 50_000_000) throw new Error("write data discarded, use flow control to avoid losing data");
    t.pending += data.length;
    t.maxPending = Math.max(t.maxPending, t.pending);
    t.queue.push({ data, cb });
    if (!t.busy) {
      t.busy = true;
      setImmediate(tick);
    }
  };
  t.idle = async () => {
    while (t.busy) await new Promise((r) => setImmediate(r));
  };
  return t;
}

/** Bloques de 64 KB con líneas numeradas. */
function blocks(totalMb) {
  const out = [];
  let n = 0;
  const target = totalMb << 20;
  let size = 0;
  while (size < target) {
    let s = "";
    while (s.length < 64 * 1024) s += `seq ${String(n++).padStart(9, "0")} GigabitEthernet1/0/1 is up, line protocol is up\r\n`;
    out.push(s);
    size += s.length;
  }
  return { out, lines: n, size };
}

/** Números de línea de la salida, en orden, y las marcas encontradas. */
function parse(text) {
  const nums = [];
  let notes = 0;
  for (const line of text.split("\n")) {
    const m = /seq (\d{9}) /.exec(line);
    if (m) nums.push({ n: Number(m[1]), afterNote: false });
    else if (line.includes("salida omitida en pantalla")) {
      notes++;
      nums.push({ note: true });
    }
  }
  return { nums, notes };
}

const burst = blocks(80);

// Sin la cola (como antes: cada mensaje del canal directo a xterm), la ráfaga hace que xterm descarte.
{
  const x = fakeXterm();
  assert.throws(() => {
    for (const b of burst.out) x.write(b);
  }, /discarded/);
}

// Con la cola: ninguna excepción, la marca visible, el orden intacto y todo confirmado (procesado u omitido).
for (const withHl of [false, true]) {
  const x = fakeXterm();
  let write = (s, done) => x.write(s, done);
  let hl = null;
  if (withHl) {
    const rules = H.compile(H.effectiveRules({ enabled: true, schemes: ["cisco", "common"], custom: [] }));
    hl = new H.StreamHighlighter((s, done) => x.write(s, done), () => rules, () => false);
    write = (s, done) => hl.push(s, done);
  }
  const q = new OutputQueue(write, () => true);
  let acked = 0;
  for (const b of burst.out) q.push(b, b.length, (n) => (acked += n));
  let ended = false;
  q.then(() => (ended = true));
  for (let i = 0; i < 20000 && !(ended && acked === burst.size); i++) await new Promise((r) => setTimeout(r, 1));
  await x.idle();
  hl?.flush();
  await x.idle();
  assert.ok(ended, "el aviso final debía correr");
  assert.equal(acked, burst.size, "todo se confirma: lo procesado y lo omitido");
  // La ventana cuenta caracteres de entrada; el resaltado agrega códigos de color (hasta ~1,5x).
  assert.ok(x.maxPending < 8 << 20, `xterm con a lo más la ventana pendiente (${x.maxPending})`);
  const text = x.out.join("").replace(/\x1b\[[0-9;]*m/g, "");
  const { nums, notes } = parse(text);
  assert.equal(notes, 1, `una sola marca (hl=${withHl})`);
  assert.ok(text.includes("; está completa en el log"), "con log activo la marca lo dice");
  // Orden: crecientes de a uno, con un solo salto justo en la marca; termina en la última línea.
  let prev = -1;
  let gaps = 0;
  let afterNote = false;
  for (const e of nums) {
    if (e.note) {
      afterNote = true;
      continue;
    }
    if (e.n !== prev + 1) {
      assert.ok(afterNote && gaps === 0, `salto fuera de la marca en ${prev} -> ${e.n}`);
      gaps++;
    }
    afterNote = false;
    prev = e.n;
  }
  assert.equal(prev, burst.lines - 1, "termina en la última línea recibida");
  q.dispose();
  hl?.dispose();
}

// Lo que no supera el tope pasa completo, sin marca; `then` corre después de entregar lo anterior a la
// terminal y antes de lo que sigue (la terminal procesa en el orden de entrega).
{
  const x = fakeXterm(256 * 1024);
  const calls = [];
  const q = new OutputQueue((s, done) => {
    calls.push(s.length);
    x.write(s, done);
  });
  const small = blocks(6);
  q.push(small.out[0], small.out[0].length, () => {});
  q.then(() => calls.push("then"));
  for (const b of small.out.slice(1)) q.push(b, b.length, () => {});
  await new Promise((r) => setTimeout(r, 50));
  await x.idle();
  const text = x.out.join("");
  assert.equal(text, small.out.join(""), "completo y en orden");
  assert.deepEqual(calls.slice(0, 2), [small.out[0].length, "then"], "`then` justo después de lo anterior");
  assert.equal(calls.length, small.out.length + 1);
}

// Omisión con avisos en medio: cada tramo omitido tiene su marca, detrás del aviso que lo separa.
{
  const written = [];
  const q = new OutputQueue((s) => written.push(s), () => false, 10, 100);
  // Nada se procesa (sin callback): todo queda en cola salvo la ventana.
  q.push("a".repeat(20), 20, () => {});
  for (let i = 0; i < 6; i++) q.push("b".repeat(20), 20, () => {});
  q.then(() => written.push("<fin>"));
  for (let i = 0; i < 6; i++) q.push("c".repeat(20), 20, () => {});
  assert.equal(written.length, 1, "solo la ventana en vuelo");
  assert.ok(q.size <= 100, `cola acotada (${q.size})`);
  q.dispose();
}

assert.equal(omittedNote(1, false), "\x18\x1b[0m\r\n\x1b[2m… salida omitida en pantalla: 1 KB\x1b[0m\r\n");
assert.ok(omittedNote(5 * 1048576 + 300 * 1024, true).includes("pantalla: 5,3 MB; está completa en el log"));

console.log("outputQueue: OK");
