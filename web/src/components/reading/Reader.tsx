import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Blend, BookOpen, BookOpenCheck, ChevronLeft, ChevronRight, Columns2, FlipHorizontal2, GalleryHorizontal, Layers,
  List, Maximize2, Moon, MoveHorizontal, Pause, Play, ScanEye, ScrollText, Search, Settings2, Slash, SquareStack,
  Sun, Type, X,
} from 'lucide-react';
import type {
  ComicTurnMode, OnlineChapter, ReaderPrefsData, ReadingBook, ReadingLibrary, ReadingProgress,
} from '../../../server/shared/reading';
import {
  canUseNativeShellForComics,
  resolveComicNativePageUrl,
} from '../../lib/directPlayExtension';
import { formatComicSourceScore, getReadingSources, type Chapter } from '../../lib/readingApi';
import { clientCache, getCachePrefs } from '../../lib/clientCache';
import { cacheKey, localChapter, readerId, type Download, type LocalChapter } from '../../lib/readingOffline';
import {
  buildComicSpreads,
  detectDuoPosture,
  findNearestRibbonSpreadIndex,
  findSpreadIndexForPage,
  getComicTurnMeta,
  isHorizontalRibbon,
  nextComicTurnMode,
  orderRibbonSpreads,
  preservePageAcrossPosture,
  readBrowserSegments,
  resolveEffectiveComicMode,
  resolveSpreadTurnPage,
  ribbonScrollRatio,
  type ComicSpread,
} from '../../lib/comicDuoLayout';
import {
  computePanelTransform,
  detectPanelsFromSource,
  type PanelRect,
} from '../../lib/comicPanels';
import {
  computeNovelContainerWidth, firstPage, marginMetrics, pageOffset, pushJumpHistory, readerToolbar,
  resolveColumnCount, type JumpPoint, type ToolbarAction, type ToolbarState,
} from '../../lib/readerLayout';
import {
  applyTextCleanup, convertChinese, decodeTextAnchor, encodeTextAnchor, estimateBookProgress, searchChapters,
} from '../../lib/readerText';
import {
  BookSpineOverlay,
  ComicFilmstrip,
  ComicFilterDefs,
  getComicFilterCss,
  type FilmstripThumbSource,
} from './ComicEnhancements';
import { chapterQuery, pageQuery, ReaderPreload } from './readerPreload';
import { useReaderProgress } from './readerProgress';
import { useReaderGestures } from './readerGestures';
import { beginPageTurn, resumePageTurn, type PageTurn, type PageTurnStyle, type TurnDirection } from './pageTurn';
import {
  readerMotionReduced, readerScrollBehavior, THEME_PALETTE, useClock, useReaderPrefs, useWakeLock, type ReaderPrefs,
} from './readerPrefs';
import { ReaderSettings } from './ReaderSettings';
import { BookLink, BookOpening } from './BookOpening';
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
  toolbar: ToolbarState;
  updateToolbar: (action: ToolbarAction) => void;
  dismissComicHint?: () => void;
  playing: boolean;
  setPlaying: (value: boolean) => void;
  spreadOffset: 0 | 1;
  setSpreadOffset: (value: 0 | 1) => void;
  archivePageAspects: Record<number, number>;
  setArchivePageAspects: React.Dispatch<React.SetStateAction<Record<number, number>>>;
  archiveUserPageRef: React.RefObject<number>;
  preserveUserPageNavRef: React.RefObject<boolean>;
  startAtLastPanelRef: React.RefObject<boolean>;
  jumpStack: JumpPoint[];
  pushJump: (point: JumpPoint) => void;
  popJump: () => void;
  clearBackPill: () => void;
  showBackPill: boolean;
  targetAnchor?: string;
  clearTargetAnchor: () => void;
}

interface ComicPageReadyInfo {
  width: number;
  height: number;
  img: HTMLImageElement;
  blob?: Blob;
  src: string;
}

const DEFAULT_PANEL: PanelRect = { index: 0, x: 0, y: 0, w: 1, h: 1 };

function ComicPage({
  image, blob, url, directUrl, directCors = false, sourcePage, offlineBookId, offlineKey, autoCacheKey, page, pageIndex, onFail, onReady, filterCss, paged, horizontal = false,
}: {
  blob?: Blob;
  image?: Chapter['image'];
  url?: string;
  directUrl?: string;
  directCors?: boolean;
  sourcePage?: { url: string; referer?: string } | null;
  offlineBookId?: string;
  offlineKey?: string;
  autoCacheKey?: string;
  page: number;
  pageIndex: number;
  onFail?: () => void;
  onReady?: (pageIndex: number, info: ComicPageReadyInfo) => void;
  filterCss?: string;
  paged: boolean;
  horizontal?: boolean;
}) {
  const owner = readerId();
  const element = useRef<HTMLImageElement>(null);
  const blobRef = useRef<Blob | undefined>(undefined);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const [near, setNear] = useState(false);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [directFailed, setDirectFailed] = useState(false);
  const [nativeProxyUrl, setNativeProxyUrl] = useState<string | undefined>(undefined);
  const [nativeChecked, setNativeChecked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setDirectFailed(false);
    setNativeProxyUrl(undefined);
    setNativeChecked(false);
  }, [directUrl, sourcePage?.url, sourcePage?.referer]);
  const hasOfflineArchive = Boolean(offlineBookId && offlineKey);
  const hasLoader = Boolean(url || directUrl || sourcePage?.url || image || hasOfflineArchive);
  const shouldLoad = paged || near;
  const needsNativeResolve = Boolean(
    shouldLoad && !blob && !directFailed && !(directUrl && directCors) &&
      canUseNativeShellForComics() && sourcePage?.url,
  );
  useEffect(() => {
    if (!needsNativeResolve || !sourcePage) {
      setNativeChecked(true);
      return;
    }
    let active = true;
    setNativeChecked(false);
    void resolveComicNativePageUrl(sourcePage)
      .then(proxy => {
        if (!active) return;
        setNativeProxyUrl(proxy);
        setNativeChecked(true);
      })
      .catch(() => {
        if (!active) return;
        setNativeChecked(true);
      });
    return () => { active = false; };
  }, [needsNativeResolve, sourcePage]);
  const autoCacheActive = Boolean(
    autoCacheKey && !blob && typeof indexedDB !== 'undefined' && getCachePrefs().readingAutoEnabled,
  );
  const [autoBlob, setAutoBlob] = useState<Blob | undefined>(undefined);
  const [autoChecked, setAutoChecked] = useState(!autoCacheActive);
  const effectiveDirectUrl = nativeProxyUrl || directUrl;
  const effectiveDirectCors = Boolean(nativeProxyUrl || directCors);
  const useImgDirect = Boolean(effectiveDirectUrl && !effectiveDirectCors && !directFailed && !blob && !autoBlob);
  const fetchUrl = effectiveDirectUrl && effectiveDirectCors && !directFailed ? effectiveDirectUrl : url;
  const isDirectFetch = Boolean(effectiveDirectUrl && effectiveDirectCors && !directFailed && fetchUrl === effectiveDirectUrl);
  const nativeReady = !needsNativeResolve || nativeChecked;

  useEffect(() => {
    if (!autoCacheActive || !autoCacheKey || !shouldLoad) {
      if (!autoCacheActive) setAutoChecked(true);
      return;
    }
    let active = true;
    setAutoChecked(false);
    void clientCache.read<Blob>('reading-auto', autoCacheKey, { owner })
      .then(hit => {
        if (!active) return;
        if (hit?.data instanceof Blob && hit.data.size > 0) setAutoBlob(hit.data);
        setAutoChecked(true);
      })
      .catch(() => {
        if (active) setAutoChecked(true);
      });
    return () => { active = false; };
  }, [autoCacheActive, autoCacheKey, owner, shouldLoad]);

  const remote = useQuery({
    ...pageQuery(owner, fetchUrl || '', false, isDirectFetch),
    enabled: nativeReady && !useImgDirect && !!fetchUrl && shouldLoad && (!autoCacheActive || (autoChecked && !autoBlob)),
  });
  const stored = blob || autoBlob || remote.data;

  useEffect(() => {
    if (!autoCacheActive || !autoCacheKey || !remote.data) return;
    if (remote.data.size > 0 && remote.data.size <= 8 * 1024 * 1024) {
      void clientCache.write('reading-auto', autoCacheKey, remote.data, { owner, skipL1: true });
    }
  }, [autoCacheActive, autoCacheKey, owner, remote.data]);

  useEffect(() => {
    if (!hasLoader || paged || near || !element.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: horizontal ? '250px 1200px' : '250px 0px' });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [hasLoader, paged, near, horizontal]);

  useLayoutEffect(() => {
    if (!stored && !image && !hasOfflineArchive) return;
    if (!stored && !shouldLoad) return;
    let active = true;
    let objectUrl = '';
    function show(value: Blob) {
      if (active) {
        blobRef.current = value;
        setSrc(objectUrl = URL.createObjectURL(value));
      }
    }
    if (stored) show(stored);
    else if (image) image().then(show).catch(() => { if (active) setFailed(true); });
    else if (offlineBookId && offlineKey) {
      localChapter(readerId(), offlineBookId, offlineKey)
        .then(lc => {
          const pageBlob = lc?.pages?.[0];
          if (pageBlob) show(pageBlob);
          else if (active) setFailed(true);
        })
        .catch(() => { if (active) setFailed(true); });
    }
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [image, offlineBookId, offlineKey, hasOfflineArchive, stored, shouldLoad, attempt]);

  useEffect(() => {
    if (!remote.error) return;
    if (isDirectFetch) {
      setDirectFailed(true);
      return;
    }
    if (url) onFail?.();
  }, [remote.error, isDirectFetch, url, onFail]);

  const notifyReady = useCallback((img: HTMLImageElement) => {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      onReadyRef.current?.(pageIndex, {
        width: img.naturalWidth,
        height: img.naturalHeight,
        img,
        blob: blobRef.current || stored,
        src: img.currentSrc || src,
      });
    }
  }, [pageIndex, stored, src]);

  const imgSrc = useImgDirect && (!autoCacheActive || autoChecked) && shouldLoad ? effectiveDirectUrl : src;

  useEffect(() => {
    const img = element.current;
    if (imgSrc && img?.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      notifyReady(img);
    }
  }, [imgSrc, notifyReady]);

  if (failed || (!isDirectFetch && url && remote.error)) return <button className="rd-retry" onClick={() => {
    if (url) void remote.refetch();
    setFailed(false); setAttempt(n => n + 1);
  }}>第 {page} 页加载失败，点击重试</button>;

  return (
    <img
      ref={element}
      draggable={false}
      loading={paged ? 'eager' : 'lazy'}
      referrerPolicy={useImgDirect ? 'no-referrer' : undefined}
      src={imgSrc || undefined}
      alt={'第 ' + page + ' 页'}
      style={filterCss ? { filter: filterCss } : undefined}
      onLoad={e => notifyReady(e.currentTarget)}
      onError={() => {
        if (useImgDirect) {
          setDirectFailed(true);
          return;
        }
        setFailed(true); onFail?.();
      }}
    />
  );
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
  const widthLayout = computeNovelContainerWidth({
    viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
    colCount: 1,
    margin: prefs.margin,
    pageWidth: prefs.pageWidth ?? 0,
    paged: false,
  });
  return (
    <div className="rd-seamless-block" data-chapter-index={index}>
      <div className="rd-chapter-divider" aria-hidden><span>{chapter.title}</span></div>
      <article style={{
        fontSize: prefs.size,
        lineHeight: prefs.spacing,
        fontFamily,
        letterSpacing: prefs.letterSpacing + 'em',
        fontWeight: prefs.fontWeight,
        maxWidth: widthLayout.cssMaxWidth,
        paddingInline: `max(${metrics.padX}px, env(safe-area-inset-left), env(safe-area-inset-right))`,
        textAlign: prefs.justify ? 'justify' : 'start',
        ['--rd-para-gap' as string]: prefs.paragraphSpacing + 'em',
        ['--rd-indent' as string]: prefs.textIndent ? '2em' : '0',
      }}>
        <h1 style={prefs.titleCenter ? { textAlign: 'center' } : undefined}>{chapter.title}</h1>
        {paragraphs.map((p, i) => <p key={i} data-p={i}>{p}</p>)}
      </article>
    </div>
  );
}

