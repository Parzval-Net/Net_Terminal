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

/** Nombre libre para guardar aparte los cambios locales que no se pudieron unir. */
export function keepLocalName(name: string, taken: (n: string) => boolean): string {
  const root = `${name} (sin guardar)`;
  let n = root;
  for (let i = 2; taken(n); i++) n = `${root} ${i}`;
  return n;
}
