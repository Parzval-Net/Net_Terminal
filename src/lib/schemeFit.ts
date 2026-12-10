/**
 * Ajuste de legibilidad de un esquema de color: lleva cada color de texto (texto, cursor y los 16 ANSI) a una
 * razón de contraste mínima contra el fondo moviendo solo la luminosidad en OKLCH (el tono y la saturación se
 * conservan mientras el color quepa en sRGB), con el cambio mínimo. Después separa lo que quedó parecido:
 * cada color normal de su brillante, el blanco (o el negro, en fondo oscuro) del texto normal, y los tonos entre
 * sí. Usa las funciones de contraste (WCAG 2.x) y de distancia (OKLab) de hlPalette.ts, las del resaltado.
 *
 * Es una función pura e idempotente: aplicarla a un resultado ya ajustado no cambia nada. Los presets legibles de
 * theme.ts se calcularon con ella y se guardan ya calculados; una prueba revisa que sigan cumpliéndola.
 */
import { MIN_CONTRAST, contrast, deltaE, fromLch, lch, luminance, parseColor } from "./hlPalette";
import { ANSI_KEYS } from "./termSchemes";

export interface FitOptions {
  /** Razón mínima del texto y los ANSI contra el fondo (WCAG AA para texto: 4,5). */
  min?: number;
  /** Razón mínima del cursor (por defecto, la misma que el texto). */
  cursorMin?: number;
  /** ΔE (OKLab) mínimo entre un color normal y su brillante. */
  pairDelta?: number;
  /** ΔE mínimo entre el texto normal y el blanco (negro en fondo oscuro), que es el gris que queda junto al fondo. */
  fgDelta?: number;
  /** ΔE mínimo entre dos tonos (rojo, verde, amarillo, azul, magenta, cian) del mismo grupo. */
  hueDelta?: number;
  /** ΔE mínimo entre los cuatro grises ANSI (negro, blanco y sus brillantes). */
  grayDelta?: number;
}

export const FIT_DEFAULTS: Required<FitOptions> = { min: MIN_CONTRAST, cursorMin: MIN_CONTRAST, pairDelta: 0.05, fgDelta: 0.05, hueDelta: 0.06, grayDelta: 0.04 };

type Theme = Record<string, string>;
const HUES = ["red", "green", "yellow", "blue", "magenta", "cyan"] as const;
const hex6 = (c: string) => c.slice(0, 7).toLowerCase();
/** Con luminancia relativa sobre 0,179 el texto negro contrasta más que el blanco: el fondo es «claro». */
const isLightBg = (bg: string) => luminance(parseColor(bg) ?? [0, 0, 0]) > 0.179;

/** Menor cambio de luminosidad, hacia el lado que se aleja del fondo, que alcanza la razón `min`. */
function minimalFit(color: string, bg: string, min: number): string {
  const c = hex6(color);
  if (contrast(c, bg) >= min) return c;
  const [L, C, h] = lch(c);
  const away = isLightBg(bg) ? -1 : 1;
  for (const dir of [away, -away]) {
    for (let t = 0.002; t <= 1.0001; t += 0.002) {
      const l = L + dir * t;
      if (l < 0 || l > 1) break;
      const cand = fromLch(l, C, h);
      if (contrast(cand, bg) >= min) return cand;
    }
  }
  return fromLch(isLightBg(bg) ? 0.1 : 0.97, 0, h);
}

/**
 * Candidato más cercano en luminosidad que cumple `ok`; null si no hay. A igual distancia se prueba primero el
 * lado `first` (1 = más claro, -1 = más oscuro; por defecto el que se aleja del fondo).
 */
function nearest(color: string, bg: string, ok: (c: string) => boolean, first: 1 | -1 = isLightBg(bg) ? -1 : 1): string | null {
  const [L, C, h] = lch(hex6(color));
  for (let t = 0.004; t <= 1.0001; t += 0.004) {
    for (const dir of [first, -first]) {
      const l = L + dir * t;
      if (l < 0 || l > 1) continue;
      const cand = fromLch(l, C, h);
      if (ok(cand)) return cand;
    }
  }
  return null;
}

/**
 * Esquema con los colores de texto legibles contra el fondo (ver el comentario del módulo). `theme` trae al menos
 * `background`; lo que no sea color de texto (fondo, selección, texto bajo el cursor) no se toca.
 */
