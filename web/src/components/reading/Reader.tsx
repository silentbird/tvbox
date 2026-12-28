import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowLeft, BookOpen, ChevronLeft, ChevronRight, Columns2, List, Maximize2, Pause, Play, ScrollText, Search, Settings2,
} from 'lucide-react';
import type { OnlineChapter, ReaderPrefsData, ReadingBook, ReadingLibrary, ReadingProgress } from '../../../server/shared/reading';
import type { Chapter } from '../../lib/readingApi';
import { cacheKey, localChapter, readerId, type Download, type LocalChapter } from '../../lib/readingOffline';
import {
  firstPage, marginMetrics, pageOffset, pushJumpHistory, shouldUseTwoColumns, type JumpPoint,
} from '../../lib/readerLayout';
import {
  applyTextCleanup, convertChinese, decodeTextAnchor, encodeTextAnchor, estimateBookProgress, searchChapters,
} from '../../lib/readerText';
import { chapterQuery, pageQuery, useReaderPreload, warmNearEnd } from './readerPreload';
import { useReaderProgress } from './readerProgress';
import { useReaderGestures } from './readerGestures';
import { useClock, useReaderPrefs, useWakeLock, type ReaderPrefs } from './readerPrefs';
import { ReaderSettings } from './ReaderSettings';
import {
  EyeCareOverlay, ImmersiveStatusBar, JumpBackPill, SearchDialog, TocDialog, type SearchHitItem,
} from './ReaderOverlays';

interface Props {
  book: ReadingBook;
  chapters: Chapter[];
  episode?: ReadingLibrary['episodes'][number];
  current: number;
  initial: number;
  initialAnchor?: string;
  offline: boolean;
  disconnected: boolean;
  download?: Download;
  serverPrefs?: Partial<ReaderPrefsData>;
  onPrefsSynced?: (prefs: Partial<ReaderPrefsData>) => void;
  onApplyTxtRule?: (rule: string) => void;
  remember: (value: ReadingProgress) => void;
  go: (index: number, fromEnd?: boolean, anchor?: string) => void;
  replaceChapterUrl?: (index: number) => void;
}

interface ChapterProps extends Props {
  immersive: boolean;
  setImmersive: (value: boolean) => void;
  playing: boolean;
  setPlaying: (value: boolean) => void;
  jumpStack: JumpPoint[];
  pushJump: (point: JumpPoint) => void;
  popJump: () => void;
  clearBackPill: () => void;
  showBackPill: boolean;
  targetAnchor?: string;
  clearTargetAnchor: () => void;
}

