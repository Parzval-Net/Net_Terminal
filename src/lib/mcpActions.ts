/**
 * Respuestas de la interfaz a las acciones de agentes de IA (servidor MCP): descubrir vecinos y
 * sumarlos a la topología, comparar con un snapshot, preparar procedimientos de CLI Lab y avisar que una
 * nota cambió. La lógica es la de la app (comandos y parsers de topology.ts, fusión de topoRun.ts,
 * líneas, plantillas, riesgo y criterio de error de CLI Lab); aquí solo se arma lo que el backend pide.
 *
 * Seguridad: el backend (mcp_tools.rs) vuelve a validar todo lo que se enviará o mostrará (una línea por
 * comando, sin control ni caracteres invisibles, topes), decide la aprobación y audita. Esta capa no
 * envía nada a los equipos ni escribe archivos; solo actualiza el diagrama con la fusión de siempre.
 * Se carga bajo demanda (useMcp.ts) para no sumar Topología al paquete principal.
 */
import { agentDiscoveryPlan, discoveryMerge, mergeSummary, readAgentDiscovery, type AgentRead } from "./topoRun";
import { diffTopology, isIpv4, isIpv6, sourceOn, type OuiLookup, type TopoLink, type TopoVendor, type Topology } from "./topology";
import { NO_SCOPE, TOPO_UI_KEY, parseScope, type TopoScope } from "./topoInsights";
import { discoveryIdentity, topoTabGuard } from "./hopTab";
import { vendorFor } from "./vendorFor";
import { claimTab, cliError, isSaveLine, labOwns, releaseClaim, scriptLines } from "./cliLab";
import { isBroadcastRunning } from "./broadcast";
import { computeRisk, type Risk } from "./packs";
import { fillTemplate, templateVars } from "./templateFill";
import { isSecretVar } from "./templateSecrets";
import { hasHidden } from "./hiddenChars";
import type { Settings } from "./settings";
import type { Tab } from "../types";

export interface ActionsCtx {
  settings: Pick<Settings, "modules" | "topoSources" | "topology" | "topoSnapshots">;
  /** Pestaña de una conexión del backend y si está conectada. */
  tabOf: (connId: string) => { tab: Tab; connected: boolean } | undefined;
  /** Actualiza el diagrama (la misma función que usa Topología). */
  onTopo: (f: (t: Topology) => Topology) => void;
  /** Alcance del descubrimiento (por defecto el elegido en el panel de Topología). */
  scope?: () => TopoScope;
  /** Datos OUI (por defecto se cargan bajo demanda, como en Topología). */
  oui?: () => Promise<OuiLookup>;
  /** Avisa a Notas que una nota cambió. */
  /** `appended`: el trozo exacto que agregó append_note (Notas lo une con cambios sin guardar). */
  noteSaved?: (name: string, appended?: string) => void;
}

const str = (v: unknown, max = 4096) => (typeof v === "string" ? v.slice(0, max) : "");
const VENDORS: TopoVendor[] = ["cisco", "huawei", "juniper", "fortinet"];
const TOPO_OFF = { error: "El módulo Topología está desactivado en Ajustes › Módulos: actívalo para usar esta herramienta" };

/** Alcance elegido en el panel de Topología (lo guarda Topología en el almacenamiento local, topoUi.ts). */
function storedScope(): TopoScope {
  try {
    return parseScope((JSON.parse(localStorage.getItem(TOPO_UI_KEY) ?? "null") as { scope?: unknown } | null)?.scope);
  } catch {
    return NO_SCOPE;
  }
}

/**
 * Pestaña donde un agente puede descubrir: conectada, de red, no en solo lectura, sin un CLI Lab u otra
 * acción de agente en curso y sin pasar por un salto de Topología (registro del módulo, aunque
 * Herramientas esté cerrada; con Topología abierta, también su chequeo de salto en curso y prompt).
 */
function discoveryTab(ctx: ActionsCtx, connId: string): { tab: Tab } | { error: string } {
  const t = ctx.tabOf(connId);
  if (!t || !t.connected) return { error: "La pestaña de esa conexión ya no está conectada" };
  if (t.tab.readOnly) return { error: "La pestaña está en solo lectura" };
  if (t.tab.session.type === "local") return { error: "La topología se descubre en equipos de red: la terminal local no aplica" };
  if (labOwns(t.tab.id)) return { error: "El CLI Lab u otra acción de un agente está usando esa pestaña: espera a que termine" };
  const why = topoTabGuard(t.tab.id);
  return why ? { error: why } : { tab: t.tab };
}

/** Plan de descubrimiento: fabricante según la sesión (como «Equipo» en Topología) y comandos de las fuentes activas. */
export function topologyPlan(ctx: ActionsCtx, args: Record<string, unknown>) {
  if (ctx.settings.modules.topology === false) return TOPO_OFF;
  const t = discoveryTab(ctx, str(args.connection_id, 128));
  if ("error" in t) return t;
  const vendor = vendorFor(t.tab.session.highlight) as TopoVendor;
  const src = ctx.settings.topoSources;
  return { vendor, commands: agentDiscoveryPlan(vendor, { routing: sourceOn(src, "routing"), mac: sourceOn(src, "mac"), ports: true }) };
}