export function Reader(props: Props) {
  const [toolbar, updateToolbar] = useReducer(readerToolbar, props.book.kind === 'novel' ? 'hidden' : 'visible');
  const [showComicHint, setShowComicHint] = useState(true);
  const dismissComicHint = useCallback(() => setShowComicHint(false), []);
  const [playing, setPlaying] = useState(false);
  const [spreadOffset, setSpreadOffset] = useState<0 | 1>(0);
  const [archivePageAspects, setArchivePageAspects] = useState<Record<number, number>>({});
  const [jumpStack, setJumpStack] = useState<JumpPoint[]>([]);
  const [showBackPill, setShowBackPill] = useState(false);
  const [targetAnchor, setTargetAnchor] = useState<string | undefined>(props.initialAnchor);
  const endAt = useRef(-1);
  const archiveUserPageRef = useRef<number>(props.current);
  const preserveUserPageNavRef = useRef(false);
  const startAtLastPanelRef = useRef(false);

  useEffect(() => {
    setSpreadOffset(0);
    setArchivePageAspects({});
    startAtLastPanelRef.current = false;
    preserveUserPageNavRef.current = false;
    archiveUserPageRef.current = props.current;
  }, [props.book.id]);

  useEffect(() => {
    if (preserveUserPageNavRef.current) {
      preserveUserPageNavRef.current = false;
    } else {
      archiveUserPageRef.current = props.current;
    }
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

  return <div className="rd-book-session"><ReaderContent
    key={props.current}
    {...props}
    initial={props.current === endAt.current ? 1 : props.initial}
    toolbar={toolbar} updateToolbar={updateToolbar}
    dismissComicHint={showComicHint ? dismissComicHint : undefined}
    playing={playing} setPlaying={setPlaying}
    spreadOffset={spreadOffset} setSpreadOffset={setSpreadOffset}
    archivePageAspects={archivePageAspects} setArchivePageAspects={setArchivePageAspects}
    archiveUserPageRef={archiveUserPageRef}
    preserveUserPageNavRef={preserveUserPageNavRef}
    startAtLastPanelRef={startAtLastPanelRef}
    jumpStack={jumpStack} pushJump={pushJump} popJump={popJump}
    showBackPill={showBackPill} clearBackPill={() => setShowBackPill(false)}
    targetAnchor={targetAnchor} clearTargetAnchor={() => setTargetAnchor(undefined)}
    go={navigateWithTarget}
  /></div>;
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
    if (!local.data) return <BookOpening book={book} chapter={chapter.title} offline status="正在读取本机缓存"
      error={local.isPending ? undefined : '本机未缓存这一章'} />;
    return <ChapterView {...props} cached={local.data} />;
  }
  if (book.format === 'online' && !online.data) return <BookOpening
    book={book} chapter={chapter.title} status={skip.length || prefer ? '正在切换同章来源' : '正在读取章节'}
    error={online.error?.message} retryLabel="重新尝试所有源"
    retry={() => { setSkip([]); setPrefer(''); if (!skip.length && !prefer) void online.refetch(); }} />;
  const data = online.data;
  function resetWarmSource() {
    client.removeQueries({ queryKey: ['online-chapter', owner, book.id],
      predicate: query => !query.isActive() || query.meta?.preload === true });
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
  cached, download, offline, disconnected, toolbar, updateToolbar, playing, setPlaying,
  spreadOffset, setSpreadOffset, archivePageAspects, setArchivePageAspects,
  archiveUserPageRef, preserveUserPageNavRef, startAtLastPanelRef,
  serverPrefs, onPrefsSynced, onApplyTxtRule, jumpStack, pushJump, popJump, showBackPill, clearBackPill,
  targetAnchor, clearTargetAnchor, dismissComicHint,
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
  const panelStageRef = useRef<HTMLDivElement>(null);
  const lastWheel = useRef(0);
  const client = useQueryClient();

  const comic = book.kind === 'comic';
  const archive = book.format === 'cbz' || book.format === 'zip';
  const owner = readerId();
  const comicSources = useQuery({
    queryKey: ['reading-sources'],
    queryFn: getReadingSources,
    enabled: comic && book.format === 'online' && !!book.sources?.length,
    staleTime: 60_000,
  });
  const scoreBySource = useMemo(
    () => new Map((comicSources.data ?? []).map(s => [s.id, s.health])),
    [comicSources.data],
  );
  const sortedSources = useMemo(
    () => !book.sources ? [] : !comic ? book.sources : [...book.sources].sort(
      (a, b) => (scoreBySource.get(b.id)?.score ?? -1) - (scoreBySource.get(a.id)?.score ?? -1),
    ),
    [book.sources, comic, scoreBySource],
  );
  const [settings, setSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'layout' | 'visual' | 'tools'>('layout');
  const openTypography = useCallback(() => {
    setPlaying(false);
    setSettingsTab('layout');
    setSettings(true);
  }, [setPlaying]);
  const {
    prefs, change: rawChange, effectiveTheme, fontFamily, customFonts, fontError, uploadFont, removeFont,
  } = useReaderPrefs(owner, serverPrefs, offline || disconnected, onPrefsSynced);

  useWakeLock(prefs.keepAwake);
  const immersive = toolbar === 'immersive';
  const toolsHidden = toolbar === 'hidden' || toolbar === 'turning';
  const clock = useClock(immersive && prefs.statusBar);

  const [zoom, setZoom] = useState(100);
  const [viewport, setViewport] = useState(() => ({ w: innerWidth, h: innerHeight }));
  const [postureEnv, setPostureEnv] = useState(() => ({
    segments: readBrowserSegments(),
    postureType: (typeof navigator !== 'undefined'
      ? (navigator as unknown as { devicePosture?: { type?: string } }).devicePosture?.type ?? null
      : null),
  }));
  const [columns, setColumns] = useState(1);
  const [short, setShort] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [flashParagraph, setFlashParagraph] = useState<number | null>(null);

  const [chapterPageAspects, setChapterPageAspects] = useState<Record<number, number>>({});
  const pageAspects = archive ? archivePageAspects : chapterPageAspects;
  const setPageAspects = archive ? setArchivePageAspects : setChapterPageAspects;
  const pageMediaRef = useRef<Map<number, ComicPageReadyInfo>>(new Map());
  const [mediaRev, setMediaRev] = useState(0);
  const [panels, setPanels] = useState<PanelRect[]>([DEFAULT_PANEL]);
  const [panelIndex, setPanelIndex] = useState(0);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const syncPosture = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      setPostureEnv({
        segments: readBrowserSegments(),
        postureType: (navigator as unknown as { devicePosture?: { type?: string } }).devicePosture?.type ?? null,
      });
    };
    const vv = window.visualViewport;
    const dp = (navigator as unknown as {
      devicePosture?: {
        type?: string;
        addEventListener?: (type: string, listener: () => void) => void;
        removeEventListener?: (type: string, listener: () => void) => void;
      };
    }).devicePosture;
    window.addEventListener('resize', syncPosture);
    vv?.addEventListener('resize', syncPosture);
    dp?.addEventListener?.('change', syncPosture);
    return () => {
      window.removeEventListener('resize', syncPosture);
      vv?.removeEventListener('resize', syncPosture);
      dp?.removeEventListener?.('change', syncPosture);
    };
  }, []);

  const posture = useMemo(
    () => detectDuoPosture(viewport.w, viewport.h, postureEnv.segments, postureEnv.postureType),
    [viewport.w, viewport.h, postureEnv.segments, postureEnv.postureType],
  );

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

  const effectiveComicMode = comic ? resolveEffectiveComicMode(prefs.comicMode, posture, prefs.outerAutoPanel) : 'page';
  const ribbon = isHorizontalRibbon(comic, effectiveComicMode, prefs.comicTurn);
  const paged = comic ? !ribbon : prefs.novelMode !== 'scroll';
  const panelMode = comic && effectiveComicMode === 'panel';
  const rtl = comic && prefs.rtl;
  const colCount = !comic && paged ? resolveColumnCount(viewport.w, viewport.h, prefs.columns) : 1;
  const twoCols = colCount === 2;
  const colGap = colCount >= 2 ? 52 : 40;
  const metrics = marginMetrics(prefs.margin);
  const widthLayout = useMemo(
    () => computeNovelContainerWidth({
      viewportWidth: viewport.w,
      colCount,
      margin: prefs.margin,
      pageWidth: prefs.pageWidth ?? 0,
      paged,
    }),
    [viewport.w, colCount, prefs.margin, prefs.pageWidth, paged],
  );
  const step: 1 | 2 = comic && effectiveComicMode === 'spread' && posture.canSpread ? 2 : 1;
  const count = archive ? chapters.length : comic ? cached?.pages?.length ?? online?.pages?.length ?? episode?.pages ?? 1 : columns;
  const available = useCallback((i: number) => !!chapters[i] && (!cached || !!download?.sizes[cacheKey(chapters[i], i)]), [chapters, cached, download]);

  const spreads = useMemo(
    () => (comic ? buildComicSpreads(count, step, spreadOffset, pageAspects, archive ? available : undefined) : []),
    [comic, count, step, spreadOffset, pageAspects, archive, available],
  );
  const spreadsRef = useRef(spreads);
  spreadsRef.current = spreads;
  const ribbonSpreads = useMemo(
    () => (ribbon ? orderRibbonSpreads(spreads, rtl) : []),
    [ribbon, spreads, rtl],
  );
  const archiveBlobsRef = useRef<Map<number, Blob>>(new Map());
  const ribbonPinnedRef = useRef<{ spreadIndex: number; unitOffsetLeft: number } | null>(null);
  const ribbonInitializedRef = useRef(false);

  const userPageRef = useRef<number | null>(null);
  if (comic && !archive && userPageRef.current === null && count > 0) {
    const anchorMatch = targetAnchor?.match(/^page:(\d+)$/);
    userPageRef.current = anchorMatch
      ? Math.max(0, Math.min(count - 1, Number(anchorMatch[1])))
      : firstPage(offset.current, count, 1);
  }
  const getUserPage = useCallback(
    () => (archive ? archiveUserPageRef.current : (userPageRef.current ?? 0)),
    [archive, archiveUserPageRef],
  );
  const setUserPage = useCallback(
    (val: number) => {
      if (archive) archiveUserPageRef.current = val;
      else userPageRef.current = val;
    },
    [archive, archiveUserPageRef],
  );

  const [page, setPage] = useState(() => {
    if (comic) {
      return preservePageAcrossPosture(spreads, archive ? current : (userPageRef.current ?? 0));
    }
    return 0;
  });

  const activeComicPage = archive ? (ribbon ? page : current) : page;
  const spreadIdx = comic ? findSpreadIndexForPage(spreads, activeComicPage) : -1;
  const currentSpread = spreadIdx >= 0 ? spreads[spreadIdx] : undefined;
  const start = comic ? (currentSpread?.start ?? 0) : page;
  const pageEnd = comic ? (currentSpread?.end ?? start) : start;
  const isWideSpread = Boolean(currentSpread?.isWide);

  const archiveNextPage = archive && paged ? resolveSpreadTurnPage(spreads, activeComicPage, 1) : null;
  const archivePrevPage = archive && paged ? resolveSpreadTurnPage(spreads, activeComicPage, -1) : null;
  const nextIndex = archive && paged ? (archiveNextPage ?? count) : activeChapter + 1;
  const previousIndex = archive && paged ? (archivePrevPage ?? -1) : activeChapter - 1;
  const hasNextPageOrChapter = (comic && (!archive || ribbon) && pageEnd + 1 < count)
    || (!comic && paged && pageEnd + 1 < count)
    || available(nextIndex);
  const hasPrevPageOrChapter = (comic && (!archive || ribbon) && start > 0)
    || (!comic && paged && start > 0)
    || available(previousIndex);
  const canNext = hasNextPageOrChapter || (panelMode && panelIndex + 1 < panels.length);
  const canPrevious = hasPrevPageOrChapter || (panelMode && panelIndex > 0);

  const scrollRibbonToPage = useCallback((targetPage: number, behavior: ScrollBehavior = 'instant') => {
    const el = scroll.current;
    if (!el) return;
    const targetSpreadIdx = findSpreadIndexForPage(spreadsRef.current, targetPage);
    const unit = targetSpreadIdx >= 0
      ? el.querySelector<HTMLElement>(`.rd-ribbon-unit[data-spread-index="${targetSpreadIdx}"]`)
      : null;
    if (!unit) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const targetLeft = Math.max(0, Math.min(maxScroll, unit.offsetLeft + unit.offsetWidth / 2 - el.clientWidth / 2));
    el.scrollTo({ left: targetLeft, behavior });
    ribbonPinnedRef.current = { spreadIndex: targetSpreadIdx, unitOffsetLeft: unit.offsetLeft };
  }, []);

  // Preload adjacent spread blobs for local CBZ/ZIP so horizontal page-turn animations have full-res targets.
  useEffect(() => {
    if (!comic || !archive || !paged || spreadIdx < 0) return;
    let active = true;
    const neighbors = [spreads[spreadIdx + 1], spreads[spreadIdx - 1]].filter(Boolean) as ComicSpread[];
    const keep = new Set<number>(spreads[spreadIdx]?.pages || []);
    for (const sp of neighbors) {
      for (const idx of sp.pages) keep.add(idx);
    }
    for (const cachedIdx of [...archiveBlobsRef.current.keys()]) {
      if (!keep.has(cachedIdx)) archiveBlobsRef.current.delete(cachedIdx);
    }
    for (const sp of neighbors) {
      for (const idx of sp.pages) {
        if (archiveBlobsRef.current.has(idx) || pageMediaRef.current.has(idx) || !available(idx)) continue;
        const loader = !offline
          ? chapters[idx]?.image?.()
          : localChapter(owner, book.id, cacheKey(chapters[idx], idx)).then(lc => lc?.pages?.[0]);
        if (!loader) continue;
        void loader.then(blob => {
          if (active && blob) archiveBlobsRef.current.set(idx, blob);
        }).catch(() => {});
      }
    }
    return () => { active = false; };
  }, [comic, archive, paged, spreadIdx, spreads, available, offline, chapters, owner, book.id]);

  const pageText = (start + 1) + (pageEnd > start ? '–' + (pageEnd + 1) : '') + ' / ' + count;
  const label = !comic ? '章' : episode ? '集' : book.format === 'online' ? '话' : '页';
  const urls = useMemo(
    () => online?.pages || (episode && !cached
      ? Array.from({ length: episode.pages }, (_, i) => '/api/reading/pepper/' + current + '/' + i)
      : []),
    [online?.pages, episode, cached, current],
  );
  const comicFilterCss = comic ? getComicFilterCss(prefs.comicFilter) : undefined;

  // Lock comic page onto its containing spread whenever posture/step/spreadOffset/pageAspects change (0 page jump).
  useLayoutEffect(() => {
    if (!comic || !paged || archive) return;
    const locked = preservePageAcrossPosture(spreads, getUserPage());
    setPage(prev => (prev === locked ? prev : locked));
  }, [comic, paged, archive, spreads, getUserPage]);

  // Handle comic page jump-back anchors (`page:<idx>`) from JumpBackPill.
  useEffect(() => {
    if (!comic || !targetAnchor) return;
    const m = targetAnchor.match(/^page:(\d+)$/);
    if (m) {
      const targetIdx = Math.max(0, Math.min(count - 1, Number(m[1])));
      setUserPage(targetIdx);
      startAtLastPanelRef.current = false;
      setPanelIndex(0);
      const aligned = preservePageAcrossPosture(spreads, targetIdx);
      if (ribbon) {
        setPage(aligned);
        scrollRibbonToPage(aligned, 'instant');
        if (archive) {
          replaceChapterUrl?.(aligned);
          record(0, { chapter: aligned, key: chapters[aligned]?.key });
        } else {
          record(pageOffset(aligned, count));
        }
      } else if (!archive) {
        setPage(aligned);
        record(pageOffset(aligned, count));
      }
    }
    clearTargetAnchor();
  }, [comic, targetAnchor, count, archive, ribbon, spreads, setUserPage, startAtLastPanelRef, scrollRibbonToPage, replaceChapterUrl, chapters, record, clearTargetAnchor]);

  const startRef = useRef(start);
  startRef.current = start;

  const handlePageReady = useCallback((idx: number, info: ComicPageReadyInfo) => {
    const firstLoaded = pageMediaRef.current.size === 0;
    pageMediaRef.current.set(idx, info);
    if (info.width > 0 && info.height > 0) {
      const aspect = info.width / info.height;
      setPageAspects(prev => {
        if (prev[idx] !== undefined && Math.abs(prev[idx] - aspect) < 0.005) return prev;
        return { ...prev, [idx]: aspect };
      });
    }
    if (firstLoaded || idx === startRef.current) {
      setMediaRev(n => n + 1);
    }
  }, [setPageAspects]);

  const lastDetectedKeyRef = useRef<string>('');
  useEffect(() => {
    if (!panelMode) {
      lastDetectedKeyRef.current = '';
      setPanels([DEFAULT_PANEL]);
      setPanelIndex(0);
      return;
    }
    const pageKey = `${start}:${prefs.rtl ? 1 : 0}`;
    if (lastDetectedKeyRef.current !== pageKey) {
      setPanels([DEFAULT_PANEL]);
      setPanelIndex(0);
    }
    const info = pageMediaRef.current.get(start);
    if (!info) return;
    let cancelled = false;
    void detectPanelsFromSource(info.blob || info.img, { rtl: prefs.rtl }).then(detected => {
      if (cancelled) return;
      const safe = detected.length > 0 ? detected : [DEFAULT_PANEL];
      lastDetectedKeyRef.current = pageKey;
      setPanels(safe);
      if (startAtLastPanelRef.current) {
        startAtLastPanelRef.current = false;
        setPanelIndex(Math.max(0, safe.length - 1));
      } else {
        setPanelIndex(prev => (prev < safe.length ? prev : 0));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [panelMode, start, prefs.rtl, mediaRev, startAtLastPanelRef]);

  useLayoutEffect(() => {
    if (!panelMode) return;
    const el = panelStageRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setStageSize(prev => (
        Math.abs(prev.w - rect.width) < 0.5 && Math.abs(prev.h - rect.height) < 0.5
          ? prev
          : { w: rect.width, h: rect.height }
      ));
    };
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    window.addEventListener('resize', update);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [panelMode, immersive, prefs.showFilmstrip]);

  const activeMedia = pageMediaRef.current.get(start);
  const rawText = cached?.text || online?.text || chapters[current]?.text;
  const text = useProcessedText(rawText, prefs);
  const paragraphs = useMemo(() => (text ? text.split('\n') : []), [text]);

  // Start once the first image or chapter text has loaded. The first interaction leaves all further toggles to the reader.
  const hintReady = (comic ? !!activeMedia : !!text) && !!dismissComicHint;
  useEffect(() => {
    if (!hintReady || !dismissComicHint) return;
    const timer = window.setTimeout(() => {
      dismissComicHint();
      if (comic) updateToolbar('immerse');
    }, comic ? 3200 : 2800);
    return () => window.clearTimeout(timer);
  }, [hintReady, dismissComicHint, comic, updateToolbar]);

  const activePanel = panels[Math.min(panelIndex, Math.max(0, panels.length - 1))] || DEFAULT_PANEL;
  const panelTf = useMemo(() => {
    if (!panelMode || !activeMedia) return { scale: 1, tx: 0, ty: 0 };
    const sw = stageSize.w || scroll.current?.clientWidth || viewport.w;
    const sh = stageSize.h || scroll.current?.clientHeight || viewport.h;
    return computePanelTransform(activePanel, activeMedia.width, activeMedia.height, sw, sh);
  }, [panelMode, activeMedia, activePanel, stageSize.w, stageSize.h, viewport.w, viewport.h, mediaRev]);

  const extraIndex = current === start ? pageEnd : start;
  const extra = useQuery({
    queryKey: ['offline-chapter', owner, book.id, String(extraIndex)],
    queryFn: async () => (await localChapter(owner, book.id, cacheKey(chapters[extraIndex], extraIndex))) ?? null,
    enabled: archive && offline && paged && extraIndex !== current, networkMode: 'always', gcTime: 0, retry: false,
  });

  function change(patch: Partial<ReaderPrefs>) {
    rawChange(patch);
    if (patch.comicMode || patch.comicTurn || patch.rtl !== undefined) setZoom(100);
    if (comic && archive && ribbon && ((patch.comicTurn && patch.comicTurn !== 'ribbon') || patch.comicMode === 'panel') && page !== current) {
      preserveUserPageNavRef.current = true;
      setUserPage(page);
      go(page, false);
    }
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

  // Reset ribbon anchor whenever entering ribbon mode or changing direction/spread layout.
  useLayoutEffect(() => {
    ribbonInitializedRef.current = false;
    ribbonPinnedRef.current = null;
  }, [ribbon, rtl, step, spreadOffset, effectiveComicMode]);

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
      } else if (ribbon) {
        const locked = preservePageAcrossPosture(spreadsRef.current, getUserPage());
        setPage(prev => (prev === locked ? prev : locked));
        const pin = ribbonPinnedRef.current;
        if (!ribbonInitializedRef.current || !pin) {
          ribbonInitializedRef.current = true;
          scrollRibbonToPage(locked, 'instant');
        } else {
          const unit = el!.querySelector<HTMLElement>(`.rd-ribbon-unit[data-spread-index="${pin.spreadIndex}"]`);
          if (unit) {
            const shift = unit.offsetLeft - pin.unitOffsetLeft;
            if (Math.abs(shift) > 1) {
              const maxScroll = Math.max(0, el!.scrollWidth - el!.clientWidth);
              el!.scrollLeft = Math.max(0, Math.min(maxScroll, el!.scrollLeft + shift));
              pin.unitOffsetLeft = unit.offsetLeft;
            }
          }
        }
      } else if (paged) {
        if (comic) {
          if (!archive) {
            const locked = preservePageAcrossPosture(spreadsRef.current, getUserPage());
            setPage(prev => (prev === locked ? prev : locked));
          }
        } else {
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
      if (targetAnchor && !comic) {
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
    paged, ribbon, rtl, step, spreadOffset, archive, prefs.size, prefs.font, prefs.spacing, prefs.paragraphSpacing,
    prefs.letterSpacing, prefs.fontWeight, prefs.margin, prefs.pageWidth, prefs.textIndent, prefs.justify, prefs.titleCenter,
    prefs.columns, colCount, twoCols, colGap, widthLayout.cssMaxWidth, immersive, comic, zoom, count, text, scrollRibbonToPage,
  ]);

  const curl = useRef<{ delta: number; sheet: PageTurn; held: boolean } | null>(null);
  useLayoutEffect(() => {
    if (scroll.current) resumePageTurn(scroll.current);
  }, []);
  const activeTurnStyle: PageTurnStyle = comic
    ? (prefs.comicTurn !== 'ribbon' && prefs.comicTurn !== 'none' ? prefs.comicTurn : 'curl')
    : 'curl';
  const flip = paged && !panelMode && zoom === 100 && (
    comic ? (prefs.comicTurn !== 'none' && prefs.comicTurn !== 'ribbon') : prefs.novelMode === 'flip'
  );
  useLayoutEffect(() => {
    const clear = () => {
      curl.current?.sheet.cancel();
      curl.current = null;
    };
    clear();
    return () => { if (curl.current?.held) clear(); };
  }, [flip, activeTurnStyle, rtl, immersive, settings, effectiveTheme, viewport.w, viewport.h]);

  const startTurn = useCallback((delta: number, y?: number) => {
    const stage = scroll.current;
    if (!stage || !flip || readerMotionReduced(effectiveTheme)) return;
    if (delta > 0 ? !canNext : !canPrevious) return;
    if (curl.current?.held && curl.current.delta === delta) return curl.current.sheet;
    curl.current?.sheet.cancel();
    const direction: TurnDirection = (delta > 0) !== rtl ? 1 : -1;
    let sheet: PageTurn;
    const objects: string[] = [];
    const dispose = () => {
      objects.forEach(src => URL.revokeObjectURL(src));
      if (curl.current?.sheet === sheet) curl.current = null;
    };
    if (comic) {
      const visible = stage.querySelector<HTMLElement>('.rd-spread');
      if (!visible || !pageMediaRef.current.has(start)) return;
      const target = spreads[spreadIdx + delta];
      const snapshot = (spreadObj: ComicSpread) => {
        const row = visible.cloneNode(false) as HTMLElement;
        if (spreadObj.isWide) row.setAttribute('data-wide', 'true');
        else row.removeAttribute('data-wide');
        for (const idx of spreadObj.pages) {
          const media = pageMediaRef.current.get(idx);
          const url = urls[idx];
          const blob = media?.blob
            || archiveBlobsRef.current.get(idx)
            || (!archive && cached?.pages?.[idx])
            || (url && client.getQueryData(pageQuery(owner, url).queryKey));
          const img = new Image();
          if (blob) {
            img.src = URL.createObjectURL(blob);
            objects.push(img.src);
          } else {
            const thumb = stage.parentElement?.querySelector<HTMLImageElement>(`.rd-filmstrip-item[data-index="${idx}"] img`);
            if (!thumb?.src) return undefined;
            img.src = thumb.src;
          }
          if (comicFilterCss) img.style.filter = comicFilterCss;
          row.append(img);
        }
        if (spreadObj.pages.length === 2 && !spreadObj.isWide && prefs.comicSpine !== 'seamless') {
          const spine = document.createElement('div');
          if (prefs.comicSpine === 'crease') {
            spine.className = 'rd-crease-gutter';
            spine.style.width = `${Math.max(10, posture.creaseWidth)}px`;
          } else {
            spine.className = 'rd-book-spine';
          }
          spine.setAttribute('aria-hidden', 'true');
          row.append(spine);
        }
        return row;
      };
      const front = snapshot(spreads[spreadIdx]);
      if (!front) { dispose(); return; }
      const next = target && snapshot(target);
      sheet = beginPageTurn(stage, direction, {
        front,
        next,
        style: activeTurnStyle,
        forward: delta > 0,
        rtl,
        spread: pageEnd !== start && target?.pages.length === 2 && !!next,
        acrossChapters: archive || !target,
        startY: y,
        dispose,
      });
    } else {
      const frame = paper.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      const bounds = stage.getBoundingClientRect();
      const snapshot = (n: number) => {
        const surface = document.createElement('div');
        surface.className = 'rd-scroll';
        const copy = frame.cloneNode(true) as HTMLElement;
        copy.style.cssText = `position:absolute;max-width:none;left:${rect.left - bounds.left}px;top:${rect.top - bounds.top}px;width:${rect.width}px;height:${rect.height}px`;
        const article = copy.querySelector('article')!;
        article.style.transform = `translateX(calc(${-n * 100}% - ${n * colGap}px))`;
        article.style.transition = 'none';
        surface.append(copy);
        return surface;
      };
      const target = page + delta;
      const next = target >= 0 && target < count ? snapshot(target) : undefined;
      sheet = beginPageTurn(stage, direction, {
        front: snapshot(page), next, style: 'curl', forward: delta > 0, rtl: false,
        spread: twoCols && !!next, acrossChapters: !next, startY: y, dispose,
      });
    }
    curl.current = { delta, sheet, held: true };
    return sheet;
  }, [flip, activeTurnStyle, effectiveTheme, canNext, canPrevious, rtl, comic, spreads, spreadIdx, start, pageEnd,
    urls, cached, archive, client, owner, comicFilterCss, prefs.comicSpine, posture.creaseWidth, page, count, colGap, twoCols]);

  const turn = useCallback((delta: number) => {
    if (delta === 0 || (delta > 0 ? !canNext : !canPrevious)) {
      updateToolbar('cancel');
      return;
    }
    updateToolbar('turn');
    setPlaying(false);
    setDragX(0);

    if (ribbon) {
      const el = scroll.current;
      if (!el) return;
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      const ratio = ribbonScrollRatio(el.scrollLeft, maxScroll, rtl);
      const atReadingEnd = maxScroll <= 4 || ratio >= 0.992;
      const atReadingStart = maxScroll <= 4 || ratio <= 0.008;
      if (delta > 0 && atReadingEnd) {
        if (!archive && available(nextIndex)) go(nextIndex, false);
        return;
      }
      if (delta < 0 && atReadingStart) {
        if (!archive && available(previousIndex)) go(previousIndex, true);
        return;
      }
      const visualDir = (delta > 0) !== rtl ? 1 : -1;
      const stepPx = Math.max(200, Math.round(el.clientWidth * 0.86));
      el.scrollBy({ left: visualDir * stepPx, behavior: readerScrollBehavior(effectiveTheme) });
      return;
    }

    const sheet = startTurn(delta);
    if (sheet && curl.current) {
      curl.current.held = false;
      sheet.finish(true);
    }

    if (panelMode && zoom <= 100) {
      if (delta > 0 && panelIndex + 1 < panels.length) {
        setPanelIndex(i => Math.min(panels.length - 1, i + 1));
        return;
      }
      if (delta < 0 && panelIndex > 0) {
        setPanelIndex(i => Math.max(0, i - 1));
        return;
      }
      if (delta > 0 ? !hasNextPageOrChapter : !hasPrevPageOrChapter) return;
      startAtLastPanelRef.current = delta < 0;
      setPanelIndex(0);
    } else {
      startAtLastPanelRef.current = false;
    }

    if (!paged) {
      go(delta > 0 ? nextIndex : previousIndex, false);
      return;
    }

    if (comic) {
      const nextPage = resolveSpreadTurnPage(spreads, activeComicPage, delta > 0 ? 1 : -1);
      if (archive) {
        if (nextPage !== null && available(nextPage)) {
          setUserPage(nextPage);
          setZoom(100);
          scroll.current?.scrollTo(0, 0);
          go(nextPage, false);
        }
        return;
      }
      if (nextPage === null) {
        go(delta > 0 ? nextIndex : previousIndex, delta < 0);
        return;
      }
      setUserPage(nextPage);
      setPage(nextPage);
      record(pageOffset(nextPage, count));
      setZoom(100);
      scroll.current?.scrollTo(0, 0);
      return;
    }

    if (delta > 0 ? pageEnd + 1 >= count : page === 0) {
      go(delta > 0 ? nextIndex : previousIndex, delta < 0);
      return;
    }
    const next = delta > 0 ? Math.min(count - 1, pageEnd + 1) : Math.max(0, start - step);
    const reduced = readerMotionReduced(effectiveTheme);
    if (paper.current && !reduced && prefs.novelMode === 'cover') {
      const frame = paper.current;
      frame.querySelector('.rd-leaf')?.remove();
      const leaf = frame.querySelector('article')!.cloneNode(true) as HTMLElement;
      const wrapper = document.createElement('div');
      wrapper.className = 'rd-leaf';
      wrapper.setAttribute('aria-hidden', 'true');
      wrapper.append(leaf);
      frame.append(wrapper);
      const animation = wrapper.animate([
        { transform: 'translateX(0%)', boxShadow: '0 0 28px #0008' },
        { transform: 'translateX(' + (-delta * 102) + '%)', boxShadow: '0 0 28px #0000' },
      ], { duration: 240, easing: 'cubic-bezier(.22,.61,.36,1)' });
      animation.onfinish = () => wrapper.remove();
    }
    setPage(next);
    window.requestAnimationFrame(() => {
      const anchor = detectCurrentAnchor();
      record(pageOffset(next, count), { anchor });
    });
    setZoom(100);
    scroll.current?.scrollTo(0, 0);
  }, [
    canNext, canPrevious, ribbon, rtl, panelMode, zoom, panelIndex, panels.length,
    hasNextPageOrChapter, hasPrevPageOrChapter, startAtLastPanelRef,
    paged, comic, spreads, activeComicPage, archive, available, setUserPage,
    pageEnd, count, page, go, nextIndex, previousIndex, step, start,
    effectiveTheme, prefs.novelMode, detectCurrentAnchor, record, setPlaying, startTurn, updateToolbar,
  ]);

  useReaderGestures(scroll, {
    comic, rtl, zoom, paged, ribbon, flip, tapZone: prefs.tapZone, turn, magnify,
    stop: () => setPlaying(false),
    tap: () => { if (settings) setSettings(false); else updateToolbar('toggle'); },
    onDrag: (dx, startY, y) => {
      const delta = (dx < 0) !== rtl ? 1 : -1;
      if (toolbar === 'visible' && (delta > 0 ? canNext : canPrevious)) updateToolbar('drag');
      if (flip) {
        if (curl.current?.held && curl.current.delta !== delta) {
          curl.current.sheet.cancel();
          curl.current = null;
        }
        startTurn(delta, startY)?.drag(Math.abs(dx) / scroll.current!.clientWidth, y);
      } else if (!comic && prefs.novelMode !== 'none' && !readerMotionReduced(effectiveTheme)) {
        setDragX(dx);
      }
    },
    onDragEnd: direction => {
      setDragX(0);
      if (direction !== 0) turn(direction);
      else {
        updateToolbar('cancel');
        if (curl.current?.held) {
          curl.current.held = false;
          curl.current.sheet.finish(false);
        }
      }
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
    if (ribbon) {
      const units = el.querySelectorAll<HTMLElement>('.rd-ribbon-unit');
      if (units.length > 0) {
        const viewportCenter = el.scrollLeft + el.clientWidth / 2;
        const centers: { spreadIndex: number; centerX: number; el: HTMLElement }[] = [];
        for (const u of units) {
          centers.push({
            spreadIndex: Number(u.dataset.spreadIndex || 0),
            centerX: u.offsetLeft + u.offsetWidth / 2,
            el: u,
          });
        }
        const nearestIdx = findNearestRibbonSpreadIndex(centers, viewportCenter);
        const matched = centers.find(c => c.spreadIndex === nearestIdx);
        if (matched) {
          ribbonPinnedRef.current = { spreadIndex: nearestIdx, unitOffsetLeft: matched.el.offsetLeft };
        }
        const sp = spreadsRef.current[nearestIdx];
        if (sp) {
          const targetPage = sp.start;
          setUserPage(targetPage);
          setPage(prev => (prev === targetPage ? prev : targetPage));
          if (archive) {
            replaceChapterUrl?.(targetPage);
            record(0, { chapter: targetPage, key: chapters[targetPage]?.key });
          } else {
            record(pageOffset(targetPage, count));
          }
        }
      }
      return;
    }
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
    if (distance > 0) {
      const ratio = el.scrollTop / distance;
      record(ratio, { anchor: detectCurrentAnchor() });
    }
  }, [paged, ribbon, comic, archive, count, setUserPage, activeChapter, chapters, replaceChapterUrl, detectCurrentAnchor, record, maybeAppendSeamless]);

  // Keyboard shortcuts & paginated mouse wheel turning.
  const openSearch = useCallback(() => {
    setPlaying(false);
    setSettings(false);
    searchDialog.current?.showModal();
  }, [setPlaying]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      dismissComicHint?.();
      if (toc.current?.open || searchDialog.current?.open || (event.target as HTMLElement)?.closest?.('input,select,textarea')) return;
      if (!comic && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        openSearch();
        return;
      }
      if (event.key === 'Escape') { setSettings(false); updateToolbar('show'); setPlaying(false); return; }
      if (settings || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        if (event.shiftKey) {
          const chDir = (event.key === 'ArrowRight') !== rtl ? 1 : -1;
          const target = activeChapter + chDir;
          if (available(target)) {
            updateToolbar('turn');
            go(target);
          }
          return;
        }
        if (paged || ribbon) {
          turn((event.key === 'ArrowRight') !== rtl ? 1 : -1);
        } else {
          const dir = event.key === 'ArrowRight' ? 1 : -1;
          scroll.current?.scrollBy({ top: dir * scroll.current.clientHeight * 0.88, behavior: readerScrollBehavior(effectiveTheme) });
        }
      } else if (event.key === 'PageDown' || (event.key === ' ' && !event.shiftKey) || event.key === 'j' || event.key === 'J') {
        if (paged || ribbon) {
          event.preventDefault();
          turn(1);
        } else if (event.key !== ' ') {
          event.preventDefault();
          scroll.current?.scrollBy({ top: scroll.current.clientHeight * 0.88, behavior: readerScrollBehavior(effectiveTheme) });
        }
      } else if (event.key === 'PageUp' || (event.key === ' ' && event.shiftKey) || event.key === 'k' || event.key === 'K') {
        if (paged || ribbon) {
          event.preventDefault();
          turn(-1);
        } else if (event.key !== ' ') {
          event.preventDefault();
          scroll.current?.scrollBy({ top: -scroll.current.clientHeight * 0.88, behavior: readerScrollBehavior(effectiveTheme) });
        }
      } else if ((paged || ribbon) && event.key === 'ArrowDown') {
        event.preventDefault();
        turn(1);
      } else if ((paged || ribbon) && event.key === 'ArrowUp') {
        event.preventDefault();
        turn(-1);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [comic, settings, paged, ribbon, rtl, turn, openSearch, dismissComicHint, updateToolbar, setPlaying, activeChapter, available, go, effectiveTheme]);

  const onWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    setPlaying(false);
    if (zoom > 100 || settings) return;
    if (ribbon) {
      const el = scroll.current;
      if (!el) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        el.scrollLeft += (rtl ? -1 : 1) * event.deltaY;
      }
      return;
    }
    if (!paged) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (Math.abs(delta) < 12) return;
    const now = Date.now();
    if (now - lastWheel.current < 240) return;
    lastWheel.current = now;
    turn(delta > 0 ? 1 : -1);
  }, [paged, ribbon, rtl, zoom, settings, turn, setPlaying]);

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
          pEl?.scrollIntoView({ behavior: readerScrollBehavior(effectiveTheme), block: 'center' });
          setFlashParagraph(m.paragraphIndex);
          window.setTimeout(() => setFlashParagraph(null), 1600);
        } else {
          jumpTo(m.chapterIndex, anchor);
        }
      },
    })));
  }, [chapters, current, text, book.format, book.id, client, owner, paged, pushJump, activeChapter, offset, detectCurrentAnchor, jumpTo, effectiveTheme]);

  function draw(i: number, horizontal = false) {
    const data = archive && i !== current ? (horizontal ? undefined : extra.data) : cached;
    const needsOfflineArchive = Boolean(archive && offline && horizontal && i !== current && available(i));
    const pageAutoCacheKey = !offline && book.format === 'online'
      ? `img:${book.id}:${cacheKey(chapter, current)}:${i}`
      : undefined;
    return (
      <ComicPage
        key={(urls[i] || '') + i}
        page={i + 1}
        pageIndex={i}
        paged={paged}
        horizontal={horizontal}
        blob={data?.pages?.[archive ? 0 : i]}
        url={urls[i]}
        directUrl={online?.directPages?.[i] || undefined}
        directCors={Boolean(online?.directCors)}
        sourcePage={online?.sourcePages?.[i]}
        image={archive && !offline ? chapters[i]?.image : undefined}
        offlineBookId={needsOfflineArchive ? book.id : undefined}
        offlineKey={needsOfflineArchive ? cacheKey(chapters[i], i) : undefined}
        autoCacheKey={pageAutoCacheKey}
        filterCss={comicFilterCss}
        onReady={handlePageReady}
        onFail={onFail}
      />
    );
  }

  const filmstripItems = useMemo<FilmstripThumbSource[]>(() => {
    if (!comic || count <= 1) return [];
    return Array.from({ length: count }, (_, i) => ({
      index: i,
      url: urls[i],
      directUrl: online?.directPages?.[i] || undefined,
      directCors: Boolean(online?.directCors),
      blob: !archive ? cached?.pages?.[i] : undefined,
      loadImage: archive && !offline
        ? chapters[i]?.image
        : archive && offline && available(i)
          ? async () => {
              const lc = await localChapter(owner, book.id, cacheKey(chapters[i], i));
              if (!lc?.pages?.[0]) throw new Error('missing');
              return lc.pages[0];
            }
          : undefined,
    }));
  }, [comic, count, urls, online?.directPages, online?.directCors, archive, cached, offline, chapters, available, owner, book.id]);

  const handleFilmstripSelect = useCallback((targetIdx: number) => {
    if (targetIdx < 0 || targetIdx >= count || targetIdx === activeComicPage) return;
    if (Math.abs(targetIdx - activeComicPage) >= 2) {
      pushJump({
        chapter: archive ? activeComicPage : activeChapter,
        offset: archive ? 0 : pageOffset(activeComicPage, count),
        anchor: archive ? undefined : `page:${activeComicPage}`,
        label: `第 ${activeComicPage + 1} 页`,
      });
    }
    setUserPage(targetIdx);
    startAtLastPanelRef.current = false;
    setPanelIndex(0);
    const aligned = preservePageAcrossPosture(spreads, targetIdx);
    if (ribbon) {
      setPage(aligned);
      scrollRibbonToPage(aligned, readerScrollBehavior(effectiveTheme));
      if (archive) {
        replaceChapterUrl?.(aligned);
        record(0, { chapter: aligned, key: chapters[aligned]?.key });
      } else {
        record(pageOffset(aligned, count));
      }
      return;
    }
    if (archive) {
      if (aligned !== current && available(aligned)) go(aligned);
    } else {
      setPage(aligned);
      record(pageOffset(aligned, count));
    }
  }, [count, activeComicPage, pushJump, archive, activeChapter, setUserPage, startAtLastPanelRef, spreads, ribbon, scrollRibbonToPage, effectiveTheme, replaceChapterUrl, chapters, current, available, go, record]);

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
    maxWidth: paged ? undefined : widthLayout.cssMaxWidth,
    paddingInline: paged ? undefined : `max(${metrics.padX}px, env(safe-area-inset-left), env(safe-area-inset-right))`,
    columnCount: paged ? colCount : undefined,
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
      <h1 style={prefs.titleCenter ? { textAlign: 'center' } : undefined}>{chapters[current]?.title}</h1>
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
    ? (panelMode
        ? `${pageText} 页 · 分镜 ${panelIndex + 1}/${panels.length}`
        : ribbon
          ? `${pageText} 页 · 横向连滚`
          : pageText + ' 页')
    : paged
      ? `${pageText} 页 · 全书 ${stats?.bookPercent.toFixed(1)}%`
      : `本章 ${percent}% · 全书 ${stats?.bookPercent.toFixed(1)}%`;
  const microRight = !comic && stats?.chapterRemainingMins ? `本章约余 ${stats.chapterRemainingMins} 分钟` : '';

  const cycleLayout = () => {
    if (comic) {
      if (effectiveComicMode === 'spread') {
        change({ comicMode: 'page' });
      } else {
        change({ comicMode: 'auto', outerAutoPanel: false });
      }
      return;
    }
    if (!paged) {
      change({ novelMode: 'flip', columns: 'auto' });
    } else if (colCount >= 2) {
      change({ columns: '1' });
    } else {
      change({ novelMode: 'scroll' });
    }
  };
  const comicTurnMeta = getComicTurnMeta(prefs.comicTurn);
  const comicTurnIcon = (() => {
    switch (prefs.comicTurn as ComicTurnMode) {
      case 'ribbon': return <MoveHorizontal size={16} />;
      case 'slide': return <GalleryHorizontal size={16} />;
      case 'cover': return <Layers size={16} />;
      case 'depth': return <SquareStack size={16} />;
      case 'book3d': return <FlipHorizontal2 size={16} />;
      case 'fade': return <Blend size={16} />;
      case 'none': return <Slash size={16} />;
      default: return <BookOpen size={16} />;
    }
  })();
  const comicBaseLabel =
    effectiveComicMode === 'spread'
      ? '双页'
      : effectiveComicMode === 'panel'
        ? '分镜'
        : '单页';
  const layoutLabel = comic
    ? (prefs.comicMode === 'auto'
        ? (posture.isOuterCompact ? `${comicBaseLabel}·自` : `自动·${comicBaseLabel}`)
        : comicBaseLabel)
    : (!paged ? '滚动' : colCount === 3 ? '三栏' : twoCols ? '双页' : '单页');
  const layoutIcon = comic
    ? (effectiveComicMode === 'spread'
        ? <Columns2 size={16} />
        : effectiveComicMode === 'panel'
          ? <ScanEye size={16} />
          : <BookOpen size={16} />)
    : (colCount >= 2 ? <Columns2 size={16} /> : layoutLabel === '单页' ? <BookOpen size={16} /> : <ScrollText size={16} />);
  const readerTheme = comic && effectiveTheme !== 'eink'
    ? (prefs.comicBg === 'paper' ? 'paper' : prefs.comicBg === 'black' ? 'black' : 'night')
    : effectiveTheme;

  const isDarkTheme = (THEME_PALETTE[effectiveTheme] || THEME_PALETTE.night).dark;
  const toggleDayNight = () => change({ theme: isDarkTheme ? 'paper' : 'night', followSystem: false });

  const controls = <>
    {!comic && (
      <button type="button" aria-label="字体与排版设置" aria-expanded={settings} onClick={openTypography}>
        <Type size={17} /><span>排版</span>
      </button>
    )}
    {(!comic || (!panelMode && posture.canSpread)) && (
      <button type="button"
        title={comic && prefs.comicMode === 'auto'
          ? `折叠自适应（当前生效：${comicBaseLabel}），点击切换双页/单页`
          : '点击切换阅读版式'}
        aria-label={'阅读布局：' + layoutLabel + '，点击切换'} onClick={cycleLayout}>
        {layoutIcon}<span>{comic ? comicBaseLabel : layoutLabel}</span>
      </button>
    )}
    {comic && !panelMode && (
      <button type="button"
        title={`当前滚动与翻页模式：${comicTurnMeta.label}，点击快速切换`}
        aria-label={`滚动与翻页模式：${comicTurnMeta.label}，点击切换`}
        onClick={() => change({ comicTurn: nextComicTurnMode(prefs.comicTurn) })}>
        {comicTurnIcon}<span>{comicTurnMeta.shortLabel}</span>
      </button>
    )}
    {comic && (
      <button type="button" aria-pressed={panelMode}
        title={panelMode ? '退出分镜导读' : '开启逐格分镜导读'}
        aria-label={panelMode ? '退出分镜导读' : '开启逐格分镜导读'}
        onClick={() => {
          if (panelMode) {
            change({ comicMode: prefs.comicMode === 'auto' ? 'page' : 'auto', outerAutoPanel: false });
          } else {
            change({ comicMode: 'panel' });
          }
        }}>
        <ScanEye size={18} /><span>{panelMode ? '整页' : '分镜'}</span>
      </button>
    )}
    {comic && step === 2 && (
      <button type="button" aria-pressed={spreadOffset === 1}
        title="调整跨页配对（单页封面/错页对齐）"
        onClick={() => {
          const nextOffset: 0 | 1 = spreadOffset === 0 ? 1 : 0;
          setSpreadOffset(nextOffset);
          const nextSpreads = buildComicSpreads(count, step, nextOffset, pageAspects, archive ? available : undefined);
          const target = preservePageAcrossPosture(nextSpreads, activeComicPage);
          if (archive && !ribbon) {
            if (target !== current && available(target)) {
              preserveUserPageNavRef.current = true;
              go(target);
            }
          } else {
            setPage(target);
          }
        }}>
        <BookOpenCheck size={18} /><span>{spreadOffset === 1 ? '封面单页' : '双页对齐'}</span>
      </button>
    )}
    {!comic && <button type="button" aria-label="书内搜索" onClick={openSearch}><Search size={18} />搜索</button>}
    {!comic && !paged && <button type="button" aria-label={playing ? '暂停滚屏' : '自动滚屏'} onClick={() => setPlaying(!playing)}>
      {playing ? <><Pause size={18} />暂停</> : <><Play size={18} />自动</>}</button>}
    <button type="button" aria-label="沉浸阅读" onClick={() => { setSettings(false); updateToolbar('immerse'); }}><Maximize2 size={18} />沉浸</button>
    <button type="button" onClick={() => {
      setPlaying(false);
      setSettings(false);
      toc.current?.showModal();
      toc.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
    }}><List size={19} />目录</button>
  </>;
  const activeScoreBadge = comic && online ? formatComicSourceScore(scoreBySource.get(online.source)) : '';
  const sourceSelector = online && <div className="rd-current">
    <span>{online.switched ? '已自动换源' : '当前来源'}{activeScoreBadge ? ` · ${activeScoreBadge}` : ''}</span>
    <select aria-label="切换来源" value={online.source} onChange={e => choose?.(e.target.value)}>
      {sortedSources.map(s => {
        const badge = comic ? formatComicSourceScore(scoreBySource.get(s.id), true) : '';
        return <option value={s.id} key={s.id}>{badge ? `${s.name} · ${badge}` : s.name}</option>;
      })}
    </select>
    {online.url && <a href={online.url} target="_blank" rel="noreferrer">原站 ↗</a>}
  </div>;
  const turnUnit = panelMode && zoom <= 100 ? '格' : (paged || ribbon) ? '页' : label;
  const ribbonEndCard = (
    <div className="rd-ribbon-end">
      {archive ? (
        <Link to="/reading">已读完，返回书库</Link>
      ) : cached && !available(current + 1) ? (
        <Link to={'/reading/book/' + book.id + '?offline=1'}>返回离线目录</Link>
      ) : current + 1 >= chapters.length ? (
        <Link to="/reading">已读完，返回书库</Link>
      ) : (
        <button type="button" onClick={() => go(current + 1)}>
          <span>下一{label}</span>
          <b>{chapters[current + 1].title}</b>
          {rtl ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
        </button>
      )}
      {credits}
    </div>
  );

  return <section className="rd-reader" data-theme={readerTheme}
    data-comic-bg={comic ? prefs.comicBg : undefined}
    data-text-select={(!comic && prefs.allowTextSelect) || undefined}
    onPointerDownCapture={dismissComicHint} onWheelCapture={dismissComicHint} onClickCapture={dismissComicHint}
    data-settings={(comic && settings) || undefined}
    data-posture={posture.kind}
    data-immersive={immersive || undefined} data-statusbar={(immersive && prefs.statusBar) || undefined}>
    {comic && <ComicFilterDefs />}
    {!offline && !disconnected && (book.format === 'online' || episode) && (!comic || pageMediaRef.current.size > 0) &&
      <ReaderPreload book={book} chapter={chapters[activeChapter + 1]} index={activeChapter + 1}
        pages={comic ? urls.slice(pageEnd + 1, pageEnd + 3) : undefined}
        directPages={comic ? online?.directPages?.slice(pageEnd + 1, pageEnd + 3) : undefined}
        directCors={comic ? online?.directCors : undefined}
        sourcePages={comic ? online?.sourcePages?.slice(pageEnd + 1, pageEnd + 3) : undefined} />}
    <header inert={toolsHidden} className={comic ? 'rd-comic-head' : 'rd-novel-head'}>
      <BookLink aria-label="返回作品" to={'/reading/book/' + book.id + (cached ? '?offline=1' : '')} replace><X size={21} /></BookLink>
      <div><b>{book.title}</b><span>{cached ? '离线 · ' : ''}{chapter.title}</span></div>
      {comic ? (
        <button type="button" aria-label="阅读设置" aria-expanded={settings} onClick={() => { setPlaying(false); setSettings(!settings); }}><Settings2 /></button>
      ) : (
        <span className="rd-head-actions">
          <button type="button" aria-label={isDarkTheme ? '切换日间纸张' : '切换夜间模式'}
            title={isDarkTheme ? '切换日间纸张' : '切换夜间模式'} onClick={toggleDayNight}>
            {isDarkTheme ? <Sun size={19} /> : <Moon size={19} />}
          </button>
          <button type="button" aria-label="阅读设置" aria-expanded={settings}
            onClick={() => { setPlaying(false); setSettingsTab('layout'); setSettings(!settings); }}><Settings2 /></button>
        </span>
      )}
    </header>
    <ReaderSettings open={settings}
      prefs={prefs} change={change} comic={comic} effectiveTheme={effectiveTheme} fontFamily={fontFamily}
      initialTab={settingsTab} canSpread={posture.canSpread} isTxt={book.format === 'txt'}
      zoom={zoom} magnify={magnify} close={() => setSettings(false)}
      customFonts={customFonts} fontError={fontError} onUploadFont={uploadFont} onDeleteFont={removeFont}
      onApplyTxtRule={onApplyTxtRule}
      sourceSelector={sourceSelector} credits={comic && <div className="rd-credit">{credits}</div>}
    />
    <div className="rd-scroll" ref={scroll} tabIndex={0}
      data-paged={paged || undefined} data-ribbon={ribbon || undefined}
      data-comic={comic || undefined} data-zoomed={zoom > 100 || undefined}
      style={!comic && paged ? { paddingInline: `max(${metrics.padX}px, env(safe-area-inset-left), env(safe-area-inset-right))` } : undefined}
      onWheel={onWheel}
      onScroll={e => handleScroll(e.currentTarget)}>
      {comic ? (
        panelMode ? (
          <div
            className="rd-pages rd-panel-mode"
            data-rtl={rtl || undefined}
            style={zoom > 100 ? { width: zoom + '%', height: zoom + '%' } : undefined}
          >
            <div className="rd-panel-stage" ref={panelStageRef}>
              <div
                className="rd-panel-canvas"
                style={{ transform: `translate3d(${panelTf.tx}px, ${panelTf.ty}px, 0) scale(${panelTf.scale})` }}
              >
                {draw(start)}
              </div>
            </div>
          </div>
        ) : ribbon ? (
          <div
            className="rd-pages rd-ribbon"
            data-rtl={rtl || undefined}
            data-step={step}
            style={{ ['--ribbon-zoom' as string]: zoom / 100 }}
          >
            {rtl && ribbonEndCard}
            {ribbonSpreads.map(sp => {
              const paired = sp.pages.length === 2;
              return (
                <div
                  key={sp.index}
                  className="rd-ribbon-unit"
                  data-spread-index={sp.index}
                  data-start-page={sp.start}
                  data-wide={sp.isWide ? 'true' : undefined}
                  data-paired={paired ? 'true' : undefined}
                  data-rtl={rtl || undefined}
                >
                  {draw(sp.pages[0], true)}
                  {sp.pages.length === 2 && draw(sp.pages[1], true)}
                  <BookSpineOverlay
                    spine={prefs.comicSpine}
                    creaseWidth={posture.creaseWidth}
                    visible={step === 2 && paired && !sp.isWide}
                  />
                </div>
              );
            })}
            {!rtl && ribbonEndCard}
          </div>
        ) : (
          <div
            className="rd-pages rd-spread"
            data-rtl={rtl || undefined}
            data-wide={isWideSpread ? 'true' : undefined}
            style={{ width: zoom + '%', height: zoom + '%' }}
          >
            {draw(start)}
            {pageEnd > start && draw(pageEnd)}
            <BookSpineOverlay
              spine={prefs.comicSpine}
              creaseWidth={posture.creaseWidth}
              visible={step === 2 && pageEnd > start && !isWideSpread}
            />
          </div>
        )
      ) : paged ? (
          <div className="rd-paper" data-mode={prefs.novelMode} data-spread={twoCols || undefined}
            style={{ maxWidth: widthLayout.cssMaxWidth }} ref={paper}>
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
      {!paged && !comic && <div className="rd-end">{cached && !available(lastMountedIndex + 1) ?
        <Link to={'/reading/book/' + book.id + '?offline=1'}>返回离线目录</Link> : lastMountedIndex + 1 >= chapters.length ?
        <Link to="/reading">已读完，返回书库</Link> :
        <button type="button" onClick={() => go(lastMountedIndex + 1)}>下一{label}　{chapters[lastMountedIndex + 1].title}<ChevronRight size={17} /></button>}</div>}
    </div>
    {ribbon && zoom <= 100 && (
      <>
        <button
          type="button"
          className="rd-side-turn rd-side-left rd-side-ribbon"
          disabled={rtl ? !canNext : !canPrevious}
          aria-label={rtl ? '下一页' : '上一页'}
          onClick={e => { e.stopPropagation(); turn(rtl ? 1 : -1); }}
        >
          <ChevronLeft size={24} />
        </button>
        <button
          type="button"
          className="rd-side-turn rd-side-right rd-side-ribbon"
          disabled={rtl ? !canPrevious : !canNext}
          aria-label={rtl ? '上一页' : '下一页'}
          onClick={e => { e.stopPropagation(); turn(rtl ? -1 : 1); }}
        >
          <ChevronRight size={24} />
        </button>
      </>
    )}

    {comic && !archive && count > 0 && pageMediaRef.current.size === 0 &&
      <BookOpening book={book} chapter={chapter.title} offline={offline} status="正在载入画页" />}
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

    {hintReady && <div className="rd-comic-hint">
      {comic ? '轻点中央显示或隐藏工具栏' : '轻点中央唤出菜单与排版设置'}
    </div>}
    <footer inert={toolsHidden} dir={rtl ? 'rtl' : 'ltr'}>
      {comic && prefs.showFilmstrip && !immersive && count > 1 && (
        <ComicFilmstrip items={filmstripItems} startPage={start} endPage={pageEnd} rtl={rtl}
          loadVisible={!!activeMedia && !toolsHidden && !settings} onSelect={handleFilmstripSelect} />
      )}
      <button type="button" aria-label={'上一' + turnUnit} disabled={!canPrevious} onClick={() => turn(-1)}>
        {rtl ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}</button>
      <div className="rd-scrubber" dir={comic && rtl ? 'rtl' : 'ltr'}>
        {(paged || ribbon) && (!archive || ribbon) && count > 1 ? (
          <input type="range" aria-label="章内页码" min={0} max={count - 1} step={1} value={comic ? activeComicPage : page}
            onChange={e => {
              const target = Number(e.target.value);
              if (comic) {
                setUserPage(target);
                startAtLastPanelRef.current = false;
                setPanelIndex(0);
                const aligned = preservePageAcrossPosture(spreads, target);
                setPage(aligned);
                if (ribbon) {
                  scrollRibbonToPage(aligned, 'instant');
                  if (archive) {
                    replaceChapterUrl?.(aligned);
                    record(0, { chapter: aligned, key: chapters[aligned]?.key });
                  } else {
                    record(pageOffset(aligned, count));
                  }
                } else {
                  record(pageOffset(aligned, count));
                }
              } else {
                setPage(target);
                record(pageOffset(target, count));
              }
            }} />
        ) : chapters.length > 1 ? (
          <input type="range" aria-label="章节进度" min={0} max={chapters.length - 1} step={1} value={activeChapter}
            onChange={e => {
              const target = Number(e.target.value);
              if (comic && archive && paged) {
                setUserPage(target);
                startAtLastPanelRef.current = false;
                setPanelIndex(0);
                const aligned = preservePageAcrossPosture(spreads, target);
                if (available(aligned) && aligned !== activeChapter) jumpTo(aligned);
              } else if (available(target) && target !== activeChapter) {
                jumpTo(target);
              }
            }} />
        ) : null}
        <span dir="ltr">
          {failed ? '进度未同步' : panelMode ? microLeft : (paged || ribbon)
            ? `${pageText} 页${stats ? ` · 全书 ${stats.bookPercent.toFixed(1)}%` : ''}`
            : `${activeChapter + 1} / ${chapters.length} · ${percent}%${stats ? ` · 全书 ${stats.bookPercent.toFixed(1)}%` : ''}`}
        </span>
      </div>
      <button type="button" aria-label={'下一' + turnUnit} disabled={!canNext} onClick={() => turn(1)}>
        {rtl ? <ChevronLeft size={17} /> : <ChevronRight size={17} />}</button>
      <nav className={comic ? 'rd-comic-actions' : 'rd-novel-actions'} dir="ltr" aria-label={comic ? '漫画工具' : '阅读工具'}>{controls}</nav>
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
