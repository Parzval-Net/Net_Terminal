import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Columns2, History, LayoutGrid, Lock, Maximize2, Minimize2, Plus, Radio, Rows2, Search, TextSearch, X } from "lucide-react";
import { newTabMenuItems } from "./tabMenu";
import { SplitLayout, layoutLabel } from "../lib/split";
import { tabPaneNumbers } from "../lib/paneNumbers";
import type { TabLayout } from "../lib/settings";
import { MenuItem, layoutItem, splitMenuItems, tabMenuItems } from "./tabMenu";
import { ConnStatus, Tab, TabState, tabTitle } from "../types";
import { ContextMenu } from "./Sidebar";
import { SessionIcon, isQuickSession } from "./SessionIcon";
import { focusLabel, historyLabel, isMac, modLabel } from "../lib/platform";
import { resolveTargets, useBroadcastTarget, useWorkspace } from "../lib/broadcast";
import type { CloseScope } from "../lib/closeAll";
import { useTabDrag } from "../lib/tabDrag";
import { useTabKeys } from "../lib/useTabKeys";

export interface TabBarProps {
  tabs: Tab[];
  states: Record<string, TabState>;
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  /** Conexión rápida sin guardar y nueva sesión guardada (menú del "+"). */
  onQuickConnect?: () => void;
  onNewSession?: () => void;
  /** Crea un botón de la barra de botones (el menú del "+" y la paleta lo ofrecen aunque la barra esté oculta). */
  onNewButton?: () => void;
  /** Modo foco: solo pestañas y terminal. */
  focusMode?: boolean;
  onToggleFocus?: () => void;
  /** Break, buscar e historial de comandos de una pestaña (menú contextual). */
  onBreak?: (id: string) => void;
  onFind?: (id: string) => void;
  onHistory?: (id: string) => void;
  /** Guarda una pestaña abierta con conexión rápida como sesión. */
  onSaveAs?: (id: string) => void;
  /** Resaltado al vuelo, marcadores y solo lectura de una pestaña (menú contextual). */
  onHighlight?: (id: string) => void;
  onMarkHere?: (id: string) => void;
  onJumpMark?: (id: string, dir: "prev" | "next") => void;
  onMarks?: (id: string) => void;
  onToggleReadOnly?: (id: string) => void;
  /** Con "Sesiones visibles para agentes: solo las marcadas": marca o desmarca la sesión de la pestaña. */
  onToggleAgent?: (id: string) => void;
  agentMarked?: string[];
  /** Cerrar varias pestañas desde el menú contextual (con un solo aviso). */
  onCloseMany?: (scope: CloseScope, id: string) => void;
  onRename: (id: string, title: string | undefined) => void;
  onDuplicate: (id: string) => void;
  onReconnect: (id: string) => void;
  onDisconnect: (id: string) => void;
  onClearScrollback: (id: string) => void;
  onResetTerminal: (id: string) => void;
  onCopyAll: (id: string) => void;
  /** Pestañas con salida nueva sin ver. */
  activity: Set<string>;
  /** Vista dividida activa (null: una sola terminal). */
  split?: SplitLayout | null;
  onSplit?: (layout: SplitLayout | null) => void;
  /** Pestañas con una alerta por palabra clave sin ver. */
  alerted?: Set<string>;
  /** "vertical": las pestañas van en VerticalTabs y esta barra solo deja las acciones globales. */
  tabLayout?: TabLayout;
  onTabLayout?: (layout: TabLayout) => void;
  /** Clic en una pestaña: lleva el foco a su terminal (la pestaña activa no cambia al hacer clic en ella, y el foco podía quedar en el fondo). */
  onFocusTab?: (id: string) => void;
  /** Arrastrar una pestaña: la deja antes o después de `to`. */
  onReorder?: (from: string, to: string, after: boolean) => void;
  /** Abre la paleta "Buscar sesión o acción" (botón Command Center, siempre a la vista). */
  onPalette?: () => void;
  /** Buscar en la terminal e Historial de comandos de la pestaña activa: abren o cierran (los mismos de la barra de estado). */
  onToggleFind?: () => void;
  findOpen?: boolean;
  onToggleHistory?: () => void;
  historyOpen?: boolean;
  /** Pestaña de cada panel de la vista dividida (posición = número de panel - 1); null sin vista dividida. */
  splitPanes?: (string | null)[] | null;
}