/** Suma lo leído a la topología con la fusión del botón y devuelve el resumen para el agente. */
export async function topologyMerge(ctx: ActionsCtx, args: Record<string, unknown>) {
  if (ctx.settings.modules.topology === false) return TOPO_OFF;
  const t = discoveryTab(ctx, str(args.connection_id, 128));
  if ("error" in t) return t;
  const vendor = VENDORS.find((v) => v === args.vendor);
  if (!vendor) return { error: "Fabricante no válido" };
  const plan = new Set(agentDiscoveryPlan(vendor, { routing: true, mac: true, ports: true }));
  const reads: AgentRead[] = (Array.isArray(args.results) ? args.results : [])
    .slice(0, 64)
    .map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {}))
    .map((r) => ({ cmd: str(r.cmd, 512), out: str(r.out, 4 * 1024 * 1024), cut: r.cut === true }))
    // Solo comandos del plan de ese fabricante: nada más llega a los parsers.
    .filter((r) => plan.has(r.cmd));
  const needsOui = reads.some((r) => r.out && !r.cut) && sourceOn(ctx.settings.topoSources, "mac");
  const lookup = needsOui ? await (ctx.oui ?? (async () => (await import("./oui")).lookupOui))() : undefined;
  const session = t.tab.session;
  const tabName = t.tab.title?.trim() || session.name;
  const read = readAgentDiscovery(vendor, reads, { name: tabName }, lookup);
  if ("error" in read) return read;
  // Identidad como el botón sin ruta de salto (las pestañas en un salto ya se rechazaron): el nombre del
  // prompt y la IP de la sesión si es una dirección.
  const ip = session.host && (isIpv4(session.host) || isIpv6(session.host)) ? session.host : undefined;
  const who = discoveryIdentity({ name: tabName, host: ip, session, hasTabId: true }, undefined, read.device.name);
  const before = ctx.settings.topology;
  const m = discoveryMerge(before, { ...read.device, name: who.name, ip: who.ip }, ctx.scope?.() ?? storedScope(), Date.now());
  ctx.onTopo(m.apply);
  const sum = mergeSummary(before, m.after);
  const notes = [
    read.partial ? "Resultado parcial: una lectura se cortó; se sumó lo leído sin dar por retirado ningún enlace." : "",
    read.l2Off && !read.device.neighbors.length ? "CDP/LLDP no está habilitado en el equipo." : "",
    m.sc.skipped.length ? `${m.sc.skipped.length} vecinos quedaron fuera por el alcance del descubrimiento (panel de Topología).` : "",
    m.collisions.length ? `Nombres que se dibujan como un solo equipo: ${m.collisions.slice(0, 3).join("; ")}.` : "",
  ].filter(Boolean);
  return {
    device: m.shown,
    neighbors: read.device.neighbors.length,
    routing: read.device.routing.length,
    macPorts: read.device.macs ? Object.keys(read.device.macs).length : 0,
    addedNodes: sum.addedNodes.slice(0, 200),
    addedNodesTotal: sum.addedNodes.length,
    addedLinks: sum.addedLinks.slice(0, 200),
    addedLinksTotal: sum.addedLinks.length,
    stale: sum.stale,
    notes,
  };
}

/** Cambios respecto de un snapshot (por nombre o el más reciente), con `diffTopology` de la vista Snapshots. */
export function topologyDiff(ctx: ActionsCtx, args: Record<string, unknown>) {
  if (ctx.settings.modules.topology === false) return TOPO_OFF;
  const snaps = ctx.settings.topoSnapshots ?? [];
  if (!snaps.length) return { error: "No hay snapshots guardados: guarda uno en Herramientas › Topología › Snapshots para comparar" };
  const wanted = str(args.snapshot, 128).trim();
  const snap = wanted ? snaps.find((s) => s.name === wanted) : [...snaps].sort((a, b) => b.ts - a.ts)[0];
  if (!snap) return { error: "No existe un snapshot con ese nombre (snapshots lista los disponibles)" };
  const now = ctx.settings.topology;
  const d = diffTopology(snap.topo, now);
  const name = (id: string) => now.nodes.find((n) => n.id === id)?.name ?? snap.topo.nodes.find((n) => n.id === id)?.name ?? id;
  const link = (l: TopoLink) => ({ a: name(l.a), aPort: l.aPort, b: name(l.b), bPort: l.bPort, proto: l.proto });
  return {
    snapshot: snap.name,
    ts: snap.ts,
    snapshots: snaps.slice(0, 100).map((s) => ({ name: s.name, ts: s.ts })),
    addedNodes: d.addedNodes.map(name),
    removedNodes: d.removedNodes.map((n) => n.name),
    addedLinks: d.addedLinks.map(link),
    removedLinks: d.removedLinks.map(link),
  };
}

