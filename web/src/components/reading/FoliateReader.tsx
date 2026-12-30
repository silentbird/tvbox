import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookLink, BookOpening } from './BookOpening';
import { BookOpen, ChevronLeft, ChevronRight, Columns2, List, Maximize2, Moon, ScrollText, Search, Settings2, Sun, Type, X } from 'lucide-react';
import type {
  FoliateLocation, FoliateTOCItem, FoliateViewElement,
} from 'foliate-js/view.js';
import type { FootnoteHandler, FootnoteRenderDetail } from 'foliate-js/footnotes.js';
import type { ReaderPrefsData, ReadingBook, ReadingProgress } from '../../../server/shared/reading';
import type { Chapter } from '../../lib/readingApi';
import { ebookFileQuery, readerId, type Download } from '../../lib/readingOffline';
import { computeNovelContainerWidth, marginMetrics, readerToolbar, resolveColumnCount, resolveTapAction } from '../../lib/readerLayout';
import { getIframeFontRule } from '../../lib/readerFonts';
import { getChineseConverter } from '../../lib/readerText';
import { useReaderProgress } from './readerProgress';
import { readerMotionReduced, readerScrollBehavior, THEME_PALETTE, useClock, useReaderPrefs, useWakeLock } from './readerPrefs';
import { ReaderSettings } from './ReaderSettings';
import { foliatePage } from './foliatePage';
import { beginPageTurn, type PageTurn, type TurnDirection } from './pageTurn';
import {
  EyeCareOverlay, ImmersiveStatusBar, JumpBackPill, SearchDialog, TocDialog, type SearchHitItem,
} from './ReaderOverlays';

interface Props {
  book: ReadingBook;
  chapters: Chapter[];
  current: number;
  initial: number;
  initialAnchor?: string;
  initialFraction?: number;
  savedChapter?: number;
  offline: boolean;
  disconnected: boolean;
  download?: Download;
  serverPrefs?: Partial<ReaderPrefsData>;
  onPrefsSynced?: (prefs: Partial<ReaderPrefsData>) => void;
  remember: (value: ReadingProgress) => void;
}

function flattenFoliateToc(items: FoliateTOCItem[] | undefined, level = 0, out: Chapter[] = []): Chapter[] {
  if (!items) return out;
  for (const item of items) {
    const title = (item.label || '').trim();
    if (title || item.href) {
      out.push({ title: title || '第 ' + (out.length + 1) + ' 节', href: item.href, key: item.href || String(out.length), level });
    }
    if (item.subitems?.length) flattenFoliateToc(item.subitems, level + 1, out);
  }
  return out;
}

const originalTextMap = new WeakMap<Text, string>();

async function applyDocOpenCC(doc: Document, mode: 'none' | 't2s' | 's2t') {
  const root = doc.body;
  if (!root) return;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement?.tagName;
    if (parent === 'SCRIPT' || parent === 'STYLE') continue;
    if (node.nodeValue && node.nodeValue.trim()) nodes.push(node as Text);
  }
  if (mode === 'none') {
    for (const node of nodes) {
      const orig = originalTextMap.get(node);
      if (orig !== undefined && node.nodeValue !== orig) node.nodeValue = orig;
    }
    return;
  }
  const convert = await getChineseConverter(mode);
  for (const node of nodes) {
    let orig = originalTextMap.get(node);
    if (orig === undefined) {
      orig = node.nodeValue || '';
      originalTextMap.set(node, orig);
    }
    const converted = convert(orig);
    if (node.nodeValue !== converted) node.nodeValue = converted;
  }
}

