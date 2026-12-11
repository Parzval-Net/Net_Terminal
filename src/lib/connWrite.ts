// Escritura ordenada a una conexión. `write` es un comando async de Tauri: cada invoke corre en su
// propia tarea, así que dos escrituras seguidas podían llegar al equipo en otro orden ("vlan 12" ->
// "vlan 21"). Aquí cada conexión tiene una cola: hay a lo más una escritura en vuelo y lo que llega
// mientras tanto se junta y sale en una sola escritura apenas termina la anterior. La primera tecla
// sale de inmediato (sin latencia agregada) y una ráfaga no queda esperando una ida y vuelta por tecla.
// Todo lo que la interfaz escribe en una conexión (teclas, pegado, difusión, CLI Lab, botones,
// acciones MCP, transferencias, saltos) pasa por `writeConn`.
import { invoke } from "@tauri-apps/api/core";
import { noteSent } from "./reconnect";

type Send = (id: string, data: string) => Promise<unknown>;

interface Lane {
  buf: string;
  waiters: { resolve: () => void; reject: (e: unknown) => void }[];
}

const lanes = new Map<string, Lane>();

const invokeWrite: Send = (id, data) => invoke("write", { id, data });

/**
 * Escribe `data` en la conexión `id` detrás de todo lo anterior de esa conexión. La promesa se
 * cumple cuando el backend recibió el texto (o falla con su error, por ejemplo si un script tiene
 * tomada la sesión). `send` solo se cambia en pruebas.
 */
export function writeConn(id: string, data: string, send: Send = invokeWrite): Promise<void> {
  // La última línea enviada decide si un cierre fue deliberado (`exit`): no se reconecta solo.
  noteSent(id, data);
  return new Promise((resolve, reject) => {
    const lane = lanes.get(id);
    if (lane) {
      // Hay una escritura en vuelo: se suma a la siguiente.
      lane.buf += data;
      lane.waiters.push({ resolve, reject });
      return;
    }
    const fresh: Lane = { buf: data, waiters: [{ resolve, reject }] };
    lanes.set(id, fresh);
    void pump(id, fresh, send);
  });
}

async function pump(id: string, lane: Lane, send: Send) {
  while (lane.waiters.length) {
    const data = lane.buf;
    const waiters = lane.waiters;
    lane.buf = "";
    lane.waiters = [];
    try {
      await send(id, data);
      for (const w of waiters) w.resolve();
    } catch (e) {
      for (const w of waiters) w.reject(e);
    }
  }
  lanes.delete(id);
}
