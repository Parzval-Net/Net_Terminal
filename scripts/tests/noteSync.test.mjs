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
// Nombre libre para la copia.
const taken = new Set(["red (sin guardar)", "red (sin guardar) 2"]);
assert.equal(S.keepLocalName("red", (n) => taken.has(n)), "red (sin guardar) 3");
assert.equal(S.keepLocalName("lab", () => false), "lab (sin guardar)");
console.log("noteSync: OK");
