import { persist, stored } from "../lib/prefs";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Columns2, History, LayoutGrid, Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, PanelTop, Plus, Radio, Rows2, Search, TextSearch } from "lucide-react";
import { tabTitle } from "../types";
import { ContextMenu } from "./Sidebar";
import { SessionIcon, isQuickSession } from "./SessionIcon";
import { ReadOnlyMark, StatusDot, TabActs, TabBarProps, TabEnd, TabItemProps, dropMark, tabLabel } from "./TabBar";
import { useTabDrag } from "../lib/tabDrag";
import { useTabKeys } from "../lib/useTabKeys";
import { MenuItem, layoutItem, newTabMenuItems, splitMenuItems, tabMenuItems } from "./tabMenu";
import { layoutLabel } from "../lib/split";
import { tabPaneNumbers } from "../lib/paneNumbers";
import { focusLabel, historyLabel, isMac, modLabel } from "../lib/platform";
import { useBroadcastTargets } from "./BroadcastTarget";

const MIN_W = 160;
const MAX_W = 420;
const DEFAULT_W = 220;
const RAIL_W = 44;

const clamp = (w: number) => Math.max(MIN_W, Math.min(MAX_W, Math.round(w)));

/**
 * Pestañas en columna (como Edge, Firefox o Arc). Mismos datos y acciones que TabBar: Command
 * Center, Buscar e Historial de la pestaña activa, número de panel en la vista dividida y marca de
 * difusión. Se puede redimensionar desde el borde derecho y plegar a un riel de iconos.
 * Navegación: flechas/Inicio/Fin mueven el foco, Enter/Espacio activan, F2 renombra, Supr cierra.
 */
