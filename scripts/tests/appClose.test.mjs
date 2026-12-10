// Confirmación al cerrar la app (src/lib/appClose.ts): `node scripts/tests/appClose.test.mjs`.
// Cuándo se pregunta y el acuse inmediato al backend, que deja salir a la segunda solicitud si la
// interfaz no responde. Nombres ficticios.
import assert from "node:assert/strict";

// IPC de Tauri simulado: registra las llamadas y guarda el manejador del evento.
const calls = [];
let deliver = null;
globalThis.window = {
  __TAURI_INTERNALS__: {
    transformCallback: (cb) => {
      deliver = cb;
      return 1;
    },
    invoke: async (cmd, args) => {
      calls.push([cmd, args]);
      return 1;
    },
  },
};

const A = await import("../../src/lib/appClose.ts");

const summary = (o = {}) => ({ total: 0, connected: [], local: 0, disconnected: 0, transfers: 0, quick: 0, logging: 0, ...o });
const idle = { servers: [], monitors: 0, jobs: 0, scripts: 0 };
const ui = { broadcast: false, lab: false };

// Sin nada activo: sale directo, con o sin "Confirmar al cerrar".
assert.equal(A.shouldAskOnQuit(summary({ local: 2, disconnected: 1, logging: 1 }), idle, ui, true), false);
assert.equal(A.shouldAskOnQuit(summary(), idle, ui, false), false);
// Algo activo con el ajuste encendido: pregunta.
const conn = [{ id: "t1", session: { name: "core-sw01", type: "ssh" } }];
assert.equal(A.shouldAskOnQuit(summary({ connected: conn }), idle, ui, true), true);
assert.equal(A.shouldAskOnQuit(summary({ transfers: 1 }), idle, ui, true), true);
assert.equal(A.shouldAskOnQuit(summary(), { ...idle, servers: ["tftp"] }, ui, true), true);
assert.equal(A.shouldAskOnQuit(summary(), { ...idle, monitors: 1 }, ui, true), true);
assert.equal(A.shouldAskOnQuit(summary(), { ...idle, jobs: 1 }, ui, true), true);
assert.equal(A.shouldAskOnQuit(summary(), { ...idle, scripts: 1 }, ui, true), true);
assert.equal(A.shouldAskOnQuit(summary(), idle, { broadcast: true, lab: false }, true), true);
assert.equal(A.shouldAskOnQuit(summary(), idle, { broadcast: false, lab: true }, true), true);
// Con el ajuste apagado no se pregunta por lo activo, pero sí por conexiones rápidas sin guardar.
assert.equal(A.shouldAskOnQuit(summary({ connected: conn }), { ...idle, servers: ["ftp"] }, ui, false), false);
assert.equal(A.shouldAskOnQuit(summary({ quick: 1 }), idle, ui, false), true);

// Escucha: acusa recibo antes de decidir; sin manejador (pantalla de desbloqueo) sale directo.
A.installAppClose();
A.installAppClose(); // una sola vez
await new Promise((r) => setTimeout(r, 0));
assert.equal(calls.filter(([c]) => c === "plugin:event|listen").length, 1);
assert.equal(typeof deliver, "function");
calls.length = 0;
deliver({ payload: { seq: 1, activity: idle } });
await new Promise((r) => setTimeout(r, 0));
assert.deepEqual(calls, [["app_close_ack", { seq: 1 }], ["app_quit", {}]]);

// Con manejador: acusa y le pasa la solicitud; no sale por su cuenta.
calls.length = 0;
const seen = [];
const off = A.setAppCloseHandler((req) => seen.push(req.seq));
deliver({ payload: { seq: 2, activity: idle } });
await new Promise((r) => setTimeout(r, 0));
assert.deepEqual(seen, [2]);
assert.deepEqual(calls, [["app_close_ack", { seq: 2 }]]);
// Un manejador que falla no deja la app sin poder cerrarse.
off();
A.setAppCloseHandler(() => {
  throw new Error("fallo al dibujar");
});
calls.length = 0;
deliver({ payload: { seq: 3, activity: idle } });
await new Promise((r) => setTimeout(r, 0));
assert.deepEqual(calls, [["app_close_ack", { seq: 3 }], ["app_quit", {}]]);
// Cancelar avisa al backend con el número de la solicitud.
calls.length = 0;
await A.cancelAppClose(3);
assert.deepEqual(calls, [["app_close_cancel", { seq: 3 }]]);

console.log("appClose: OK");
