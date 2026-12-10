import { useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { createPortal } from "react-dom";
import { Copy, Download, Palette, Pencil, Trash2, Upload } from "lucide-react";
import type { Settings } from "../lib/settings";
import { type TermPreset, presets } from "../lib/theme";
import { MAX_SCHEMES, MAX_SCHEME_NAME, addImported, cleanName, newSchemeId, removeScheme, schemeFromPreset, schemeToWindowsTerminalJson, uniqueName } from "../lib/termSchemes";
import { FORMAT_LABEL, MAX_IMPORT_BYTES, type ImportResult, SchemeImportError, importSchemes } from "../lib/schemeImport";
import { plural } from "../lib/plural";
import { useModal } from "../lib/useModal";
import { useSettingFocus } from "./controls";
import type { Session } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { ThemeCard } from "./SchemeGallery";
import { SchemeEditor } from "./SchemeEditor";

interface IconAction {
  label: string;
  Icon: typeof Copy;
  run: () => void;
}

/** Tarjeta con sus acciones (duplicar, renombrar…): visibles al pasar el mouse o al enfocar la tarjeta con el teclado. */
function Tile({ preset, hint, selected, onSelect, font, actions = [] }: { preset: TermPreset; hint?: string; selected: boolean; onSelect: () => void; font: string; actions?: IconAction[] }) {
  return (
    <div className="group relative">
      <ThemeCard preset={preset} hint={hint} selected={selected} onClick={onSelect} font={font} />
      {actions.length > 0 && (
        <div className="absolute top-1 right-1 flex gap-0.5 rounded-md border border-line bg-panel p-0.5 shadow-sm opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          {actions.map(({ label, Icon, run }) => (
            <button
              key={label}
              type="button"
              onClick={run}
              aria-label={`${label}: ${preset.name}`}
              title={label}
              className="w-6 h-6 grid place-items-center rounded text-muted hover:text-fg hover:bg-hover"
            >
              <Icon size={13} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Galería de esquemas de color de la terminal (Ajustes › Apariencia): el automático, los incluidos y los
 * propios, con importar, duplicar, renombrar, exportar y eliminar. Elegir una tarjeta fija `terminalTheme`.
 */
export function TermThemeGallery({
  settings: s,
  appDark,
  sessions,
  onChange,
}: {
  settings: Settings;
  appDark: boolean;
  sessions: Session[];
  onChange: (patch: Partial<Settings>) => void;
}) {
  const autoPreset = presets[appDark ? 0 : 1];
  const custom = s.terminalSchemes;
  const [notice, setNotice] = useState("");
  const [importing, setImporting] = useState(false);
  const [renaming, setRenaming] = useState<TermPreset | null>(null);
  const [deleting, setDeleting] = useState<TermPreset | null>(null);
  const [editing, setEditing] = useState<TermPreset | null>(null);
  const flash = (m: string) => {
    setNotice(m);
    window.setTimeout(() => setNotice(""), 5000);
  };

  const duplicate = (p: TermPreset) => {
    if (custom.length >= MAX_SCHEMES) return flash(`Ya tienes ${MAX_SCHEMES} esquemas propios: elimina alguno para crear otro`);
    const name = uniqueName(`${p.name} (copia)`.slice(0, MAX_SCHEME_NAME), [...presets, ...custom].map((x) => x.name));
    const copy = schemeFromPreset(p, newSchemeId([...presets, ...custom].map((x) => x.id)), name);
    onChange({ terminalSchemes: [...custom, copy] });
    flash(`Se creó «${copy.name}» en Mis esquemas`);
  };
  const exportScheme = async (p: TermPreset) => {
    const file = `${p.name.replace(/[^\p{L}\p{N}._ -]/gu, "").trim().replace(/\s+/g, "-") || "esquema"}.json`;
    const dest = await save({ defaultPath: file, filters: [{ name: "JSON", extensions: ["json"] }] }).catch(() => null);
    if (!dest) return;
    await invoke("save_text", { dest, content: schemeToWindowsTerminalJson(p) })
      .then(() => flash(`Exportado como esquema de Windows Terminal: ${dest}`))
      .catch((e) => flash(String(e)));
  };
  const builtin = (p: TermPreset) => (
    <Tile
      key={p.id}
      preset={p}
      selected={s.terminalTheme === p.id}
      onSelect={() => onChange({ terminalTheme: p.id })}
      font={s.fontFamily}
      actions={[{ label: "Duplicar como esquema propio", Icon: Copy, run: () => duplicate(p) }]}
    />
  );
  const usedBy = (id: string) => sessions.filter((x) => x.term_theme === id).length;

  const focus = useSettingFocus("Tema de terminal");
  return (
    <div ref={focus.ref} role="group" aria-labelledby="term-theme-label" className={focus.className}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div id="term-theme-label" className="text-[12px] font-medium text-muted">Tema de terminal</div>
        <button
          type="button"
          onClick={() => setImporting(true)}
          className="flex items-center gap-1.5 px-2.5 h-7 rounded-md border border-line hover:bg-hover text-[12px]"
        >
          <Upload size={13} />
          Importar esquema…
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Tile
          preset={{ ...autoPreset, name: "Automático" }}
          hint="Sigue la interfaz"
          selected={s.terminalTheme === "auto"}
          onSelect={() => onChange({ terminalTheme: "auto" })}
          font={s.fontFamily}
        />
        {presets.filter((p) => p.dark).map(builtin)}
      </div>
      <div className="mt-3 mb-2 text-[12px] font-medium text-muted">Claros (texto y colores ANSI con 4,5:1 o más contra el fondo)</div>
      <div className="grid grid-cols-3 gap-2">{presets.filter((p) => !p.dark).map(builtin)}</div>
      {custom.length > 0 && (
        <>
          <div className="mt-3 mb-2 text-[12px] font-medium text-muted">Mis esquemas ({custom.length} de {MAX_SCHEMES})</div>
          <div className="grid grid-cols-3 gap-2">
            {custom.map((p) => (
              <Tile
                key={p.id}
                preset={p}
                selected={s.terminalTheme === p.id}
                onSelect={() => onChange({ terminalTheme: p.id })}
                font={s.fontFamily}
                actions={[
                  { label: "Editar colores", Icon: Palette, run: () => setEditing(p) },
                  { label: "Duplicar", Icon: Copy, run: () => duplicate(p) },
                  { label: "Renombrar", Icon: Pencil, run: () => setRenaming(p) },
                  { label: "Exportar como JSON de Windows Terminal", Icon: Download, run: () => void exportScheme(p) },
                  { label: "Eliminar", Icon: Trash2, run: () => setDeleting(p) },
                ]}
              />
            ))}
          </div>
        </>
      )}
      <AutoPairPicker settings={s} appDark={appDark} choices={[...presets, ...custom]} onChange={onChange} />
      <p className="mt-2 text-[11.5px] text-muted">Pasa el mouse o enfoca una tarjeta para duplicarla como esquema propio, renombrarla, exportarla o eliminarla.</p>
      {notice && (
        <p role="status" className="mt-1 text-[11.5px] text-accent">
          {notice}
        </p>
      )}
      {importing && (
        <SchemeImportDialog
          room={Math.max(0, MAX_SCHEMES - custom.length)}
          onClose={() => setImporting(false)}
          onImport={(r) => {
            const add = addImported(custom, r.schemes);
            if (add.length) onChange({ terminalSchemes: [...custom, ...add] });
            setImporting(false);
            flash(add.length ? `${plural(add.length, "esquema importado", "esquemas importados")} en Mis esquemas` : "No se importó ningún esquema");
          }}
        />
      )}
      {editing && (
        <SchemeEditor
          scheme={editing}
          font={s.fontFamily}
          onCancel={() => setEditing(null)}
          onSave={(next) => {
            onChange({ terminalSchemes: custom.map((x) => (x.id === next.id ? next : x)) });
            setEditing(null);
            flash(`Se guardaron los colores de «${next.name}»`);
          }}
        />
      )}
      {renaming &&
        createPortal(
          <NameDialog
            title="Renombrar esquema"
            initial={renaming.name}
            onCancel={() => setRenaming(null)}
            onSubmit={(name) => {
              const clean = cleanName(name);
              if (clean) onChange({ terminalSchemes: custom.map((x) => (x.id === renaming.id ? { ...x, name: clean } : x)) });
              setRenaming(null);
            }}
          />,
          document.body,
        )}
      {deleting &&
        createPortal(
          <ConfirmDialog
            title={`¿Eliminar «${deleting.name}»?`}
            message={
              <>
                El esquema se borra de Mis esquemas.
                {s.terminalTheme === deleting.id && " Es el tema de terminal actual: Ajustes vuelve a Automático."}
                {usedBy(deleting.id) > 0 && ` ${plural(usedBy(deleting.id), "sesión lo usa y pasa", "sesiones lo usan y pasan")} al esquema predeterminado.`}
              </>
            }
            confirmLabel="Eliminar"
            danger
            onCancel={() => setDeleting(null)}
            onConfirm={() => {
              onChange(removeScheme(s, deleting.id));
              setDeleting(null);
            }}
          />,
          document.body,
        )}
    </div>
  );
}

/** Con «Automático»: qué esquema usa la terminal con la interfaz clara y cuál con la oscura. */
function AutoPairPicker({ settings: s, appDark, choices, onChange }: { settings: Settings; appDark: boolean; choices: TermPreset[]; onChange: (patch: Partial<Settings>) => void }) {
  const auto = s.terminalTheme === "auto";
  const rows = [
    { key: "terminalThemeLight" as const, label: "Con interfaz clara", current: appDark ? "" : "actual" },
    { key: "terminalThemeDark" as const, label: "Con interfaz oscura", current: appDark ? "actual" : "" },
  ];
  return (
    <div className="mt-3 grid grid-cols-2 gap-3">
      {rows.map(({ key, label, current }) => (
        <label key={key} className="block">
          <span className="block mb-1 text-[12px] font-medium text-muted">
            {label}
            {auto && current ? " (en uso)" : ""}
          </span>
          <select className="field" disabled={!auto} value={choices.some((p) => p.id === s[key]) ? s[key] : "auto"} onChange={(e) => onChange({ [key]: e.target.value })}>
            <option value="auto">Predeterminado</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ))}
      {!auto && <p className="col-span-2 -mt-1 text-[11.5px] text-muted">Se usan cuando el tema de terminal es Automático.</p>}
    </div>
  );
}

/** Diálogo para escribir un nombre (renombrar un esquema). */
function NameDialog({ title, initial, onSubmit, onCancel }: { title: string; initial: string; onSubmit: (name: string) => void; onCancel: () => void }) {
  const modal = useModal({ onClose: onCancel });
  const [name, setName] = useState(initial);
  return (
    <div {...modal.overlay} className="fixed inset-0 z-50 grid place-items-center bg-black/25 p-4" onMouseDown={onCancel}>
      <form
        {...modal.dialog}
        className="w-[360px] max-w-full bg-panel border border-line rounded-xl shadow-pop p-5"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onSubmit(name);
        }}
      >
        <h2 id={modal.titleId} className="text-[14px] font-semibold mb-3">{title}</h2>
        <input className="field" aria-label="Nombre del esquema" value={name} maxLength={MAX_SCHEME_NAME} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" onClick={onCancel} className="px-3.5 h-8 rounded-md border border-line hover:bg-hover">
            Cancelar
          </button>
          <button type="submit" disabled={!name.trim()} className="px-3.5 h-8 rounded-md bg-accent text-accent-fg font-medium hover:opacity-90 disabled:opacity-40">
            Guardar
          </button>
        </div>
      </form>
    </div>
  );
}

/** Importar un esquema desde un archivo o desde texto pegado (iTerm2, Windows Terminal, Xresources, base16). */
function SchemeImportDialog({ room, onImport, onClose }: { room: number; onImport: (r: ImportResult) => void; onClose: () => void }) {
  const modal = useModal({ onClose });
  // Texto y nombre del archivo cambian juntos (un solo análisis por cambio) y el análisis espera a que
  // se deje de escribir: no se reanaliza el texto completo con cada tecla.
  const [src, setSrc] = useState({ text: "", hint: "" });
  const { text, hint } = src;
  const [settled, setSettled] = useState(src);
  useEffect(() => {
    if (settled === src) return;
    const t = setTimeout(() => setSettled(src), src.text.length > 4096 ? 300 : 150);
    return () => clearTimeout(t);
  }, [src, settled]);
  const [fileError, setFileError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const helpId = useId();
  const parsed = useMemo(() => {
    if (!settled.text.trim()) return null;
    try {
      return { r: importSchemes(settled.text, settled.hint) as ImportResult, error: "" };
    } catch (e) {
      return { r: null, error: e instanceof SchemeImportError ? e.message : "No se pudo leer el texto" };
    }
  }, [settled]);
  const pending = settled !== src;

  const pickFile = async (f: File | undefined) => {
    setFileError("");
    if (!f) return;
    if (f.size > MAX_IMPORT_BYTES) return setFileError(`El archivo pesa más de ${MAX_IMPORT_BYTES / 1024} KB: no parece un esquema de color`);
    const body = await f.text().catch(() => "");
    setSrc({ text: body, hint: f.name });
  };
  // Mientras se escribe se sigue viendo el último análisis; Importar espera al del texto actual.
  const r = parsed?.r ?? null;
  const count = r ? Math.min(r.schemes.length, room) : 0;

  return createPortal(
    <div {...modal.overlay} className="fixed inset-0 z-50 grid place-items-center bg-black/25 p-4" onMouseDown={onClose}>
      <div {...modal.dialog} aria-describedby={helpId} className="w-[540px] max-w-full max-h-[92vh] flex flex-col bg-panel border border-line rounded-xl shadow-pop" onMouseDown={(e) => e.stopPropagation()}>
        <h2 id={modal.titleId} className="px-5 pt-4 pb-1 text-[14px] font-semibold">Importar esquema de color</h2>
        <div className="px-5 pb-3 space-y-2.5 overflow-y-auto">
          <p id={helpId} className="text-[11.5px] text-muted">
            iTerm2 (.itermcolors), Windows Terminal (JSON de un esquema o settings.json), Xresources o base16 (YAML). Pega el texto o elige un archivo; solo se leen colores.
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => fileRef.current?.click()} className="px-3 h-7 rounded-md border border-line hover:bg-hover text-[12px]">
              Elegir archivo…
            </button>
            <input ref={fileRef} type="file" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ""; }} />
            {hint && <span className="text-[11.5px] text-muted truncate">{hint}</span>}
          </div>
          {fileError && <p role="alert" className="text-[11.5px] text-danger">{fileError}</p>}
          <textarea
            className="field !h-36 py-2 font-mono !text-[11.5px] resize-y"
            aria-label="Texto del esquema"
            aria-describedby={helpId}
            placeholder="Pega aquí el contenido del archivo"
            spellCheck={false}
            value={text}
            onChange={(e) => setSrc({ text: e.target.value, hint: "" })}
          />
          {parsed?.error && <p role="alert" className="text-[11.5px] text-danger">{parsed.error}</p>}
          {r && (
            <div role="status" className="space-y-1.5">
              <p className="text-[12px]">
                {FORMAT_LABEL[r.format]}: {plural(r.schemes.length, "esquema", "esquemas")}
              </p>
              <ul className="space-y-1 max-h-32 overflow-y-auto">
                {r.schemes.slice(0, room).map((sc, i) => (
                  <li key={i} className="flex items-center gap-2 text-[12px]">
                    <span aria-hidden className="flex shrink-0 rounded border border-line overflow-hidden">
                      {[sc.theme.background, sc.theme.red, sc.theme.green, sc.theme.yellow, sc.theme.blue, sc.theme.magenta, sc.theme.cyan, sc.theme.foreground].map((c, j) => (
                        <span key={j} className="w-3 h-4" style={{ background: c }} />
                      ))}
                    </span>
                    <span className="truncate">{sc.name}</span>
                  </li>
                ))}
              </ul>
              {r.schemes.length > room && <p className="text-[11.5px] text-warn">Solo caben {plural(room, "esquema propio más", "esquemas propios más")}: el resto no se importa.</p>}
              {r.warnings.map((w) => (
                <p key={w} className="text-[11.5px] text-warn">{w}</p>
              ))}
            </div>
          )}
          {room === 0 && <p className="text-[11.5px] text-warn">Ya tienes {MAX_SCHEMES} esquemas propios: elimina alguno para importar otro.</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-line">
          <button type="button" onClick={onClose} className="px-3.5 h-8 rounded-md border border-line hover:bg-hover">
            Cancelar
          </button>
          <button
            type="button"
            disabled={pending || !r || count === 0}
            onClick={() => !pending && r && onImport(r)}
            className="px-3.5 h-8 rounded-md bg-accent text-accent-fg font-medium hover:opacity-90 disabled:opacity-40"
          >
            {count > 0 ? `Importar ${plural(count, "esquema", "esquemas")}` : "Importar"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
