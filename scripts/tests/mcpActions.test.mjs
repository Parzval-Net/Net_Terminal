// Acciones de agentes de IA (src/lib/mcpActions.ts y la fusión compartida de src/lib/topoRun.ts):
// plan de descubrimiento, fusión con la lógica del botón de Topología, comparación con un snapshot y
// preparación de procedimientos de CLI Lab: `node scripts/tests/mcpActions.test.mjs`.
// Datos ficticios con direcciones de documentación (RFC 5737).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith(".ts")) {
      for (const cand of [`${specifier}.ts`, `${specifier}/index.ts`]) {
        try {
          return next(cand, context);
        } catch {
          /* sigue con el siguiente candidato */
        }
      }
    }
    return next(specifier, context);
  },
});

const A = await import("../../src/lib/mcpActions.ts");
const U = await import("../../src/lib/topoRun.ts");
const T = await import("../../src/lib/topology.ts");
const L = await import("../../src/lib/cliLab.ts");
const H = await import("../../src/lib/hopRegistry.ts");
const { NO_SCOPE } = await import("../../src/lib/topoInsights.ts");

const EMPTY = { nodes: [], links: [] };
const session = (over = {}) => ({ id: "s1", name: "sw-a", type: "ssh", host: "192.0.2.1", port: 22, username: "", highlight: "cisco", ...over });
const tab = (over = {}) => ({ id: "tab1", session: session(), ...over });

/** Contexto simulado: una pestaña conectada y el diagrama en memoria. */
function ctx({ t = tab(), connected = true, topology = EMPTY, snapshots = [], modules = {}, sources = {} } = {}) {
  const state = { topology };
  return {
    state,
    settings: { modules, topoSources: sources, get topology() { return state.topology; }, topoSnapshots: snapshots },
    tabOf: (id) => (id === "c1" ? { tab: t, connected } : undefined),
    onTopo: (f) => {
      state.topology = f(state.topology);
    },
    scope: () => NO_SCOPE,
    oui: async () => () => undefined,
  };
}

const CDP = `sw-a#show cdp neighbors detail
-------------------------
Device ID: sw-b
Entry address(es):
  IP address: 192.0.2.2
Platform: cisco WS-C2960X,  Capabilities: Switch
Interface: GigabitEthernet1/0/1,  Port ID (outgoing port): GigabitEthernet0/1
-------------------------
Device ID: sw-c
Entry address(es):
  IP address: 192.0.2.3
Platform: cisco WS-C2960X,  Capabilities: Switch
Interface: GigabitEthernet1/0/2,  Port ID (outgoing port): GigabitEthernet0/1
sw-a#`;

// ---------- Plan: comandos de consulta del botón según fuentes, sin alternativas ni saltos ----------
{
  const c = ctx();
  const p = A.topologyPlan(c, { connection_id: "c1" });
  assert.equal(p.vendor, "cisco");
  assert.deepEqual(p.commands, [...T.NEIGHBOR_COMMANDS.cisco, ...T.PORT_COMMANDS.cisco], "sin ruteo ni MAC si esas fuentes están apagadas");
  const all = A.topologyPlan(ctx({ sources: { routing: true, mac: true } }), { connection_id: "c1" });
  assert.deepEqual(all.commands, U.agentDiscoveryPlan("cisco", { routing: true, mac: true, ports: true }));
  assert.ok(all.commands.includes(T.ADDRESS_COMMANDS.cisco) && all.commands.includes("show mac address-table"));
  // Cada plan cabe en el tope del backend (20) y son todas consultas de una línea.
  for (const v of ["cisco", "huawei", "juniper", "fortinet"]) {
    const cmds = U.agentDiscoveryPlan(v, { routing: true, mac: true, ports: true });
    assert.ok(cmds.length > 0 && cmds.length <= 20, v);
    assert.ok(cmds.every((x) => !/[\r\n|]/.test(x) && !/no-more/.test(x)), v);
  }
  // Rechazos: módulo apagado, pestaña desconectada, en solo lectura, local, desconocida o en un salto.
  assert.match(A.topologyPlan(ctx({ modules: { topology: false } }), { connection_id: "c1" }).error, /desactivado/);
  assert.match(A.topologyPlan(ctx({ connected: false }), { connection_id: "c1" }).error, /conectada/);
  assert.match(A.topologyPlan(ctx({ t: tab({ readOnly: true }) }), { connection_id: "c1" }).error, /solo lectura/);
  assert.match(A.topologyPlan(ctx({ t: tab({ session: session({ type: "local" }) }) }), { connection_id: "c1" }).error, /local/);
  assert.ok(A.topologyPlan(ctx(), { connection_id: "otra" }).error);
  H.setTopoTabGuard((id) => (id === "tab1" ? "Esa pestaña está en un equipo alcanzado por un salto" : undefined));
  assert.match(A.topologyPlan(ctx(), { connection_id: "c1" }).error, /salto/);
  H.setTopoTabGuard(null);
}

