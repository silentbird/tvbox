import { useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { useBodyScrollLock } from '../lib/mobile';

interface Props {
  ref: RefObject<HTMLDialogElement | null>;
  anchor: HTMLButtonElement;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function MediaActionMenu({ ref, anchor, title, onClose, children }: Props) {
  useBodyScrollLock(true);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    const rect = anchor.getBoundingClientRect();
    const y = rect.bottom + el.offsetHeight > innerHeight - 12 ? rect.top - el.offsetHeight : rect.bottom;
    el.style.setProperty('--menu-x', `${Math.max(10, Math.min(rect.left, innerWidth - el.offsetWidth - 12))}px`);
    el.style.setProperty('--menu-y', `${Math.max(12, y)}px`);
  }, [ref, anchor]);

  return (
    <dialog className="pv-resume-menu" ref={ref} aria-label={`${title} 的观看操作`}
      onClose={onClose} onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
      <div>
        <strong className="truncate">{title}</strong>
        {children}
        <button type="button" data-tv-dismiss="" onClick={() => ref.current?.close()}>取消</button>
      </div>
    </dialog>
  );
}
