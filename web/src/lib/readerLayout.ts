import type { ColumnMode, MarginPreset, TapZonePreset } from '../../server/shared/reading';

// Hiding controls during a turn must not repaginate the book like manual immersive mode.
export type ToolbarState = 'visible' | 'turning' | 'hidden' | 'immersive';
export type ToolbarAction = 'drag' | 'cancel' | 'turn' | 'toggle' | 'show' | 'immerse';

export function readerToolbar(state: ToolbarState, action: ToolbarAction): ToolbarState {
  switch (action) {
    case 'drag': return state === 'visible' ? 'turning' : state;
    case 'cancel': return state === 'turning' ? 'visible' : state;
    case 'turn': return state === 'immersive' ? state : 'hidden';
    case 'toggle': return state === 'visible' ? 'hidden' : 'visible';
    case 'show': return 'visible';
    case 'immerse': return 'immersive';
  }
}

export function firstPage(offset: number, count: number, step: number) {
  const page = Math.round(Math.min(1, Math.max(0, offset)) * Math.max(0, count - 1));
  return page - page % step;
}

export function pageOffset(page: number, count: number) {
  return count > 1 ? page / (count - 1) : 0;
}

export function swipeStep(dx: number, dy: number, rtl: boolean) {
  if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.4) return 0;
  return (dx > 0) === rtl ? 1 : -1;
}

export function readerPreloadTarget(input: {
  title?: string; offline: boolean; hidden: boolean; saveData: boolean;
}) {
  if (input.offline || input.hidden || input.saveData) return 'none';
  return input.title && !input.title.startsWith('🔒') ? 'chapter' : 'pages';
}

export function resolveTapAction(
  xRatio: number,
  yRatio: number,
  preset: TapZonePreset,
  rtl: boolean,
): 'prev' | 'next' | 'menu' {
  const x = Math.max(0, Math.min(1, xRatio));
  const y = Math.max(0, Math.min(1, yRatio));
  if (x >= 0.35 && x <= 0.65 && y >= 0.34 && y <= 0.65) return 'menu';
  if (preset === 'vertical') {
    if (y < 0.3) return 'prev';
    if (y > 0.7) return 'next';
    return 'menu';
  }
  if (preset === 'onehand-right') {
    if (x >= 0.25 && x <= 0.75 && y < 0.34) return 'menu';
    if (x < 0.22 && y < 0.75) return rtl ? 'next' : 'prev';
    return rtl ? 'prev' : 'next';
  }
  if (preset === 'onehand-left') {
    if (x >= 0.25 && x <= 0.75 && y < 0.34) return 'menu';
    if (x > 0.78 && y < 0.75) return rtl ? 'next' : 'prev';
    return rtl ? 'prev' : 'next';
  }
  if (x < 0.3) return rtl ? 'next' : 'prev';
  if (x > 0.7) return rtl ? 'prev' : 'next';
  return 'menu';
}

export function resolveColumnCount(width: number, height: number, pref: ColumnMode): 1 | 2 | 3 {
  if (pref === '1') return 1;
  if (pref === '2') return width >= 720 ? 2 : 1;
  if (pref === '3') return width >= 1200 ? 3 : width >= 720 ? 2 : 1;
  return width >= 900 && width > height * 1.05 ? 2 : 1;
}

export function shouldUseTwoColumns(width: number, height: number, pref: ColumnMode): boolean {
  return resolveColumnCount(width, height, pref) >= 2;
}

export function marginMetrics(preset: MarginPreset) {
  if (preset === 'xsmall') {
    return { scrollMaxEm: 50, paperMaxPx: 960, spreadMaxPx: 1460, padX: 12, foliateMargin: 6, foliateGap: '4%', foliateInline: 900 };
  }
  if (preset === 'narrow') {
    return { scrollMaxEm: 44, paperMaxPx: 880, spreadMaxPx: 1360, padX: 18, foliateMargin: 10, foliateGap: '5%', foliateInline: 820 };
  }
  if (preset === 'wide') {
    return { scrollMaxEm: 32, paperMaxPx: 660, spreadMaxPx: 1120, padX: 38, foliateMargin: 20, foliateGap: '9%', foliateInline: 640 };
  }
  return { scrollMaxEm: 38, paperMaxPx: 760, spreadMaxPx: 1240, padX: 26, foliateMargin: 14, foliateGap: '7%', foliateInline: 720 };
}

/**
 * Computes the novel text container width (`maxWidth`) and `foliate-js` per-column `max-inline-size`.
 * `pageWidth === 0` keeps the classic margin-preset proportions; `50..100` scales proportionally to viewport width
 * (with a safe minimum floor so narrow phones are never squeezed, and `100` expands edge-to-edge).
 */
export function computeNovelContainerWidth(input: {
  viewportWidth: number;
  colCount: 1 | 2 | 3;
  margin: MarginPreset;
  pageWidth: number;
  paged: boolean;
}): { cssMaxWidth: string; foliateInlinePx: number } {
  const metrics = marginMetrics(input.margin);
  const vw = Math.max(320, Number.isFinite(input.viewportWidth) ? input.viewportWidth : 1280);
  const pw = Number.isFinite(input.pageWidth) ? input.pageWidth : 0;

  if (pw <= 0) {
    if (!input.paged) {
      return {
        cssMaxWidth: metrics.scrollMaxEm + 'em',
        foliateInlinePx: metrics.foliateInline,
      };
    }
    const basePx = input.colCount === 3
      ? Math.round(metrics.spreadMaxPx * 1.32)
      : input.colCount === 2
        ? metrics.spreadMaxPx
        : metrics.paperMaxPx;
    return {
      cssMaxWidth: input.colCount >= 2 ? `min(${basePx}px, 94vw)` : `${basePx}px`,
      foliateInlinePx: metrics.foliateInline,
    };
  }

  const clamped = Math.max(50, Math.min(100, Math.round(pw)));
  const minFloor = input.colCount >= 2 ? 720 : 560;
  const cssMaxWidth = clamped >= 100 ? 'none' : `max(${minFloor}px, ${clamped}vw)`;
  const totalPx = Math.max(560, Math.round((vw * clamped) / 100) - metrics.foliateMargin * 2);
  const foliateInlinePx = Math.max(420, Math.round(totalPx / (input.paged ? input.colCount : 1)));
  return { cssMaxWidth, foliateInlinePx };
}

export function computeDragTurn(dx: number, containerWidth: number, rtl: boolean): { direction: -1 | 0 | 1; ratio: number } {
  const width = Math.max(200, containerWidth);
  const ratio = Math.max(-1, Math.min(1, dx / width));
  const threshold = Math.min(64, width * 0.14);
  if (Math.abs(dx) < threshold) return { direction: 0, ratio };
  return { direction: (dx > 0) === rtl ? 1 : -1, ratio };
}

export interface JumpPoint {
  chapter: number;
  offset: number;
  anchor?: string;
  label?: string;
}

export function pushJumpHistory(stack: JumpPoint[], point: JumpPoint, maxLen = 20): JumpPoint[] {
  const prev = stack[stack.length - 1];
  if (prev && prev.chapter === point.chapter && Math.abs(prev.offset - point.offset) < 0.03 && prev.anchor === point.anchor) {
    return stack;
  }
  const next = [...stack, point];
  return next.length > maxLen ? next.slice(next.length - maxLen) : next;
}