// ---------- Fusión: la misma del botón (mergeNeighbors con alcance) y un resumen ----------
{
  const c = ctx();
  const r = await A.topologyMerge(c, {
    connection_id: "c1",
    vendor: "cisco",
    results: [
      { cmd: "show cdp neighbors detail", out: CDP, cut: false },
      { cmd: "show lldp neighbors detail", out: "sw-a#show lldp neighbors detail\n% LLDP is not enabled\nsw-a#", cut: false },
      // Un comando fuera del plan no llega a los parsers.
      { cmd: "reload", out: "Device ID: sw-z", cut: false },
    ],
  });
  assert.equal(r.device, "sw-a");
  assert.equal(r.neighbors, 2);
  assert.deepEqual([...r.addedNodes].sort(), ["sw-a", "sw-b", "sw-c"]);
  assert.equal(r.addedLinks.length, 2);
  assert.ok(!c.state.topology.nodes.some((n) => n.name === "sw-z"));
  // Igual que fusionar a mano con la lógica del botón.
  const d = U.readAgentDiscovery("cisco", [{ cmd: "show cdp neighbors detail", out: CDP, cut: false }], { name: "sw-a" }, undefined);
  const m = U.discoveryMerge(EMPTY, { ...d.device, ip: "192.0.2.1" }, NO_SCOPE, 1);
  assert.deepEqual(c.state.topology.nodes.map((n) => n.id).sort(), m.after.nodes.map((n) => n.id).sort());
  // Una lectura cortada no da por retirado ningún enlace: se informa como parcial.
  const again = await A.topologyMerge(c, { connection_id: "c1", vendor: "cisco", results: [{ cmd: "show cdp neighbors detail", out: CDP.split("-------------------------\nDevice ID: sw-c")[0], cut: true }] });
  assert.equal(again.stale, 0);
  assert.ok(again.notes.some((n) => /parcial/.test(n)));
  // Prompt de otro fabricante: no se suma nada.
  const before = c.state.topology;
  const other = await A.topologyMerge(c, { connection_id: "c1", vendor: "cisco", results: [{ cmd: "show cdp neighbors detail", out: "<HW-1>show cdp neighbors detail\nError: Unrecognized command\n<HW-1>", cut: false }] });
  assert.match(other.error, /huawei/);
  assert.equal(c.state.topology, before);
  assert.match((await A.topologyMerge(c, { connection_id: "c1", vendor: "otro", results: [] })).error, /Fabricante/);
}

// ---------- Diff contra el último snapshot (o uno por nombre) ----------
{
  const old = { nodes: [{ id: "sw-a", name: "sw-a", x: 0, y: 0 }, { id: "sw-x", name: "sw-x", x: 0, y: 0 }], links: [] };
  const now = { nodes: [{ id: "sw-a", name: "sw-a", x: 0, y: 0 }, { id: "sw-b", name: "sw-b", x: 0, y: 0 }], links: [{ a: "sw-a", aPort: "Gi1/0/1", b: "sw-b", bPort: "Gi0/1", proto: "CDP" }] };
  const snaps = [{ name: "lunes", ts: 1, topo: EMPTY }, { name: "martes", ts: 2, topo: old }];
  const d = A.topologyDiff(ctx({ topology: now, snapshots: snaps }), {});
  assert.equal(d.snapshot, "martes");
  assert.deepEqual([d.addedNodes, d.removedNodes, d.addedLinks.length, d.removedLinks.length], [["sw-b"], ["sw-x"], 1, 0]);
  assert.equal(A.topologyDiff(ctx({ topology: now, snapshots: snaps }), { snapshot: "lunes" }).addedNodes.length, 2);
  assert.match(A.topologyDiff(ctx({ topology: now }), {}).error, /snapshots/);
  assert.match(A.topologyDiff(ctx({ topology: now, snapshots: snaps }), { snapshot: "no" }).error, /No existe/);
}