/** Un procedimiento leído como CLI Lab: líneas sin comentarios con su riesgo y variables de plantilla. */
export function labParse(text: string) {
  const vars = templateVars(text);
  const lines = scriptLines(text);
  return { lines: lines.slice(0, 51).map((line) => ({ line, risk: computeRisk(line) as Risk })), total: lines.length, vars, secretVars: vars.filter(isSecretVar) };
}

/**
 * Prepara un procedimiento para un agente: variables completas, conocidas y no secretas; texto ya
 * sustituido como lo hace CLI Lab (`scriptLines(fillTemplate(...))`), con el riesgo de cada línea y si es
 * un comando de guardado (sus preguntas se confirman, como en CLI Lab). No toma la pestaña: eso pasa
 * después de la aprobación (`tab_claim`).
 */
export function labPrepare(ctx: ActionsCtx, args: Record<string, unknown>) {
  const t = ctx.tabOf(str(args.connection_id, 128));
  if (!t || !t.connected) return { error: "La pestaña de esa conexión ya no está conectada" };
  if (t.tab.readOnly) return { error: "La pestaña está en solo lectura" };
  if (labOwns(t.tab.id)) return { error: "El CLI Lab u otra acción de un agente está usando esa pestaña: espera a que termine" };
  // Un salto de Topología (en curso o ya hecho) deja la pestaña en otro equipo que el que muestra el diálogo.
  const hop = topoTabGuard(t.tab.id);
  if (hop) return { error: hop };
  const text = str(args.text, 64 * 1024);
  const vars = templateVars(text);
  const secret = vars.filter(isSecretVar);
  if (secret.length) return { error: `El procedimiento usa variables secretas (${secret.join(", ")}): ejecútalo desde CLI Lab` };
  const raw = args.values && typeof args.values === "object" && !Array.isArray(args.values) ? (args.values as Record<string, unknown>) : {};
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!vars.includes(k)) return { error: `Variable desconocida en el procedimiento: ${k.slice(0, 64)}` };
    // Una línea por valor: el backend ya lo validó; aquí se repite por si acaso (un salto agregaría una línea).
    if (typeof v !== "string" || hasHidden(v)) return { error: `Valor inválido para ${k.slice(0, 64)}: una sola línea, sin caracteres de control` };
    values[k] = str(v, 256);
  }
  const missing = vars.filter((v) => !values[v]?.trim());
  if (missing.length) return { error: `Falta el valor de: ${missing.join(", ")}` };
  const lines = scriptLines(fillTemplate(text, values));
  if (!lines.length) return { error: "El procedimiento no tiene comandos (las líneas con !, # o // son comentarios)" };
  return { lines: lines.map((line) => ({ line, risk: computeRisk(line), save: isSaveLine(line) })) };
}

/**
 * Toma la pestaña de una conexión para una acción ya aprobada (`purpose`: "lab" o "topology") con el
 * token de esa solicitud. Se revisa de nuevo lo que pudo cambiar mientras el usuario decidía, para los
 * dos propósitos: solo lectura, difusión, CLI Lab u otra acción de agente, y saltos de Topología en
 * curso o ya hechos (un salto escribiendo una credencial se mezclaría con las líneas). Falla cerrado.
 * Los scripts en curso los revisa Rust (`host.busy`) antes de pedir la toma.
 */
export function tabClaim(ctx: ActionsCtx, args: Record<string, unknown>) {
  const token = str(args.token, 64);
  const t = ctx.tabOf(str(args.connection_id, 128));
  if (!t || !t.connected) return { error: "La pestaña de esa conexión ya no está conectada" };
  if (t.tab.readOnly) return { error: "La pestaña está en solo lectura" };
  if (isBroadcastRunning()) return { error: "Hay un envío a varias sesiones en curso: espera a que termine" };
  const hop = topoTabGuard(t.tab.id);
  if (hop) return { error: hop };
  if (args.purpose !== "lab") {
    const d = discoveryTab(ctx, str(args.connection_id, 128));
    if ("error" in d) return d;
  }
  const why = claimTab(token, t.tab.id);
  return why ? { error: why } : true;
}

/** Respuesta a una consulta de acciones; undefined si el tipo no es de esta capa. */
export async function answerAction(kind: string, args: Record<string, unknown>, ctx: ActionsCtx): Promise<unknown> {
  switch (kind) {
    case "topology_plan":
      return topologyPlan(ctx, args);
    case "topology_merge":
      return topologyMerge(ctx, args);
    case "topology_diff":
      return topologyDiff(ctx, args);
    case "lab_parse":
      return (Array.isArray(args.procedures) ? args.procedures : []).slice(0, 50).map((p) => labParse(str((p as Record<string, unknown>)?.text, 64 * 1024)));
    case "lab_prepare":
      return labPrepare(ctx, args);
    case "lab_error":
      return { error: cliError(str(args.output, 4 * 1024 * 1024), str(args.cmd, 4096)) };
    case "tab_claim":
      return tabClaim(ctx, args);
    case "tab_release":
      releaseClaim(str(args.token, 64));
      return true;
    case "note_saved":
      ctx.noteSaved?.(str(args.name, 128), typeof args.appended === "string" ? args.appended : undefined);
      return true;
    default:
      return undefined;
  }
}

