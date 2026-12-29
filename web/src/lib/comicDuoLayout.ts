import type { ComicMode, ComicTurnMode } from '../../server/shared/reading';

export type EffectiveComicMode = 'page' | 'spread' | 'panel';

export interface ComicTurnMeta {
  key: ComicTurnMode;
  label: string;
  shortLabel: string;
}

export const COMIC_TURN_MODES: readonly ComicTurnMeta[] = [
  { key: 'curl', label: '仿真卷页', shortLabel: '卷页' },
  { key: 'ribbon', label: '横向连滚', shortLabel: '连滚' },
  { key: 'slide', label: '左右平移', shortLabel: '平移' },
  { key: 'cover', label: '覆盖滑页', shortLabel: '覆盖' },
  { key: 'depth', label: '景深层叠', shortLabel: '景深' },
  { key: 'book3d', label: '3D 折页', shortLabel: '3D' },
  { key: 'fade', label: '柔光叠化', shortLabel: '叠化' },
  { key: 'none', label: '无动画', shortLabel: '瞬切' },
];

export function getComicTurnMeta(mode: ComicTurnMode): ComicTurnMeta {
  return COMIC_TURN_MODES.find(item => item.key === mode) || COMIC_TURN_MODES[0];
}

export function nextComicTurnMode(current: ComicTurnMode): ComicTurnMode {
  const idx = COMIC_TURN_MODES.findIndex(item => item.key === current);
  if (idx < 0) return COMIC_TURN_MODES[0].key;
  return COMIC_TURN_MODES[(idx + 1) % COMIC_TURN_MODES.length].key;
}

export function isHorizontalRibbon(
  comic: boolean,
  effectiveComicMode: EffectiveComicMode,
  comicTurn: ComicTurnMode,
): boolean {
  return comic && effectiveComicMode !== 'panel' && comicTurn === 'ribbon';
}

/**
 * Orders spreads visually from left to right inside a `dir="ltr"` horizontal scroll container.
 * Keeping the scroll container LTR avoids cross-browser negative `scrollLeft` discrepancies in RTL manga.
 */
export function orderRibbonSpreads<T>(spreads: readonly T[], rtl: boolean): T[] {
  return rtl ? [...spreads].reverse() : [...spreads];
}

export function ribbonScrollRatio(scrollLeft: number, maxScroll: number, rtl: boolean): number {
  if (!Number.isFinite(maxScroll) || maxScroll <= 0) return 0;
  const clamped = Math.max(0, Math.min(maxScroll, Number.isFinite(scrollLeft) ? scrollLeft : 0));
  const raw = clamped / maxScroll;
  return rtl ? 1 - raw : raw;
}

export function ribbonScrollLeftForRatio(ratio: number, maxScroll: number, rtl: boolean): number {
  if (!Number.isFinite(maxScroll) || maxScroll <= 0) return 0;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return (rtl ? 1 - clamped : clamped) * maxScroll;
}

export function findNearestRibbonSpreadIndex(
  centers: readonly { spreadIndex: number; centerX: number }[],
  viewportCenterX: number,
): number {
  if (!centers.length) return -1;
  let best = centers[0].spreadIndex;
  let bestDist = Math.abs(centers[0].centerX - viewportCenterX);
  for (let i = 1; i < centers.length; i++) {
    const dist = Math.abs(centers[i].centerX - viewportCenterX);
    if (dist < bestDist) {
      bestDist = dist;
      best = centers[i].spreadIndex;
    }
  }
  return best;
}

export type DuoPostureKind =
  | 'outer-compact'
  | 'inner-book'
  | 'mobile-portrait'
  | 'tablet-landscape'
  | 'desktop';

export interface ViewportSegmentRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DuoPosture {
  kind: DuoPostureKind;
  width: number;
  height: number;
  isDualSegment: boolean;
  creaseX: number | null;
  creaseWidth: number;
  canSpread: boolean;
  isOuterCompact: boolean;
}

export interface ComicSpread {
  index: number;
  pages: [number] | [number, number];
  start: number;
  end: number;
  isWide: boolean;
  isSoloCover: boolean;
}

