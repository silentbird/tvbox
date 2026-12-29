import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export interface SlidingTabItem<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
}

interface SlidingTabsProps<T extends string> {
  items: Array<SlidingTabItem<T>>;
  value: T;
  onChange: (value: T) => void;
  onHover?: (value: T) => void;
  ariaLabel?: string;
  variant?: 'amber' | 'glass' | 'underline';
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * 丝滑跟随胶囊滑块 Tab 栏（#6）：
 * 自动测量激活按钮的位置与宽度，用 GPU translateX + width 平滑滑动。
 */
export function SlidingTabs<T extends string>({
  items,
  value,
  onChange,
  onHover,
  ariaLabel,
  variant = 'amber',
  size = 'md',
  className = '',
}: SlidingTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [thumb, setThumb] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = useCallback(() => {
    const el = btnRefs.current.get(value);
    if (!el) return;
    setThumb(prev => {
      const left = el.offsetLeft;
      const width = el.offsetWidth;
      if (prev.ready && prev.left === left && prev.width === width) return prev;
      return { left, width, ready: true };
    });
  }, [value]);

  useLayoutEffect(() => {
    measure();
  }, [measure, items.length]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(container);
    btnRefs.current.forEach(button => ro.observe(button));
    return () => ro.disconnect();
  }, [measure, items.length]);

  const isAmber = variant === 'amber';
  const underline = variant === 'underline';
  const padCls = size === 'sm' ? 'h-7 px-2.5 text-[11.5px]' : 'h-8 px-3 text-xs';

  return (
    <div
      ref={containerRef}
      role={ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      className={`no-scrollbar relative ${underline ? '' : 'inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-xl border border-white/10 bg-[#11131a] p-1'} ${className}`}
    >
      {thumb.ready && thumb.width > 0 && (
        <div
          aria-hidden="true"
          style={{
            width: thumb.width,
            transform: `translate3d(${thumb.left}px, 0, 0)`,
            transition:
              'transform 360ms var(--pv-spring), width 310ms var(--cb-ease)',
          }}
          className={underline ? 'pointer-events-none absolute bottom-0 left-0 h-[3px] rounded-full bg-[var(--gold)]' : `pointer-events-none absolute bottom-1 top-1 left-0 rounded-lg ${
            isAmber
              ? 'bg-amber-400 shadow-[0_2px_12px_rgba(251,191,36,0.28)]'
              : 'bg-white/14 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
          }`}
        />
      )}
      {items.map(item => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={node => {
              if (node) btnRefs.current.set(item.value, node);
              else btnRefs.current.delete(item.value);
            }}
            type="button"
            title={item.title}
            aria-pressed={active}
            onPointerEnter={onHover && (e => { if (e.pointerType === 'mouse') onHover(item.value); })}
            onClick={() => onChange(item.value)}
            className={underline ? undefined : `relative z-10 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors duration-150 ${padCls} ${
              active
                ? isAmber
                  ? 'font-semibold text-zinc-950'
                  : 'text-white'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
