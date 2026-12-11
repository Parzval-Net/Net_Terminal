/**
 * Cambio externo sobre la nota abierta en Notas (un agente agregó texto con append_note, o CLI Lab
 * guardó la nota): qué mostrar y qué guardar sin pisar ni lo de afuera ni lo que el usuario escribió.
 *
 * - `base`: lo que Notas leyó o guardó por última vez en el disco para esa nota.
 * - `local`: el texto con cambios aún sin guardar en Notas (null si no hay).
 * - `disk`: lo que hay ahora en el disco.
 * - `appended`: el trozo exacto que agregó el agente, si se sabe (separador incluido).
 *
 * Resultado: `content` es lo que queda en el editor; con `save` se guarda (une ambos); con `keepLocal`
 * los cambios locales no se pudieron unir y se guardan aparte (nunca se descartan ni pisan el disco).
 */
export type NoteSync = { content: string; save: boolean; keepLocal?: string };

const join = (a: string, b: string) => (a && b && !a.endsWith("\n") && !b.startsWith("\n") ? `${a}\n${b}` : a + b);

export function reconcileNote(base: string, local: string | null, disk: string, appended?: string): NoteSync {
  // El disco quedó igual a lo último que escribió Notas: si el agente agregó algo, un guardado de Notas
  // en vuelo lo pisó; se vuelve a agregar.
  if (disk === base) {
    if (appended && !disk.endsWith(appended)) return { content: join(local ?? disk, appended), save: true };
    return { content: local ?? disk, save: false };
  }
  if (local === null || local === base) return { content: disk, save: false };
  // Solo se agregó texto al final: se suma a lo que el usuario está escribiendo.
  if (disk.startsWith(base)) return { content: join(local, disk.slice(base.length)), save: true };
  // Otro cambio (p. ej. CLI Lab reemplazó la nota): queda lo del disco y lo local se guarda aparte.
  return { content: disk, save: false, keepLocal: local };
}

/** Lo que necesita la conciliación del panel de Notas (inyectable para probarla sin interfaz). */
export type SyncIO = {
  /** La nota está abierta en Notas y sin protección. */
  isOpen(name: string): boolean;
  /** Pausa (true) o reanuda (false) el autoguardado por tiempo: lo pendiente espera, no se pierde. */
  hold(on: boolean): void;
  /** Espera el guardado en vuelo. */
  settled(): Promise<void>;
  read(name: string): Promise<string>;
  base(name: string): string | undefined;
  setBase(name: string, text: string): void;
  /** Cambios sin guardar de esa nota (null si no hay). */
  pending(name: string): string | null;
  /** Deja `content` en el editor; con `pending` queda como cambio sin guardar, sin programar el guardado. */
  show(name: string, content: string, pending: boolean): void;
  save(name: string, content: string): Promise<boolean>;
  /** Crea una nota sin reemplazar ninguna: true, "exists" si el nombre ya está tomado o el error. */
  create(name: string, content: string): Promise<true | "exists" | string>;
  notice(msg: string): void;
};

/** Nombres que se prueban para guardar aparte los cambios locales. */
export const KEEP_LOCAL_TRIES = 20;
export const keepLocalName = (name: string, i: number) => (i <= 1 ? `${name} (sin guardar)` : `${name} (sin guardar) ${i}`);

/** Guarda lo local en una nota nueva, sin reemplazar ninguna (no elige el nombre a ciegas por una lista). */
export async function saveLocalCopy(io: SyncIO, name: string, content: string): Promise<string | null> {
  for (let i = 1; i <= KEEP_LOCAL_TRIES; i++) {
    const n = keepLocalName(name, i);
    const r = await io.create(n, content).catch((e) => String(e));
    if (r === true) return n;
    if (r !== "exists") return null;
  }
  return null;
}

/**
 * Concilia la nota abierta con un cambio externo. Lo local se lee dentro de la sección (después de
 * esperar el guardado en vuelo y leer el disco), con el autoguardado en pausa. Nunca descarta lo local:
 * si no se puede unir ni guardar aparte, queda en el editor sin guardar y se avisa.
 */
export async function syncExternal(io: SyncIO, name: string, appended?: string): Promise<void> {
  if (!io.isOpen(name)) return;
  io.hold(true);
  try {
    await io.settled();
    let disk: string;
    try {
      disk = await io.read(name);
    } catch {
      return;
    }
    if (!io.isOpen(name)) return;
    const local = io.pending(name);
    const r = reconcileNote(io.base(name) ?? disk, local, disk, appended);
    io.setBase(name, disk);
    if (r.keepLocal === undefined) {
      // Nada externo que unir: lo local sigue pendiente y se guarda como siempre.
      if (local !== null && !r.save && r.content === local) return;
      io.show(name, r.content, false);
      if (!r.save) return;
      if (await io.save(name, r.content).catch(() => false)) io.notice(`Se agregó texto a ${name} desde fuera de Notas: se unió con tus cambios`);
      else {
        io.show(name, r.content, true);
        io.notice(`No se pudo guardar ${name} con lo agregado desde fuera de Notas: queda en el editor sin guardar`);
      }
      return;
    }
    io.show(name, r.content, false);
    const copy = await saveLocalCopy(io, name, r.keepLocal);
    if (copy) io.notice(`${name} cambió fuera de Notas: tus cambios sin guardar quedaron en «${copy}»`);
    else {
      io.show(name, r.keepLocal, true);
      io.notice(`${name} cambió fuera de Notas y no se pudieron guardar aparte tus cambios: siguen en el editor sin guardar (al guardarlos reemplazarán la versión de afuera)`);
    }
  } finally {
    io.hold(false);
  }
}

/** Cola de conciliaciones: una a la vez, en orden de llegada (dos avisos seguidos no se pisan). */
export function externalSyncQueue(io: SyncIO) {
  let chain: Promise<void> = Promise.resolve();
  return (name: string, appended?: string): Promise<void> => {
    chain = chain.then(() => syncExternal(io, name, appended)).catch(() => {});
    return chain;
  };
}
