import { useMemo } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { shortcutSheet } from "../lib/shortcutSheet";
import { useModal } from "../lib/useModal";
import { useDragResize } from "../lib/useDragResize";

/**
 * Hoja de atajos de solo lectura. Se arma con `shortcutFor` (lib/shortcutSheet.ts): lo que se lee aquí es lo que
 * la aplicación hace al pulsar las teclas.
 */
export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  const modal = useModal({ onClose });
  const win = useDragResize("shortcutSheet");
  const groups = useMemo(() => shortcutSheet(), []);
  return createPortal(
    <div {...modal.overlay} className="fixed inset-0 z-50 grid place-items-center bg-black/25 p-4" onMouseDown={onClose}>
      <div
        {...win.box}
        {...modal.dialog}
        className="w-[720px] max-w-[96vw] max-h-[92vh] flex flex-col bg-panel border border-line rounded-xl shadow-pop overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header {...win.handle} className="flex items-center justify-between h-12 px-5 shrink-0 border-b border-line select-none">
          <h2 id={modal.titleId} className="text-[14px] font-semibold">Atajos de teclado</h2>
          <button onClick={onClose} aria-label="Cerrar" data-modal-close className="w-7 h-7 grid place-items-center rounded-md text-muted hover:text-fg hover:bg-hover">
            <X size={16} />
          </button>
        </header>
        {/* Contenedor con foco propio: con el teclado se recorre con las flechas sin necesitar un control dentro. */}
        <div tabIndex={0} aria-label="Lista de atajos" data-autofocus className="flex-1 min-h-0 overflow-y-auto px-5 py-3 grid gap-x-8 gap-y-4 grid-cols-1 @min-[560px]:grid-cols-2 sm:grid-cols-2">
          {groups.map((g) => (
            <section key={g.title} aria-labelledby={`sc-${g.title}`} className="min-w-0">
              <h3 id={`sc-${g.title}`} className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                {g.title}
              </h3>
              <table className="w-full text-[12.5px]">
                <tbody>
                  {g.rows.map((r) => (
                    <tr key={r.label} className="border-t border-line first:border-t-0 align-top">
                      <th scope="row" className="py-1.5 pr-3 text-left font-normal">{r.label}</th>
                      <td className="py-1.5 text-right">
                        <kbd className="font-sans text-[11.5px] text-muted whitespace-normal [overflow-wrap:anywhere]">{r.keys}</kbd>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
        <footer className="shrink-0 flex items-center justify-between gap-3 px-5 h-11 border-t border-line text-[11.5px] text-muted">
          <span>Solo lectura. En Windows y Linux los atajos usan Ctrl+Shift para no chocar con Ctrl+C o Ctrl+W en la terminal.</span>
          <button onClick={onClose} className="px-3.5 h-7 rounded-md border border-line hover:bg-hover text-fg shrink-0">
            Cerrar
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