export function FoliateReader(props: Props) {
  const {
    book, chapters: fallbackChapters, current, initial, initialAnchor, initialFraction, savedChapter,
    offline, disconnected, download, serverPrefs, onPrefsSynced, remember,
  } = props;
  const owner = readerId();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewElement | null>(null);
  const tocDialog = useRef<HTMLDialogElement>(null);
  const searchDialog = useRef<HTMLDialogElement>(null);
  const footnoteHost = useRef<HTMLDivElement>(null);
  const lastWheel = useRef(0);
  const leaf = useRef<PageTurn | null>(null);
  const searchAbort = useRef(0);

  const [toolbar, updateToolbar] = useReducer(readerToolbar, 'hidden');
  const immersive = toolbar === 'immersive';
  const toolsHidden = toolbar === 'hidden' || toolbar === 'turning';
  const [settings, setSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'layout' | 'visual' | 'tools'>('layout');
  const [showHint, setShowHint] = useState(true);
  const dismissHint = useCallback(() => setShowHint(false), []);
  const [ready, setReady] = useState(false);
  const [openError, setOpenError] = useState('');
  const [tocItems, setTocItems] = useState<Chapter[]>(fallbackChapters);
  const [location, setLocation] = useState<FoliateLocation | null>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [showBackPill, setShowBackPill] = useState(false);
  const [footnote, setFootnote] = useState<{ href: string; view: FoliateViewElement } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<number | undefined>();
  const [searchHits, setSearchHits] = useState<SearchHitItem[]>([]);
  const [viewport, setViewport] = useState(() => ({ w: innerWidth, h: innerHeight }));

  const {
    prefs, change, effectiveTheme, fontFamily, customFonts, fontError, uploadFont, removeFont,
  } = useReaderPrefs(owner, serverPrefs, offline || disconnected, onPrefsSynced);

  useWakeLock(prefs.keepAwake);
  const clock = useClock(immersive && prefs.statusBar);

  const { failed, record } = useReaderProgress(
    owner, book.id, current, undefined, initial, !!download, disconnected, remember, initialAnchor, initialFraction,
  );

  const fileQuery = useQuery(ebookFileQuery(owner, book.id, offline));

  const palette = THEME_PALETTE[effectiveTheme] || THEME_PALETTE.night;
  const colCount = resolveColumnCount(viewport.w, viewport.h, prefs.columns);
  const twoCols = colCount === 2;
  const metrics = useMemo(() => marginMetrics(prefs.margin), [prefs.margin]);
  const widthLayout = useMemo(
    () => computeNovelContainerWidth({
      viewportWidth: viewport.w,
      colCount,
      margin: prefs.margin,
      pageWidth: prefs.pageWidth ?? 0,
      paged: prefs.novelMode !== 'scroll',
    }),
    [viewport.w, colCount, prefs.margin, prefs.pageWidth, prefs.novelMode],
  );

  const readerCSS = useMemo(() => {
    const fontRule = getIframeFontRule(prefs.font);
    return `
      @namespace epub "http://www.idpf.org/2007/ops";
      ${fontRule}
      :root {
        --theme-bg-color: ${palette.paper};
        color-scheme: ${palette.dark ? 'dark' : 'light'};
      }
      html, body {
        background: ${palette.paper} !important;
        color: ${palette.ink} !important;
        font-family: ${fontFamily} !important;
        font-size: ${prefs.size}px !important;
        line-height: ${prefs.spacing} !important;
        letter-spacing: ${prefs.letterSpacing}em !important;
        font-weight: ${prefs.fontWeight};
        -webkit-font-smoothing: antialiased;
      }
      body * {
        color: inherit;
        background-color: transparent !important;
      }
      p, div, span, li, blockquote, dd {
        font-family: ${fontFamily} !important;
        letter-spacing: ${prefs.letterSpacing}em !important;
      }
      code, pre, kbd, samp {
        font-family: "SF Mono","Sarasa Mono SC",ui-monospace,monospace !important;
      }
      a:link, a:visited {
        color: ${palette.link} !important;
      }
      p, li, blockquote, dd {
        font-size: inherit;
        font-weight: ${prefs.fontWeight};
        line-height: ${prefs.spacing} !important;
        margin-block: ${(prefs.paragraphSpacing / 2).toFixed(2)}em !important;
        text-align: ${prefs.justify ? 'justify' : 'start'};
        ${prefs.textIndent ? 'text-indent: 2em;' : 'text-indent: 0;'}
        line-break: strict;
        -webkit-hyphens: auto;
        hyphens: auto;
        widows: 1;
        orphans: 1;
      }
      h1, h2, h3, h4, h5, h6, figcaption, [align="center"] {
        font-family: ${fontFamily} !important;
        text-indent: 0 !important;
      }
      ${prefs.titleCenter ? 'h1, h2 { text-align: center !important; }' : ''}
      [align="left"] { text-align: left !important; }
      [align="right"] { text-align: right !important; }
      [align="center"] { text-align: center !important; }
      [align="justify"] { text-align: justify !important; }
      img, svg {
        max-width: 100% !important;
        height: auto !important;
      }
      pre {
        white-space: pre-wrap !important;
        text-indent: 0 !important;
      }
      aside[epub|type~="endnote"],
      aside[epub|type~="footnote"],
      aside[epub|type~="note"],
      aside[epub|type~="rearnote"] {
        display: none;
      }
      ${prefs.allowTextSelect ? '' : `
      @media (hover: none) and (pointer: coarse) {
        html, body, body *:not(input):not(textarea) {
          -webkit-user-select: none !important;
          user-select: none !important;
          -webkit-touch-callout: none !important;
        }
        input, textarea {
          -webkit-user-select: text !important;
          user-select: text !important;
          -webkit-touch-callout: default !important;
        }
      }`}
    `;
  }, [palette, fontFamily, prefs.font, prefs.size, prefs.spacing, prefs.letterSpacing, prefs.fontWeight, prefs.paragraphSpacing, prefs.justify, prefs.textIndent, prefs.titleCenter, prefs.allowTextSelect]);

  useEffect(() => {
    if (!ready || !showHint) return;
    const timer = window.setTimeout(() => setShowHint(false), 2800);
    return () => window.clearTimeout(timer);
  }, [ready, showHint]);

  const latestRef = useRef({
    prefs, effectiveTheme, immersive, settings, readerCSS, twoCols,
    openSearch: () => {},
    toggleImmersive: () => {},
  });

  const openSearch = useCallback(() => {
    setSettings(false);
    searchDialog.current?.showModal();
  }, []);

  latestRef.current = {
    prefs, effectiveTheme, immersive, settings, readerCSS, twoCols, openSearch,
    toggleImmersive: () => {
      if (settings) setSettings(false);
      else updateToolbar('toggle');
    },
  };

  useEffect(() => {
    const onResize = () => setViewport({ w: innerWidth, h: innerHeight });
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const canCurl = useCallback(() => {
    const state = latestRef.current;
    return state.prefs.novelMode === 'flip' && !readerMotionReduced(state.effectiveTheme);
  }, []);

  const startCurl = useCallback((direction: TurnDirection, startY?: number) => {
    const view = viewRef.current;
    const stage = hostRef.current?.parentElement;
    if (!view || !stage || !canCurl()) return;
    const spread = latestRef.current.twoCols;
    const pages = foliatePage(view, stage, direction, spread || startY !== undefined);
    // Across sections there is no next iframe to preview. Curl upon release.
    if (!pages || (startY !== undefined && !pages.next)) return;
    leaf.current?.cancel();
    const animation = beginPageTurn(stage, direction, {
      ...pages, spread, startY,
      dispose: () => { if (leaf.current === animation) leaf.current = null; },
    });
    leaf.current = animation;
    return animation;
  }, [canCurl]);

  const turn = useCallback((direction: TurnDirection, drag?: PageTurn) => {
    const view = viewRef.current;
    if (!view || (drag && drag !== leaf.current)) return;
    const animation = drag ?? startCurl(direction);
    const before = view.lastLocation;
    updateToolbar('drag');
    const moved = direction > 0 ? view.goRight() : view.goLeft();
    const finish = () => {
      const changed = view.lastLocation !== before;
      updateToolbar(changed ? 'turn' : 'cancel');
      if (animation && leaf.current === animation) animation.finish(changed);
    };
    if (view.lastLocation !== before) finish();
    else void moved.then(finish, () => { updateToolbar('cancel'); animation?.cancel(); });
  }, [startCurl]);

  const applyRendererLayout = useCallback((view: FoliateViewElement | null) => {
    if (!view?.renderer) return;
    const { renderer } = view;
    const isScroll = prefs.novelMode === 'scroll';
    renderer.setAttribute('flow', isScroll ? 'scrolled' : 'paginated');
    if (prefs.novelMode === 'none' || prefs.novelMode === 'flip' || readerMotionReduced(effectiveTheme)) {
      renderer.removeAttribute('animated');
    } else {
      renderer.setAttribute('animated', '');
    }
    renderer.setAttribute('max-column-count', String(colCount));
    renderer.setAttribute('margin', metrics.foliateMargin + 'px');
    renderer.setAttribute('gap', metrics.foliateGap);
    renderer.setAttribute('max-inline-size', widthLayout.foliateInlinePx + 'px');
    renderer.setStyles?.(readerCSS);
  }, [prefs.novelMode, effectiveTheme, colCount, metrics, widthLayout.foliateInlinePx, readerCSS]);

  // Apply style & layout updates reactively.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !ready) return;
    applyRendererLayout(view);
  }, [ready, applyRendererLayout]);

  // Apply OpenCC live when toggled.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !ready) return;
    for (const { doc } of view.renderer?.getContents?.() ?? []) {
      void applyDocOpenCC(doc, prefs.opencc);
    }
  }, [ready, prefs.opencc]);

  // Mount footnote rendered view into the popover host.
  useEffect(() => {
    const host = footnoteHost.current;
    if (!host) return;
    host.replaceChildren();
    if (!footnote) return;
    host.append(footnote.view);
    return () => {
      try { footnote.view.close(); } catch { /* ignore */ }
      host.replaceChildren();
    };
  }, [footnote]);

  // Main foliate-view lifecycle.
  useEffect(() => {
    const blob = fileQuery.data;
    const host = hostRef.current;
    if (!blob || !host) return;

    let disposed = false;
    let view: FoliateViewElement | null = null;
    let footnoteHandler: FootnoteHandler | null = null;

    const advance = (dir: TurnDirection) => turn(view?.book.dir === 'rtl' ? (dir === 1 ? -1 : 1) : dir);

    function handleKey(event: KeyboardEvent) {
      if (tocDialog.current?.open || searchDialog.current?.open) return;
      if ((event.target as HTMLElement)?.closest?.('input,select,textarea')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        latestRef.current.openSearch();
        return;
      }
      if (event.key === 'Escape') {
        setFootnote(null);
        setSettings(false);
        updateToolbar('show');
        return;
      }
      if (latestRef.current.settings || event.altKey || event.metaKey || event.ctrlKey) return;
      if (!view) return;
      const isScroll = latestRef.current.prefs.novelMode === 'scroll';
      const scrollPage = (dir: number) => {
        const scroller = view?.renderer?.shadowRoot?.querySelector<HTMLElement>('#container')
          || view?.renderer?.getContents?.()[0]?.doc?.scrollingElement as HTMLElement | undefined;
        if (scroller) {
          scroller.scrollBy({
            top: dir * (scroller.clientHeight || window.innerHeight) * 0.88,
            behavior: readerScrollBehavior(latestRef.current.effectiveTheme),
          });
        } else {
          if (dir > 0) void view?.next();
          else void view?.prev();
        }
      };
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const dir = event.key === 'ArrowRight' ? 1 : -1;
        if (isScroll) scrollPage(dir);
        else turn(dir);
      } else if (event.key === 'PageDown' || (event.key === ' ' && !event.shiftKey) || event.key === 'j' || event.key === 'J') {
        event.preventDefault();
        if (isScroll) scrollPage(1);
        else advance(1);
      } else if (event.key === 'PageUp' || (event.key === ' ' && event.shiftKey) || event.key === 'k' || event.key === 'K') {
        event.preventDefault();
        if (isScroll) scrollPage(-1);
        else advance(-1);
      } else if (!isScroll && event.key === 'ArrowDown') {
        event.preventDefault();
        advance(1);
      } else if (!isScroll && event.key === 'ArrowUp') {
        event.preventDefault();
        advance(-1);
      }
    }

    function handleWheel(event: WheelEvent) {
      if (!view || latestRef.current.prefs.novelMode === 'scroll' || latestRef.current.settings) return;
      if (tocDialog.current?.open || searchDialog.current?.open) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (Math.abs(delta) < 12) return;
      event.preventDefault();
      const now = Date.now();
      if (now - lastWheel.current < 240) return;
      lastWheel.current = now;
      advance(delta > 0 ? 1 : -1);
    }

    async function mount() {
      setReady(false);
      setOpenError('');
      try {
        const [, { FootnoteHandler }] = await Promise.all([
          import('foliate-js/view.js'), import('foliate-js/footnotes.js'),
        ]);
        if (disposed) return;

        view = document.createElement('foliate-view') as FoliateViewElement;
        view.style.width = '100%';
        view.style.height = '100%';
        view.style.display = 'block';
        host!.replaceChildren(view);
        viewRef.current = view;

        const file = new File([blob!], (book.title || 'book') + '.' + book.format);
        await view.open(file);
        if (disposed) { view.close(); return; }

        view.book.transformTarget?.addEventListener('data', (e: Event) => {
          const detail = (e as CustomEvent<{ data: Promise<unknown>; name: string }>).detail;
          detail.data = Promise.resolve(detail.data).catch(() => '');
        });

        // Build full nested TOC.
        const extractedToc = flattenFoliateToc(view.book.toc);
        if (extractedToc.length) setTocItems(extractedToc);
        else if (view.book.sections?.length) {
          setTocItems(view.book.sections.map((_, i) => ({ title: '第 ' + (i + 1) + ' 节', key: String(i) })));
        }

        // Footnote popup support.
        footnoteHandler = new FootnoteHandler();
        footnoteHandler.addEventListener('before-render', (ev: Event) => {
          const detail = (ev as CustomEvent<{ view: FoliateViewElement }>).detail;
          detail.view.renderer?.setAttribute('flow', 'scrolled');
          detail.view.renderer?.setAttribute('margin', '12px');
          detail.view.renderer?.setStyles?.(latestRef.current.readerCSS);
        });
        footnoteHandler.addEventListener('render', (ev: Event) => {
          const detail = (ev as CustomEvent<FootnoteRenderDetail>).detail;
          if (!disposed) setFootnote({ href: detail.href, view: detail.view });
        });

        view.addEventListener('link', (ev: Event) => {
          const custom = ev as CustomEvent<{ a: HTMLAnchorElement; href: string }>;
          try {
            const handled = footnoteHandler?.handle(view!.book, custom);
            if (handled) {
              handled.catch(() => { void view?.goTo(custom.detail.href); });
            }
          } catch {
            // Normal internal link navigation proceeds automatically.
          }
        });

        view.addEventListener('load', (ev: Event) => {
          const { doc } = (ev as CustomEvent<{ doc: Document; index: number }>).detail;
          doc.addEventListener('keydown', handleKey);
          doc.addEventListener('wheel', handleWheel, { passive: false });
          // In flip mode take ownership of horizontal swipes before Foliate's
          // touchmove/snap handlers. Plain taps still use its text hit testing.
          let swipe: { x: number; y: number; when: number; native: boolean; dir?: TurnDirection; drag?: PageTurn } | undefined;
          const interactive = (e: Event) => (e.target as Element)?.closest?.('a,button,input,select,summary,textarea');
          const cancelSwipe = () => {
            if (swipe?.dir) updateToolbar('cancel');
            swipe?.drag?.cancel();
            swipe = undefined;
          };
          doc.addEventListener('touchstart', e => {
            cancelSwipe();
            if (latestRef.current.prefs.novelMode === 'scroll' || view?.isFixedLayout ||
                e.touches.length !== 1 || interactive(e) || doc.getSelection()?.toString()) return;
            const native = !canCurl() || doc.defaultView?.getComputedStyle(doc.body).writingMode !== 'horizontal-tb';
            const touch = e.touches[0];
            swipe = { x: touch.screenX, y: touch.screenY, when: e.timeStamp, native };
          }, { passive: true });
          doc.addEventListener('touchmove', e => {
            if (!swipe) return;
            if (e.touches.length !== 1 || doc.getSelection()?.toString() || (window.visualViewport?.scale ?? 1) > 1) {
              cancelSwipe();
              return;
            }
            const touch = e.touches[0];
            const dx = swipe.x - touch.screenX;
            const dy = touch.screenY - swipe.y;
            const starting = !swipe.dir;
            if (!swipe.dir) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) < 10 || (!swipe.native && Math.abs(dx) < Math.abs(dy))) {
                e.stopPropagation();
                return;
              }
              swipe.dir = dx > 0 ? 1 : -1;
              updateToolbar('drag');
            }
            if (swipe.native) return;
            e.stopPropagation();
            e.preventDefault();
            const bounds = host!.getBoundingClientRect();
            const frameTop = doc.defaultView?.frameElement?.getBoundingClientRect().top ?? bounds.top;
            const y = (frameTop + touch.clientY - bounds.top) / bounds.height;
            if (starting) swipe.drag = startCurl(swipe.dir, y - dy / bounds.height);
            swipe.drag?.drag(Math.max(0, dx * swipe.dir / bounds.width), y);
          }, { capture: true, passive: false });
          doc.addEventListener('touchend', e => {
            if (!swipe) return;
            const { dir, drag, x, when, native } = swipe;
            swipe = undefined;
            if (native && dir && view) {
              // Foliate snaps to the old page on a short drag and emits relocate either way.
              const before = view.lastLocation?.cfi;
              view.addEventListener('relocate', () => {
                updateToolbar(view?.lastLocation?.cfi === before ? 'cancel' : 'turn');
              }, { once: true });
              return;
            }
            // A tap was handled on pointerup. Do not snap back over that turn.
            e.stopPropagation();
            if (!dir) return;
            const distance = (x - e.changedTouches[0].screenX) * dir;
            if (distance > host!.clientWidth * 0.25 || (distance > 32 && e.timeStamp - when < 280)) turn(dir, drag);
            else {
              updateToolbar('cancel');
              drag?.finish(false);
            }
          }, true);
          doc.addEventListener('touchcancel', cancelSwipe);
          let downX = 0, downY = 0, downTime = 0;
          doc.addEventListener('pointerdown', pe => {
            downX = pe.screenX;
            downY = pe.screenY;
            downTime = pe.timeStamp;
          });
          doc.addEventListener('pointerup', pe => {
            if (pe.button !== 0 || swipe?.dir || interactive(pe)) return;
            if (doc.getSelection()?.toString()) return;
            if (Math.hypot(pe.screenX - downX, pe.screenY - downY) > 10 || pe.timeStamp - downTime > 400) return;
            const hostRect = host!.getBoundingClientRect();
            const frame = doc.defaultView?.frameElement as HTMLElement | null;
            const frameRect = frame?.getBoundingClientRect() ?? hostRect;
            const x = ((frameRect.left + pe.clientX) - hostRect.left) / Math.max(1, hostRect.width);
            const y = ((frameRect.top + pe.clientY) - hostRect.top) / Math.max(1, hostRect.height);
            const isScroll = latestRef.current.prefs.novelMode === 'scroll';
            if (isScroll) {
              latestRef.current.toggleImmersive();
              return;
            }
            const action = resolveTapAction(x, y, latestRef.current.prefs.tapZone, view?.book.dir === 'rtl');
            if (action === 'next') advance(1);
            else if (action === 'prev') advance(-1);
            else latestRef.current.toggleImmersive();
          });
          if (latestRef.current.prefs.opencc !== 'none') {
            void applyDocOpenCC(doc, latestRef.current.prefs.opencc);
          }
        });

        view.history.addEventListener('index-change', () => {
          const back = Boolean(view?.history.canGoBack);
          setCanGoBack(back);
          if (back) setShowBackPill(true);
        });

        view.addEventListener('relocate', (ev: Event) => {
          const detail = (ev as CustomEvent<FoliateLocation>).detail;
          if (disposed) return;
          setLocation(detail);
          const sectionIndex = Math.max(
            0,
            Math.min(Math.max(0, book.count - 1), detail.section?.current ?? detail.index ?? 0),
          );
          const frac = typeof detail.fraction === 'number' && Number.isFinite(detail.fraction) ? detail.fraction : 0;
          const r = view?.renderer;
          const sectionOffset = r && !r.scrolled && r.pages && r.pages > 2 && typeof r.page === 'number'
            ? Math.max(0, Math.min(1, (r.page - 1) / Math.max(1, r.pages - 3)))
            : frac;
          record(sectionOffset, {
            chapter: sectionIndex,
            anchor: detail.cfi,
            fraction: frac,
          });
        });

        applyRendererLayout(view);

        // Determine initial target: explicit chapter TOC jump vs saved CFI vs start.
        const explicitJump = savedChapter !== undefined && current !== savedChapter;
        const tocHref = fallbackChapters[current]?.href;
        let target: string | number | null = null;
        if (!explicitJump && initialAnchor && initialAnchor.startsWith('epubcfi(')) {
          target = initialAnchor;
        } else if (tocHref && (explicitJump || current > 0)) {
          target = tocHref;
        } else if (current > 0 && current < (view.book.sections?.length || 0)) {
          target = current;
        }

        await view.init({
          lastLocation: target,
          showTextStart: target === null,
        });
        if (!disposed) setReady(true);
      } catch (err) {
        if (!disposed) setOpenError((err as Error).message || '无法打开该电子书');
      }
    }

    document.addEventListener('keydown', handleKey);
    host.addEventListener('wheel', handleWheel, { passive: false });
    void mount();

    return () => {
      disposed = true;
      leaf.current?.cancel();
      leaf.current = null;
      searchAbort.current++;
      document.removeEventListener('keydown', handleKey);
      host.removeEventListener('wheel', handleWheel);
      if (view) {
        try { view.clearSearch(); } catch { /* ignore */ }
        try { view.close(); } catch { /* ignore */ }
      }
      viewRef.current = null;
      host.replaceChildren();
    };
  }, [fileQuery.data, book.id, book.format, book.title, book.count, canCurl, startCurl, turn]);

  const runSearch = useCallback(async (q: string) => {
    const view = viewRef.current;
    const trimmed = q.trim();
    const token = ++searchAbort.current;
    if (!view || !trimmed) {
      view?.clearSearch();
      setSearchHits([]);
      setSearching(false);
      setSearchProgress(undefined);
      return;
    }
    setSearching(true);
    setSearchProgress(0);
    setSearchHits([]);
    const collected: SearchHitItem[] = [];
    try {
      for await (const res of view.search({ query: trimmed })) {
        if (searchAbort.current !== token) return;
        if (res === 'done') break;
        if (typeof res.progress === 'number') setSearchProgress(res.progress);
        if (res.subitems?.length) {
          for (const sub of res.subitems) {
            if (collected.length >= 200) break;
            collected.push({
              id: sub.cfi + ':' + collected.length,
              label: res.label || '正文',
              before: sub.excerpt.pre,
              match: sub.excerpt.match,
              after: sub.excerpt.post,
              onSelect: () => { void view.goTo(sub.cfi); },
            });
          }
          setSearchHits([...collected]);
          if (collected.length >= 200) break;
        }
      }
    } finally {
      if (searchAbort.current === token) {
        setSearching(false);
        setSearchProgress(undefined);
      }
    }
  }, []);

  const clearSearch = useCallback(() => {
    searchAbort.current++;
    viewRef.current?.clearSearch();
    setSearchHits([]);
    setSearching(false);
    setSearchProgress(undefined);
  }, []);

  if (fileQuery.isPending || fileQuery.error || openError) {
    return <BookOpening book={book} chapter={fallbackChapters[current]?.title} offline={offline}
      status="正在打开电子书" error={openError || fileQuery.error?.message}
      retry={fileQuery.error ? () => void fileQuery.refetch() : undefined} />;
  }

  const chapterTitle = location?.tocItem?.label || fallbackChapters[current]?.title || book.title;
  const fraction = location?.fraction ?? initialFraction ?? 0;
  const bookPct = (fraction * 100).toFixed(1) + '%';
  const locText = location?.pageItem?.label
    ? `第 ${location.pageItem.label} 页`
    : location?.location?.total
      ? `${Math.min(location.location.current + 1, location.location.total)} / ${location.location.total}`
      : '';
  const progressText = (locText ? locText + ' · ' : '') + '全书 ' + bookPct;
  const remainingMins = location?.location
    ? Math.max(1, Math.ceil(((location.location.total - location.location.current) * 1500) / 450))
    : 0;

  const isScrollMode = prefs.novelMode === 'scroll';
  const isDarkTheme = palette.dark;
  const toggleDayNight = () => change({ theme: isDarkTheme ? 'paper' : 'night', followSystem: false });
  const layoutLabel = isScrollMode ? '滚动' : colCount === 3 ? '三栏' : twoCols ? '双页' : '单页';
  const layoutIcon = colCount >= 2 && !isScrollMode ? <Columns2 size={16} /> : layoutLabel === '单页' ? <BookOpen size={16} /> : <ScrollText size={16} />;
  const cycleLayout = () => {
    if (isScrollMode) change({ novelMode: 'flip', columns: 'auto' });
    else if (colCount >= 2) change({ columns: '1' });
    else change({ novelMode: 'scroll' });
  };

  return <section className="rd-reader rd-foliate-shell" data-theme={effectiveTheme}
    data-text-select={prefs.allowTextSelect || undefined}
    onPointerDownCapture={dismissHint} onWheelCapture={dismissHint} onClickCapture={dismissHint}
    data-immersive={immersive || undefined} data-statusbar={(immersive && prefs.statusBar) || undefined}>
    <header inert={toolsHidden} className="rd-novel-head">
      <BookLink aria-label="返回作品" to={'/reading/book/' + book.id + (offline ? '?offline=1' : '')} replace><X size={21} /></BookLink>
      <div><b>{book.title}</b><span>{offline ? '离线 · ' : ''}{chapterTitle}</span></div>
      <span className="rd-head-actions">
        <button type="button" aria-label={isDarkTheme ? '切换日间纸张' : '切换夜间模式'}
          title={isDarkTheme ? '切换日间纸张' : '切换夜间模式'} onClick={toggleDayNight}>
          {isDarkTheme ? <Sun size={19} /> : <Moon size={19} />}
        </button>
        <button type="button" aria-label="阅读设置" aria-expanded={settings}
          onClick={() => { setSettingsTab('layout'); setSettings(s => !s); }}><Settings2 /></button>
      </span>
    </header>

    <ReaderSettings open={settings}
      prefs={prefs} change={change} comic={false} effectiveTheme={effectiveTheme} fontFamily={fontFamily}
      initialTab={settingsTab} richEbook zoom={100} magnify={() => {}}
      close={() => setSettings(false)}
      customFonts={customFonts} fontError={fontError} onUploadFont={uploadFont} onDeleteFont={removeFont}
    />

    <div className="rd-foliate-stage">
      <div className="rd-foliate-host" ref={hostRef} />
      {twoCols && !isScrollMode && <div className="rd-spine-shadow" aria-hidden />}
      {!isScrollMode && ready && (
        <>
          <button type="button" className="rd-side-turn rd-side-left" aria-label="上一页"
            onClick={() => turn(-1)}>
            <ChevronLeft size={24} />
          </button>
          <button type="button" className="rd-side-turn rd-side-right" aria-label="下一页"
            onClick={() => turn(1)}>
            <ChevronRight size={24} />
          </button>
        </>
      )}
      {!ready && <BookOpening book={book} chapter={chapterTitle} offline={offline} status="正在排版" />}
    </div>

    {immersive && prefs.statusBar && (
      <ImmersiveStatusBar
        title={chapterTitle}
        leftText={progressText}
        rightText={remainingMins > 0 ? `约余 ${remainingMins} 分钟` : ''}
        clock={clock}
      />
    )}

    {canGoBack && showBackPill && (
      <JumpBackPill
        onBack={() => { viewRef.current?.history.back(); setShowBackPill(false); }}
        onDismiss={() => setShowBackPill(false)}
      />
    )}

    {footnote && (
      <div className="rd-footnote-shade" onClick={e => { if (e.target === e.currentTarget) setFootnote(null); }}>
        <div className="rd-footnote-card" role="dialog" aria-label="注释">
          <header>
            <b>注释</b>
            <div>
              <button type="button" className="rd-mini-btn" onClick={() => {
                const href = footnote.href;
                setFootnote(null);
                void viewRef.current?.goTo(href);
              }}>跳转原文</button>
              <button type="button" aria-label="关闭注释" onClick={() => setFootnote(null)}><X size={17} /></button>
            </div>
          </header>
          <div className="rd-footnote-body" ref={footnoteHost} />
        </div>
      </div>
    )}

    {ready && showHint && <div className="rd-comic-hint">
      轻点中央唤出菜单与排版设置
    </div>}
    <footer inert={toolsHidden}>
      <button type="button" aria-label="上一页" onClick={() => turn(-1)}><ChevronLeft size={17} /></button>
      <div className="rd-scrubber">
        <input
          type="range" aria-label="全书进度" min={0} max={1} step={0.001} value={fraction}
          onChange={e => void viewRef.current?.goToFraction(parseFloat(e.target.value))}
        />
        <span>{failed ? '进度未同步' : progressText}</span>
      </div>
      <button type="button" aria-label="下一页" onClick={() => turn(1)}><ChevronRight size={17} /></button>
      <nav className="rd-novel-actions" aria-label="阅读工具">
        <button type="button" aria-label="字体与排版设置" aria-expanded={settings}
          onClick={() => { setSettingsTab('layout'); setSettings(true); }}>
          <Type size={17} /><span>排版</span>
        </button>
        <button type="button" title="点击切换 双页 / 单页 / 滚动 阅读模式"
          aria-label={'阅读布局：' + layoutLabel + '，点击切换'} onClick={cycleLayout}>
          {layoutIcon}<span>{layoutLabel}</span>
        </button>
        <button type="button" aria-label="书内搜索" onClick={openSearch}><Search size={18} />搜索</button>
        <button type="button" aria-label="沉浸阅读" onClick={() => { setSettings(false); updateToolbar('immerse'); }}><Maximize2 size={18} />沉浸</button>
        <button type="button" onClick={() => {
          setSettings(false);
          tocDialog.current?.showModal();
          tocDialog.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
        }}><List size={19} />目录</button>
      </nav>
    </footer>

    <EyeCareOverlay brightness={prefs.brightness} warmth={prefs.warmth} />

    <TocDialog
      dialogRef={tocDialog}
      chapters={tocItems}
      currentHref={location?.tocItem?.href}
      currentIndex={location?.section?.current}
      label="节"
      onSelect={(index, ch) => {
        if (ch.href) void viewRef.current?.goTo(ch.href);
        else void viewRef.current?.goTo(index);
      }}
    />

    <SearchDialog
      dialogRef={searchDialog}
      query={searchQuery}
      setQuery={setSearchQuery}
      onSearch={q => void runSearch(q)}
      searching={searching}
      progress={searchProgress}
      hits={searchHits}
      onClear={clearSearch}
    />
  </section>;
}
