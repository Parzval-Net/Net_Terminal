// Registro de promesas rechazadas sin manejar (src/lib/unhandled.ts): `node scripts/tests/unhandled.test.mjs`.
// Se registra el tipo y la ubicación, nunca el texto del error (puede traer datos de la sesión).
import assert from "node:assert/strict";

const U = await import("../../src/lib/unhandled.ts");

const secret = "ssh noc:S3cr3t@192.0.2.10 enable secret 5 $1$abc";
const e = new Error(secret);
e.stack = `Error: ${secret}\n    at connect (http://localhost:1420/src/components/TerminalView.tsx?t=123:612:15)\n    at run (x.js:1:1)`;
assert.equal(U.describeRejection(e), "Error en TerminalView.tsx:612:15");
const t = new TypeError(secret);
t.stack = `TypeError: ${secret}\nconnect@http://localhost/assets/index-abc.js:3:99`;
assert.equal(U.describeRejection(t), "TypeError en index-abc.js:3:99");
assert.equal(U.describeRejection(Object.assign(new Error(secret), { stack: undefined })), "Error");
// Valores que no son Error: solo el tipo.
assert.equal(U.describeRejection(secret), "string");
assert.equal(U.describeRejection({ password: secret }), "object");
assert.equal(U.describeRejection(null), "null");
assert.equal(U.describeRejection([secret]), "array");
assert.equal(U.describeRejection(undefined), "undefined");

// Instalado: registra sin el mensaje y evita que el navegador imprima el error completo.
const listeners = {};
const logged = [];
U.installUnhandledRejection({ addEventListener: (k, f) => (listeners[k] = f) }, (m) => logged.push(m));
let prevented = false;
listeners.unhandledrejection({ reason: e, preventDefault: () => (prevented = true) });
assert.equal(logged.length, 1);
assert.ok(!logged[0].includes("S3cr3t") && !logged[0].includes("192.0.2.10"), logged[0]);
assert.match(logged[0], /promesa rechazada sin manejar \(Error en TerminalView\.tsx:612:15\)/);
assert.ok(prevented);

console.log("unhandled: OK");
