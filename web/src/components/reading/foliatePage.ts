import type { FoliateViewElement } from 'foliate-js/view.js';
import type { TurnDirection } from './pageTurn';

// Foliate lays out the entire section in one translated iframe. Start at its
// visible range and walk only as far as the next screen, without moving the
// live selection or importing executable book markup into the host document.
export function foliatePage(view: FoliateViewElement, stage: HTMLElement, direction: TurnDirection, preview: boolean) {
  const visible = view.lastLocation?.range;
  const doc = visible?.startContainer.ownerDocument;
  const frame = doc?.defaultView?.frameElement?.getBoundingClientRect();
  if (!visible || !doc?.defaultView || !frame || view.isFixedLayout) return;
  const body = doc.defaultView.getComputedStyle(doc.body);
  if (body.writingMode !== 'horizontal-tb') return;

  const box = stage.getBoundingClientRect();
  const width = doc.documentElement.getBoundingClientRect().width;
  if (!width || !box.width || !box.height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(2_000_000 / (box.width * box.height)));
  const paper = getComputedStyle(stage).getPropertyValue('--paper');
  const pages: CanvasRenderingContext2D[] = [];
  const forward = direction === (view.book.dir === 'rtl' ? -1 : 1);
  // The book's page progression and a chapter's text direction can differ.
  const rtl = body.direction === 'rtl' || doc.documentElement.dir === 'rtl';
  const step = forward === rtl ? -width : width;
  let done = false;

  const paint = (rect: DOMRect, draw: (ctx: CanvasRenderingContext2D) => void) => {
    if (!rect.width || !rect.height) return;
    const x = frame.left - box.left + rect.left;
    const y = frame.top - box.top + rect.top;
    const index = Math.round((x + rect.width / 2 - box.width / 2) / step);
    if (index < 0 || y >= box.height || y + rect.height <= 0) return;
    if (index > (preview ? 1 : 0)) { done = true; return; }
    if (!pages[index]) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(box.width * ratio);
      canvas.height = Math.round(box.height * ratio);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(ratio, ratio);
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, box.width, box.height);
      pages[index] = ctx;
    }
    const ctx = pages[index];
    ctx.save();
    ctx.translate(x - index * step, y);
    draw(ctx);
    ctx.restore();
  };

  const range = doc.createRange();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const first = forward ? visible.startContainer : visible.endContainer;
  walker.currentNode = first;
  for (let node: Node | null = first; node && !done; node = forward ? walker.nextNode() : walker.previousNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const img = node as HTMLImageElement;
      if (img.localName === 'img' && img.naturalWidth) {
        const bounds = img.getBoundingClientRect();
        paint(bounds, ctx => ctx.drawImage(img, 0, 0, bounds.width, bounds.height));
      }
      continue;
    }
    const value = node.nodeValue;
    if (!value || !node.parentElement || node.parentElement.closest('style,script')) continue;
    const style = doc.defaultView.getComputedStyle(node.parentElement);
    if (style.visibility !== 'visible') continue;

    // Bisect wrapped runs instead of measuring every glyph or the whole book.
    const run = (start: number, end: number) => {
      if (done || start >= end) return;
      range.setStart(node!, start);
      range.setEnd(node!, end);
      const rects = range.getClientRects();
      if (rects.length > 1 && end - start > 1) {
        const mid = (start + end) >> 1;
        if (forward) { run(start, mid); run(mid, end); }
        else { run(mid, end); run(start, mid); }
        return;
      }
      const rect = rects[0];
      const text = value.slice(start, end).replace(/\s+/g, ' ');
      if (!rect || !text.trim()) return;
      paint(rect, ctx => {
        ctx.fillStyle = style.color;
        ctx.font = style.fontStyle + ' ' + style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.direction = style.direction === 'rtl' ? 'rtl' : 'ltr';
        ctx.scale(rect.width / Math.max(1, ctx.measureText(text).width), 1);
        ctx.fillText(text, 0, rect.height / 2);
      });
    };
    if (forward) {
      for (let i = node === first ? visible.startOffset : 0; i < value.length && !done; i += 256) run(i, Math.min(i + 256, value.length));
    } else {
      for (let i = node === first ? visible.endOffset : value.length; i > 0 && !done; i -= 256) run(Math.max(0, i - 256), i);
    }
  }
  if (pages[0]) return { front: pages[0].canvas, next: pages[1]?.canvas };
}