function ComicPage({ image, blob, url, page, onFail, paged }: {
  blob?: Blob; image?: Chapter['image']; url?: string; page: number; onFail?: () => void; paged: boolean;
}) {
  const element = useRef<HTMLImageElement>(null);
  const [near, setNear] = useState(false);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const remote = useQuery({ ...pageQuery(readerId(), url || ''), enabled: !!url && (paged || near) });
  const stored = remote.data || blob;

  useEffect(() => {
    if (!url || paged || near || !element.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: '250px 0px' });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [url, paged, near]);
  useEffect(() => {
    if (!stored && !image) return;
    let active = true;
    let objectUrl = '';
    const file = stored ? Promise.resolve(stored) : image!();
    file.then(value => {
      if (active) setSrc(objectUrl = URL.createObjectURL(value));
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [image, stored, attempt]);
  useEffect(() => { if (url && remote.error) onFail?.(); }, [url, remote.error]);
  if (failed || (url && remote.error)) return <button className="rd-retry" onClick={() => {
    if (url) void remote.refetch();
    setFailed(false); setAttempt(n => n + 1);
  }}>第 {page} 页加载失败，点击重试</button>;
  return <img ref={element} draggable={false} loading="lazy" src={src || undefined} alt={'第 ' + page + ' 页'}
    onError={() => { setFailed(true); onFail?.(); }} />;
}

function useProcessedText(raw: string | undefined, prefs: ReaderPrefs) {
  const cleaned = useMemo(
    () => (raw ? applyTextCleanup(raw, prefs.cleanupEnabled, prefs.cleanupRules) : ''),
    [raw, prefs.cleanupEnabled, prefs.cleanupRules],
  );
  const [text, setText] = useState(cleaned);
  useEffect(() => {
    if (prefs.opencc === 'none' || !cleaned) {
      setText(cleaned);
      return;
    }
    let active = true;
    void convertChinese(cleaned, prefs.opencc).then(res => {
      if (active) setText(res);
    }).catch(() => {
      if (active) setText(cleaned);
    });
    return () => { active = false; };
  }, [cleaned, prefs.opencc]);
  return text;
}

function SeamlessChapterBlock({
  book, chapter, index, offline, prefs, fontFamily, onLoaded,
}: {
  book: ReadingBook;
  chapter: Chapter;
  index: number;
  offline: boolean;
  prefs: ReaderPrefs;
  fontFamily: string;
  onLoaded?: (index: number, text: string) => void;
}) {
  const owner = readerId();
  const key = cacheKey(chapter, index);
  const local = useQuery({
    queryKey: ['offline-chapter', owner, book.id, key],
    enabled: offline,
    queryFn: async () => (await localChapter(owner, book.id, key)) ?? null,
    networkMode: 'always', gcTime: 0, retry: false,
  });
  const online = useQuery({
    ...chapterQuery(owner, book.id, chapter, index, '', [], false),
    enabled: !offline && book.format === 'online',
  });
  const raw = offline ? local.data?.text : book.format === 'online' ? online.data?.text : chapter.text;
  const processed = useProcessedText(raw, prefs);
  useEffect(() => {
    if (processed) onLoaded?.(index, processed);
  }, [index, processed, onLoaded]);

  if ((offline && local.isPending) || (!offline && book.format === 'online' && online.isPending)) {
    return <div className="rd-seamless-loading">正在加载 {chapter.title}…</div>;
  }
  if (!processed) return null;
  const paragraphs = processed.split('\n');
  const metrics = marginMetrics(prefs.margin);
  return (
    <div className="rd-seamless-block" data-chapter-index={index}>
      <div className="rd-chapter-divider" aria-hidden><span>{chapter.title}</span></div>
      <article style={{
        fontSize: prefs.size,
        lineHeight: prefs.spacing,
        fontFamily,
        letterSpacing: prefs.letterSpacing + 'em',
        fontWeight: prefs.fontWeight,
        maxWidth: metrics.scrollMaxEm + 'em',
        textAlign: prefs.justify ? 'justify' : 'start',
        ['--rd-para-gap' as string]: prefs.paragraphSpacing + 'em',
        ['--rd-indent' as string]: prefs.textIndent ? '2em' : '0',
      }}>
        <h1>{chapter.title}</h1>
        {paragraphs.map((p, i) => <p key={i} data-p={i}>{p}</p>)}
      </article>
    </div>
  );
}

export function Reader(props: Props) {
  const [immersive, setImmersive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [jumpStack, setJumpStack] = useState<JumpPoint[]>([]);
  const [showBackPill, setShowBackPill] = useState(false);
  const [targetAnchor, setTargetAnchor] = useState<string | undefined>(props.initialAnchor);
  const endAt = useRef(-1);

  useEffect(() => {
    setTargetAnchor(props.initialAnchor);
  }, [props.current, props.initialAnchor]);

  const pushJump = useCallback((point: JumpPoint) => {
    setJumpStack(prev => pushJumpHistory(prev, point));
    setShowBackPill(true);
  }, []);

  const navigateWithTarget = useCallback((index: number, fromEnd?: boolean, anchor?: string) => {
    endAt.current = fromEnd ? index : -1;
    setTargetAnchor(anchor);
    props.go(index, fromEnd, anchor);
  }, [props.go]);

  const popJump = useCallback(() => {
    setJumpStack(prev => {
      if (!prev.length) return prev;
      const top = prev[prev.length - 1];
      setShowBackPill(prev.length > 1);
      endAt.current = -1;
      setTargetAnchor(top.anchor);
      props.go(top.chapter, false, top.anchor);
      return prev.slice(0, -1);
    });
  }, [props.go]);

  return <ReaderContent
    key={props.current}
    {...props}
    initial={props.current === endAt.current ? 1 : props.initial}
    immersive={immersive} setImmersive={setImmersive}
    playing={playing} setPlaying={setPlaying}
    jumpStack={jumpStack} pushJump={pushJump} popJump={popJump}
    showBackPill={showBackPill} clearBackPill={() => setShowBackPill(false)}
    targetAnchor={targetAnchor} clearTargetAnchor={() => setTargetAnchor(undefined)}
    go={navigateWithTarget}
  />;
}

function ReaderContent(props: ChapterProps) {
  const { book, current } = props;
  const client = useQueryClient();
  const [prefer, setPrefer] = useState('');
  const [skip, setSkip] = useState<string[]>([]);
  const owner = readerId();
  const chapter = props.chapters[current];
  const key = cacheKey(chapter, current);
  const local = useQuery({
    queryKey: ['offline-chapter', owner, book.id, key], enabled: props.offline,
    queryFn: async () => (await localChapter(owner, book.id, key)) ?? null,
    networkMode: 'always', gcTime: 0, retry: false,
  });
  const online = useQuery({
    ...chapterQuery(owner, book.id, chapter, current, prefer, skip),
    enabled: !props.offline && book.format === 'online',
  });
  if (props.offline) {
    if (!local.data) return <div className="rd-empty">
      {local.isPending ? '正在读取缓存…' : '本机未缓存这一章'}
      <Link to={'/reading/book/' + book.id + '?offline=1'}>返回离线目录</Link>
    </div>;
    return <ChapterView {...props} cached={local.data} />;
  }
  if (book.format === 'online' && !online.data) return <div className="rd-empty">
    {online.error ? online.error.message : skip.length ? '正在切换同章来源…' : '正在读取章节…'}
    {online.error && <button onClick={() => { setSkip([]); setPrefer(''); if (!skip.length && !prefer) void online.refetch(); }}>重新尝试所有源</button>}
    <Link replace to={'/reading/book/' + book.id}>返回目录</Link>
  </div>;
  const data = online.data;
  function resetWarmSource() {
    client.removeQueries({ queryKey: ['online-chapter', owner, book.id], type: 'inactive' });
  }
  function fail() {
    if (!data || !book.sources?.some(s => s.id !== data.source && !skip.includes(s.id))) return;
    resetWarmSource();
    setSkip(previous => previous.includes(data.source) ? previous : [...previous, data.source]);
  }
  return <ChapterView {...props} online={data} onFail={fail}
    choose={source => { resetWarmSource(); setSkip([]); setPrefer(source); }} />;
}

function ChapterView({
  book, chapters, episode, current, initial, remember, go, replaceChapterUrl, online, choose, onFail,
  cached, download, offline, disconnected, immersive, setImmersive, playing, setPlaying,
  serverPrefs, onPrefsSynced, onApplyTxtRule, jumpStack, pushJump, popJump, showBackPill, clearBackPill,
  targetAnchor, clearTargetAnchor,
}: ChapterProps & {
  online?: OnlineChapter;
  cached?: LocalChapter;
  choose?: (source: string) => void;
  onFail?: () => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const toc = useRef<HTMLDialogElement>(null);
  const searchDialog = useRef<HTMLDialogElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const lastWheel = useRef(0);
  const client = useQueryClient();

  const comic = book.kind === 'comic';
  const owner = readerId();
  const [settings, setSettings] = useState(false);
  const {
    prefs, change: rawChange, effectiveTheme, fontFamily, customFonts, fontError, uploadFont, removeFont,
  } = useReaderPrefs(owner, serverPrefs, offline || disconnected, onPrefsSynced);

  useWakeLock(prefs.keepAwake);
  const clock = useClock(immersive && prefs.statusBar);

  const [zoom, setZoom] = useState(100);
  const [spreadOffset, setSpreadOffset] = useState<0 | 1>(0);
  const [viewport, setViewport] = useState(() => ({ w: innerWidth, h: innerHeight }));
  const [columns, setColumns] = useState(1);
  const [short, setShort] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [flashParagraph, setFlashParagraph] = useState<number | null>(null);

  // Seamless continuous scroll state for novels.
  const [activeChapter, setActiveChapter] = useState(current);
  const [trailChapters, setTrailChapters] = useState<number[]>([]);
  const seamlessTexts = useRef<Map<number, string>>(new Map());

  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHitItem[]>([]);

  const chapter = chapters[activeChapter] || chapters[current];
  const { offset, anchorRef, percent, failed, record } = useReaderProgress(
    owner, book.id, activeChapter, chapter.key, initial, !!download, disconnected, remember, targetAnchor,
  );
  const [page, setPage] = useState(0);

  const landscape = viewport.w >= 760 && viewport.w > viewport.h;
  const paged = (comic ? prefs.comicMode : prefs.novelMode) !== 'scroll';
  const rtl = comic && paged && prefs.rtl;
  const twoCols = !comic && paged && shouldUseTwoColumns(viewport.w, viewport.h, prefs.columns);
  const colGap = twoCols ? 56 : 40;
  const metrics = marginMetrics(prefs.margin);
  const step = comic && landscape && prefs.comicMode === 'spread' ? 2 : 1;
  const archive = book.format === 'cbz' || book.format === 'zip';
  const count = archive ? chapters.length : comic ? cached?.pages?.length ?? online?.pages?.length ?? episode?.pages ?? 1 : columns;
  const available = useCallback((i: number) => !!chapters[i] && (!cached || !!download?.sizes[cacheKey(chapters[i], i)]), [chapters, cached, download]);
  const singleCover = comic && !archive && step === 2 && spreadOffset === 1 && page === 0;
  const start = archive ? current - (step === 2 && current % 2 && available(current - 1) ? 1 : 0) : page;
  const pageEnd = singleCover ? 0 : step === 2 && start + 1 < count && (!archive || available(start + 1)) ? start + 1 : start;
  const nextIndex = archive && paged ? pageEnd + 1 : activeChapter + 1;
  const previousIndex = archive && paged ? (available(start - step) ? start - step : start - 1) : activeChapter - 1;
  const canNext = (paged && !archive && pageEnd + 1 < count) || available(nextIndex);
  const canPrevious = (paged && !archive && start > 0) || available(previousIndex);
  const pageText = (start + 1) + (pageEnd > start ? '–' + (pageEnd + 1) : '') + ' / ' + count;
  const label = !comic ? '章' : episode ? '集' : book.format === 'online' ? '话' : '页';
  const urls = online?.pages || (episode && !cached
    ? Array.from({ length: episode.pages }, (_, i) => '/api/reading/pepper/' + current + '/' + i) : []);

  const nearEnd = warmNearEnd(percent / 100, paged ? count - pageEnd - 1 : short ? 0 : Infinity,
    chapters[activeChapter + 1], offline || disconnected);
  useReaderPreload(owner, book, chapters, activeChapter, offline || disconnected, nearEnd,
    paged && comic ? urls.slice(pageEnd + 1, pageEnd + 1 + step) : []);

  const extraIndex = current === start ? pageEnd : start;
  const extra = useQuery({
    queryKey: ['offline-chapter', owner, book.id, String(extraIndex)],
    queryFn: async () => (await localChapter(owner, book.id, cacheKey(chapters[extraIndex], extraIndex))) ?? null,
    enabled: archive && offline && paged && extraIndex !== current, networkMode: 'always', gcTime: 0, retry: false,
  });

  const rawText = cached?.text || online?.text || chapters[current]?.text;
  const text = useProcessedText(rawText, prefs);
  const paragraphs = useMemo(() => (text ? text.split('\n') : []), [text]);

  function change(patch: Partial<ReaderPrefs>) {
    rawChange(patch);
    if (patch.comicMode || patch.rtl !== undefined) setZoom(100);
    if (patch.novelMode && patch.novelMode !== 'scroll') {
      setTrailChapters([]);
      if (activeChapter !== current) {
        go(activeChapter, false, detectCurrentAnchor() || anchorRef.current);
      }
    }
  }

  const focus = useRef<{ x: number; y: number; fx: number; fy: number } | null>(null);
  function magnify(value: number, x?: number, y?: number) {
    const el = scroll.current!;
    const rect = el.getBoundingClientRect();
    const px = x === undefined ? el.clientWidth / 2 : x - rect.left;
    const py = y === undefined ? el.clientHeight / 2 : y - rect.top;
    focus.current = { x: px, y: py, fx: (el.scrollLeft + px) / el.scrollWidth, fy: (el.scrollTop + py) / el.scrollHeight };
    setZoom(Math.max(100, Math.min(350, Math.round(value))));
  }

  // Locate current visible paragraph anchor for accurate resize/cross-device positioning.
  const detectCurrentAnchor = useCallback((): string | undefined => {
    if (comic) return undefined;
    if (paged) {
      const frame = paper.current;
      if (!frame) return undefined;
      const rect = frame.getBoundingClientRect();
      const nodes = frame.querySelectorAll<HTMLElement>('article p[data-p]');
      for (const node of nodes) {
        const r = node.getBoundingClientRect();
        if (r.right > rect.left + 4 && r.left < rect.right - 4) {
          return encodeTextAnchor(Number(node.dataset.p || 0));
        }
      }
      return undefined;
    }
    const el = scroll.current;
    if (!el) return undefined;
    const rect = el.getBoundingClientRect();
    const scope = el.querySelector<HTMLElement>(`[data-chapter-index="${activeChapter}"]`) || el;
    const nodes = scope.querySelectorAll<HTMLElement>('p[data-p]');
    for (const node of nodes) {
      const r = node.getBoundingClientRect();
      if (r.bottom > rect.top + 8) {
        return encodeTextAnchor(Number(node.dataset.p || 0));
      }
    }
    return undefined;
  }, [comic, paged, activeChapter]);

  // Keep reading position through orientation, font, column and toolbar changes using exact paragraph anchor.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    function layout() {
      setViewport({ w: innerWidth, h: innerHeight });
      const anchor = focus.current;
      focus.current = null;
      if (anchor) {
        el!.scrollLeft = el!.scrollWidth * anchor.fx - anchor.x;
        el!.scrollTop = el!.scrollHeight * anchor.fy - anchor.y;
      } else if (paged) {
        const article = paper.current?.querySelector('article');
        const total = article
          ? Math.max(1, Math.ceil((article.scrollWidth + colGap - 4) / (article.clientWidth + colGap)))
          : count;
        if (article) setColumns(total);
        if (!archive) {
          const decoded = decodeTextAnchor(targetAnchor || anchorRef.current);
          let resolvedPage: number | null = null;
          if (article && decoded !== null) {
            const pEl = article.querySelector<HTMLElement>(`p[data-p="${decoded.paragraph}"]`);
            if (pEl) {
              const stride = article.clientWidth + colGap;
              const relLeft = pEl.getBoundingClientRect().left - article.getBoundingClientRect().left;
              if (stride > 0 && Number.isFinite(relLeft)) {
                resolvedPage = Math.max(0, Math.min(total - 1, Math.floor((relLeft + 4) / stride)));
              }
            }
          }
          setPage(resolvedPage !== null ? resolvedPage : firstPage(offset.current, total, step));
        }
      } else {
        const decoded = decodeTextAnchor(targetAnchor || anchorRef.current);
        let anchored = false;
        if (!comic && decoded !== null) {
          const pEl = el!.querySelector<HTMLElement>(`[data-chapter-index="${current}"] p[data-p="${decoded.paragraph}"]`);
          if (pEl) {
            const top = pEl.getBoundingClientRect().top - el!.getBoundingClientRect().top + el!.scrollTop - 24;
            el!.scrollTop = Math.max(0, top);
            anchored = true;
          }
        }
        const distance = el!.scrollHeight - el!.clientHeight;
        if (!anchored) {
          el!.scrollTop = offset.current * distance;
        }
        setShort(distance <= el!.clientHeight && (!comic || !!el!.querySelector('img')?.naturalWidth));
      }
      if (targetAnchor) {
        const decoded = decodeTextAnchor(targetAnchor);
        if (decoded !== null) {
          setFlashParagraph(decoded.paragraph);
          window.setTimeout(() => setFlashParagraph(null), 1600);
        }
        clearTargetAnchor();
      }
    }
    layout();
    let height = el.scrollHeight;
    let width = el.scrollWidth;
    const observer = new ResizeObserver(() => {
      if (height === el.scrollHeight && width === el.scrollWidth) return;
      height = el.scrollHeight;
      width = el.scrollWidth;
      layout();
    });
    observer.observe(el);
    const pages = el.querySelector('.rd-pages');
    if (!paged && pages) observer.observe(pages);
    window.addEventListener('resize', layout);
    return () => { observer.disconnect(); window.removeEventListener('resize', layout); };
  }, [
    paged, step, archive, prefs.size, prefs.font, prefs.spacing, prefs.paragraphSpacing,
    prefs.letterSpacing, prefs.fontWeight, prefs.margin, prefs.textIndent, prefs.justify,
    prefs.columns, twoCols, colGap, immersive, comic, zoom, count, text,
  ]);

  const turn = useCallback((delta: number) => {
    if (delta > 0 ? !canNext : !canPrevious) return;
    setPlaying(false);
    setDragX(0);
    if (!paged || archive || (delta > 0 ? pageEnd + 1 >= count : page === 0)) {
      go(delta > 0 ? nextIndex : previousIndex, paged && !archive && delta < 0);
      return;
    }
    const next = delta > 0
      ? Math.min(count - 1, pageEnd + 1)
      : singleCover
        ? 0
        : comic && !archive && step === 2 && spreadOffset === 1 && start <= 1
          ? 0
          : Math.max(0, start - step);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || effectiveTheme === 'eink';
    if (paper.current && !reduced && (prefs.novelMode === 'flip' || prefs.novelMode === 'cover')) {
      const frame = paper.current;
      frame.querySelector('.rd-leaf')?.remove();
      const leaf = frame.querySelector('article')!.cloneNode(true) as HTMLElement;
      const wrapper = document.createElement('div');
      wrapper.className = 'rd-leaf';
      wrapper.setAttribute('aria-hidden', 'true');
      wrapper.append(leaf);
      frame.append(wrapper);
      const animation = prefs.novelMode === 'flip'
        ? wrapper.animate([
            { transform: 'rotateY(0deg)', filter: 'brightness(1)' },
            { transform: 'rotateY(' + (-delta * 105) + 'deg)', filter: 'brightness(.68)' },
          ], { duration: 360, easing: 'cubic-bezier(.32,.02,.2,1)' })
        : wrapper.animate([
            { transform: 'translateX(0%)', boxShadow: '0 0 28px #0008' },
            { transform: 'translateX(' + (-delta * 102) + '%)', boxShadow: '0 0 28px #0000' },
          ], { duration: 240, easing: 'cubic-bezier(.22,.61,.36,1)' });
      if (prefs.novelMode === 'flip') wrapper.style.transformOrigin = delta > 0 ? 'left' : 'right';
      animation.onfinish = () => wrapper.remove();
    }
    setPage(next);
    window.requestAnimationFrame(() => {
      const anchor = detectCurrentAnchor();
      record(pageOffset(next, count), { anchor });
    });
    setZoom(100);
    scroll.current?.scrollTo(0, 0);
  }, [canNext, canPrevious, paged, archive, pageEnd, count, page, go, nextIndex, previousIndex, step, singleCover, comic, spreadOffset, start, effectiveTheme, prefs.novelMode, detectCurrentAnchor, record, setPlaying]);

  useReaderGestures(scroll, {
    comic, rtl, zoom, paged, tapZone: prefs.tapZone, turn, magnify,
    stop: () => setPlaying(false),
    tap: () => { if (settings) setSettings(false); else setImmersive(!immersive); },
    onDrag: dx => {
      if (prefs.novelMode === 'none' || effectiveTheme === 'eink') return;
      setDragX(dx);
    },
    onDragEnd: direction => {
      setDragX(0);
      if (direction !== 0) turn(direction);
    },
  });

  // Seamless scroll append + active chapter tracking.
  const maybeAppendSeamless = useCallback(() => {
    if (comic || paged) return;
    const lastIdx = trailChapters.length ? trailChapters[trailChapters.length - 1] : current;
    const nextIdx = lastIdx + 1;
    if (trailChapters.length >= 6 || !available(nextIdx)) return;
    setTrailChapters(prev => prev.includes(nextIdx) ? prev : [...prev, nextIdx]);
  }, [comic, paged, trailChapters, current, available]);

  // Append next chapter proactively when current chapter fits on one screen.
  useEffect(() => {
    if (!comic && !paged && short && available(current + 1) && !trailChapters.length) {
      maybeAppendSeamless();
    }
  }, [comic, paged, short, current, available, trailChapters.length, maybeAppendSeamless]);

  const handleScroll = useCallback((el: HTMLDivElement) => {
    if (paged) return;
    const blocks = el.querySelectorAll<HTMLElement>('[data-chapter-index]');
    if (!comic && blocks.length > 0) {
      const containerTop = el.getBoundingClientRect().top;
      let activeEl = blocks[0];
      for (const block of blocks) {
        if (block.getBoundingClientRect().top <= containerTop + 88) {
          activeEl = block;
        }
      }
      const idx = Number(activeEl.dataset.chapterIndex);
      if (idx !== activeChapter && chapters[idx]) {
        setActiveChapter(idx);
        replaceChapterUrl?.(idx);
      }
      const rect = activeEl.getBoundingClientRect();
      const scrollable = Math.max(1, rect.height - el.clientHeight);
      const progressed = Math.max(0, Math.min(1, (containerTop - rect.top) / scrollable));
      const anchor = detectCurrentAnchor();
      record(progressed, { chapter: idx, key: chapters[idx]?.key, anchor });

      // Near bottom of the whole scroll container -> seamlessly mount next chapter.
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - Math.max(360, el.clientHeight * 0.9)) {
        maybeAppendSeamless();
      }
      return;
    }
    const distance = el.scrollHeight - el.clientHeight;
    if (distance > 0) record(el.scrollTop / distance, { anchor: detectCurrentAnchor() });
  }, [paged, comic, activeChapter, chapters, replaceChapterUrl, detectCurrentAnchor, record, maybeAppendSeamless]);

  // Keyboard shortcuts & paginated mouse wheel turning.
  const openSearch = useCallback(() => {
    setPlaying(false);
    setSettings(false);
    searchDialog.current?.showModal();
  }, [setPlaying]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (toc.current?.open || searchDialog.current?.open || (event.target as HTMLElement)?.closest?.('input,select,textarea')) return;
      if (!comic && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        openSearch();
        return;
      }
      if (event.key === 'Escape') { setSettings(false); setImmersive(false); setPlaying(false); return; }
      if (settings || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        if (event.shiftKey) {
          const chDir = (event.key === 'ArrowRight') !== rtl ? 1 : -1;
          const target = activeChapter + chDir;
          if (available(target)) go(target);
          return;
        }
        if (paged) {
          turn((event.key === 'ArrowRight') !== rtl ? 1 : -1);
        } else {
          const dir = event.key === 'ArrowRight' ? 1 : -1;
          scroll.current?.scrollBy({ top: dir * scroll.current.clientHeight * 0.88, behavior: 'smooth' });
        }
      } else if (event.key === 'PageDown' || (event.key === ' ' && !event.shiftKey) || event.key === 'j' || event.key === 'J') {
        if (paged) {
          event.preventDefault();
          turn(1);
        } else if (event.key !== ' ') {
          event.preventDefault();
          scroll.current?.scrollBy({ top: scroll.current.clientHeight * 0.88, behavior: 'smooth' });
        }
      } else if (event.key === 'PageUp' || (event.key === ' ' && event.shiftKey) || event.key === 'k' || event.key === 'K') {
        if (paged) {
          event.preventDefault();
          turn(-1);
        } else if (event.key !== ' ') {
          event.preventDefault();
          scroll.current?.scrollBy({ top: -scroll.current.clientHeight * 0.88, behavior: 'smooth' });
        }
      } else if (paged && event.key === 'ArrowDown') {
        event.preventDefault();
        turn(1);
      } else if (paged && event.key === 'ArrowUp') {
        event.preventDefault();
        turn(-1);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [comic, settings, paged, rtl, turn, openSearch, setImmersive, setPlaying, activeChapter, available, go]);

  const onWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    setPlaying(false);
    if (!paged || zoom > 100 || settings) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(delta) < 12) return;
    const now = Date.now();
    if (now - lastWheel.current < 240) return;
    lastWheel.current = now;
    turn(delta > 0 ? 1 : -1);
  }, [paged, zoom, settings, turn, setPlaying]);

  // Auto-scroll loop (seamless across appended chapters too!).
  useEffect(() => {
    if (!playing || comic || paged) return;
    const el = scroll.current;
    if (!el) return;
    let frame: number;
    let last = performance.now();
    let y = el.scrollTop;
    function tick(now: number) {
      y += prefs.speed * Math.min(100, now - last) / 1000;
      last = now;
      el!.scrollTop = y;
      if (el!.scrollTop + el!.clientHeight >= el!.scrollHeight - 2) {
        const lastMounted = trailChapters.length ? trailChapters[trailChapters.length - 1] : current;
        if (available(lastMounted + 1)) go(lastMounted + 1);
        else setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    }
    function pause() { if (document.hidden) setPlaying(false); }
    frame = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', pause);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', pause); };
  }, [playing, prefs.speed, comic, paged, current, trailChapters, immersive, available, go, setPlaying]);

  // Helper to jump with history stack recorded.
  const jumpTo = useCallback((index: number, anchor?: string) => {
    pushJump({
      chapter: activeChapter,
      offset: offset.current,
      anchor: detectCurrentAnchor() || anchorRef.current,
      label: chapters[activeChapter]?.title,
    });
    go(index, false, anchor);
  }, [pushJump, activeChapter, offset, detectCurrentAnchor, anchorRef, chapters, go]);

  // In-book search across loaded chapters.
  const runSearch = useCallback((q: string) => {
    const trimmed = q.trim();
    if (!trimmed) { setSearchHits([]); return; }
    const searchable: Chapter[] = chapters.map((ch, i) => {
      if (ch.text) return ch;
      if (i === current && text) return { ...ch, text };
      const seamless = seamlessTexts.current.get(i);
      if (seamless) return { ...ch, text: seamless };
      if (book.format === 'online') {
        const cachedOnline = client.getQueryData<OnlineChapter>(['online-chapter', owner, book.id, cacheKey(ch, i), '', []]);
        if (cachedOnline?.text) return { ...ch, text: cachedOnline.text };
      }
      return ch;
    });
    const matches = searchChapters(searchable, trimmed, { limit: 150 });
    setSearchHits(matches.map((m, idx) => ({
      id: `${m.chapterIndex}-${m.paragraphIndex}-${m.charOffset}-${idx}`,
      label: m.chapterTitle,
      before: m.before,
      match: m.match,
      after: m.after,
      onSelect: () => {
        const anchor = encodeTextAnchor(m.paragraphIndex, m.charOffset);
        if (m.chapterIndex === current && !paged) {
          pushJump({
            chapter: activeChapter, offset: offset.current,
            anchor: detectCurrentAnchor(), label: chapters[activeChapter]?.title,
          });
          const pEl = scroll.current?.querySelector<HTMLElement>(`[data-chapter-index="${current}"] p[data-p="${m.paragraphIndex}"]`);
          pEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setFlashParagraph(m.paragraphIndex);
          window.setTimeout(() => setFlashParagraph(null), 1600);
        } else {
          jumpTo(m.chapterIndex, anchor);
        }
      },
    })));
  }, [chapters, current, text, book.format, book.id, client, owner, paged, pushJump, activeChapter, offset, detectCurrentAnchor, jumpTo]);

  function draw(i: number) {
    const data = archive && i !== current ? extra.data : cached;
    return <ComicPage key={(urls[i] || '') + i} page={i + 1} paged={paged}
      blob={data?.pages?.[archive ? 0 : i]} url={urls[i]} image={archive && !offline ? chapters[i]?.image : undefined}
      onFail={onFail} />;
  }

  const stats = useMemo(
    () => comic ? null : estimateBookProgress(chapters, activeChapter, percent / 100, text),
    [comic, chapters, activeChapter, percent, text],
  );

  const articleStyle: React.CSSProperties = {
    fontSize: prefs.size,
    lineHeight: prefs.spacing,
    fontFamily,
    letterSpacing: prefs.letterSpacing + 'em',
    fontWeight: prefs.fontWeight,
    textAlign: prefs.justify ? 'justify' : 'start',
    maxWidth: paged ? undefined : metrics.scrollMaxEm + 'em',
    columnCount: paged ? (twoCols ? 2 : 1) : undefined,
    columnGap: paged ? colGap + 'px' : undefined,
    transform: paged
      ? `translateX(calc(${-page * 100}% - ${page * colGap}px${dragX ? ` + ${dragX}px` : ''}))`
      : undefined,
    transition: dragX !== 0 || prefs.novelMode === 'none' || effectiveTheme === 'eink' ? 'none' : undefined,
    ['--rd-para-gap' as string]: prefs.paragraphSpacing + 'em',
    ['--rd-indent' as string]: prefs.textIndent ? '2em' : '0',
  };

  const article = (
    <article style={articleStyle}>
      <h1>{chapters[current]?.title}</h1>
      {paragraphs.map((p, i) => (
        <p key={i} data-p={i} className={flashParagraph === i ? 'rd-flash' : undefined}>{p}</p>
      ))}
    </article>
  );

  const credits = <>
    {cached?.source && <p>{cached.source}</p>}
    {(online?.name || cached?.source)?.startsWith('xkcd') && <p>© Randall Munroe · <a href="https://xkcd.com/license.html">CC BY-NC 2.5</a></p>}
    {episode && <p>© David Revoy · <a href={episode.url} target="_blank" rel="noreferrer">Pepper&amp;Carrot</a> · {episode.credit} <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a></p>}
  </>;

  const lastMountedIndex = trailChapters.length ? trailChapters[trailChapters.length - 1] : current;
  const microLeft = comic
    ? (paged ? pageText + ' 页' : `${current + 1} / ${chapters.length} · ${percent}%`)
    : paged
      ? `${pageText} 页 · 全书 ${stats?.bookPercent.toFixed(1)}%`
      : `本章 ${percent}% · 全书 ${stats?.bookPercent.toFixed(1)}%`;
  const microRight = !comic && stats?.chapterRemainingMins ? `本章约余 ${stats.chapterRemainingMins} 分钟` : '';

  const cycleLayout = () => {
    if (comic) {
      const next = prefs.comicMode === 'spread' ? 'page' : prefs.comicMode === 'page' ? 'scroll' : 'spread';
      change({ comicMode: next });
      return;
    }
    if (!paged) {
      change({ novelMode: 'slide', columns: 'auto' });
    } else if (twoCols) {
      change({ novelMode: 'slide', columns: '1' });
    } else if (viewport.w >= 720 && prefs.columns === '1') {
      change({ novelMode: 'scroll' });
    } else {
      change({ novelMode: 'scroll' });
    }
  };
  const layoutLabel = comic
    ? (prefs.comicMode === 'spread' ? '双页' : prefs.comicMode === 'page' ? '单页' : '滚动')
    : (!paged ? '滚动' : twoCols ? '双页' : '单页');
  const layoutIcon = layoutLabel === '双页' ? <Columns2 size={16} /> : layoutLabel === '单页' ? <BookOpen size={16} /> : <ScrollText size={16} />;

  return <section className="rd-reader" data-theme={comic ? 'night' : effectiveTheme}
    data-immersive={immersive || undefined} data-statusbar={(immersive && prefs.statusBar) || undefined}>
    <header className="safe-top">
      <Link aria-label="返回作品" to={'/reading/book/' + book.id + (cached ? '?offline=1' : '')} replace><ArrowLeft /></Link>
      <div><b>{book.title}</b><span>{cached ? '离线 · ' : ''}{chapter.title}</span></div>
      <button type="button" className="rd-mode-btn" title="点击切换 双页 / 单页 / 滚动 阅读模式"
        aria-label={'阅读布局：' + layoutLabel + '，点击切换'} onClick={cycleLayout}>
        {layoutIcon}<span>{layoutLabel}</span>
      </button>
      {comic && !archive && step === 2 && (
        <button type="button" className="rd-mode-btn rd-offset-btn" aria-pressed={spreadOffset === 1}
          title="调整跨页配对（单页封面/错页对齐）"
          onClick={() => {
            const nextOffset: 0 | 1 = spreadOffset === 0 ? 1 : 0;
            setSpreadOffset(nextOffset);
            setPage(p => nextOffset === 1 ? (p === 0 ? 0 : p % 2 === 0 ? Math.max(1, p - 1) : p) : p - (p % 2));
          }}>
          <span>{spreadOffset === 1 ? '封面单页' : '双页对齐'}</span>
        </button>
      )}
      {!comic && <button type="button" aria-label="书内搜索" onClick={openSearch}><Search size={18} /></button>}
      {!comic && !paged && <button type="button" aria-label={playing ? '暂停滚屏' : '自动滚屏'} onClick={() => setPlaying(!playing)}>
        {playing ? <Pause size={18} /> : <Play size={18} />}</button>}
      <button type="button" aria-label="沉浸阅读" onClick={() => { setSettings(false); setImmersive(true); }}><Maximize2 size={18} /></button>
      <button type="button" onClick={() => {
        setPlaying(false);
        setSettings(false);
        toc.current?.showModal();
        toc.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
      }}><List size={19} />目录</button>
      <button type="button" aria-label="阅读设置" aria-expanded={settings} onClick={() => { setPlaying(false); setSettings(!settings); }}><Settings2 /></button>
    </header>
    {online && <div className="rd-current">
      <span>{online.switched ? '已自动换源' : '当前来源'}</span>
      <select aria-label="切换来源" value={online.source} onChange={e => choose?.(e.target.value)}>
        {book.sources?.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}
      </select>
      {online.url && <a href={online.url} target="_blank" rel="noreferrer">原站 ↗</a>}
    </div>}
    {settings && <ReaderSettings
      prefs={prefs} change={change} comic={comic} isTxt={book.format === 'txt'}
      zoom={zoom} magnify={magnify} close={() => setSettings(false)}
      customFonts={customFonts} fontError={fontError} onUploadFont={uploadFont} onDeleteFont={removeFont}
      onApplyTxtRule={onApplyTxtRule}
    />}
    <div className="rd-scroll" ref={scroll} tabIndex={0}
      data-paged={paged || undefined} data-comic={comic || undefined} data-zoomed={zoom > 100 || undefined}
      style={!comic && paged ? { paddingInline: `max(${metrics.padX}px, env(safe-area-inset-left), env(safe-area-inset-right))` } : undefined}
      onWheel={onWheel}
      onScroll={e => handleScroll(e.currentTarget)}>
      {comic ? <div className={'rd-pages' + (paged ? ' rd-spread' : '')}
          data-rtl={rtl || undefined} style={{ width: zoom + '%', maxWidth: paged ? undefined : 9 * zoom,
            height: paged ? zoom + '%' : undefined }}>
          {paged ? <>{draw(start)}{pageEnd > start && draw(pageEnd)}</>
            : archive ? draw(current) : Array.from({ length: count }, (_, i) => draw(i))}
          {!paged && credits}
        </div> : paged ? (
          <div className="rd-paper" data-mode={prefs.novelMode} data-spread={twoCols || undefined}
            style={{ maxWidth: twoCols ? `min(${metrics.spreadMaxPx}px, 94vw)` : metrics.paperMaxPx + 'px' }} ref={paper}>
            {article}
            {twoCols && <div className="rd-spine-shadow" aria-hidden />}
          </div>
        ) : (
          <div className="rd-seamless-stack">
            <div data-chapter-index={current}>{article}</div>
            {trailChapters.map(idx => chapters[idx] && (
              <SeamlessChapterBlock
                key={idx} book={book} chapter={chapters[idx]} index={idx} offline={offline}
                prefs={prefs} fontFamily={fontFamily}
                onLoaded={(i, t) => seamlessTexts.current.set(i, t)}
              />
            ))}
          </div>
        )}
      {paged && zoom <= 100 && (
        <>
          <button
            type="button"
            className="rd-side-turn rd-side-left"
            disabled={rtl ? !canNext : !canPrevious}
            aria-label={rtl ? '下一页' : '上一页'}
            onClick={e => { e.stopPropagation(); turn(rtl ? 1 : -1); }}
          >
            <ChevronLeft size={24} />
          </button>
          <button
            type="button"
            className="rd-side-turn rd-side-right"
            disabled={rtl ? !canPrevious : !canNext}
            aria-label={rtl ? '上一页' : '下一页'}
            onClick={e => { e.stopPropagation(); turn(rtl ? -1 : 1); }}
          >
            <ChevronRight size={24} />
          </button>
        </>
      )}
      {!paged && <div className="rd-end">{cached && !available(lastMountedIndex + 1) ?
        <Link to={'/reading/book/' + book.id + '?offline=1'}>返回离线目录</Link> : lastMountedIndex + 1 >= chapters.length ?
        <Link to="/reading">已读完，返回书库</Link> :
        <button type="button" onClick={() => go(lastMountedIndex + 1)}>下一{label}　{chapters[lastMountedIndex + 1].title}<ChevronRight size={17} /></button>}</div>}
    </div>

    {immersive && prefs.statusBar && (
      <ImmersiveStatusBar title={chapter.title} leftText={microLeft} rightText={microRight} clock={clock} />
    )}

    {showBackPill && jumpStack.length > 0 && (
      <JumpBackPill
        label={jumpStack[jumpStack.length - 1]?.label?.slice(0, 14)}
        onBack={popJump}
        onDismiss={clearBackPill}
      />
    )}

    {comic && paged && <div className="rd-credit">{credits}</div>}
    <footer dir={rtl ? 'rtl' : 'ltr'}>
      <button type="button" disabled={!canPrevious} onClick={() => turn(-1)}>
        {rtl ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}上{paged ? '一页' : '一' + label}</button>
      <div className="rd-scrubber" dir="ltr">
        {paged && !archive && count > 1 ? (
          <input type="range" aria-label="章内页码" min={0} max={count - 1} step={1} value={page}
            onChange={e => {
              const target = Number(e.target.value);
              setPage(target);
              record(pageOffset(target, count));
            }} />
        ) : chapters.length > 1 ? (
          <input type="range" aria-label="章节进度" min={0} max={chapters.length - 1} step={1} value={activeChapter}
            onChange={e => {
              const target = Number(e.target.value);
              if (available(target) && target !== activeChapter) jumpTo(target);
            }} />
        ) : null}
        <span>
          {failed ? '进度未同步' : paged
            ? `${pageText} 页${stats ? ` · 全书 ${stats.bookPercent.toFixed(1)}%` : ''}`
            : `${activeChapter + 1} / ${chapters.length} · ${percent}%${stats ? ` · 全书 ${stats.bookPercent.toFixed(1)}%` : ''}`}
        </span>
      </div>
      <button type="button" disabled={!canNext} onClick={() => turn(1)}>下{paged ? '一页' : '一' + label}
        {rtl ? <ChevronLeft size={17} /> : <ChevronRight size={17} />}</button>
    </footer>

    <EyeCareOverlay brightness={prefs.brightness} warmth={prefs.warmth} />

    <TocDialog
      dialogRef={toc}
      chapters={chapters}
      currentIndex={activeChapter}
      label={label}
      available={available}
      onSelect={i => { if (i !== activeChapter) jumpTo(i); }}
    />

    {!comic && <SearchDialog
      dialogRef={searchDialog}
      query={searchQuery}
      setQuery={setSearchQuery}
      onSearch={runSearch}
      searching={false}
      hits={searchHits}
      note={book.format === 'online' ? '在线书籍支持搜索当前及已加载/预取的章节；离线缓存整书后可扩大检索范围。' : undefined}
    />}
  </section>;
}
