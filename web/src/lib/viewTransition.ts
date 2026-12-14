import type { NavigateFunction, NavigateOptions, To } from 'react-router-dom';

/**
 * 原生 View Transitions 共享元素转场工具（#4 海报飞入详情页）：
 * - 在支持 document.startViewTransition() 的现代浏览器中，给被点击的海报容器临时挂载
 *   view-transition-name: cb-poster，让海报直接从网格位置丝滑飞到详情页左侧海报槽；
 * - 返回时自动匹配同一张海报飞回原位；
 * - 旧版浏览器或开启 prefers-reduced-motion 时零开销退回普通 navigate()。
 */

let activePosterKey: string | null = null;
let activePosterTimer: number | null = null;

export function getActivePosterTransitionKey(): string | null {
  return activePosterKey;
}

export function setActivePosterTransitionKey(key: string | null): void {
  activePosterKey = key;
  if (activePosterTimer !== null) {
    window.clearTimeout(activePosterTimer);
    activePosterTimer = null;
  }
  if (key) {
    // 防止异常中断后残留 view-transition-name 影响后续其他跳转
    activePosterTimer = window.setTimeout(() => {
      activePosterKey = null;
      activePosterTimer = null;
    }, 1500);
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

type DocWithVT = Document & {
  startViewTransition?: (cb: () => void | Promise<void>) => {
    finished: Promise<void>;
    ready: Promise<void>;
  };
};

export function navigateWithPosterTransition(
  navigate: NavigateFunction,
  to: To,
  options?: NavigateOptions,
  posterKey?: string,
  triggerPosterEl?: HTMLElement | null,
): void {
  const doc = typeof document !== 'undefined' ? (document as DocWithVT) : null;
  if (!doc?.startViewTransition || prefersReducedMotion()) {
    navigate(to, options);
    return;
  }

  if (posterKey) {
    setActivePosterTransitionKey(posterKey);
  }
  if (triggerPosterEl) {
    triggerPosterEl.style.viewTransitionName = 'cb-poster';
  }

  try {
    const tr = doc.startViewTransition(() => {
      if (triggerPosterEl) {
        triggerPosterEl.style.viewTransitionName = '';
      }
      navigate(to, options);
    });
    void tr.finished.finally(() => {
      if (triggerPosterEl) {
        triggerPosterEl.style.viewTransitionName = '';
      }
      setActivePosterTransitionKey(null);
    });
  } catch {
    if (triggerPosterEl) {
      triggerPosterEl.style.viewTransitionName = '';
    }
    setActivePosterTransitionKey(null);
    navigate(to, options);
  }
}

export function navigateBackWithPosterTransition(
  navigate: NavigateFunction,
  fallbackTo: To,
  posterKey?: string,
): void {
  const doc = typeof document !== 'undefined' ? (document as DocWithVT) : null;
  const canGoBack = typeof window !== 'undefined' && window.history.length > 1;
  const doNav = () => {
    if (canGoBack) navigate(-1);
    else navigate(fallbackTo);
  };
  if (!doc?.startViewTransition || prefersReducedMotion()) {
    doNav();
    return;
  }
  if (posterKey) {
    setActivePosterTransitionKey(posterKey);
  }
  try {
    const tr = doc.startViewTransition(() => {
      doNav();
    });
    void tr.finished.finally(() => {
      setActivePosterTransitionKey(null);
    });
  } catch {
    setActivePosterTransitionKey(null);
    doNav();
  }
}