/** Línea que marca dónde caerá la pestaña arrastrada. */
export const dropMark = (side: "left" | "right" | "top" | "bottom") =>
  `after:content-[''] after:absolute after:bg-accent after:pointer-events-none ${
    side === "left" ? "after:left-0 after:top-1 after:bottom-1 after:w-0.5"
    : side === "right" ? "after:right-0 after:top-1 after:bottom-1 after:w-0.5"
    : side === "top" ? "after:top-0 after:left-1 after:right-1 after:h-0.5"
    : "after:bottom-0 after:left-1 after:right-1 after:h-0.5"
  }`;

export const statusColor: Record<ConnStatus, string> = {
  connecting: "var(--warn)",
  connected: "var(--ok)",
  closed: "var(--muted)",
};

/**
 * Color del punto de estado. En la pestaña activa el fondo es el del tema de terminal, que
 * puede ser claro con la interfaz oscura (o al revés): se mezcla con --term-fg para que el
 * punto mantenga >= 3:1 contra ese fondo (WCAG 1.4.11).
 */
export const dotColor = (status: ConnStatus, active: boolean) =>
  active ? `color-mix(in oklab, ${statusColor[status]} 60%, var(--term-fg))` : statusColor[status];

/**
 * Punto de estado que se distingue por forma además de color (WCAG 1.4.1): conectada = círculo lleno,
 * conectando = medio lleno con pulso (solo sin reduced motion), desconectada = anillo vacío.
 * El estado se lee en el nombre accesible de la pestaña (`tabLabel`), por eso es decorativo.
 */
export function StatusDot({ status, active, className = "" }: { status: ConnStatus; active: boolean; className?: string }) {
  const c = dotColor(status, active);
  const style =
    status === "connected"
      ? { background: c, boxShadow: `inset 0 0 0 1.5px ${c}` }
      : status === "connecting"
        ? { background: `linear-gradient(90deg, ${c} 50%, transparent 50%)`, boxShadow: `inset 0 0 0 1.5px ${c}` }
        : { background: "transparent", boxShadow: `inset 0 0 0 1.5px ${c}` };
  return (
    <span
      aria-hidden
      data-status={status}
      className={`w-2 h-2 rounded-full shrink-0 ${status === "connecting" ? "motion-safe:animate-pulse" : ""} ${className}`}
      style={style}
    />
  );
}

/**
 * Botón "cerrar" de una pestaña. La pestaña activa usa el fondo del tema de terminal, así que
 * el color va sobre --term-fg (no sobre --muted, que es de la interfaz: en modo oscuro con un
 * tema claro, o al revés, no contrasta). Siempre visible al enfocar con el teclado.
 */
export const closeBtnClass = (active: boolean) =>
  `hidden group-hover:grid group-focus-within:grid focus-visible:grid w-6 h-6 shrink-0 place-items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-accent ${
    active ? "text-term-fg/70 hover:text-term-fg hover:bg-term-fg/15" : "text-muted hover:text-fg hover:bg-hover"
  }`;

/**
 * Extremo de una pestaña: el punto de estado y, al pasar el mouse o enfocar, el botón de cierre en el mismo lugar.
 * La casilla de 24 x 24 px se reserva siempre: la pestaña no cambia de ancho (ni el título se corre) al pasar el mouse.
 */
export function TabEnd({ status, active, tabIndex, title, onClose }: { status: ConnStatus; active: boolean; tabIndex: number; title: string; onClose: () => void }) {
  return (
    <span className="relative w-6 h-6 shrink-0 grid place-items-center">
      <StatusDot status={status} active={active} className="group-hover:invisible group-focus-within:invisible" />
      <button
        tabIndex={tabIndex}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={onClose}
        title={`Cerrar (${modLabel}W)`}
        aria-label={`Cerrar ${title}`}
        className={`absolute inset-0 ${closeBtnClass(active)}`}
      >
        <X size={12} />
      </button>
    </span>
  );
}