// ---------- Procedimientos: líneas y variables como CLI Lab ----------
const VLAN = "! Crea una VLAN\nconfigure terminal\nvlan {{vlan}}\n name {{nombre}}\nend\nwrite memory\n";
{
  const p = A.labParse(VLAN);
  assert.deepEqual(p.lines.map((l) => l.line), ["configure terminal", "vlan {{vlan}}", " name {{nombre}}", "end", "write memory"]);
  assert.deepEqual([p.vars, p.secretVars, p.total], [["vlan", "nombre"], [], 5]);
  assert.deepEqual(A.labParse("enable secret {{password}}").secretVars, ["password"]);
}
{
  const c = ctx();
  const r = A.labPrepare(c, { connection_id: "c1", text: VLAN, values: { vlan: "20", nombre: "voz" } });
  assert.deepEqual(r.lines.map((l) => l.line), ["configure terminal", "vlan 20", " name voz", "end", "write memory"]);
  assert.deepEqual(r.lines.map((l) => l.save), [false, false, false, false, true]);
  assert.ok(r.lines.every((l) => ["read", "change", "disruptive"].includes(l.risk)));
  // Mientras corre, la pestaña es de CLI Lab: no se inicia otro ni se mezcla un envío.
  assert.ok(L.isLabRunning() && L.labOwns("tab1") && !L.labOwns("tab2"));
  assert.match(A.labPrepare(c, { connection_id: "c1", text: VLAN, values: { vlan: "20", nombre: "voz" } }).error, /en curso/);
  await assert.rejects(L.runLab([], ["show clock"], {}), /agente/);
  // Solo la conexión que lo marcó lo libera.
  await A.answerAction("lab_done", { connection_id: "otra" }, c);
  assert.ok(L.isLabRunning());
  await A.answerAction("lab_done", { connection_id: "c1" }, c);
  assert.ok(!L.isLabRunning() && !L.labOwns("tab1"));
  // La marca vence sola por si el backend nunca avisa.
  L.markAgentLab("tab1", Date.now() - L.AGENT_LAB_MAX_MS - 1);
  assert.ok(!L.isLabRunning());
  L.clearAgentLab();
}
{
  const c = ctx();
  const prep = (values, text = VLAN) => A.labPrepare(c, { connection_id: "c1", text, values });
  assert.match(prep({ vlan: "20" }).error, /Falta.*nombre/);
  assert.match(prep({ vlan: "20", nombre: "voz", otra: "x" }).error, /desconocida/);
  assert.match(prep({ password: "x" }, "enable secret {{password}}").error, /secretas/);
  assert.match(prep({}, "! solo comentarios\n# nada\n").error, /no tiene comandos/);
  assert.match(A.labPrepare(ctx({ t: tab({ readOnly: true }) }), { connection_id: "c1", text: "show clock", values: {} }).error, /solo lectura/);
  assert.match(A.labPrepare(ctx({ connected: false }), { connection_id: "c1", text: "show clock", values: {} }).error, /conectada/);
  assert.ok(!L.isLabRunning(), "un rechazo no marca la pestaña");
  // Un valor con salto de línea agregaría una línea: lo rechaza el backend y, por si acaso, también aquí.
  for (const bad of ["20\nreload", "20\rreload", "20\u001b[2K", "20\u202e", 20]) assert.match(prep({ vlan: bad, nombre: "voz" }).error, /inválido/);
  assert.ok(!L.isLabRunning());
}

// ---------- Criterio de error y aviso a Notas ----------
{
  const c = ctx();
  assert.deepEqual(await A.answerAction("lab_error", { output: "sw-a#vlan 20x\n% Invalid input detected at '^' marker.\nsw-a#", cmd: "vlan 20x" }, c), { error: "% Invalid input detected at '^' marker." });
  assert.deepEqual(await A.answerAction("lab_error", { output: "sw-a#show clock\n10:00:00 UTC\nsw-a#", cmd: "show clock" }, c), { error: null });
  const saved = [];
  c.noteSaved = (n) => saved.push(n);
  assert.equal(await A.answerAction("note_saved", { name: "Ventana" }, c), true);
  assert.deepEqual(saved, ["Ventana"]);
  assert.equal(await A.answerAction("otra_cosa", {}, c), undefined);
}

console.log("mcpActions OK");
