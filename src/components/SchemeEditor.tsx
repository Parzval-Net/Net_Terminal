import { useId, useMemo, useState } from "react";
import { fitScheme } from "../lib/schemeFit";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { type TermPreset, fontStack } from "../lib/theme";
import { type ColorKey, MAX_SCHEME_NAME, cleanName, isDarkColor, validScheme } from "../lib/termSchemes";
import { ANSI_KEYS, COLOR_LABEL, EDIT_BASE, belowMin, over, parseHexInput, ratioFor, ratioText, withAlphaOf } from "../lib/schemeEdit";
import { MIN_CONTRAST } from "../lib/hlPalette";
import { useModal } from "../lib/useModal";
import { useDragResize } from "../lib/useDragResize";

type Draft = Record<ColorKey, string>;

/** Una fila: selector de color, campo hexadecimal y razón de contraste contra el fondo (con aviso bajo 4,5:1). */
function ColorRow({ k, draft, text, setText, onPick, onType }: { k: ColorKey; draft: Draft; text: string; setText: (v: string) => void; onPick: (v: string) => void; onType: (v: string) => void }) {
  const ratio = ratioFor(k, draft);
  const low = ratio !== null && ratio < MIN_CONTRAST - 0.005;
  const bad = parseHexInput(text) === null;
  const label = COLOR_LABEL[k];
  const hex = draft[k];
  return (
    <div className="flex items-center gap-1.5 h-7">
      <input
        type="color"
        value={hex.slice(0, 7)}
        onChange={(e) => onPick(e.target.value)}
        aria-label={`Selector de color: ${label}`}
        className="w-7 h-6 shrink-0 p-0 rounded border border-field-line bg-transparent cursor-pointer"
      />
      {/* En la columna de brillantes el título ya lo dice: el nombre va sin el sufijo (el campo conserva el nombre completo). */}
      <span className="w-[5.2rem] shrink-0 truncate text-[12px]" title={label}>{label.replace(" brillante", "")}</span>
      <input
        className={`field !h-6 !w-[5.6rem] !px-1.5 font-mono !text-[11.5px] ${bad ? "!border-danger" : ""}`}
        aria-label={`Hexadecimal: ${label}`}
        aria-invalid={bad || undefined}
        value={text}
        maxLength={9}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          const v = parseHexInput(e.target.value);
          if (v) onType(v);
        }}
        onBlur={() => setText(hex)}
      />
      {ratio !== null && (
        <span
          className={`flex items-center gap-1 text-[11.5px] tabular-nums ${low ? "text-warn font-medium" : "text-muted"}`}
          title={k === "selectionBackground" ? "Texto normal sobre la selección" : "Contraste contra el fondo"}
        >
          {low && <AlertTriangle size={12} aria-hidden />}
          {ratioText(ratio)}
          {low && <span className="sr-only"> bajo 4,5:1</span>}
        </span>
      )}
    </div>
  );
}

