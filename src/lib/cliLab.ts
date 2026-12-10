/**
 * CLI Lab: script multilínea que se ejecuta línea a línea en una o varias sesiones, leyendo la
 * respuesta de cada comando antes de seguir (idea tomada del CLI Code Lab de FortiOS 8.0).
 * Estado global mínimo, como la difusión: el resultado sigue disponible al cerrar la ventana.
 */
import { useSyncExternalStore } from "react";
import type { DeviceResult } from "./deviceRun";
import { commandError, isPrompt, plainCli } from "./cliText";
import { pool } from "./backup";
import { store } from "./store";

export interface LabTarget {
  tabId: string;
  name: string;
  host?: string;
}

export type LabStatus = "pending" | "running" | "ok" | "error" | "stopped" | "skipped";

export interface LabStep {
  cmd: string;
  ok: boolean;
  output: string;
  /** Motivo del error: línea del equipo, pregunta rechazada o fallo de la sesión. */
  note?: string;
}

export interface LabItem extends LabTarget {
  status: LabStatus;
  steps: LabStep[];
  reason?: string;
}

export interface LabRun {
  items: LabItem[];
  lines: number;
  running: boolean;
  startedAt: number;
}

export interface LabOptions {
  stopOnError: boolean;
  /** Equipos a la vez (cada uno ejecuta sus líneas en orden). */
  parallel: number;
  /** Responder solas las preguntas del equipo (y/n, [confirm]). */
  answer: boolean;
  /** Conexión de la pestaña; undefined si ya no está conectada. */
  conn: (tabId: string) => string | undefined;
  exec: (conn: string, cmd: string, answer: boolean) => Promise<DeviceResult>;
  /** Texto que se muestra por línea (variables secretas enmascaradas); por defecto, la línea. */
  labels?: string[];
  /** Valores de variables secretas: se ocultan también en el eco del equipo (visor, Copiar y Guardar). */
  secrets?: string[];
}

/** Reemplaza cada secreto (de 3 o más caracteres, para no tapar texto común) por ••••••. */
export function maskSecrets(text: string, secrets: string[] = []): string {
  let out = text;
  for (const v of secrets) if (v.length >= 3) out = out.split(v).join("••••••");
  return out;
}

/**
 * Respuesta de una línea lista para mostrar: el eco del comando real se cambia por su etiqueta
 * (variables secretas enmascaradas, sin importar su largo) y el resto pasa por maskSecrets.
 * Así un secreto corto ("ab") no queda en el eco del visor ni en el informe.
 */
export function maskOutput(output: string, cmd: string, label: string, secrets: string[] = []): string {
  const c = cmd.trim();
  const l = label.trim();
  const echoed = c && l && c !== l ? output.split(c).join(l) : output;
  return maskSecrets(echoed, secrets);
}

/** Aviso de la línea que se dejó de esperar al pulsar Detener. */
export const STOP_NOTE = "Detenido sin esperar la respuesta: el equipo puede seguir ejecutando este comando hasta terminarlo.";

/** Comandos de guardado por fabricante (catálogo integrado). FortiOS guarda solo al cerrar con "end". */
export const SAVE_COMMAND: Record<string, string | null> = {
  cisco: "write memory",
  huawei: "save",
  juniper: "commit",
  fortinet: null,
};

/** Las preguntas de los comandos de guardado ("Continue? [Y/N]") se responden aunque la opción esté apagada. */
const SAVE_LINE = /^(write( memory)?|wr( mem)?|copy (running-config|run) (startup-config|start)|save|commit( and-quit)?)$/i;
/** La línea es un comando de guardado: sus preguntas se confirman (también para un agente, ver mcpActions.ts). */
export const isSaveLine = (cmd: string) => SAVE_LINE.test(cmd.trim());

/** Líneas a ejecutar: sin vacías ni comentarios ("!" de Cisco, "#" de FortiOS/Junos, "//"). */
export function scriptLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim() && !/^\s*(!|#|\/\/)/.test(l));
}

/** Error de CLI en la respuesta a `cmd` (sin mirar su eco), o null. */
export const cliError = commandError;

const runStore = store<LabRun | null>(null);
/**
 * Ventana abierta o null (`n` cambia en cada apertura). `script`: texto que otra herramienta (por
 * ejemplo el plan de Auditoría) deja precargado en el editor. Solo se precarga: ejecutarlo sigue
 * pidiendo la confirmación de equipos y riesgo del Lab.
 */
