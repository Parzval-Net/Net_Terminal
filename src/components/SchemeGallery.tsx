import { Check } from "lucide-react";
import { type TermPreset, canonicalThemeId, fontStack } from "../lib/theme";

/** Tarjeta de un esquema de color: muestra de prompt con sus colores y el nombre debajo. */
export function ThemeCard({
  preset,
  hint,
  selected,
  onClick,
  font,
  compact = false,
}: {
  preset: TermPreset;
  hint?: string;
  selected: boolean;
  onClick: () => void;
  font: string;
  /** Más baja (sin la línea del comando): para la galería del diálogo de sesión. */
  compact?: boolean;
}) {
  const t = preset.theme;
  const swatches = [t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan];
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`text-left rounded-lg border overflow-hidden ${
        selected ? "border-accent ring-2 ring-[var(--selected)]" : "border-line hover:border-muted"
      }`}
    >
      <div className={`${compact ? "px-2 py-1.5" : "px-2.5 py-2"} text-[11px] leading-snug`} style={{ background: t.background, color: t.foreground, fontFamily: fontStack(font) }}>
        {compact ? (
          <div className="truncate">
            <span style={{ color: t.green }}>noc</span>
            <span style={{ color: t.blue }}>:~</span>$
          </div>
        ) : (
          <div>
            <span style={{ color: t.green }}>noc@core</span>
            <span style={{ color: t.blue }}>:~</span>$ show ver
          </div>
        )}
        <div className={`flex gap-1 ${compact ? "mt-1" : "mt-1.5"}`}>
          {swatches.map((c, i) => (
            <span key={i} className={`${compact ? "w-2 h-2" : "w-2.5 h-2.5"} rounded-full`} style={{ background: c }} />
          ))}
        </div>
      </div>
      {/* Nombre en una línea y subtítulo debajo: en la misma línea el subtítulo se cortaba ("Sigue la int…"). */}
      <div className="flex items-center justify-between gap-1 px-2.5 min-h-7 py-1 text-[12px] leading-tight">
        <span className="min-w-0" title={hint ? `${preset.name} · ${hint}` : preset.name}>
          <span className="block truncate">{preset.name}</span>
          {hint && <span className="block truncate text-[11px] text-muted">{hint}</span>}
        </span>
        {selected && <Check size={13} className="text-accent shrink-0" />}
      </div>
    </button>
  );
}

/**
 * Esquema de color de la terminal de una sesión: «Predeterminado» (el de Ajustes) y la galería.
 * Plegado por defecto para no alargar el diálogo; el resumen dice cuál está elegido.
 */
export function SchemePicker({
  value,
  presets,
  fallback,
  font,
  onChange,
}: {
  /** Id elegido; undefined: el predeterminado. */
  value: string | undefined;
  presets: TermPreset[];
  /** Esquema que se usa sin elegir uno (el de Ajustes). */
  fallback: TermPreset;
  font: string;
  onChange: (id: string | undefined) => void;
}) {
  const chosen = value ? presets.find((p) => p.id === canonicalThemeId(value)) : undefined;
  return (
    <details className="rounded-lg border border-line" open={!!chosen}>
      <summary className="px-3 h-9 flex items-center justify-between gap-3 text-[12.5px] cursor-default">
        <span>Esquema de color de la terminal</span>
        <span className="flex items-center gap-1.5 text-muted">
          <span aria-hidden className="w-3 h-3 rounded-sm border border-line" style={{ background: (chosen ?? fallback).theme.background }} />
          {chosen ? chosen.name : "Predeterminado"}
        </span>
      </summary>
      <div className="px-3 pb-3 space-y-2">
        <p className="text-[11.5px] text-muted">Solo cambia los colores del panel de la terminal de esta sesión, por ejemplo para reconocer a simple vista un equipo de producción.</p>
        <div role="group" aria-label="Esquema de color de la terminal" className="grid grid-cols-3 gap-2">
          <ThemeCard preset={{ ...fallback, name: "Predeterminado" }} hint="El de Ajustes" selected={!chosen} onClick={() => onChange(undefined)} font={font} compact />
          {presets.map((p) => (
            <ThemeCard key={p.id} preset={p} selected={chosen?.id === p.id} onClick={() => onChange(p.id)} font={font} compact />
          ))}
        </div>
      </div>
    </details>
  );
}
