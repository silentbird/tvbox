import { useEffect, useRef, type RefObject } from 'react';
import type { TapZonePreset } from '../../../server/shared/reading';
import { computeDragTurn, resolveTapAction, swipeStep } from '../../lib/readerLayout';

interface Gestures {
  paged: boolean;
  comic: boolean;
  rtl: boolean;
  zoom: number;
  tapZone: TapZonePreset;
  turn: (step: number) => void;
  tap: () => void;
  stop: () => void;
  magnify: (value: number, x: number, y: number) => void;
  onDrag?: (dx: number) => void;
  onDragEnd?: (direction: -1 | 0 | 1) => void;
}

export function useReaderGestures(scroll: RefObject<HTMLDivElement | null>, actions: Gestures) {
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const points = new Map<number, PointerEvent>();
    let start: PointerEvent | null = null;
    let dragging = false;
    let edgeBlocked = false;
    let distance = 0;
    let scale = 100;
    let tapTimer = 0;
    let previous: PointerEvent | null = null;

    function down(e: PointerEvent) {
      if (e.button !== 0 || (e.target as Element).closest('a,button,input,select,dialog')) return;
      const { comic, zoom, stop } = latest.current;
      points.set(e.pointerId, e);
      if (points.size === 1) {
        start = e;
        dragging = false;
        edgeBlocked = e.pointerType === 'touch' && (e.clientX < 18 || e.clientX > window.innerWidth - 18);
      }
      if (points.size > 1) {
        start = null;
        dragging = false;
        clearTimeout(tapTimer);
        const [a, b] = points.values();
        distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        scale = zoom;
      }
      if (comic) el!.setPointerCapture(e.pointerId);
      stop();
    }

    function move(e: PointerEvent) {
      const before = points.get(e.pointerId);
      if (!before) return;
      points.set(e.pointerId, e);
      const { comic, paged, zoom, magnify, onDrag } = latest.current;
      if (comic) {
        if (points.size === 2 && distance > 0) {
          const [a, b] = points.values();
          magnify(scale * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / distance,
            (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
        } else if (zoom > 100 && e.pointerType === 'mouse') {
          el!.scrollBy(before.clientX - e.clientX, before.clientY - e.clientY);
        }
        return;
      }
      if (!paged || !start || points.size !== 1 || edgeBlocked || !onDrag) return;
      if (window.getSelection()?.toString()) return;
      const dx = e.clientX - start.clientX;
      const dy = e.clientY - start.clientY;
      if (!dragging && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        dragging = true;
      }
      if (dragging) {
        onDrag(dx);
      }
    }

    function tap(e: PointerEvent) {
      const { paged, zoom, rtl, tapZone, turn, tap: toggleMenu } = latest.current;
      const rect = el!.getBoundingClientRect();
      const x = (e.clientX - rect.left) / Math.max(1, rect.width);
      const y = (e.clientY - rect.top) / Math.max(1, rect.height);
      if (paged && zoom <= 100) {
        const action = resolveTapAction(x, y, tapZone, rtl);
        if (action === 'next') { turn(1); return; }
        if (action === 'prev') { turn(-1); return; }
      }
      toggleMenu();
    }

    function up(e: PointerEvent) {
      if (!points.delete(e.pointerId) || !start || points.size) return;
      const { paged, comic, zoom, rtl, turn, magnify, onDragEnd } = latest.current;
      const dx = e.clientX - start.clientX;
      const dy = e.clientY - start.clientY;
      const held = e.timeStamp - start.timeStamp;
      const wasDragging = dragging;
      const wasEdge = edgeBlocked;
      start = null;
      dragging = false;
      edgeBlocked = false;

      if (!comic && window.getSelection()?.toString()) {
        if (wasDragging) onDragEnd?.(0);
        return;
      }
      if (wasDragging && paged && !comic) {
        const { direction } = computeDragTurn(dx, el!.clientWidth, rtl);
        onDragEnd?.(direction);
        return;
      }
      const delta = wasEdge ? 0 : swipeStep(dx, dy, rtl);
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

    function cancel(e: PointerEvent) {
      points.delete(e.pointerId);
      if (dragging) latest.current.onDragEnd?.(0);
      start = null;
      dragging = false;
      edgeBlocked = false;
    }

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
