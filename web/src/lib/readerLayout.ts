import type { ColumnMode, MarginPreset, TapZonePreset } from '../../server/shared/reading';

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

export function shouldWarmChapter(input: {
  offset: number; remaining: number; title?: string; offline: boolean; hidden: boolean; saveData: boolean;
}) {
  return !!input.title && !input.title.startsWith('🔒') && !input.offline && !input.hidden &&
    !input.saveData && (input.offset >= 0.7 || input.remaining <= 1);
}

export function resolveTapAction(
  xRatio: number,
  yRatio: number,
  preset: TapZonePreset,
  rtl: boolean,
): 'prev' | 'next' | 'menu' {
  const x = Math.max(0, Math.min(1, xRatio));
  const y = Math.max(0, Math.min(1, yRatio));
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

export function shouldUseTwoColumns(width: number, height: number, pref: ColumnMode): boolean {
  if (pref === '1') return false;
  if (pref === '2') return width >= 760;
  return width >= 1024 && width > height * 1.15;
}

export function marginMetrics(preset: MarginPreset) {
  if (preset === 'narrow') {
    return { scrollMaxEm: 44, paperMaxPx: 880, spreadMaxPx: 1360, padX: 16, foliateMargin: 28, foliateGap: '5%', foliateInline: 820 };
  }
  if (preset === 'wide') {
    return { scrollMaxEm: 32, paperMaxPx: 660, spreadMaxPx: 1120, padX: 36, foliateMargin: 56, foliateGap: '9%', foliateInline: 640 };
  }
  return { scrollMaxEm: 38, paperMaxPx: 760, spreadMaxPx: 1240, padX: 24, foliateMargin: 42, foliateGap: '7%', foliateInline: 720 };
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
