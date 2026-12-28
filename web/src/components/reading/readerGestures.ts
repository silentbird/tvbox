import { useEffect, useRef, type RefObject } from 'react';
import { swipeStep } from '../../lib/readerLayout';

interface Gestures {
  paged: boolean;
  comic: boolean;
  rtl: boolean;
  zoom: number;
  turn: (step: number) => void;
  tap: () => void;
  stop: () => void;
  magnify: (value: number, x: number, y: number) => void;
}

export function useReaderGestures(scroll: RefObject<HTMLDivElement | null>, actions: Gestures) {
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    const el = scroll.current!;
    const points = new Map<number, PointerEvent>();
    let start: PointerEvent | null = null;
    let distance = 0, scale = 100;
    let tapTimer = 0;
    let previous: PointerEvent | null = null;
    function down(e: PointerEvent) {
      if (e.button !== 0 || (e.target as Element).closest('a,button,input,select')) return;
      const { comic, zoom, stop } = latest.current;
      points.set(e.pointerId, e);
      if (points.size === 1) start = e;
      if (points.size > 1) {
        start = null;
        clearTimeout(tapTimer);
        const [a, b] = points.values();
        distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        scale = zoom;
      }
      if (comic) el.setPointerCapture(e.pointerId);
      stop();
    }
    function move(e: PointerEvent) {
      const before = points.get(e.pointerId);
      if (!before) return;
      points.set(e.pointerId, e);
      const { comic, zoom, magnify } = latest.current;
      if (!comic) return;
      if (points.size === 2 && distance > 0) {
        const [a, b] = points.values();
        magnify(scale * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / distance,
          (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      } else if (zoom > 100 && e.pointerType === 'mouse') {
        el.scrollBy(before.clientX - e.clientX, before.clientY - e.clientY);
      }
    }
    function tap(e: PointerEvent) {
      const { paged, zoom, rtl, turn, tap } = latest.current;
      const x = (e.clientX - el.getBoundingClientRect().left) / el.clientWidth;
      if (paged && zoom <= 100 && (x < .3 || x > .7)) turn((x > .7) !== rtl ? 1 : -1);
      else tap();
    }
    function up(e: PointerEvent) {
      if (!points.delete(e.pointerId) || !start || points.size) return;
      const { paged, comic, zoom, rtl, turn, magnify } = latest.current;
      const dx = e.clientX - start.clientX, dy = e.clientY - start.clientY;
      const held = e.timeStamp - start.timeStamp;
      start = null;
      if (!comic && window.getSelection()?.toString()) return;
      const delta = swipeStep(dx, dy, rtl);
      if (paged && zoom <= 100 && delta) { turn(delta); return; }
      if (Math.hypot(dx, dy) > 10 || held > 450) return;
      if (!comic) { tap(e); return; }
      if (previous && e.timeStamp - previous.timeStamp < 300 &&
          Math.hypot(e.clientX - previous.clientX, e.clientY - previous.clientY) < 40) {
        clearTimeout(tapTimer);
        previous = null;
        magnify(zoom > 100 ? 100 : 200, e.clientX, e.clientY);
        return;
      }
      previous = e;
      clearTimeout(tapTimer);
      tapTimer = window.setTimeout(() => tap(e), 300);
    }
    function cancel(e: PointerEvent) { points.delete(e.pointerId); start = null; }
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    return () => {
      clearTimeout(tapTimer);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
    };
  }, [scroll]);
}