const openStore = store<{ n: number; script?: string } | null>(null);
export const useLabOpen = () => useSyncExternalStore(openStore.subscribe, openStore.get);
/** Estado de apertura actual (fuera de React, para pruebas). */
export const labOpenState = () => openStore.get();
/** Tope del script precargado (el editor no está pensado para textos mayores). */
export const LAB_SCRIPT_MAX = 200_000;
export const openLab = (script?: unknown) => {
  // Usado también como manejador de clic: un evento no es un script.
  const text = typeof script === "string" && script.trim() ? script.slice(0, LAB_SCRIPT_MAX) : undefined;
  openStore.set({ n: (openStore.get()?.n ?? 0) + 1, ...(text !== undefined ? { script: text } : {}) });
};
export const closeLab = () => openStore.set(null);
let stopFlag = false;
/** Despierta la espera de la línea en curso al pulsar Detener (el backend no la cancela). */
let stopWake: () => void = () => {};

export const useLabRun = () => useSyncExternalStore(runStore.subscribe, runStore.get);

/**
 * Pestañas tomadas por una acción de un agente de IA que envía varias líneas (procedimiento de CLI Lab o
 * descubrimiento de Topología, herramientas MCP run_procedure y discover_topology): mientras dura, esa
 * pestaña cuenta como ocupada por CLI Lab (no recibe CLI Lab, difusión, scripts ni envíos de la paleta)
 * para que sus líneas no se mezclen. Solo esa pestaña: las demás siguen libres.
 *
 * El backend la toma con un token por solicitud recién después de la aprobación (`tab_claim`) y la
 * libera con el mismo token al terminar por cualquier camino (`tab_release`), también si la toma venció
 * o se rechazó: un token ya liberado no se puede tomar después. Vence sola por si acaso (2 min de
 * aprobación + 600 s de ejecución + margen).
 */
const agentClaims = new Map<string, { tabId: string; until: number }>();
const releasedTokens: string[] = [];
export const AGENT_CLAIM_MAX_MS = 15 * 60_000;
/** Un agente tiene tomada esa pestaña. */
export const agentOwns = (tabId: string, now = Date.now()) => [...agentClaims.values()].some((c) => c.tabId === tabId && c.until > now);
/** El CLI Lab propio (no un agente) está ejecutando o tiene en cola esta pestaña. */
const labRunsOn = (tabId: string) =>
  !!runStore.get()?.running && !!runStore.get()?.items.some((i) => i.tabId === tabId && (i.status === "running" || i.status === "pending"));
/** Toma una pestaña para una acción de agente; devuelve el motivo si no se puede. */
export function claimTab(token: string, tabId: string, now = Date.now()): string | undefined {
  if (!token || releasedTokens.includes(token)) return "La solicitud del agente ya terminó";
  for (const [k, c] of agentClaims) if (c.until <= now) agentClaims.delete(k);
  if (agentOwns(tabId, now)) return "Otra acción de un agente de IA está usando esa pestaña: espera a que termine";
  if (labRunsOn(tabId)) return "El CLI Lab está ejecutando en esa pestaña: espera a que termine";
  agentClaims.set(token, { tabId, until: now + AGENT_CLAIM_MAX_MS });
  return undefined;
}
/** Libera la pestaña de ese token (y recuerda el token: una toma que llegue tarde no se acepta). */
export function releaseClaim(token: string) {
  agentClaims.delete(token);
  if (token && !releasedTokens.includes(token)) {
    releasedTokens.push(token);
    if (releasedTokens.length > 256) releasedTokens.shift();
  }
}

export const isLabRunning = () => !!runStore.get()?.running;
/** El CLI Lab o una acción de agente está usando esta pestaña: otro envío se mezclaría con sus líneas. */
export const labOwns = (tabId: string) => agentOwns(tabId) || labRunsOn(tabId);
export const stopLab = () => {
  stopFlag = true;
  stopWake();
};
export const clearLab = () => {
  if (!runStore.get()?.running) runStore.set(null);
};

/**
 * Ejecuta `lines` en cada destino, en orden, con hasta `parallel` equipos a la vez. Con
 * `stopOnError`, el primer error detiene ese equipo (los demás siguen). "Detener" deja
 * sin ejecutar las líneas que faltan en todos y deja de esperar la que está en curso: el
 * backend no la cancela, así que el equipo puede seguir con ella (se avisa en ese paso).
 */