/** Pestaña de la columna (o del riel plegado). Memorizada: ver `TabActs` en TabBar. */
const VTab = memo(function VTab({ tab: t, active, status, marker, pane, bc: inBc, editing, focusable: canFocus, dragging, drop, collapsed, act }: TabItemProps & { drop: "top" | "bottom" | null; collapsed: boolean }) {
  const rowBase = collapsed
    ? "group relative mx-auto w-8 h-8 grid place-items-center rounded-md"
    : "group relative flex items-center gap-2 h-8 pl-2.5 pr-1.5 rounded-md text-[12.5px]";
  const rowState = active ? "bg-term text-term-fg ring-1 ring-line shadow-sm" : "text-muted hover:text-fg hover:bg-hover";
  const focusable = "cursor-default focus-visible:outline-offset-[-2px]";
  const title = tabTitle(t);
  return (
    <div
      role="tab"
      data-id={t.id}
      aria-selected={active}
      aria-label={`${tabLabel(title, status, marker, t.readOnly)}${pane ? `, panel ${pane}` : ""}${inBc ? ", recibe la difusión" : ""}`}
      tabIndex={canFocus ? 0 : -1}
      onMouseDown={(e) => act.mouseDown(e, t.id)}
      onDoubleClick={() => act.rename(t.id)}
      onContextMenu={(e) => act.contextMenu(e, t.id)}
      title={`${title}${t.title ? ` (${t.session.name})` : ""}\nArrastra para mover · doble clic: renombrar · clic derecho: opciones · clic medio: cerrar`}
      className={`${rowBase} ${rowState} ${focusable} ${dragging ? "opacity-50" : ""} ${drop ? dropMark(drop) : ""} ${
        inBc ? (active ? "shadow-[inset_2px_0_0_0_var(--bc-mark)]" : "shadow-[inset_2px_0_0_0_var(--warn)]") : ""
      }`}
      // Difusión: borde izquierdo de aviso. En la activa el fondo es el del tema de terminal: el color se
      // mezcla con --term-fg (como el punto de estado) para mantener >= 3:1.
      style={inBc && active ? ({ "--bc-mark": "color-mix(in oklab, var(--warn) 60%, var(--term-fg))" } as React.CSSProperties) : undefined}
    >
      {pane && !collapsed && (
        <span
          aria-hidden
          title={`Panel ${pane} de la vista dividida`}
          className={`shrink-0 min-w-4 h-4 px-1 grid place-items-center rounded border text-[10.5px] font-semibold leading-none tabular-nums ${
            active ? "border-term-fg/50 text-term-fg" : "border-field-line text-fg"
          }`}
        >
          {pane}
        </span>
      )}
      <SessionIcon type={t.session.type} size={13} quick={isQuickSession(t.session)} />
      {collapsed ? (
        <>
          {/* Abajo a la izquierda: abajo a la derecha tapaba el rayo de conexión rápida. */}
          <StatusDot
            status={status}
            active={active}
            className={`absolute bottom-0.5 left-0.5 ring-1 ${active ? "ring-term" : "ring-[var(--chrome)]"}`}
          />
          {pane ? (
            <span
              aria-hidden
              title={`Panel ${pane} de la vista dividida`}
              className={`absolute -top-0.5 -left-0.5 min-w-3.5 h-3.5 px-0.5 grid place-items-center rounded-sm text-[9.5px] font-semibold leading-none tabular-nums border ${
                active ? "bg-term border-term-fg/50 text-term-fg" : "bg-chrome border-field-line text-fg"
              }`}
            >
              {pane}
            </span>
          ) : (
            t.readOnly && <ReadOnlyMark size={10} className="absolute top-0 left-0.5" />
          )}
          {marker && (
            <span
              className={marker === "alert" ? "absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-danger" : "absolute top-1 right-0 w-[3px] h-3 rounded-full bg-accent"}
              title={marker === "alert" ? "Alerta por palabra clave" : "Salida nueva sin ver"}
            />
          )}
        </>
      ) : (
        <>
          {editing ? (
            <input
              autoFocus
              aria-label="Nuevo nombre de la pestaña"
              className="field !h-6 !px-1.5 flex-1 min-w-0 !text-[12px]"
              defaultValue={title}
              onMouseDown={(e) => e.stopPropagation()}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => act.commit(t.id, e.currentTarget.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                  act.focusTab(t.id);
                }
                if (e.key === "Escape") {
                  act.cancelEdit();
                  act.focusTab(t.id);
                }
              }}
            />
          ) : (
            <span className={`truncate flex-1 min-w-0 ${t.title ? "italic" : ""}`}>{title}</span>
          )}
          {t.readOnly && <ReadOnlyMark />}
          {inBc && (
            <span
              title="Recibe lo que envías desde Notas, catálogo y botones (difusión)"
              className={`shrink-0 grid place-items-center ${active ? "text-[var(--bc-mark)]" : "text-warn"}`}
            >
              <Radio aria-hidden size={12} />
            </span>
          )}
          {marker === "alert" ? (
            <span aria-hidden className="text-[11px] font-semibold text-danger shrink-0" title="Alerta por palabra clave">
              ▲
            </span>
          ) : marker === "activity" ? (
            <span aria-hidden className="w-[3px] h-3.5 rounded-full bg-accent shrink-0" title="Salida nueva sin ver" />
          ) : null}
          <TabEnd status={status} active={active} tabIndex={canFocus ? 0 : -1} title={title} onClose={() => act.close(t.id)} />
        </>
      )}
    </div>
  );
});

