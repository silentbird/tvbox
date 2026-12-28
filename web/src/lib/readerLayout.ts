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