/** Editor de paleta de un esquema propio: colores con selector y campo hexadecimal, vista previa en vivo y contraste. */
export function SchemeEditor({ scheme, font, onSave, onCancel }: { scheme: TermPreset; font: string; onSave: (next: TermPreset) => void; onCancel: () => void }) {
  const win = useDragResize("schemeEditor");
  const modal = useModal({ onClose: onCancel });
  const nameId = useId();
  const [name, setName] = useState(scheme.name);
  const [draft, setDraft] = useState<Draft>(() => ({ ...(scheme.theme as Draft) }));
  // Lo tecleado en cada campo (puede estar a medias); el borrador solo recibe valores válidos.
  const [texts, setTexts] = useState<Partial<Record<ColorKey, string>>>({});
  const set = (k: ColorKey, v: string) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setTexts((t) => ({ ...t, [k]: v }));
  };
  const low = useMemo(() => belowMin(draft), [draft]);
  // «Ajustar a contraste AA»: se aplica al borrador (la vista previa lo muestra) y no se guarda hasta pulsar Guardar.
  const fitted = useMemo(() => fitScheme(draft), [draft]);
  const fitChanges = useMemo(() => (Object.keys(draft) as ColorKey[]).filter((k) => fitted[k] !== draft[k].slice(0, 7) && fitted[k] !== draft[k]), [draft, fitted]);
  const [before, setBefore] = useState<{ draft: Draft; count: number } | null>(null);
  const applyFit = () => {
    setBefore({ draft, count: fitChanges.length });
    setDraft(fitted);
    setTexts({});
  };
  const undoFit = () => {
    if (before) setDraft(before.draft);
    setBefore(null);
    setTexts({});
  };
  const canSave = !!cleanName(name);
  const t = draft;
  const row = (k: ColorKey) => (
    <ColorRow
      key={k}
      k={k}
      draft={draft}
      text={texts[k] ?? draft[k]}
      setText={(v) => setTexts((x) => ({ ...x, [k]: v }))}
      onPick={(v) => set(k, withAlphaOf(v, draft[k]))}
      onType={(v) => setDraft((d) => ({ ...d, [k]: v }))}
    />
  );
  const save = () => {
    const next = validScheme({ id: scheme.id, name, dark: isDarkColor(draft.background), theme: draft });
    if (next) onSave(next);
  };
  const mono = { fontFamily: fontStack(font) };

  return createPortal(
    <div {...modal.overlay} className="fixed inset-0 z-50 grid place-items-center bg-black/25 p-4" onMouseDown={onCancel}>
      <div
        {...win.box}
        {...modal.dialog}
        className="w-[940px] max-w-[96vw] h-[540px] max-h-[94vh] flex flex-col bg-panel border border-line rounded-xl shadow-pop overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header {...win.handle} className="flex items-center gap-3 px-5 h-12 shrink-0 border-b border-line select-none">
          <h2 id={modal.titleId} className="text-[14px] font-semibold shrink-0">Editar colores</h2>
          <label htmlFor={nameId} className="sr-only">Nombre del esquema</label>
          <input id={nameId} className="field !w-60" value={name} maxLength={MAX_SCHEME_NAME} onChange={(e) => setName(e.target.value)} />
        </header>

        <div className="flex-1 min-h-0 grid grid-cols-[minmax(0,1fr)_250px]">
          <div className="overflow-y-auto px-5 py-3 space-y-3 border-r border-line">
            <section aria-label="Colores base">
              {EDIT_BASE.map(row)}
            </section>
            <div className="grid grid-cols-2 gap-x-4">
              <section aria-label="Colores ANSI normales">
                <div className="text-[11.5px] font-medium text-muted mb-0.5">ANSI normales (0 a 7)</div>
                {ANSI_KEYS.slice(0, 8).map(row)}
              </section>
              <section aria-label="Colores ANSI brillantes">
                <div className="text-[11.5px] font-medium text-muted mb-0.5">ANSI brillantes (8 a 15)</div>
                {ANSI_KEYS.slice(8).map(row)}
              </section>
            </div>
          </div>

          <div className="overflow-y-auto p-3 space-y-2.5" aria-label="Vista previa">
            <div className="rounded-md border border-line overflow-hidden text-[11.5px] leading-[1.35]" style={{ background: t.background, color: t.foreground, ...mono }}>
              <div className="p-2.5 space-y-0.5 whitespace-pre-wrap break-all">
                <div>
                  <span style={{ color: t.green }}>noc@core</span>
                  <span style={{ color: t.blue }}>:~</span>$ show interfaces
                </div>
                <div>
                  Gi1/0/1 <span style={{ color: t.green }}>up</span> · Gi1/0/2 <span style={{ color: t.red }}>down</span>
                </div>
                <div>
                  <span style={{ color: t.cyan }}>192.0.2.10</span> <span style={{ color: t.yellow }}>aviso</span> <span style={{ color: t.magenta }}>vlan 20</span>
                </div>
                <div>
                  <span style={{ color: t.brightBlack }}>! comentario</span> <span style={{ color: t.brightRed }}>error</span> <span style={{ color: t.brightGreen }}>ok</span>
                </div>
                <div>
                  <span style={{ background: over(t.selectionBackground, t.background), color: t.foreground }}>texto seleccionado</span>
                </div>
                <div>
                  <span style={{ background: t.cursor, color: t.cursorAccent ?? t.background }}>&nbsp;</span>
                  <span style={{ color: t.foreground }}> cursor</span>
                </div>
              </div>
              <div className="grid grid-cols-8 gap-px p-2.5 pt-0" aria-hidden>
                {ANSI_KEYS.map((k, i) => (
                  <span key={k} className="h-5 grid place-items-center text-[10px] rounded-sm" style={{ background: t[k], color: i === 0 || i === 8 ? t.foreground : t.background }}>
                    {i}
                  </span>
                ))}
              </div>
            </div>
            <p role="status" className={`text-[11.5px] ${low.length ? "text-warn" : "text-muted"}`}>
              {low.length
                ? `${low.length === 1 ? "1 color queda" : `${low.length} colores quedan`} bajo 4,5:1 (${low.map((k) => COLOR_LABEL[k].toLowerCase()).join(", ")}). Es el mínimo WCAG AA para texto.`
                : "Todos los colores cumplen 4,5:1 contra el fondo."}
            </p>
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={applyFit}
                disabled={fitChanges.length === 0}
                className="w-full px-3 h-8 rounded-md border border-line hover:bg-hover text-[12px] disabled:opacity-50"
                title="Mueve solo la luminosidad de los colores de texto que no llegan a 4,5:1, con el menor cambio posible"
              >
                Ajustar a contraste AA
              </button>
              {before && (
                <p role="status" className="text-[11.5px] text-muted">
                  Se ajustaron {before.count === 1 ? "1 color" : `${before.count} colores`}: revisa la vista previa; Guardar los conserva.{" "}
                  <button type="button" onClick={undoFit} className="underline hover:text-fg">
                    Deshacer
                  </button>
                </p>
              )}
            </div>
          </div>
        </div>

        <footer className="shrink-0 flex items-center justify-end gap-2 px-5 h-12 border-t border-line">
          <button type="button" onClick={onCancel} className="px-3.5 h-8 rounded-md border border-line hover:bg-hover">
            Cancelar
          </button>
          <button type="button" disabled={!canSave} onClick={save} className="px-3.5 h-8 rounded-md bg-accent text-accent-fg font-medium hover:opacity-90 disabled:opacity-40">
            Guardar
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