export async function runLab(targets: LabTarget[], lines: string[], opts: LabOptions): Promise<LabRun> {
  if (isLabRunning()) throw new Error("Ya hay un script en ejecución");
  if (targets.some((t) => agentOwns(t.tabId))) throw new Error("Un agente de IA está usando una de esas pestañas: espera a que termine");
  stopFlag = false;
  const stopped = new Promise<"stop">((r) => (stopWake = () => r("stop")));
  const items: LabItem[] = targets.map((t) => ({ ...t, status: "pending", steps: [] }));
  const startedAt = Date.now();
  let queued = false;
  const publish = (running: boolean) => runStore.set({ items: items.map((x) => ({ ...x, steps: [...x.steps] })), lines: lines.length, running, startedAt });
  // Varios equipos terminan líneas a la vez: se publica una vez por cuadro.
  const schedule = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (runStore.get()?.running) publish(true);
    });
  };
  publish(true);

  const one = async (item: LabItem) => {
    item.status = "running";
    schedule();
    for (const [n, cmd] of lines.entries()) {
      if (stopFlag) {
        item.status = "stopped";
        return;
      }
      const conn = opts.conn(item.tabId);
      if (!conn) {
        item.status = "skipped";
        item.reason = "Se desconectó";
        return;
      }
      const label = opts.labels?.[n] ?? cmd;
      let step: LabStep;
      try {
        const pending = opts.exec(conn, cmd, opts.answer || SAVE_LINE.test(cmd.trim()));
        const r = await Promise.race([pending, stopped]);
        if (r === "stop") {
          pending.catch(() => {}); // termina después, sin nadie que la espere
          item.steps.push({ cmd: label, ok: false, output: "", note: STOP_NOTE });
          item.status = "stopped";
          item.reason = `Detenido en la línea ${n + 1}: el equipo puede seguir ejecutándola`;
          return;
        }
        const err = r.declined ? `Pidió confirmación y se respondió que no: ${r.declined}` : cliError(r.output, cmd);
        step = { cmd: label, ok: !err, output: maskOutput(r.output, cmd, label, opts.secrets), note: err ? maskOutput(err, cmd, label, opts.secrets) : undefined };
      } catch (e) {
        step = { cmd: label, ok: false, output: "", note: maskOutput(String(e instanceof Error ? e.message : e), cmd, label, opts.secrets) };
      }
      item.steps.push(step);
      schedule();
      if (!step.ok && opts.stopOnError) {
        item.status = "error";
        item.reason = `Línea ${item.steps.length}: ${step.note}`;
        return;
      }
    }
    item.status = item.steps.some((s) => !s.ok) ? "error" : "ok";
  };

  await pool(
    items,
    Math.max(1, opts.parallel),
    async (item) => {
      await one(item);
      schedule();
    },
    () => stopFlag,
  );
  for (const item of items) if (item.status === "pending") item.status = "stopped";
  publish(false);
  return runStore.get()!;
}

/** Texto plano de la ejecución, por equipo, para copiar o guardar. */
/**
 * Partes de la respuesta a un comando para mostrarla como en la consola: el prompt con que se
 * escribió (del eco: "fw01 (port1) # set alias wan") y las líneas que respondió el equipo, sin el
 * eco ni el prompt final.
 */
export function splitStep(output: string, cmd: string): { prompt: string; body: string[] } {
  const lines = plainCli(output).split("\n");
  const c = cmd.trim();
  const echo = c ? lines.findIndex((l) => l.includes(c)) : -1;
  const prompt = echo >= 0 ? lines[echo].slice(0, lines[echo].indexOf(c)).trimEnd() : "";
  let body = lines.slice(echo + 1);
  while (body.length && (!body[body.length - 1].trim() || isPrompt(body[body.length - 1].trim()))) body.pop();
  while (body.length && !body[0].trim()) body.shift();
  return { prompt, body };
}

export function labReport(run: LabRun): string {
  return run.items
    .map((i) => {
      const head = `===== ${i.name}${i.host ? ` (${i.host})` : ""}: ${i.status.toUpperCase()}${i.reason ? ` · ${i.reason}` : ""}`;
      return [head, ...i.steps.map((s) => s.output.replace(/\r/g, "").trimEnd() || `${s.cmd}${s.note ? `\n${s.note}` : ""}`)].join("\n");
    })
    .join("\n\n");
}
