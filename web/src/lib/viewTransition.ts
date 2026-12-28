import type { NavigateFunction, NavigateOptions, To } from 'react-router-dom';

// React Router 的 navigate() 可能在懒加载页面提交之前返回。等目标 DOM 就位再拍第二帧。
let committed: ((card: HTMLElement | null) => void) | undefined;
let origin: { key: string; poster: string; rows: Map<string, number>; top: number } | undefined;

export function onRouteCommit(key: string) {
  let card: HTMLElement | null = null;
  if (origin?.key === key) {
    card = document.querySelector<HTMLElement>(`[data-poster-key="${CSS.escape(origin.poster)}"]`);
    for (const row of document.querySelectorAll<HTMLElement>('[data-tv-row]')) {
      const left = origin.rows.get(row.dataset.tvRow ?? '');
      if (left !== undefined) row.scrollLeft = left;
    }
    if (card) window.scrollTo(0, Math.max(0, window.scrollY + card.getBoundingClientRect().top - origin.top));
    origin = undefined;
  }
  committed?.(card);
}

function transition(move: () => void, poster?: HTMLElement | null) {
  // 在浏览器异步截图前就锁定本次跳转，避免连点写入两条相同的历史记录。
  if (committed) return;
  if (poster?.dataset.posterKey) {
    const rows = new Map<string, number>();
    for (const row of document.querySelectorAll<HTMLElement>('[data-tv-row]')) {
      if (row.dataset.tvRow && row.scrollLeft) rows.set(row.dataset.tvRow, row.scrollLeft);
    }
    origin = {
      key: window.history.state?.key ?? 'default',
      poster: poster.dataset.posterKey,
      rows,
      top: poster.getBoundingClientRect().top,
    };
  }
  const animate = typeof document.startViewTransition === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !document.documentElement.hasAttribute('data-cinebox-tv');
  let target: HTMLElement | null = null;
  const ready = new Promise<void>(resolve => {
    const timer = window.setTimeout(() => committed?.(null), 500);
    committed = card => {
      window.clearTimeout(timer);
      committed = undefined;
      if (animate && card) {
        target = card;
        card.style.viewTransitionName = 'cb-poster';
      }
      resolve();
    };
  });
  if (!animate) {
    move();
    return;
  }
  if (poster) poster.style.viewTransitionName = 'cb-poster';
  const animation = document.startViewTransition(() => {
    if (poster) poster.style.viewTransitionName = '';
    move();
    return ready;
  });
  void animation.finished.finally(() => {
    if (target) target.style.viewTransitionName = '';
  });
}

export function navigateWithPosterTransition(
  navigate: NavigateFunction,
  to: To,
  options: NavigateOptions,
  poster: HTMLElement | null,
) {
  transition(() => navigate(to, options), poster);
}

export function navigateBackWithPosterTransition(navigate: NavigateFunction, fallbackTo: To) {
  transition(() => {
    if (window.history.state?.idx > 0) navigate(-1);
    else navigate(fallbackTo, { replace: true });
  });
}
