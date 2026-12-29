import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector('input')?.focus();
    return () => el.close();
  }, []);

  // 只在主动关闭时退场，选择日期或线路仍立即生效。
  function dismiss() {
    const el = ref.current;
    if (!el?.animate || document.documentElement.hasAttribute('data-cinebox-tv') ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return close();
    if (el.dataset.closing) return;
    el.dataset.closing = 'true';
    const mobile = matchMedia('(max-width: 740px)').matches;
    const style = getComputedStyle(el);
    const exit = el.animate([
      { opacity: style.opacity, transform: style.transform },
      { opacity: 0, transform: mobile ? 'translateY(100%)' : 'scale(.96)' },
    ], { duration: 160, easing: 'ease-in', fill: 'forwards' });
    exit.onfinish = () => { if (el.open) close(); };
  }

  return (
    <dialog ref={ref} className="sg-sheet" aria-label={title}
      onCancel={e => { e.preventDefault(); dismiss(); }}
      onClick={e => { if (e.target === e.currentTarget) dismiss(); }}>
      <div className="sg-sheet-head">
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={dismiss}><X size={18} /></button>
      </div>
      {children}
    </dialog>
  );
}
