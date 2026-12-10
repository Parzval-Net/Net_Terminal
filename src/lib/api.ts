// Comandos del backend (Tauri) que usa App.tsx, con nombre y tipo claros. Cada función es una sola
// llamada a `invoke` con los mismos argumentos de siempre: el manejo del error (then/catch) sigue
// en quien la llama. Los nombres de comando son los del backend (src-tauri).
import { invoke, type InvokeArgs } from "@tauri-apps/api/core";
import { inOrder } from "./inOrder";
import type { Pack } from "./packs";
import type { UpdateInfo, logOptions } from "./settings";
import type { Session } from "../types";
import type { DataOp, DataReport, DataStatus, UnlockReport } from "./dataCrypt";

// ---------- Servidor MCP ----------

/** Configuración del servidor MCP: devuelve su estado en texto. */
export const mcpConfigure = (cfg: {
  enabled: boolean;
  port: number;
  token: string;
  requireApproval: boolean;
  readOnly: boolean;
  /** "all", "marked" o "none" (Sesiones visibles para agentes). */
  visibility: string;
  /** Ids de sesiones guardadas marcadas ("local" es la terminal local). */
  marked: string[];
  scopes: { logs: boolean; backups: boolean; notes: boolean };
  audit: boolean;
  /** Acciones de agentes: topología, procedimientos de CLI Lab y notas (con aprobación). */
  actions: boolean;
}) => invoke<string>("mcp_configure", cfg);

/**
 * Respuesta a una solicitud de aprobación MCP. `auto`: la aprobó la ventana de consultas (no el
 * usuario en el diálogo); `risk`: riesgo calculado por la app, para la auditoría.
 */
export const mcpDecide = (id: string, approved: boolean, auto = false, risk?: string) => invoke("mcp_decide", { id, approved, auto, risk });

/** Respuesta a una consulta del servidor MCP (datos vivos, catálogo, diff). */
export const mcpQueryReply = (id: string, data: unknown) => invoke("mcp_query_reply", { id, data });

/** Últimos eventos del registro de auditoría MCP (el más reciente al final). */
export const mcpAuditTail = (limit: number) => invoke<McpAuditEvent[]>("mcp_audit_tail", { limit });

export interface McpAuditEvent {
  ts: string;
  client: string;
  clientVersion: string;
  tool: string;
  connection: string | null;
  target: string | null;
  command: string | null;
  risk: string | null;
  decision: string;
}

// ---------- Logs ----------

/** Carpeta de logs elegida por el usuario (null: la predeterminada). */
export const logsDirSet = (path: string | null) => invoke("logs_dir_set", { path });

/**
 * Enciende o apaga el log de una conexión; devuelve la ruta del archivo (null si quedó apagado).
 * `resume`: archivo en el que seguir escribiendo tras reconectar. Async en el backend: la cola
 * por conexión evita que un "apagar" rápido termine antes que el "encender" previo.
 */
export const setLogging = (id: string, enabled: boolean, opts: ReturnType<typeof logOptions>, resume?: string | null) =>
  inOrder(`log:${id}`, () => invoke<string | null>("set_logging", { id, enabled, ...opts, resume }));

// ---------- Sesiones guardadas y credenciales ----------

// Guardar sesiones corre fuera del hilo principal (async en el backend): la cola "sessions" mantiene
// el orden de guardados sucesivos y que una lectura vea lo guardado antes (ver inOrder.ts).
const sessionsCall = <T>(cmd: string, args?: InvokeArgs) => inOrder("sessions", () => invoke<T>(cmd, args));
export const listSessions = () => sessionsCall<Session[]>("list_sessions");
export const saveSession = (session: Session) => sessionsCall<Session>("save_session", { session });
export const updateSessions = (sessions: Session[]) => sessionsCall<Session[]>("update_sessions", { sessions });
/** Agrega las sesiones nuevas; sin ninguna, solo devuelve la lista (misma llamada que antes). */
export const addSessions = (sessions: Session[]) => sessionsCall<Session[]>(sessions.length ? "add_sessions" : "list_sessions", { sessions });
export const deleteSession = (id: string) => sessionsCall("delete_session", { id });
export const credSet = (sessionId: string, password: string) => invoke("cred_set", { sessionId, password });
export const credDelete = (sessionId: string) => invoke("cred_delete", { sessionId });

// ---------- Notas ----------

