// Notas frente a cambios externos (append_note de un agente, guardado de CLI Lab):
// `node scripts/tests/noteSync.test.mjs`. El autoguardado nunca pisa lo de afuera ni descarta lo local.
import assert from "node:assert/strict";

const S = await import("../../src/lib/noteSync.ts");
const base = "Gi1/0/1 va al core\n";
const add = "Gi1/0/2 va al borde\n";

// Sin cambios locales: se recarga lo del disco.
assert.deepEqual(S.reconcileNote(base, null, base + add, add), { content: base + add, save: false });
// Cambios locales sin guardar y el agente agregó al final: se unen ambos y se guarda.
const local = base + "nota del usuario";
const r = S.reconcileNote(base, local, base + add, add);
assert.equal(r.save, true);
assert.ok(r.content.includes("nota del usuario") && r.content.endsWith(add), r.content);
assert.equal(r.keepLocal, undefined);
// Un guardado de Notas en vuelo pisó lo agregado (el disco quedó igual a lo que escribió Notas): se vuelve a agregar.
const lost = S.reconcileNote(local, null, local, add);
assert.equal(lost.save, true);
assert.ok(lost.content.endsWith(add) && lost.content.startsWith(local));
// Ya estaba agregado: no se duplica.
assert.deepEqual(S.reconcileNote(base + add, null, base + add, add), { content: base + add, save: false });
// Otro cambio (CLI Lab reemplazó la nota) con cambios locales: queda el disco y lo local se guarda aparte.
const other = S.reconcileNote(base, local, "show version\n");
assert.deepEqual(other, { content: "show version\n", save: false, keepLocal: local });
// Cambios locales iguales a la base cuentan como sin cambios.
assert.deepEqual(S.reconcileNote(base, base, "otra cosa\n"), { content: "otra cosa\n", save: false });
// Nombres que se prueban para la copia (se crean sin reemplazar: el primero libre).
assert.deepEqual([1, 2, 3].map((i) => S.keepLocalName("red", i)), ["red (sin guardar)", "red (sin guardar) 2", "red (sin guardar) 3"]);
console.log("noteSync: OK");

// ---------- N3: conciliación serializada en el panel (con un panel simulado) ----------
function panel(disk, opts = {}) {
  const st = { disk: { ...disk }, open: "red", base: { red: disk.red }, pending: null, shown: disk.red, held: 0, notices: [], failCreate: opts.failCreate, failSave: false };
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const io = {
    isOpen: (n) => n === st.open,
    hold: (on) => (st.held += on ? 1 : -1),
    settled: tick,
    read: async (n) => (await tick(), st.disk[n]),
    base: (n) => st.base[n],
    setBase: (n, t) => (st.base[n] = t),
    pending: (n) => (st.pending && st.pending.name === n ? st.pending.content : null),
    show: (n, c, p) => ((st.shown = c), (st.pending = p ? { name: n, content: c } : null)),
    save: async (n, c) => (await tick(), st.failSave ? false : ((st.disk[n] = c), (st.base[n] = c), true)),
    create: async (n, c) => (await tick(), st.failCreate ? "sin espacio" : n in st.disk ? "exists" : ((st.disk[n] = c), true)),
    notice: (m) => st.notices.push(m),
  };
  // El usuario escribe: queda pendiente (el autoguardado está en pausa durante la conciliación).
  const type = (text) => ((st.shown = text), (st.pending = { name: "red", content: text }));
  return { st, io, type };
}
{
  // Dos avisos seguidos con cambios locales: el segundo no devuelve el editor al disco sin lo local.
  const { st, io, type } = panel({ red: "a\n" });
  type("a\nlocal\n");
  const q = S.externalSyncQueue(io);
  st.disk.red = "a\nagente\n";
  const p1 = q("red", "agente\n");
  const p2 = q("red");
  await Promise.all([p1, p2]);
  assert.ok(st.shown.includes("local") && st.shown.includes("agente"), st.shown);
  assert.equal(st.disk.red, st.shown, "se guardó la unión");
  assert.equal(st.held, 0);
}
{
  // Sin cola (dos manejadores a la vez), el error que se corrige: lo local se perdía. Con la cola, no.
  const { st, io, type } = panel({ red: "a\n", "red (sin guardar)": "otra copia\n" });
  type("a\nlocal\n");
  st.disk.red = "reemplazada por CLI Lab\n";
  const q = S.externalSyncQueue(io);
  await Promise.all([q("red"), q("red")]);
  assert.equal(st.shown, "reemplazada por CLI Lab\n");
  // La copia no pisa una existente: va al siguiente nombre libre.
  assert.equal(st.disk["red (sin guardar)"], "otra copia\n");
  assert.equal(st.disk["red (sin guardar) 2"], "a\nlocal\n");
  assert.match(st.notices.join(" "), /sin guardar\) 2/);
}
{
  // Si no se puede guardar la copia, lo local queda en el editor como pendiente y se avisa.
  const { st, io, type } = panel({ red: "a\n" }, { failCreate: true });
  type("a\nlocal\n");
  st.disk.red = "otra cosa\n";
  await S.externalSyncQueue(io)("red");
  assert.equal(st.shown, "a\nlocal\n");
  assert.deepEqual(st.pending, { name: "red", content: "a\nlocal\n" });
  assert.match(st.notices.at(-1), /no se pudieron guardar aparte/);
  assert.equal(st.disk.red, "otra cosa\n", "no se pisa lo de afuera sin que el usuario guarde");
}
{
  // Si no se puede guardar la unión, queda pendiente en el editor.
  const { st, io, type } = panel({ red: "a\n" });
  type("a\nlocal\n");
  st.disk.red = "a\nagente\n";
  st.failSave = true;
  await S.externalSyncQueue(io)("red", "agente\n");
  assert.ok(st.pending && st.pending.content.includes("local") && st.pending.content.includes("agente"));
}
console.log("noteSync (cola): OK");
