import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface SwipeableSheetProps {
  open: boolean;
  onClose: () => void;
  ariaLabel?: string;
  maxWidthClass?: string;
  children: ReactNode | (() => ReactNode);
}

/**
 * 移动端支持「下拉跟手阻尼关闭」的底部抽屉（#9），桌面端居中弹窗：
 * - 在顶部手柄/标题区向下拖拽跟手位移 + 遮罩同步淡出；
 * - 拖拽超过 85px 或下甩速度 > 0.55 px/ms 惯性关闭，否则弹性回弹；
 * - 仅在顶部拖拽区捕获手势，不影响内部列表正常滚动。
 */
export function SwipeableSheet({
  open,
  onClose,
  ariaLabel,
  maxWidthClass = 'max-w-xl',
  children,
}: SwipeableSheetProps) {
  const backdropDownRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    startY: number;
    startTime: number;
    dy: number;
  }>({ active: false, startY: 0, startTime: 0, dy: 0 });
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [present, setPresent] = useState(open);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (open) {
      setPresent(true);
      setDragY(0);
      return;
    }
    const el = panel.current;
    if (!el) return;
    if (!el.animate || document.documentElement.hasAttribute('data-cinebox-tv') || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPresent(false);
      return;
    }
    const compact = matchMedia('(max-width: 639px)').matches;
    const exit = el.animate([
      { transform: getComputedStyle(el).transform, opacity: 1 },
      { transform: compact ? 'translateY(100%)' : 'scale(.96)', opacity: compact ? 1 : 0 },
    ], { duration: 190, easing: 'cubic-bezier(.4,0,.8,.5)', fill: 'forwards' });
    exit.onfinish = () => setPresent(false);
    return () => exit.cancel();
  }, [open, present]);

  if (!open && !present) return null;

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    // 仅左键或触摸手势，且不劫持顶部关闭/刷新按钮的点击
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, input, select')) return;
    dragRef.current = {
      active: true,
      startY: e.clientY,
      startTime: performance.now(),
      dy: 0,
    };
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const raw = e.clientY - dragRef.current.startY;
    // 向上拉带橡皮筋阻尼，向下拉 1:1 跟手
    const dy = raw > 0 ? raw : raw * 0.16;
    dragRef.current.dy = dy;
    setDragY(dy);
  };

  const finishDrag = () => {
    if (!dragRef.current.active) return;
    const { dy, startTime } = dragRef.current;
    dragRef.current.active = false;
    setIsDragging(false);
    const dt = Math.max(1, performance.now() - startTime);
    const velocity = dy / dt;
    if (dy > 85 || velocity > 0.55) {
      onClose();
    } else {
      setDragY(0);
    }
  };

  const backdropOpacity = Math.max(0, 1 - Math.max(0, dragY) / 280);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      inert={!open}
      className="fixed inset-0 z-50 isolate flex items-end justify-center p-0 sm:items-center sm:p-4"
      onPointerDown={e => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onClick={e => {
        if (backdropDownRef.current && e.target === e.currentTarget) {
          onClose();
        }
        backdropDownRef.current = false;
      }}
    >
      <div
        aria-hidden="true"
        style={{ opacity: open ? backdropOpacity : 0, transition: isDragging ? 'none' : undefined }}
        className="cb-backdrop-in pointer-events-none absolute inset-0 bg-black/75 backdrop-blur-sm transition-opacity duration-200 [transform:translateZ(0)]"
      />
      <div
        ref={panel}
        style={{
          transform: dragY !== 0 ? `translate3d(0, ${dragY}px, 0)` : undefined,
          transition: isDragging ? 'none' : 'transform 320ms var(--pv-spring)',
        }}
        className={`cb-sheet-in safe-bottom relative z-10 flex max-h-[86dvh] w-full ${maxWidthClass} flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] shadow-2xl [transform:translateZ(0)] sm:rounded-2xl sm:border`}
        onClick={e => e.stopPropagation()}
      >
        {/* 顶部拖拽把手区（触屏与鼠标均可按住向下拖拽关闭） */}
        <div
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          title="向下拖拽关闭"
          className="flex shrink-0 cursor-grab touch-none items-center justify-center pt-2.5 pb-1 active:cursor-grabbing sm:hidden"
        >
          <div className="h-1 w-10 rounded-full bg-white/22" />
        </div>
        {typeof children === 'function' ? children() : children}
      </div>
    </div>,
    document.body,
  );
}