/** Nombre accesible de una pestaña: título, estado de conexión y marcas pendientes (el punto y los símbolos no se leen). */
export const tabLabel = (title: string, status: ConnStatus, marker: "alert" | "activity" | null, readOnly = false) =>
  `${title}, ${status === "connected" ? "conectada" : status === "connecting" ? "conectando" : "desconectada"}${
    readOnly ? ", solo lectura" : ""
  }${marker === "alert" ? ", alerta por palabra clave" : marker === "activity" ? ", salida nueva" : ""}`;

/** Candado de una pestaña en solo lectura: forma además de color; el estado también va en el nombre accesible (tabLabel). */
export function ReadOnlyMark({ className = "", size = 11 }: { className?: string; size?: number }) {
  return (
    <span title="Solo lectura" className={`shrink-0 grid place-items-center ${className}`}>
      <Lock aria-hidden size={size} />
    </span>
  );
}

/** Acciones de una pestaña (identidad fija para que las pestañas memorizadas no se redibujen). */
export interface TabActs {
  mouseDown: (e: React.MouseEvent, id: string) => void;
  rename: (id: string) => void;
  contextMenu: (e: React.MouseEvent, id: string) => void;
  commit: (id: string, value: string) => void;
  cancelEdit: () => void;
  focusTab: (id: string) => void;
  close: (id: string) => void;
}

/** Datos de una pestaña: primitivos y el objeto de la pestaña (que solo cambia si cambia ella). */
export interface TabItemProps {
  tab: Tab;
  active: boolean;
  status: ConnStatus;
  marker: "alert" | "activity" | null;
  pane: number | undefined;
  bc: boolean;
  editing: boolean;
  focusable: boolean;
  dragging: boolean;
  act: TabActs;
}

