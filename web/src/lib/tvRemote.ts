import { getAndroidShell } from './nativeShellBridge';

export function isTvShell() {
  return Boolean(getAndroidShell()?.isTv || (typeof navigator !== 'undefined' && /\bCineBoxTV\//.test(navigator.userAgent)));
}

type Box = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>;
type Direction = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

// 先找同一行/列中最近的目标，横向到边界时停住。上下移动允许跨越不齐的行。
export function directionTarget<T extends Box>(from: Box, choices: T[], direction: Direction): T | undefined {
  const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight';
  const forward = direction === 'ArrowRight' || direction === 'ArrowDown';
  const start = horizontal ? 'left' : 'top';
  const end = horizontal ? 'right' : 'bottom';
  const low = horizontal ? 'top' : 'left';
  const high = horizontal ? 'bottom' : 'right';
  let best: T | undefined;
  let score = Infinity;
  for (const to of choices) {
    const distance = forward ? to[start] - from[end] : from[start] - to[end];
    if (distance < -4) continue;
    const gap = Math.max(from[low] - to[high], to[low] - from[high], 0);
    if (horizontal && gap > 0) continue;
    const offset = Math.abs(to[low] + to[high] - from[low] - from[high]) / 2;
    const cost = Math.max(0, distance) + offset * 0.32 + (gap > 0 ? 56 + gap * 1.6 : 0);
    if (cost < score) {
      best = to;
      score = cost;
    }
  }
  return best;
}

// 电视只接收展示标题和源站下标，不能把列表位置当作剧集编号。
export function tvEpisodes(
  episodes: { name: string; url: string }[],
  grouped: { title: string; primary: { idx: number } | null; candidates: { idx: number }[] }[] | null,
  active: number,
) {
  const rows = grouped ? grouped.map(item => ({
    title: item.title, index: item.candidates.some(c => c.idx === active) ? active : item.primary?.idx ?? -1,
  })) : episodes.map((ep, index) => ({ title: ep.name, index }));
  return rows.filter(row => episodes[row.index]?.url?.trim())
    .map(({ title, index }) => ({ title: (title || episodes[index].name).slice(0, 90), index }));
}

const controls = 'a[href],button,input,textarea,select,[tabindex="0"],[role="button"],[role="link"]';
const overlays = 'dialog[open],[role="dialog"][aria-modal="true"],.pv-menu,[data-tv-layer]';
const textInput = 'textarea,input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit]),[contenteditable=true]';
const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
const remembered = new Map<string, string>();
let route = '';
let pageKey = '';
let pending = false;
let waitUntil = 0;
let schedule: (() => void) | undefined;

export function enterTvPage(key: string, path: string, action: string) {
  if (!schedule) return;
  const staying = path === route && action === 'REPLACE';
  pageKey = key;
  route = path;
  pending = !staying;
  if (pending) {
    waitUntil = performance.now() + 1400;
    setTimeout(() => { if (pending && pageKey === key) schedule?.(); }, 1410);
  }
  schedule();
}

function usable(el: HTMLElement) {
  if (el.matches(':disabled,[aria-disabled=true],input[type=hidden],[tabindex="-1"]') ||
      el.closest('[inert],[hidden],[aria-hidden=true],[data-tv-skip]')) return false;
  if (el.checkVisibility) return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const style = getComputedStyle(el);
  return el.getClientRects().length > 0 && style.visibility === 'visible' && style.opacity !== '0';
}

function items(root: ParentNode) {
  return Array.from(root.querySelectorAll<HTMLElement>(controls))
    .filter(el => !el.matches('.pv-search input') && usable(el));
}

function focusName(el: HTMLElement) {
  return el.dataset.tvId || el.getAttribute('href') || el.getAttribute('aria-label') ||
    el.title || el.id || el.textContent?.trim().slice(0, 80) || '';
}

function focus(el?: HTMLElement | null) {
  if (!el) return;
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = 0;
  el.focus({ preventScroll: true });
  if (!el.closest('header') || el.closest('.pv-pop')) (el.closest('[data-tv-card]') ?? el)
    .scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
}

function bounds(el: HTMLElement) {
  return (el.closest('[data-tv-card]') ?? (el.matches('.pv-search button[type=submit]') ? el.parentElement : null) ?? el)
    .getBoundingClientRect();
}

function initial(root: HTMLElement, restore?: string) {
  const list = items(root);
  const selected = (selector: string) => list.find(el => el.matches(selector));
  return (restore && list.find(el => focusName(el) === restore)) ||
    selected('[data-tv-default]') || selected('[data-tv-episode][aria-current=true],[aria-current=true] [data-tv-episode]') ||
    selected('[data-tv-episode]') || selected('.play-poster,.pv-onair a') ||
    selected('[aria-selected=true],[aria-pressed=true]') ||
    list.find(el => !/^关闭/.test(el.getAttribute('aria-label') ?? '')) || list[0];
}

function move(current: HTMLElement, scope: HTMLElement, dir: Direction) {
  const from = bounds(current);
  if (current.matches('[data-tv-player]') && dir === 'ArrowDown') {
    const first = Array.from(current.querySelectorAll<HTMLElement>('[data-tv-transport] button:enabled'))
      .find(el => el.getClientRects().length);
    if (first) return focus(first);
  }
  if (dir === 'ArrowUp' && current.closest('[data-tv-transport]') && !current.closest(overlays)) {
    return focus(current.closest<HTMLElement>('[data-tv-player]'));
  }
  const suggestions = current.closest<HTMLElement>('.pv-search')?.querySelector<HTMLElement>('.pv-suggestions');
  if (suggestions && (dir === 'ArrowDown' || dir === 'ArrowUp')) {
    const list = items(suggestions);
    const index = list.indexOf(current) + (dir === 'ArrowDown' ? 1 : -1);
    if (index < 0) focus(current.closest('form')?.querySelector('button[type=submit]'));
    else focus(list[index]);
    return;
  }
  if (dir === 'ArrowDown' && current.matches('.pv-channels a[aria-current="page"]')) {
    const primary = document.querySelector<HTMLElement>('.pv-slide[data-current] a');
    if (primary && usable(primary)) return focus(primary);
  }
  if (dir === 'ArrowLeft' && current.closest('.pv-queue-list') && innerWidth >= 800) {
    const stage = scope.querySelector<HTMLElement>('[data-tv-native],[data-tv-player]');
    if (stage && usable(stage)) return focus(stage);
  }
  if ((dir === 'ArrowDown' && current.matches('.pv-work-actions [data-tv-default]')) ||
      (current.matches('[data-tv-native]') && dir === (innerWidth >= 800 ? 'ArrowRight' : 'ArrowDown'))) {
    const episodes = Array.from(scope.querySelectorAll<HTMLElement>('[data-tv-episode]')).filter(usable);
    const target = episodes.find(el => el.closest('[aria-current=true]')) ?? episodes[0];
    if (target) return focus(target);
  }
  const vertical = dir === 'ArrowUp' || dir === 'ArrowDown';
  const row = current.closest('[data-tv-row]');
  const choices = items(!vertical && row ? row : scope).flatMap(el => {
    if (el === current || el.contains(current)) return [];
    const { top, left, right, bottom } = bounds(el);
    if (right <= left || bottom <= top) return [];
    if (vertical && (right <= 0 || left >= innerWidth)) return [];
    if (current.closest('header') && dir === 'ArrowDown' && !el.closest('header') && bottom <= from.bottom) return [];
    return [{ top, left, right, bottom, el }];
  });
  focus(directionTarget(from, choices, dir)?.el);
}

declare global {
  interface Window {
    __cineboxTvBack?: () => boolean;
  }
}

// 只安装在 Android TV 的 WebView 中。捕获阶段处理方向键，防止选集时同时调音量或进度。
export function installTvRemote() {
  if (!isTvShell() || schedule) return;
  document.documentElement.dataset.cineboxTv = 'true';
  const layers: { root: HTMLElement; opener: HTMLElement | null }[] = [];
  let last: HTMLElement | null = null;
  let frame = 0;

  function topLayer() {
    return Array.from(document.querySelectorAll<HTMLElement>(overlays)).filter(el =>
      el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden').pop();
  }

  function reconcile() {
    frame = 0;
    const active = document.activeElement as HTMLElement | null;
    const layer = topLayer();
    let previous: HTMLElement | null = null;
    while (layers.length && !layers[layers.length - 1].root.isConnected) previous = layers.pop()!.opener;
    if (layer && layer !== layers[layers.length - 1]?.root) {
      layers.push({ root: layer, opener: previous ?? last });
      focus(initial(layer));
      return;
    }
    if (!pending && previous?.isConnected && usable(previous)) {
      focus(previous);
      return;
    }
    if (layer) {
      if (!active || !layer.contains(active) || !usable(active)) focus(initial(layer));
      return;
    }
    if (!pending && active?.matches(controls) && usable(active)) return;
    if (!pending && last?.isConnected && !last.matches(textInput) && usable(last)) {
      focus(last);
      return;
    }
    const main = document.querySelector<HTMLElement>('main');
    const saved = remembered.get(pageKey);
    if (pending && performance.now() < waitUntil && main?.querySelector('[data-tv-pending]')) return;
    const home = route === '/' && document.querySelector<HTMLElement>('.pv-channels [aria-current="page"]');
    const next = (!saved && home && usable(home) ? home : null) ?? initial(main ?? document.body, saved);
    if (next) {
      pending = false;
      focus(next);
    }
  }

  schedule = () => { if (!frame) frame = requestAnimationFrame(reconcile); };
  const observer = new MutationObserver(records => {
    if (pending || !last?.isConnected || last.matches(':disabled') || document.activeElement === document.body ||
        layers.length || records.some(r => Array.from(r.addedNodes).some(n =>
          n instanceof HTMLElement && (n.matches(overlays) || n.querySelector(overlays))))) schedule?.();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'open'] });
  document.addEventListener('focusin', event => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    if (!el.matches(controls)) {
      schedule?.();
      return;
    }
    last = el;
    if (!pageKey || el.closest(overlays)) return;
    if (remembered.size > 48) remembered.delete(remembered.keys().next().value!);
    remembered.set(pageKey, focusName(el));
  });

  window.__cineboxTvBack = () => {
    const layer = topLayer();
    if (layer) {
      if (layer.matches('dialog')) {
        if (layer.dispatchEvent(new Event('cancel', { cancelable: true }))) (layer as HTMLDialogElement).close();
      } else if (layer.matches('.pv-menu')) {
        document.querySelector<HTMLButtonElement>('.pv-menu-toggle')?.click();
      } else if (layer.matches('[role=listbox]')) {
        layer.parentElement?.querySelector<HTMLElement>('button[aria-haspopup=listbox][aria-expanded=true]')?.click();
      } else {
        const close = layer.querySelector<HTMLElement>('[data-tv-dismiss],button[aria-label^="关闭"],button[aria-label^="收起"]');
        if (close) close.click();
        else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
      return true;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('.pv-search')?.querySelector('.pv-suggestions')) {
      active.blur();
      focus(active.closest('form')?.querySelector<HTMLElement>('button[type=submit]:enabled'));
      return true;
    }
    if (route === '/' && window.scrollY > 80) {
      window.scrollTo(0, 0);
      focus(document.querySelector<HTMLElement>('.pv-channels [aria-current="page"]'));
      return true;
    }
    return false;
  };

  const handle = (e: KeyboardEvent) => {
    if (e.isComposing || e.metaKey || e.altKey || e.ctrlKey) return;
    const active = document.activeElement;
    const dir = arrows.includes(e.key);
    const ok = e.key === 'Enter' || e.code === 'NumpadEnter' || e.keyCode === 23;
    const back = e.key === 'Escape' || e.key === 'BrowserBack';
    if (!dir && !ok && !back) return;
    if (back && e.target === window) return;
    if (active instanceof HTMLElement) {
      if (active.closest('.pv-slide') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
      if (active.matches('[data-tv-player]') && (ok || (active.dataset.tvPlayer !== 'live' &&
          (e.key === 'ArrowLeft' || e.key === 'ArrowRight')))) return;
      if (active.matches(textInput)) {
        if (ok) return;
        if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
            ((e.key === 'ArrowLeft' && active.selectionStart) ||
             (e.key === 'ArrowRight' && active.selectionEnd !== active.value.length))) return;
      }
      if (active.matches('select') && ok) return;
      if (active.matches('input[type=range]') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    }
    if (back && !window.__cineboxTvBack?.()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (back) return;
    const layer = topLayer();
    if (!(active instanceof HTMLElement) || !active.matches(controls) || (layer && !layer.contains(active))) {
      reconcile();
      return;
    }
    if (dir) move(active, layer ?? document.body, e.key as Direction);
    else if (!e.repeat && usable(active)) {
      if (active.matches('.pv-search button[type=submit]')) {
        active.closest('form')?.querySelector('input')?.focus();
      } else active.click();
    }
  };
  window.addEventListener('keydown', handle, true);
  window.addEventListener('keyup', e => {
    if (arrows.includes(e.key)) e.stopImmediatePropagation();
  }, true);
  schedule();
}
