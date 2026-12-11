// Reconexión automática (src/lib/reconnect.ts): `node scripts/tests/reconnect.test.mjs`. No se
// reintenta tras un fin normal ni tras un `exit` deliberado; ante la duda, se reintenta. Nombres ficticios.
import assert from "node:assert/strict";

const R = await import("../../src/lib/reconnect.ts");

const T0 = 1_000_000;

// Comando de salida como última línea, armado con lo escrito en varias escrituras.
R.noteSent("a", "show ver", T0);
R.noteSent("a", "\r", T0);
assert.equal(R.lastExit("a"), null);
R.noteSent("a", "ex", T0 + 1);
R.noteSent("a", "x\x7fit\r\n", T0 + 2);
assert.equal(R.lastExit("a"), T0 + 2, "retroceso y CR LF");
R.noteSent("a", "\r", T0 + 3);
assert.equal(R.lastExit("a"), T0 + 2, "un Enter vacío no la reemplaza");
R.noteSent("a", "logout\x15conf t\r", T0 + 4);
assert.equal(R.lastExit("a"), null, "Ctrl+U borra la línea");
R.noteSent("a", "\x1b[Aquit\x1bOP\r", T0 + 5);
assert.equal(R.lastExit("a"), T0 + 5, "flechas y teclas de función no son texto");
R.noteSent("a", "  EXIT  \r", T0 + 6);
assert.equal(R.lastExit("a"), T0 + 6, "mayúsculas y espacios");
for (const line of ["exits", "exit now", "e xit", "show exit", "quitx\x7f", "exitxy\x7f\x7f", "logo"]) {
  R.noteSent("a", `${line}\r`, T0 + 7);
  const deliberate = line.startsWith("quitx") || line.startsWith("exitxy") || line === "logo";
  assert.equal(R.lastExit("a"), deliberate ? T0 + 7 : null, JSON.stringify(line));
}
R.noteSent("b", "\x04", T0);
assert.equal(R.lastExit("b"), T0, "Ctrl+D en línea vacía");
assert.equal(R.lastExit("nunca"), null);
// Un `exit` al final de un bloque pegado (configuración que corta la gestión) no es una salida deliberada.
R.noteSent("p", "interface Vlan1\r ip address 192.0.2.1 255.255.255.0\rexit\r", T0);
assert.equal(R.lastExit("p"), null, "exit dentro de un pegado");

// No se guarda lo tecleado (tras `enable` suele ser una contraseña), ni en la línea en curso ni al enviarla.
R.noteSent("s", "enable\r", T0);
R.noteSent("s", "Clave-Ficticia-2026", T0);
assert.ok(!JSON.stringify(R.tapState("s")).includes("Clave"), "línea en curso sin texto");
R.noteSent("s", "\r", T0);
R.noteSent("s", "exitosa-Clave", T0);
const st = JSON.stringify(R.tapState("s"));
assert.ok(!/Clave|osa|enable/.test(st), `sin texto: ${st}`);
assert.equal(R.lastSent, undefined, "ya no se expone la última línea");

const tail = "core-sw01#exit\r\n";
const W = R.EXIT_WINDOW_MS;
assert.ok(W >= 3000 && W <= 5000, "ventana de pocos segundos desde el Enter");
// SSH o shell local con código 0: fin normal.
assert.equal(R.noRetryReason("Sesión finalizada", tail, null, T0), "normal");
// Caídas: se reintenta.
assert.equal(R.noRetryReason("Proceso terminado (código 255)", "Connection to 192.0.2.10 closed by remote host.", null, T0), null);
assert.equal(R.noRetryReason("Conexión perdida: Connection reset by peer", "", null, T0), null);
assert.equal(R.noRetryReason("Puerto desconectado: x", "", null, T0), null);
// `exit` recién enviado y cierre ordenado: no se reintenta.
for (const cmd of ["exit", "logout", "quit"]) {
  R.noteSent("x", `${cmd}\r`, T0);
  assert.equal(R.noRetryReason("Proceso terminado (código 1)", "", R.lastExit("x"), T0 + 2000), "exit", cmd);
}
assert.equal(R.noRetryReason("Conexión cerrada por el host remoto", "", T0, T0 + 2000), "exit", "Telnet: FIN tras exit");
// ssh 255 (gestión cortada, p. ej. tras pegar `interface Vlan1 / ip address … / exit`): siempre se reintenta.
assert.equal(R.noRetryReason("Proceso terminado (código 255)", "", T0, T0 + 1000), null, "255 tras exit");
// El `exit` de un submodo o de un salto anidado hecho antes no explica una caída posterior.
assert.equal(R.noRetryReason("Proceso terminado (código 1)", "", T0, T0 + W + 1), null, "exit viejo");
assert.equal(R.noRetryReason("Conexión cerrada por el host remoto", "", T0, T0 + W + 1), null, "FIN mucho después del exit");
// FIN sin exit reciente (reload, exec-timeout, servidor de consola que libera el puerto): se reintenta, como antes.
assert.equal(R.noRetryReason("Conexión cerrada por el host remoto", "", null, T0), null, "FIN sin exit");
assert.equal(R.noRetryReason("Conexión cerrada por el host remoto", "% Connection timed out; remote host not responding\r\n", null, T0), null);

// Llave del equipo cambiada: nunca se reintenta (ssh rechaza igual en cada intento), aunque el
// proceso salga con error; el aviso trae el remedio con el puerto cuando no es 22.
const changed =
  "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\r\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\nHost key verification failed.\r\n";
assert.equal(R.noRetryReason("Proceso terminado (código 255)", changed, null, T0), "hostkey");
assert.equal(R.noRetryReason("Proceso terminado (código 255)", "Host key verification failed.\r\n", T0, T0), "hostkey");
assert.match(R.hostKeyMessage("noc@192.0.2.10"), /ssh-keygen -R 192\.0\.2\.10»/);
assert.match(R.hostKeyMessage("192.0.2.10", 2222), /ssh-keygen -R \[192\.0\.2\.10\]:2222»/);
assert.match(R.hostKeyMessage("[2001:db8::1]", 22), /ssh-keygen -R 2001:db8::1»/);
assert.match(R.hostKeyMessage("sw-lab"), /no se reconecta solo/);

console.log("reconnect: OK");
