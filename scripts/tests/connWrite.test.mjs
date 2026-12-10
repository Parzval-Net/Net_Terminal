// Escritura ordenada por conexión (src/lib/connWrite.ts): `node scripts/tests/connWrite.test.mjs`.
// Con `write` async en el backend, dos invoke seguidos podían terminar en otro orden ("vlan 12" se
// convertía en "vlan 21"). La cola deja a lo más una escritura en vuelo por conexión.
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

const { writeConn } = await import("../../src/lib/connWrite.ts");

/** Backend falso: registra lo recibido y termina cada llamada cuando la prueba quiere. */
function backend() {
  const started = [];
  const pending = [];
  const send = (id, data) =>
    new Promise((resolve, reject) => {
      started.push([id, data]);
      pending.push({ resolve, reject });
    });
  return { started, pending, send };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// Sin la cola, el backend podía aplicar "2" antes que "1". Con ella, "2" no sale hasta que termina
// "1", aunque el backend esté listo antes, y lo tecleado mientras tanto sale junto y en orden.
{
  const b = backend();
  const done = [];
  writeConn("c1", "vlan 1", b.send).then(() => done.push("a"));
  // La primera escritura sale sin esperar (latencia cero por tecla).
  assert.deepEqual(b.started, [["c1", "vlan 1"]]);
  writeConn("c1", "2", b.send).then(() => done.push("b"));
  writeConn("c1", "\r", b.send).then(() => done.push("c"));
  await tick();
  assert.equal(b.started.length, 1, "una sola escritura en vuelo por conexión");
  b.pending[0].resolve();
  await tick();
  assert.deepEqual(b.started[1], ["c1", "2\r"], "lo que llegó mientras tanto sale junto y en orden");
  b.pending[1].resolve();
  await tick();
  assert.deepEqual(done, ["a", "b", "c"]);
  assert.equal(b.started.map(([, d]) => d).join(""), "vlan 12\r");
}

// Conexiones distintas no se esperan entre sí.
{
  const b = backend();
  writeConn("x", "a", b.send);
  writeConn("y", "b", b.send);
  assert.deepEqual(b.started, [["x", "a"], ["y", "b"]]);
  b.pending.forEach((p) => p.resolve());
  await tick();
}

// Un error rechaza a quienes iban en esa escritura y la cola sigue con lo siguiente.
{
  const b = backend();
  const p1 = writeConn("e", "uno", b.send);
  const p2 = writeConn("e", "dos", b.send);
  b.pending[0].reject(new Error("Sesión no conectada"));
  await assert.rejects(p1, /no conectada/);
  await tick();
  assert.deepEqual(b.started[1], ["e", "dos"]);
  b.pending[1].resolve();
  await p2;
  // Un envío que falla al llamarse (sin backend) también rechaza y no deja la cola trabada.
  await assert.rejects(
    writeConn("e", "x", () => {
      throw new Error("sin IPC");
    }),
    /sin IPC/,
  );
  const ok = backend();
  const p3 = writeConn("e", "tres", ok.send);
  assert.deepEqual(ok.started, [["e", "tres"]]);
  ok.pending[0].resolve();
  await p3;
}

// Muchas teclas con respuestas en desorden simulado: el texto llega completo y en orden.
{
  const b = backend();
  const typed = "interface Gi0/1\rswitchport access vlan 120\r";
  for (const ch of typed) writeConn("k", ch, b.send);
  for (let i = 0; i < 100 && b.pending.some((p) => !p.done); i++) {
    for (const p of b.pending) if (!p.done) (p.done = true), p.resolve();
    await tick();
  }
  assert.equal(b.started.map(([, d]) => d).join(""), typed);
  assert.ok(b.started.length <= 3, `ráfaga agrupada: ${b.started.length} escrituras`);
}

// Ninguna otra parte de la interfaz escribe a la conexión por fuera de la cola.
{
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("../../src", import.meta.url));
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const offenders = walk(root).filter((f) => /\.tsx?$/.test(f) && !f.endsWith("connWrite.ts") && /invoke(<[^>]*>)?\(\s*["'`]write["'`]/.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, [], "escrituras directas con invoke(\"write\")");
}

console.log("connWrite: OK");