function isSegmentLike(value: unknown): value is ViewportSegmentRect {
  if (!value || typeof value !== 'object') return false;
  const rect = value as ViewportSegmentRect;
  return (
    typeof rect.x === 'number' &&
    typeof rect.y === 'number' &&
    typeof rect.width === 'number' &&
    typeof rect.height === 'number' &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height)
  );
}

/**
 * Safely reads Viewport Segments API (`window.viewport.segments` or `window.visualViewport.segments`).
 * Returns `null` in Node/SSR or on browsers without segment information.
 */
export function readBrowserSegments(): ViewportSegmentRect[] | null {
  if (typeof window === 'undefined' || !window) return null;
  try {
    const win = window as unknown as {
      viewport?: { segments?: unknown };
      visualViewport?: { segments?: unknown };
    };
    const raw =
      Array.isArray(win.viewport?.segments) && win.viewport.segments.length > 0
        ? win.viewport.segments
        : Array.isArray(win.visualViewport?.segments) && win.visualViewport.segments.length > 0
          ? win.visualViewport.segments
          : null;
    if (!raw) return null;
    const out: ViewportSegmentRect[] = [];
    for (const seg of raw) {
      if (isSegmentLike(seg)) {
        out.push({ x: seg.x, y: seg.y, width: seg.width, height: seg.height });
      }
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/**
 * Detects foldable / iPhone Duo inner & outer screen postures alongside phone, tablet, and desktop viewports.
 */
export function detectDuoPosture(
  width: number,
  height: number,
  segments?: ViewportSegmentRect[] | null,
  postureType?: string | null,
): DuoPosture {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;

  if (segments && segments.length >= 2 && segments[1].x > segments[0].x) {
    const leftEdge = segments[0].x + segments[0].width;
    return {
      kind: 'inner-book',
      width: w,
      height: h,
      isDualSegment: true,
      creaseX: leftEdge,
      creaseWidth: Math.max(0, segments[1].x - leftEdge),
      canSpread: true,
      isOuterCompact: false,
    };
  }

  if ((w <= 480 && h <= 720) || w < 400) {
    return {
      kind: 'outer-compact',
      width: w,
      height: h,
      isDualSegment: false,
      creaseX: null,
      creaseWidth: 0,
      canSpread: false,
      isOuterCompact: true,
    };
  }

  if (w >= 600 && h >= 480 && w / h >= 1.15 && w <= 1024) {
    return {
      kind: 'inner-book',
      width: w,
      height: h,
      isDualSegment: postureType === 'folded',
      creaseX: Math.round(w / 2),
      creaseWidth: 0,
      canSpread: true,
      isOuterCompact: false,
    };
  }

  if (w >= 760 && w > h) {
    return {
      kind: w >= 1180 ? 'desktop' : 'tablet-landscape',
      width: w,
      height: h,
      isDualSegment: false,
      creaseX: null,
      creaseWidth: 0,
      canSpread: true,
      isOuterCompact: false,
    };
  }

  return {
    kind: 'mobile-portrait',
    width: w,
    height: h,
    isDualSegment: false,
    creaseX: null,
    creaseWidth: 0,
    canSpread: false,
    isOuterCompact: false,
  };
}

/**
 * Resolves the active comic layout mode from user preference and current viewport posture.
 * Comics never use vertical scrolling; legacy `'scroll'` resolves like `'auto'`.
 * Automatically degrades `'spread'` on narrow/outer screens to `'panel'` (if `outerAutoPanel`) or `'page'`.
 */
export function resolveEffectiveComicMode(
  mode: ComicMode,
  posture: DuoPosture,
  outerAutoPanel = false,
): EffectiveComicMode {
  if (mode === 'auto' || mode === 'spread' || mode === 'scroll') {
    if (posture.canSpread) return 'spread';
    return outerAutoPanel ? 'panel' : 'page';
  }
  if (mode === 'page' || mode === 'panel') {
    return mode;
  }
  return 'page';
}

export function isWideComicPage(aspect: number | undefined): boolean {
  return typeof aspect === 'number' && Number.isFinite(aspect) && aspect >= 1.12;
}

/**
 * Builds comic spread pairings uniformly for online chapters and local CBZ/ZIP archives.
 * Automatically isolates solo covers (`spreadOffset === 1`) and wide double-page spreads (`aspect >= 1.12`)
 * without shifting subsequent pairings out of alignment.
 */
export function buildComicSpreads(
  count: number,
  step: 1 | 2,
  spreadOffset: 0 | 1,
  pageAspects?: Record<number, number>,
  isAvailable?: (page: number) => boolean,
): ComicSpread[] {
  const total = Number.isFinite(count) ? Math.floor(count) : 0;
  if (total <= 0) return [];

  const spreads: ComicSpread[] = [];

  if (step === 1) {
    for (let i = 0; i < total; i++) {
      spreads.push({
        index: i,
        pages: [i],
        start: i,
        end: i,
        isWide: isWideComicPage(pageAspects?.[i]),
        isSoloCover: false,
      });
    }
    return spreads;
  }

  let i = 0;
  while (i < total) {
    const wide = isWideComicPage(pageAspects?.[i]);
    const soloCover = i === 0 && spreadOffset === 1;

    if (soloCover || wide) {
      spreads.push({
        index: spreads.length,
        pages: [i],
        start: i,
        end: i,
        isWide: wide,
        isSoloCover: soloCover,
      });
      i += 1;
      continue;
    }

    const j = i + 1;
    const canPairNext =
      j < total &&
      (!isAvailable || (isAvailable(i) && isAvailable(j))) &&
      !isWideComicPage(pageAspects?.[j]);

    if (canPairNext) {
      spreads.push({
        index: spreads.length,
        pages: [i, j],
        start: i,
        end: j,
        isWide: false,
        isSoloCover: false,
      });
      i += 2;
    } else {
      spreads.push({
        index: spreads.length,
        pages: [i],
        start: i,
        end: i,
        isWide: false,
        isSoloCover: false,
      });
      i += 1;
    }
  }

  return spreads;
}

export function findSpreadIndexForPage(spreads: ComicSpread[], page: number): number {
  if (!spreads.length) return -1;
  const target = Number.isFinite(page) ? Math.floor(page) : 0;
  if (target <= spreads[0].end) return 0;
  const lastIdx = spreads.length - 1;
  if (target >= spreads[lastIdx].start) return lastIdx;

  let lo = 0;
  let hi = lastIdx;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spreads[mid];
    if (target < s.start) {
      hi = mid - 1;
    } else if (target > s.end) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(lastIdx, hi));
}

/**
 * Resolves the target start page when turning by `delta` spreads (`+1` next, `-1` previous).
 * Returns `null` when already at the first/last spread boundary so the caller can switch chapters.
 */
export function resolveSpreadTurnPage(
  spreads: ComicSpread[],
  currentPage: number,
  delta: number,
): number | null {
  if (!spreads.length) return null;
  const idx = findSpreadIndexForPage(spreads, currentPage);
  if (!Number.isFinite(delta) || delta === 0) return spreads[idx].start;

  const stepDelta = delta > 0 ? Math.ceil(delta) : Math.floor(delta);
  if (stepDelta < 0 && idx === 0) return null;
  if (stepDelta > 0 && idx === spreads.length - 1) return null;

  const nextIdx = Math.max(0, Math.min(spreads.length - 1, idx + stepDelta));
  return spreads[nextIdx].start;
}

/**
 * Locks `anchorPage` onto the start page of its containing spread in `spreads`,
 * guaranteeing zero page jump across iPhone Duo fold/unfold, toolbar toggles, or `spreadOffset` switches.
 */
export function preservePageAcrossPosture(spreads: ComicSpread[], anchorPage: number): number {
  if (!spreads.length) {
    return Number.isFinite(anchorPage) ? Math.max(0, Math.floor(anchorPage)) : 0;
  }
  const idx = findSpreadIndexForPage(spreads, anchorPage);
  return spreads[idx].start;
}