export const VerticalTabs = memo(function VerticalTabs(props: TabBarProps) {
  const { tabs, states, activeId, onSelect, onClose, onRename, activity, alerted, onTabLayout, split, onSplit, focusMode, onToggleFocus } = props;
  const drag = useTabDrag("data-id", "y", props.onReorder);
  const [width, setWidth] = useState(() => clamp(stored("vtabsWidth", DEFAULT_W)));
  const [collapsed, setCollapsed] = useState(() => stored("vtabsCollapsed", false));
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; radio?: boolean } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => persist("vtabsCollapsed", collapsed), [collapsed]);

  // Pestañas destino de la difusión (Notas, catálogo, botones) y número de panel en la vista dividida:
  // los mismos que marca la barra horizontal.
  const bc = useBroadcastTargets();
  const bcIds = useMemo(() => (bc.multi ? new Set(bc.ids) : null), [bc]);
  const paneOf = useMemo(() => tabPaneNumbers(props.splitPanes, tabs.map((t) => t.id)), [props.splitPanes, tabs]);
  const activeTab = tabs.find((t) => t.id === activeId);

  const commit = (id: string, value: string) => {
    setEditing(null);
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    const v = value.trim();
    onRename(id, v && v !== tab.session.name ? v : undefined);
  };

  const rename = (id: string) => {
    setCollapsed(false);
    setEditing(id);
  };

  // Redimensionado: el ancho se guarda al soltar, no en cada movimiento.
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let last = startW;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.style.cursor = "col-resize";
    // Un cambio de ancho por cuadro: el mouse emite eventos más rápido que el refresco.
    let frame = 0;
    const move = (ev: PointerEvent) => {
      last = clamp(startW + ev.clientX - startX);
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          setWidth(last);
        });
    };
    const up = () => {
      cancelAnimationFrame(frame);
      setWidth(last);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.style.cursor = "";
      persist("vtabsWidth", last);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  // Teclado de la lista (flechas, Inicio/Fin, Enter, F2, Supr, tecla de menú): lógica común con la barra horizontal.
  const ids = useMemo(() => tabs.map((t) => t.id), [tabs]);
  const keys = useTabKeys({
    orientation: "vertical",
    attr: "data-id",
    ids,
    onSelect,
    onClose,
    onRename: (id) => rename(id),
    onMenu: (id, el) => {
      const t = tabs.find((x) => x.id === id);
      const r = el.getBoundingClientRect();
      if (t) setMenu({ x: r.left + 24, y: r.bottom, items: tabMenuItems(t, states[id], props, () => rename(id)) });
    },
  });

  // Acciones con identidad fija (ver TabBar): la salida nueva de una pestaña no redibuja las demás.
  const live = useRef({ tabs, states, editing, onSelect, onClose, props, drag, keys, commit, rename });
  live.current = { tabs, states, editing, onSelect, onClose, props, drag, keys, commit, rename };
  const act = useMemo<TabActs>(
    () => ({
      mouseDown: (e, id) => {
        const L = live.current;
        if (e.button === 1) {
          e.preventDefault();
          L.onClose(id);
        } else {
          // El clic no enfoca la pestaña: el foco sigue en la terminal (ver TabBar).
          e.preventDefault();
          if (e.button !== 0) return;
          L.onSelect(id);
          L.drag.begin(e, id);
          if (L.editing !== id) L.props.onFocusTab?.(id);
        }
      },
      rename: (id) => live.current.rename(id),
      contextMenu: (e, id) => {
        const L = live.current;
        e.preventDefault();
        L.onSelect(id);
        const t = L.tabs.find((x) => x.id === id);
        if (t) setMenu({ x: e.clientX, y: e.clientY, items: tabMenuItems(t, L.states[id], L.props, () => live.current.rename(id)) });
      },
      commit: (id, value) => live.current.commit(id, value),
      cancelEdit: () => setEditing(null),
      focusTab: (id) => live.current.keys.focusTab(id),
      close: (id) => live.current.onClose(id),
    }),
    [],
  );

  // Un único tab enfocable con Tab (roving tabindex): el activo o, si no hay (p. ej. se ve
  // Herramientas), el primero.
  const focusId = tabs.some((t) => t.id === activeId) ? activeId : tabs[0]?.id;
  const paletteKeys = isMac ? "Meta+K" : "Control+Shift+K";
  const iconBtn = (on: boolean) => `w-7 h-7 shrink-0 grid place-items-center rounded-md hover:bg-hover ${on ? "text-accent" : "text-muted hover:text-fg"}`;
  // Buscar e Historial de la pestaña activa (solo con una terminal a la vista; Historial no aplica a SCP).
  const findBtn = activeTab && props.onToggleFind && (
    <button
      onClick={props.onToggleFind}
      title={`Buscar en la terminal (${modLabel}F)`}
      aria-label="Buscar en la terminal"
      aria-pressed={!!props.findOpen}
      className={iconBtn(!!props.findOpen)}
    >
      <TextSearch aria-hidden size={15} />
    </button>
  );
  const historyBtn = activeTab && !activeTab.session.scp && props.onToggleHistory && (
    <button
      onClick={props.onToggleHistory}
      // HistoryMenu no se cierra al hacer clic aquí (el botón lo alterna).
      data-history-btn=""
      title={`Historial de comandos enviados (${historyLabel})`}
      aria-label="Historial de comandos enviados"
      aria-pressed={!!props.historyOpen}
      className={iconBtn(!!props.historyOpen)}
    >
      <History aria-hidden size={15} />
    </button>
  );
  // Ancho útil del Command Center (columna menos márgenes y botones de la terminal): el texto solo
  // va si cabe entero junto al atajo; si no, lupa y atajo; en el mínimo, solo la lupa.
  const paletteW = width - 12 - (findBtn ? 28 : 0) - (historyBtn ? 28 : 0);
  const paletteKbd = paletteW >= (isMac ? 56 : 112);
  const paletteText = paletteW >= (isMac ? 205 : 270);
  const termActions = findBtn || historyBtn ? (
    <>
      {findBtn}
      {historyBtn}
    </>
  ) : null;

  return (
    <nav
      aria-label="Pestañas"
      className="relative shrink-0 flex flex-col min-h-0 border-r border-line bg-chrome"
      style={{ width: collapsed ? RAIL_W : width }}
    >
      {/* Encabezado: reúne los controles que en horizontal van en la barra superior (que aquí no existe). */}
      <div className={`shrink-0 flex items-center gap-0.5 ${collapsed ? "flex-col py-1" : "h-9 pl-3 pr-1.5"}`}>
        {!collapsed &&
          (focusMode ? (
            <button
              onClick={onToggleFocus}
              title={`Salir del modo foco (${focusLabel})`}
              className="flex-1 min-w-0 h-7 px-1.5 -ml-1.5 flex items-center gap-1.5 rounded-md text-left text-[12px] text-accent hover:bg-hover"
            >
              <Minimize2 size={14} className="shrink-0" />
              <span className="truncate">Salir del modo foco</span>
            </button>
          ) : (
            <span className="flex-1 min-w-0 truncate text-[11px] font-semibold uppercase tracking-wide text-muted">
              Pestañas {tabs.length > 0 && <span className="tabular-nums font-normal">· {tabs.length}</span>}
            </span>
          ))}
        {onSplit && (
          <button
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4, items: splitMenuItems(split ?? null, onSplit), radio: true });
            }}
            title={split ? `Vista dividida: ${layoutLabel[split]}` : "Vista dividida: ver 2 o 4 pestañas a la vez"}
            aria-label="Vista dividida"
            aria-haspopup="menu"
            aria-pressed={!!split}
            className={`w-7 h-7 shrink-0 grid place-items-center rounded-md hover:bg-hover ${split ? "text-accent" : "text-muted hover:text-fg"}`}
          >
            {split === "rows" ? <Rows2 size={15} /> : split === "grid" ? <LayoutGrid size={15} /> : <Columns2 size={15} />}
          </button>
        )}
        {onToggleFocus && (collapsed || !focusMode) && (
          <button
            onClick={onToggleFocus}
            title={focusMode ? `Salir del modo foco (${focusLabel})` : `Modo foco: solo pestañas y terminal (${focusLabel})`}
            aria-label={focusMode ? "Salir del modo foco" : "Modo foco"}
            aria-pressed={!!focusMode}
            className={`w-7 h-7 shrink-0 grid place-items-center rounded-md hover:bg-hover ${focusMode ? "text-accent" : "text-muted hover:text-fg"}`}
          >
            {focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        {collapsed && props.onPalette && (
          <button onClick={props.onPalette} title={`Buscar sesión o acción (${modLabel}K)`} aria-label="Buscar sesión o acción" aria-keyshortcuts={paletteKeys} data-command-center="" className={iconBtn(false)}>
            <Search aria-hidden size={14} />
          </button>
        )}
        {collapsed && termActions}
        <button
          onClick={() => setCollapsed((c) => !c)}
          title={collapsed ? "Expandir pestañas" : "Plegar pestañas a iconos"}
          aria-label={collapsed ? "Expandir pestañas" : "Plegar pestañas"}
          aria-expanded={!collapsed}
          className="w-7 h-7 shrink-0 grid place-items-center rounded-md text-muted hover:text-fg hover:bg-hover"
        >
          {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </button>
      </div>
      {/* Command Center y acciones de la terminal activa, como en la barra horizontal. */}
      {!collapsed && (props.onPalette || termActions) && (
        <div className="shrink-0 flex items-center gap-0.5 pl-1.5 pr-1.5 pb-1.5">
          {props.onPalette && (
            <button
              onClick={props.onPalette}
              title={`Buscar sesión o acción (${modLabel}K)`}
              aria-label="Buscar sesión o acción"
              aria-keyshortcuts={paletteKeys}
              data-command-center=""
              className="flex-1 min-w-0 h-7 px-2 flex items-center gap-2 rounded-md border border-line bg-panel text-[12px] text-muted hover:text-fg hover:border-field-line"
            >
              <Search aria-hidden size={13} className="shrink-0" />
              {/* Angosta: solo la lupa y el atajo (el nombre queda en title y aria-label), nunca texto truncado. */}
              {paletteText ? <span className="flex-1 min-w-0 truncate text-left">Buscar sesión o acción</span> : <span className="flex-1" />}
              {paletteKbd && <kbd className="shrink-0 text-[11px] font-sans">{modLabel}K</kbd>}
            </button>
          )}
          {termActions}
        </div>
      )}

      <div
        ref={keys.listRef}
        role="tablist"
        aria-orientation="vertical"
        aria-label="Pestañas abiertas"
        onKeyDown={keys.onKeyDown}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget || !onTabLayout) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, items: layoutItem(props) });
        }}
        className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-width:thin] flex flex-col gap-0.5 pb-1 ${collapsed ? "px-0" : "px-1.5"}`}
      >
        {tabs.map((t) => {
          const active = t.id === activeId;
          const marker = alerted?.has(t.id) && !active ? "alert" : activity.has(t.id) && !active ? "activity" : null;
          return (
            <VTab
              key={t.id}
              tab={t}
              active={active}
              status={states[t.id]?.status ?? "connecting"}
              marker={marker}
              pane={paneOf.get(t.id)}
              bc={!!bcIds?.has(t.id)}
              editing={editing === t.id}
              focusable={focusId === t.id}
              dragging={drag.dragId === t.id}
              drop={drag.target?.id === t.id ? (drag.target.after ? "bottom" : "top") : null}
              collapsed={collapsed}
              act={act}
            />
          );
        })}
        <button
          // El menú se cierra con un clic fuera (mousedown): sin esto, un segundo clic en el "+" lo cierra y lo reabre.
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu((m) => (m ? null : { x: r.left, y: r.bottom + 4, items: newTabMenuItems(props) }));
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, items: newTabMenuItems(props) });
          }}
          title={`Nueva pestaña: terminal local (${modLabel}T), conexión rápida (${modLabel}O) o nueva sesión`}
          aria-label="Nueva pestaña"
          aria-haspopup="menu"
          className={
            collapsed
              ? "mx-auto mt-0.5 w-8 h-8 shrink-0 grid place-items-center rounded-md text-muted hover:text-fg hover:bg-hover"
              : "mt-0.5 h-8 shrink-0 flex items-center gap-2 pl-2.5 rounded-md text-[12.5px] text-muted hover:text-fg hover:bg-hover"
          }
        >
          <Plus size={14} />
          {!collapsed && "Nueva pestaña"}
        </button>
      </div>

      {onTabLayout && (
        <div className={`h-9 shrink-0 flex items-center border-t border-line ${collapsed ? "justify-center" : "px-1.5"}`}>
          <button
            onClick={() => onTabLayout("horizontal")}
            title="Mostrar las pestañas arriba (horizontales)"
            aria-label="Pestañas horizontales"
            className={
              collapsed
                ? "w-7 h-7 grid place-items-center rounded-md text-muted hover:text-fg hover:bg-hover"
                : "h-7 px-1.5 flex items-center gap-1.5 rounded-md text-[12px] text-muted hover:text-fg hover:bg-hover"
            }
          >
            <PanelTop size={14} />
            {!collapsed && "Pestañas arriba"}
          </button>
        </div>
      )}

      {!collapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Ancho de las pestañas"
          aria-valuemin={MIN_W}
          aria-valuemax={MAX_W}
          aria-valuenow={width}
          onPointerDown={startResize}
          onDoubleClick={() => {
            setWidth(DEFAULT_W);
            persist("vtabsWidth", DEFAULT_W);
          }}
          title="Arrastra para cambiar el ancho · doble clic: restaurar"
          className="absolute -right-1 top-0 bottom-0 w-2 cursor-col-resize z-10 hover:bg-[var(--selected)]"
        />
      )}
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
    </nav>
  );
});