export function fitScheme<T extends Theme>(theme: T, options: FitOptions = {}): T {
  const o = { ...FIT_DEFAULTS, ...options, cursorMin: options.cursorMin ?? options.min ?? FIT_DEFAULTS.cursorMin };
  const bg = hex6(theme.background ?? "#000000");
  const out: Theme = { ...theme };
  const fitKeys = ["foreground", "cursor", ...ANSI_KEYS].filter((k) => parseColor(out[k]));

  // 1. Contraste mínimo contra el fondo.
  for (const k of fitKeys) out[k] = minimalFit(out[k], bg, k === "cursor" ? o.cursorMin : o.min);

  const light = isLightBg(bg);
  const near = light ? "white" : "black";
  const fg = out.foreground ? hex6(out.foreground) : null;
  const passes = (c: string) => contrast(c, bg) >= o.min;
  const gray = (c: string) => lch(c)[1] < 0.04;
  const GRAYS = ["black", "brightBlack", "white", "brightWhite"];
  /** `c` (candidato para `k`) queda a `grayDelta` de los otros grises ANSI. */
  const apart = (k: string, c: string) => !GRAYS.includes(k) || GRAYS.every((g) => g === k || !out[g] || !gray(out[g]) || deltaE(c, out[g]) >= o.grayDelta);
  // Varias pasadas: separar un color puede acercarlo a otro; con cuatro se estabiliza en la práctica.
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    const set = (k: string, v: string | null) => {
      if (v && v !== out[k]) {
        out[k] = v;
        changed = true;
      }
    };
    // 2. El gris junto al fondo (blanco en claro, negro en oscuro), distinto del texto normal.
    if (fg) {
      for (const k of [near, `bright${near[0].toUpperCase()}${near.slice(1)}`]) {
        if (!out[k] || deltaE(out[k], fg) >= o.fgDelta) continue;
        set(k, nearest(out[k], bg, (c) => passes(c) && deltaE(c, fg) >= o.fgDelta && apart(k, c)));
      }
    }
    // 2b. Los cuatro grises distintos entre sí (en el orden del más cercano al fondo al más lejano).
    const grays = (light ? ["white", "brightWhite", "brightBlack", "black"] : ["black", "brightBlack", "brightWhite", "white"]).filter((k) => out[k] && gray(out[k]));
    for (let i = 1; i < grays.length; i++) {
      const k = grays[i];
      const prev = grays.slice(0, i);
      if (prev.every((p) => deltaE(out[k], out[p]) >= o.grayDelta)) continue;
      set(k, nearest(out[k], bg, (c) => passes(c) && prev.every((p) => deltaE(c, out[p]) >= o.grayDelta)));
    }
    // 3. Cada color normal distinto de su brillante.
    for (let i = 0; i < 8; i++) {
      const n = ANSI_KEYS[i];
      const b = ANSI_KEYS[i + 8];
      if (!out[n] || !out[b] || deltaE(out[n], out[b]) >= o.pairDelta) continue;
      const g = gray(out[b]);
      const strict = (c: string) => passes(c) && deltaE(c, out[n]) >= o.pairDelta && (!g || !fg || deltaE(c, fg) >= o.fgDelta * 0.6) && apart(b, c);
      // El brillante prefiere ser más claro que el normal; si el contraste no lo permite, más oscuro.
      set(b, nearest(out[b], bg, strict, 1) ?? nearest(out[b], bg, (c) => passes(c) && deltaE(c, out[n]) >= o.pairDelta, 1));
    }
    // 4. Tonos distintos entre sí, por grupo (normales y brillantes).
    for (const group of [HUES as readonly string[], HUES.map((h) => `bright${h[0].toUpperCase()}${h.slice(1)}`)]) {
      for (let a = 0; a < group.length; a++) {
        for (let b = a + 1; b < group.length; b++) {
          const ka = group[a];
          const kb = group[b];
          if (!out[ka] || !out[kb] || deltaE(out[ka], out[kb]) >= o.hueDelta) continue;
          const others = group.filter((k) => k !== kb && out[k]);
          const [L, C, h] = lch(out[kb]);
          let best: string | null = null;
          for (const dh of [6, -6, 12, -12, 18, -18, 24, -24, 30, -30, 40, -40]) {
            const cand = minimalFit(fromLch(L, C, h + dh), bg, o.min);
            if (others.every((k) => deltaE(cand, out[k]) >= o.hueDelta)) {
              best = cand;
              break;
            }
          }
          set(kb, best);
        }
      }
    }
    if (!changed) break;
  }
  return out as T;
}

/** Colores de texto que no alcanzan la razón mínima contra el fondo (claves y razón), de menor a mayor razón. */
export function lowContrast(theme: Theme, min = FIT_DEFAULTS.min): { key: string; ratio: number }[] {
  const bg = hex6(theme.background ?? "#000000");
  return ["foreground", ...ANSI_KEYS]
    .filter((k) => parseColor(theme[k]))
    .map((k) => ({ key: k, ratio: contrast(hex6(theme[k]), bg) }))
    .filter((r) => r.ratio < min - 0.005)
    .sort((a, b) => a.ratio - b.ratio);
}

/** Peor razón de contraste (texto y 16 ANSI) contra el fondo. */
export function worstContrast(theme: Theme): { key: string; ratio: number } {
  const bg = hex6(theme.background ?? "#000000");
  return ["foreground", ...ANSI_KEYS]
    .filter((k) => parseColor(theme[k]))
    .map((k) => ({ key: k, ratio: contrast(hex6(theme[k]), bg) }))
    .reduce((a, b) => (b.ratio < a.ratio ? b : a));
}
