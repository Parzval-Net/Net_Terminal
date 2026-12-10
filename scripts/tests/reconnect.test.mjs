// Reconexión automática (src/lib/reconnect.ts): `node scripts/tests/reconnect.test.mjs`. No se
// reintenta tras un fin normal ni tras un `exit` deliberado. Nombres ficticios.
import assert from "node:assert/strict";

const R = await import("../../src/lib/reconnect.ts");

const T0 = 1_000_000;

// Última línea enviada, armada con lo escrito en varias escrituras.
R.noteSent("a", "show ver", T0);
R.noteSent("a", "\r", T0);
assert.deepEqual(R.lastSent("a"), { line: "show ver", at: T0 });
R.noteSent("a", "ex", T0 + 1);
R.noteSent("a", "x\x7fit\r\n", T0 + 2);
assert.deepEqual(R.lastSent("a"), { line: "exit", at: T0 + 2 }, "retroceso y CR LF");
R.noteSent("a", "\r", T0 + 3);
assert.equal(R.lastSent("a").line, "exit", "un Enter vacío no la reemplaza");
R.noteSent("a", "logout\x15conf t\r", T0 + 4);
assert.equal(R.lastSent("a").line, "conf t", "Ctrl+U borra la línea");
R.noteSent("a", "\x1b[Aquit\x1bOP\r", T0 + 5);
assert.equal(R.lastSent("a").line, "quit", "flechas y teclas de función no son texto");
R.noteSent("b", "\x04", T0);
assert.equal(R.lastSent("b").line, "exit", "Ctrl+D en línea vacía");
assert.equal(R.lastSent("nunca"), null);

const tail = "core-sw01#exit\r\n";
// Fin normal informado por el backend: código 0 o cierre ordenado del equipo.
assert.equal(R.noRetryReason("Sesión finalizada", tail, null, T0), "normal");
assert.equal(R.noRetryReason("Conexión cerrada por el host remoto", "", null, T0), "normal");
// Caídas: se reintenta.
assert.equal(R.noRetryReason("Proceso terminado (código 255)", "Connection to 192.0.2.10 closed by remote host.", null, T0), null);
assert.equal(R.noRetryReason("Conexión perdida: Connection reset by peer", "", null, T0), null);
assert.equal(R.noRetryReason("Puerto desconectado: x", "", null, T0), null);
// `exit` enviado recién: no se reintenta aunque ssh salga con error.
for (const cmd of ["exit", "EXIT", "logout", "logo", "quit", "exi", "bye"])
  assert.equal(R.noRetryReason("Proceso terminado (código 1)", "", { line: cmd, at: T0 }, T0 + 2000), "exit", cmd);
assert.equal(R.noRetryReason("Proceso terminado (código 255)", "", { line: "show run", at: T0 }, T0 + 10), null);
// Un `exit` viejo (salir de un salto anidado hace rato) no explica una caída posterior.
assert.equal(R.noRetryReason("Proceso terminado (código 255)", "", { line: "exit", at: T0 }, T0 + R.EXIT_WINDOW_MS + 1), null);

// Llave del equipo cambiada: nunca se reintenta (ssh rechaza igual en cada intento), aunque el
// proceso salga con error; el aviso trae el remedio con el puerto cuando no es 22.
const changed =
  "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\r\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\nHost key verification failed.\r\n";
assert.equal(R.noRetryReason("Proceso terminado (código 255)", changed, null, T0), "hostkey");
assert.equal(R.noRetryReason("Proceso terminado (código 255)", "Host key verification failed.\r\n", { line: "exit", at: T0 }, T0), "hostkey");
assert.match(R.hostKeyMessage("noc@192.0.2.10"), /ssh-keygen -R 192\.0\.2\.10»/);
assert.match(R.hostKeyMessage("192.0.2.10", 2222), /ssh-keygen -R \[192\.0\.2\.10\]:2222»/);
assert.match(R.hostKeyMessage("[2001:db8::1]", 22), /ssh-keygen -R 2001:db8::1»/);
assert.match(R.hostKeyMessage("sw-lab"), /no se reconecta solo/);

console.log("reconnect: OK");