/** Pestaña de la barra horizontal. */
const HTab = memo(function HTab({ tab: t, active, status, marker, pane, bc, editing, focusable, dragging, drop, act }: TabItemProps & { drop: "left" | "right" | null }) {
  return (
    <div
      data-tab={t.id}
      role="tab"
      aria-selected={active}
      aria-label={`${tabLabel(tabTitle(t), status, marker, t.readOnly)}${pane ? `, panel ${pane}` : ""}${bc ? ", recibe la difusión" : ""}`}
      tabIndex={focusable ? 0 : -1}
      onMouseDown={(e) => act.mouseDown(e, t.id)}
      onDoubleClick={() => act.rename(t.id)}
      onContextMenu={(e) => act.contextMenu(e, t.id)}
      title={`${tabTitle(t)}${t.title ? ` (${t.session.name})` : ""}\nArrastra para mover · doble clic: renombrar · clic derecho: opciones · clic medio: cerrar`}
      className={`group relative flex items-center gap-2 h-7 pl-3 pr-1 min-w-[128px] max-w-[220px] rounded-t-lg text-[12.5px] cursor-default focus-visible:outline-offset-[-2px] ${
        dragging ? "opacity-50" : ""
      } ${drop ? dropMark(drop) : ""} ${
        bc ? (active ? "shadow-[inset_0_2px_0_0_var(--bc-mark)]" : "shadow-[inset_0_2px_0_0_var(--warn)]") : ""
      } ${
        active
          ? "bg-term text-term-fg border border-line border-b-transparent -mb-px"
          : "text-muted hover:text-fg hover:bg-hover"
      }`}
      // En la pestaña activa el fondo es el del tema de terminal: el aviso de difusión se mezcla con
      // --term-fg, como el punto de estado (dotColor), para mantener >= 3:1 en cualquier combinación.
      style={bc && active ? ({ "--bc-mark": "color-mix(in oklab, var(--warn) 60%, var(--term-fg))" } as React.CSSProperties) : undefined}
    >
      {pane && (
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
      {editing ? (
        <input
          autoFocus
          className="field !h-6 !px-1.5 flex-1 min-w-0 !text-[12px]"
          defaultValue={tabTitle(t)}
          onMouseDown={(e) => e.stopPropagation()}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => act.commit(t.id, e.currentTarget.value)}
          aria-label="Nuevo nombre de la pestaña"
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
        <span className={`truncate flex-1 ${t.title ? "italic" : ""}`}>{tabTitle(t)}</span>
      )}
      {t.readOnly && <ReadOnlyMark />}
      {bc && (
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
      ) : marker === "activity" && (
        <span aria-hidden className="w-[3px] h-3.5 rounded-full bg-accent shrink-0" title="Salida nueva sin ver" />
      )}
      <TabEnd status={status} active={active} tabIndex={focusable ? 0 : -1} title={tabTitle(t)} onClose={() => act.close(t.id)} />
    </div>
  );
});

export const TabBar = memo(function TabBar(props: TabBarProps) {
  const {
  tabs,
  states,
  activeId,
  onSelect,
  onClose,
  onRename,
  activity,
  split = null,
  onSplit,
  alerted,
  tabLayout,
  } = props;
  const vertical = tabLayout === "vertical";
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; radio?: boolean } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const drag = useTabDrag("data-tab", "x", props.onReorder);
  // Teclado de la lista (flechas, Supr, F2, tecla de menú): el mismo patrón que la barra vertical.
  const ids = useMemo(() => tabs.map((t) => t.id), [tabs]);
  const keys = useTabKeys({
    orientation: "horizontal",
    attr: "data-tab",
    ids,
    onSelect,
    onClose,
    onRename: setEditing,
    onMenu: (id, el) => {
      const t = tabs.find((x) => x.id === id);
      const r = el.getBoundingClientRect();
      if (t) setMenu({ x: r.left, y: r.bottom + 4, items: tabMenuItems(t, states[id], props, () => setEditing(id)) });
    },
  });
  // Un único tab entra en el orden de Tab (tabindex móvil): el activo o, si no hay, el primero.
  const focusId = tabs.some((t) => t.id === activeId) ? activeId : tabs[0]?.id;
  // La pestaña activa siempre visible: con muchas pestañas o la ventana angosta quedaba fuera
  // de la franja (que se desplaza sin barra visible).
  const stripRef = useRef<HTMLDivElement>(null);
  // Solo desplaza la franja (no los contenedores de la app) y en el cuadro siguiente: al cambiar de
  // pestaña con el teclado, medir en el mismo efecto forzaba un cálculo de diseño extra antes de pintar.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const strip = stripRef.current;
      const el = strip?.querySelector<HTMLElement>(`[data-tab="${activeId}"]`);
      if (!strip || !el) return;
      const r = el.getBoundingClientRect();
      const sr = strip.getBoundingClientRect();
      const left = r.left - sr.left + strip.scrollLeft;
      const right = left + r.width;
      if (left < strip.scrollLeft) strip.scrollLeft = left;
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
    });
    return () => cancelAnimationFrame(frame);
  }, [activeId, tabs.length]);

  // Con la ventana angosta (o muchas pestañas, o la vista dividida con sus botones) la franja se desplaza sin
  // barra visible y parte de las pestañas queda fuera de alcance: aparece un botón con la lista de todas.
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => setOverflow(strip.scrollWidth > strip.clientWidth + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(strip);
    if (strip.firstElementChild) ro.observe(strip.firstElementChild);
    // La rueda vertical del mouse desplaza la franja (que es horizontal).
    const wheel = (e: WheelEvent) => {
      if (strip.scrollWidth <= strip.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.ctrlKey) return;
      strip.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    strip.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      strip.removeEventListener("wheel", wheel);
    };
  }, [vertical, tabs.length]);

  // Pestañas que reciben lo que se envía desde Notas, catálogo o botones cuando el destino no es
  // solo la pestaña actual: llevan borde superior de aviso e ícono (forma además de color).
  const bcTarget = useBroadcastTarget();
  const workspace = useWorkspace();
  const bcIds = useMemo(() => {
    if (bcTarget.mode === "current") return null;
    const r = resolveTargets(bcTarget, tabs, (id) => states[id]?.status, activeId, workspace.panes);
    return new Set(r.targets.map((t) => t.id));
  }, [bcTarget, tabs, states, activeId, workspace.panes]);
  // Número de panel de cada pestaña en la vista dividida (el mismo que muestra la cabecera del panel):
  // sigue el orden de la barra, de izquierda a derecha.
  const paneOf = useMemo(() => tabPaneNumbers(props.splitPanes, tabs.map((t) => t.id)), [props.splitPanes, tabs]);
  const activeTab = tabs.find((t) => t.id === activeId);

  const commit = (id: string, value: string) => {
    setEditing(null);
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    const v = value.trim();
    onRename(id, v && v !== tab.session.name ? v : undefined);
  };

  // Acciones de las pestañas con identidad fija (leen lo último de `live`): así cada pestaña es un
  // componente memorizado y la salida nueva de una pestaña en segundo plano no redibuja las demás.
  const live = useRef({ tabs, states, editing, onSelect, onClose, props, drag, keys, commit });
  live.current = { tabs, states, editing, onSelect, onClose, props, drag, keys, commit };
  const act = useMemo<TabActs>(
    () => ({
      mouseDown: (e, id) => {
        const L = live.current;
        if (e.button === 1) {
          e.preventDefault();
          L.onClose(id);
        } else {
          // El clic no enfoca la pestaña: el foco sigue en la terminal (si quedara en la
          // pestaña, Supr la cerraría y lo tecleado no llegaría al equipo). El foco por
          // teclado (Tab y flechas) no cambia.
          if (L.editing !== id) e.preventDefault();
          L.onSelect(id);
          if (L.editing !== id) L.drag.begin(e, id);
          if (e.button === 0 && L.editing !== id) L.props.onFocusTab?.(id);
        }
      },
      rename: (id) => setEditing(id),
      contextMenu: (e, id) => {
        const L = live.current;
        e.preventDefault();
        L.onSelect(id);
        const t = L.tabs.find((x) => x.id === id);
        if (t) setMenu({ x: e.clientX, y: e.clientY, items: tabMenuItems(t, L.states[id], L.props, () => setEditing(id)) });
      },
      commit: (id, value) => live.current.commit(id, value),
      cancelEdit: () => setEditing(null),
      focusTab: (id) => live.current.keys.focusTab(id),
      close: (id) => live.current.onClose(id),
    }),
    [],
  );

  // En vertical, las pestañas y sus controles (vista dividida, modo foco) viven en VerticalTabs.
  if (vertical) return null;

  return (
    <div className="@container h-[34px] shrink-0 flex items-end gap-1 px-1.5 bg-chrome border-b border-line">
      <div
        ref={stripRef}
        className="flex-1 min-w-0 self-stretch flex items-end gap-0.5 overflow-x-auto [scrollbar-width:none]"
        onContextMenu={(e) => {
          // Clic derecho en el espacio libre de la barra: alternar horizontal/vertical.
          if (e.target !== e.currentTarget || !props.onTabLayout) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, items: layoutItem(props) });
        }}
      >
        <div
          ref={keys.listRef}
          role="tablist"
          aria-orientation="horizontal"
          aria-label="Pestañas abiertas"
          onKeyDown={keys.onKeyDown}
          className="flex items-end gap-0.5 shrink-0"
        >
        {!vertical && tabs.map((t) => {
          const active = t.id === activeId;
          const marker = alerted?.has(t.id) && !active ? "alert" : activity.has(t.id) && !active ? "activity" : null;
          return (
            <HTab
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
              drop={drag.target?.id === t.id ? (drag.target.after ? "right" : "left") : null}
              act={act}
            />
          );
        })}
        </div>
        {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
        {!vertical && (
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
            className="mb-[5px] ml-1 w-7 h-6 shrink-0 grid place-items-center rounded-md text-muted hover:text-fg hover:bg-hover"
          >
            <Plus size={16} />
          </button>
        )}
      </div>
      {overflow && (
        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu((m) =>
              m
                ? null
                : {
                    x: Math.max(4, r.right - 240),
                    y: r.bottom + 4,
                    radio: true,
                    items: [
                      ...tabs.map((t): MenuItem => [`${paneOf.get(t.id) ? `${paneOf.get(t.id)}. ` : ""}${tabTitle(t)}`, <SessionIcon key={t.id} type={t.session.type} size={13} quick={isQuickSession(t.session)} />, () => onSelect(t.id), t.id === activeId]),
                      ["Nueva terminal local", <Plus size={13} />, props.onNew, false],
                    ],
                  },
            );
          }}
          title={`Todas las pestañas (${tabs.length})`}
          aria-label={`Todas las pestañas, ${tabs.length}`}
          aria-haspopup="menu"
          className="mb-[5px] h-6 shrink-0 flex items-center gap-0.5 px-1 rounded-md text-[11px] tabular-nums text-muted hover:text-fg hover:bg-hover"
        >
          {tabs.length}
          <ChevronDown aria-hidden size={13} />
        </button>
      )}
      {/* Acciones de la terminal activa: las mismas de la barra de estado, junto a las pestañas a las que se aplican. */}
      {activeTab && props.onToggleFind && (
        <button
          onClick={props.onToggleFind}
          title={`Buscar en la terminal (${modLabel}F)`}
          aria-label="Buscar en la terminal"
          aria-pressed={!!props.findOpen}
          className={`mb-[5px] w-7 h-6 shrink-0 grid place-items-center rounded-md hover:bg-hover ${props.findOpen ? "text-accent" : "text-muted hover:text-fg"}`}
        >
          <TextSearch aria-hidden size={15} />
        </button>
      )}
      {activeTab && !activeTab.session.scp && props.onToggleHistory && (
        <button
          onClick={props.onToggleHistory}
          // HistoryMenu no se cierra al hacer clic aquí (el botón lo alterna).
          data-history-btn=""
          title={`Historial de comandos enviados (${historyLabel})`}
          aria-label="Historial de comandos enviados"
          aria-pressed={!!props.historyOpen}
          className={`mb-[5px] w-7 h-6 shrink-0 grid place-items-center rounded-md hover:bg-hover ${props.historyOpen ? "text-accent" : "text-muted hover:text-fg"}`}
        >
          <History aria-hidden size={15} />
        </button>
      )}
      {props.onPalette && (
        // Command Center: la paleta siempre a la vista, no solo en la pantalla de inicio. En barras angostas queda solo la lupa.
        <button
          onClick={props.onPalette}
          title={`Buscar sesión o acción (${modLabel}K)`}
          aria-label="Buscar sesión o acción"
          aria-keyshortcuts={isMac ? "Meta+K" : "Control+Shift+K"}
          data-command-center=""
          className="mb-[5px] mx-1 h-6 w-7 @[760px]:w-[260px] shrink-0 flex items-center justify-center @[760px]:justify-start gap-2 @[760px]:px-2 rounded-md border border-line bg-panel text-[12px] text-muted hover:text-fg hover:border-field-line"
        >
          <Search aria-hidden size={13} className="shrink-0" />
          <span className="hidden @[760px]:inline flex-1 min-w-0 truncate text-left">Buscar sesión o acción</span>
          <kbd className="hidden @[760px]:inline shrink-0 text-[11px] font-sans">{modLabel}K</kbd>
        </button>
      )}
      {onSplit && (
        <button
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.right - 200, y: r.bottom + 4, items: splitMenuItems(split, onSplit), radio: true });
          }}
          title={split ? `Vista dividida: ${layoutLabel[split]}` : "Vista dividida: ver 2 o 4 pestañas a la vez"}
          aria-label="Vista dividida"
          aria-haspopup="menu"
          aria-pressed={!!split}
          className={`mb-[5px] w-7 h-6 shrink-0 grid place-items-center rounded-md hover:bg-hover ${split ? "text-accent" : "text-muted hover:text-fg"}`}
        >
          {split === "rows" ? <Rows2 size={15} /> : split === "grid" ? <LayoutGrid size={15} /> : <Columns2 size={15} />}
        </button>
      )}
      {props.onToggleFocus && (
        <button
          onClick={props.onToggleFocus}
          title={props.focusMode ? `Salir del modo foco (${focusLabel})` : `Modo foco: solo pestañas y terminal (${focusLabel})`}
          aria-label={props.focusMode ? "Salir del modo foco" : "Modo foco"}
          aria-pressed={!!props.focusMode}
          className={`mb-[5px] h-6 shrink-0 flex items-center gap-1.5 rounded-md hover:bg-hover ${
            props.focusMode ? "px-2 text-[12px] text-accent" : "w-7 justify-center text-muted hover:text-fg"
          }`}
        >
          {props.focusMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          {props.focusMode && "Salir del modo foco"}
        </button>
      )}
    </div>
  );
});