/**
 * Comandos de notas (listar, leer, guardar, renombrar, borrar y los de notas protegidas) en orden:
 * guardar corre fuera del hilo principal (async en el backend) y un autoguardado no debe adelantarse
 * a otro ni a la lectura que lo sigue (ver inOrder.ts).
 */
export const notesCall = <T>(cmd: string, args?: InvokeArgs) => inOrder("notes", () => invoke<T>(cmd, args));

// ---------- Actualizaciones ----------

export const updateCheck = () => invoke<UpdateInfo>("update_check");
export const updateInstall = () => invoke("update_install");

// ---------- Herramientas y conexiones ----------

/** Servidores de Herramientas que siguen activos (tftp, http, ftp, syslog, snmptrap). */
export const serverRunning = () => invoke<string[]>("server_running");
export const sendBreak = (id: string) => invoke("send_break", { id });

// ---------- Scripts ----------

/** Opciones y destinos de un script (ver ScriptLaunchDialog): devuelve el id de la ejecución. */
export const runScript = (
  script: string,
  targets: { conn: string; platform: string | null }[],
  options: { allowChanges: boolean; parallel: number; maxMinutes: number; vaultType: boolean },
) => invoke<string>("run_script", { script, targets, options });
export const stopScript = (run: string) => invoke("stop_script", { run });
/** Copia un .py elegido por el usuario a la carpeta de scripts; devuelve su nombre (null si canceló). */
export const importScript = () => invoke<string | null>("import_script");

// ---------- Catálogo de comandos e historial ----------

export const cmdpacksList = () => invoke<unknown[]>("cmdpacks_list");
/** Guardar, borrar y exportar packs, en orden (async en el backend, ver inOrder.ts). */
export const packsCall = <T>(cmd: string, args?: InvokeArgs) => inOrder("packs", () => invoke<T>(cmd, args));
export const cmdpackSave = (pack: Pack) => packsCall("cmdpack_save", { pack });
export const cmdpackDelete = (id: string) => packsCall("cmdpack_delete", { id });
/** Historial de comandos enviados por equipo (solo envíos explícitos). */
export const cmdHistoryAdd = (key: string, command: string) => invoke("cmd_history_add", { key, command });

// ---------- Modo portable cifrado ----------
// La contraseña maestra solo viaja en el comando que la usa (desbloquear, activar, desactivar) y el
// campo se vacía enseguida; nunca vuelve a la interfaz.

export const datacryptStatus = () => invoke<DataStatus>("datacrypt_status");
export const dataUnlock = (master: string) => invoke<UnlockReport>("data_unlock", { master });
export const dataLock = () => invoke("data_lock");
/** Actividad en la app (para el bloqueo por inactividad); la interfaz la limita a una cada 20 s. */
export const dataTouch = () => invoke("data_touch");
export const datacryptSetPolicy = (stopLogs: boolean) => invoke("datacrypt_set_policy", { stopLogs });
export const datacryptEnable = (master: string) => invoke<DataReport>("datacrypt_enable", { master });
/** Si desactivar dejaría archivos sin llave, el error trae la lista (`loss`); solo se sigue reenviándola. */
export const datacryptDisable = (master: string, acceptLoss?: string[]) => invoke<DataReport>("datacrypt_disable", { master, acceptLoss });
export const datacryptResume = (op: DataOp, acceptLoss?: string[]) => invoke<DataReport>("datacrypt_resume", { op, acceptLoss });
export const datacryptAckDamaged = () => invoke("datacrypt_ack_damaged");
/** `include`: logs que no calzaban con los nombres de la app y el usuario eligió cifrar igual. */
export const datacryptFixPlaintext = (include?: string[]) => invoke<DataReport>("datacrypt_fix_plaintext", { include });
export const vaultCreate = (master: string) => invoke("vault_create", { master });

/** Archivo de Buscar en logs o de Respaldos para el visor de la app (descifrado en memoria si está cifrado). */
export interface FileText {
  text: string;
  truncated: boolean;
  incomplete: boolean;
  encrypted: boolean;
}
export const logsearchView = (kind: string, rel: string) => invoke<FileText>("logsearch_view", { kind, rel });
/** "Exportar descifrado": el backend abre el diálogo de guardado; devuelve la ruta (null si se canceló). */
export const logsearchExport = (kind: string, rel: string) => invoke<string | null>("logsearch_export", { kind, rel });
