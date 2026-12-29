import { useEffect, useRef, type RefObject } from 'react';
import type { TapZonePreset } from '../../../server/shared/reading';
import { computeDragTurn, resolveTapAction, swipeStep } from '../../lib/readerLayout';

interface Gestures {
  paged: boolean;
  ribbon?: boolean;
  flip: boolean;
  comic: boolean;
  rtl: boolean;
  zoom: number;
  tapZone: TapZonePreset;
  turn: (step: number) => void;
  tap: () => void;
  stop: () => void;
  magnify: (value: number, x: number, y: number) => void;
  onDrag?: (dx: number, startY: number, y: number) => void;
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
    let lastScrollLeft = 0;
    let lastScrollTop = 0;

    function tryCapture(pointerId: number) {
      try {
        el!.setPointerCapture(pointerId);
      } catch {
        /* Synthetic or already-released pointer */
      }
    }

    function down(e: PointerEvent) {
      const { comic, paged, zoom, stop, flip } = latest.current;
      const control = (e.target as Element).closest('a,button,input,select,dialog,[role="toolbar"]');
      const side = flip && control?.matches('.rd-side-turn:enabled');
      if (e.button !== 0 || (control && !side)) return;
      points.set(e.pointerId, e);
      lastScrollLeft = el!.scrollLeft;
      lastScrollTop = el!.scrollTop;
      if (points.size === 1) {
        start = e;
        dragging = false;
        edgeBlocked = e.pointerType === 'touch' && (e.clientX < 18 || e.clientX > window.innerWidth - 18);
        const rect = el!.getBoundingClientRect();
        const edgeDrag = flip && e.pointerType === 'mouse' &&
          Math.min(e.clientX - rect.left, rect.right - e.clientX) < rect.width * .12;
        if (edgeDrag && !side) e.preventDefault();
        if (!side && (edgeDrag || (comic && (e.pointerType === 'mouse' || (paged && zoom <= 100))))) {
          tryCapture(e.pointerId);
        }
      }
      if (points.size > 1) {
        if (dragging) latest.current.onDragEnd?.(0);
        start = null;
        dragging = false;
        clearTimeout(tapTimer);
        const [a, b] = points.values();
        distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        scale = zoom;
        if (comic) {
          for (const pid of points.keys()) {
            tryCapture(pid);
          }
        }
      }
      stop();
    }

    function move(e: PointerEvent) {
      const before = points.get(e.pointerId);
      if (!before) return;
      points.set(e.pointerId, e);
      const { comic, paged, ribbon, zoom, magnify, onDrag } = latest.current;
      if (comic) {
        if (points.size === 2 && distance > 0) {
          const [a, b] = points.values();
          magnify(scale * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / distance,
            (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
          lastScrollLeft = el!.scrollLeft;
          lastScrollTop = el!.scrollTop;
        } else if (points.size === 1 && (zoom > 100 || (ribbon && e.pointerType === 'mouse'))) {
          const dx = before.clientX - e.clientX;
          const dy = before.clientY - e.clientY;
          if (zoom > 100) {
            if (e.pointerType === 'mouse') {
              el!.scrollBy(dx, dy);
            } else if (el!.scrollLeft === lastScrollLeft && el!.scrollTop === lastScrollTop) {
              el!.scrollBy(dx, dy);
            }
          } else {
            el!.scrollLeft += dx;
          }
          lastScrollLeft = el!.scrollLeft;
          lastScrollTop = el!.scrollTop;
        }
        if (zoom > 100 || points.size > 1 || ribbon) return;
      }
      if (!paged || !start || points.size !== 1 || edgeBlocked || !onDrag) return;
      if (window.getSelection()?.toString()) return;
      const dx = e.clientX - start.clientX;
      const dy = e.clientY - start.clientY;
      if (!dragging && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        dragging = true;
        clearTimeout(tapTimer);
        previous = null;
        tryCapture(e.pointerId);
      }
      if (dragging) {
        const rect = el!.getBoundingClientRect();
        onDrag(dx, (start.clientY - rect.top) / rect.height, (e.clientY - rect.top) / rect.height);
      }
    }

    function tap(e: PointerEvent) {
      const { paged, ribbon, zoom, rtl, tapZone, turn, tap: toggleMenu } = latest.current;
      const rect = el!.getBoundingClientRect();
      const x = (e.clientX - rect.left) / Math.max(1, rect.width);
      const y = (e.clientY - rect.top) / Math.max(1, rect.height);
      if ((paged || ribbon) && zoom <= 100) {
        const action = resolveTapAction(x, y, tapZone, rtl);
        if (action === 'next') { turn(1); return; }
        if (action === 'prev') { turn(-1); return; }
      }
      toggleMenu();
    }

    function up(e: PointerEvent) {
      if (!points.delete(e.pointerId)) return;
      if (points.size > 0) {
        lastScrollLeft = el!.scrollLeft;
        lastScrollTop = el!.scrollTop;
        return;
      }
      if (!start) return;
      const { paged, comic, zoom, rtl, turn, magnify, onDragEnd } = latest.current;
      const dx = e.clientX - start.clientX;
      const dy = e.clientY - start.clientY;
      const held = e.timeStamp - start.timeStamp;
      const wasDragging = dragging;
      const wasEdge = edgeBlocked;
      const sideClick = !wasDragging && (start.target as Element).closest('.rd-side-turn');
      start = null;
      dragging = false;
      edgeBlocked = false;

      if (sideClick) return;
      if (!comic && window.getSelection()?.toString()) {
        if (wasDragging) onDragEnd?.(0);
        return;
      }
      if (wasDragging && paged) {
        let direction = computeDragTurn(dx, el!.clientWidth, rtl).direction;
        if (!direction && comic && held < 260 && Math.abs(dx) >= 32) {
          direction = (dx > 0) === rtl ? 1 : -1;
        }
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
