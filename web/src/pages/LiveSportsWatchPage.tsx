import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  BarChart3,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  ExternalLink,
  List,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  MonitorPlay,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  PictureInPicture2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  X,
} from 'lucide-react';
import { LiveDanmakuContent } from '../components/live/LiveDanmakuContent';
import {
  LiveDanmakuOverlay,
  useLiveDanmakuSettings,
  type LiveDanmakuOverlayHandle,
} from '../components/live/LiveDanmakuOverlay';
import { LivePlayer, type LivePlayerHandle } from '../components/live/LivePlayer';
import { LivePlayerHud, type LiveHudOption } from '../components/live/LivePlayerHud';
import { LiveShell } from '../components/live/LiveShell';
import { PipMiniHud, PipStagePlaceholder } from '../components/PipMiniHud';
import { useDirectPlayExtension } from '../lib/directPlayExtension';
import { liveApi, subscribeLiveDanmaku } from '../lib/liveApi';
import { copyTextToClipboard, isMobileDevice } from '../lib/mobile';
import {
  formatOnlineCount,
  getNextDouyuLine,
  PLATFORM_META,
  type LiveDanmakuEvent,
  type LiveRoomCard,
  type LiveStreamSource,
} from '../lib/liveTypes';
import {
  buildWikisportSources,
  cacheSportsMatchesInSession,
  invalidateJrskanStreamCache,
  invalidateSportsWebSignalCache,
  loadCachedSportsMatch,
  prefetchSportsWebSignal,
  readCachedJrskanChannels,
  readCachedJrskanStream,
  readCachedSportsWebSignal,
  resolveSportsWebSignal,
  SPORT_LABEL_MAP,
  sportsApi,
  type JrskanChannelKind,
  type SportCategory,
  type SportsExternalSignal,
  type SportsMatch,
} from '../lib/sportsApi';
import { loadHls } from '../lib/loadMediaEngines';
import { useDanmakuPip } from '../lib/useDanmakuPip';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useIosLiveFallback } from '../lib/useIosLiveFallback';
import { useMobileLandscapeFullscreen } from '../lib/useMobileLandscapeFullscreen';
import { isTvShell } from '../lib/tvRemote';

type WatchLineGroup = 'jrs-hd' | 'jrs-host' | 'zhibo90' | 'room';

type WatchLine =
  | {
      key: string;
      kind: 'web';
      provider: 'jrskan';
      group: WatchLineGroup;
      label: string;
      metaTag: string;
      steamId: string;
      playPath: string;
      channelKind: JrskanChannelKind;
      directPlayable: boolean;
      pageUrl: string;
      fallbackUrl: string;
    }
  | {
      key: string;
      kind: 'web';
      provider: '90zhibo';
      group: 'zhibo90';
      label: string;
      metaTag: string;
      rawId: string;
      fallbackUrl: string;
    }
  | {
      key: string;
      kind: 'room';
      group: 'room';
      label: string;
      metaTag: string;
      room: LiveRoomCard;
    };

const JRS_HD_CHANNEL_KINDS: ReadonlySet<JrskanChannelKind> = new Set([
  'kbs',
  'mgxl',
  'pao',
  'oo',
  'wen',
]);

const WATCH_LINE_GROUP_META: ReadonlyArray<{
  id: WatchLineGroup;
  title: string;
  hint: string;
  dotCls: string;
  hintBadgeCls: string;
  activeCardCls: string;
  activeStatusCls: string;
}> = [
  {
    id: 'jrs-hd',
    title: 'JRS 官方高清',
    hint: '站内直连 HLS',
    dotCls: 'bg-emerald-400',
    hintBadgeCls: 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300',
    activeCardCls: 'border-emerald-400/55 bg-emerald-400/14 text-emerald-100',
    activeStatusCls: 'text-emerald-300',
  },
  {
    id: 'jrs-host',
    title: 'JRS 主播解说',
    hint: '站内直连 HLS',
    dotCls: 'bg-emerald-400',
    hintBadgeCls: 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300',
    activeCardCls: 'border-emerald-400/55 bg-emerald-400/14 text-emerald-100',
    activeStatusCls: 'text-emerald-300',
  },
  {
    id: 'zhibo90',
    title: '90直播 / 备用',
    hint: '外链 / 中继',
    dotCls: 'bg-amber-400',
    hintBadgeCls: 'border-amber-400/25 bg-amber-400/10 text-amber-300',
    activeCardCls: 'border-amber-400/55 bg-amber-400/14 text-amber-100',
    activeStatusCls: 'text-amber-300',
  },
  {
    id: 'room',
    title: '平台二路解说',
    hint: '含互动弹幕',
    dotCls: 'bg-sky-400',
    hintBadgeCls: 'border-sky-400/25 bg-sky-400/10 text-sky-300',
    activeCardCls: 'border-sky-400/55 bg-sky-400/14 text-sky-100',
    activeStatusCls: 'text-sky-300',
  },
];

function TeamLogo({ src, alt }: { src?: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (!src || failed) return null;
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-4 w-4 shrink-0 rounded-full bg-white/[0.06] object-contain p-0.5"
    />
  );
}

export function LiveSportsWatchPage() {
  const { matchId: rawMatchId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const matchId = decodeURIComponent(rawMatchId);
  const sportHint = (searchParams.get('sport') as SportCategory) || 'all';

  const navState = location.state as {
    match?: SportsMatch;
    siblingMatches?: SportsMatch[];
    preferredSignal?: SportsExternalSignal;
  } | null;
  const preferredSignal = navState?.match?.id === matchId ? navState.preferredSignal : undefined;

  const initialMatch = useMemo(
    () => navState?.match || loadCachedSportsMatch(matchId),
    [navState?.match, matchId],
  );

  const [selectedLineKey, setSelectedLineKey] = useState<string>('');
  const [activeSubSourceIdx, setActiveSubSourceIdx] = useState(0);
  const [roomQuality, setRoomQuality] = useState<number | undefined>(undefined);
  const [roomLine, setRoomLine] = useState<string>('');
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(85);
  const [playerState, setPlayerState] = useState<'loading' | 'playing' | 'error' | 'idle'>('idle');
  const [latencySec, setLatencySec] = useState<number | null>(null);
  const [reloading, setReloading] = useState(false);

  const [copiedWebUrl, setCopiedWebUrl] = useState(false);
  const [forceEmbedIframe, setForceEmbedIframe] = useState(false);
  const [iframeReloadSeq, setIframeReloadSeq] = useState(0);
  const forceRefreshWebRef = useRef(false);
  const triedJrskanKeysRef = useRef<Set<string>>(new Set());
  const userSelectedLineRef = useRef(false);
  const [sideTab, setSideTab] = useState<'score' | 'chat' | 'list'>('score');
  const [danmakuItems, setDanmakuItems] = useState<LiveDanmakuEvent[]>([]);
  const [danmakuRoom, setDanmakuRoom] = useState<LiveRoomCard | null>(null);

  const [theaterMode, setTheaterMode] = useState(false);
  const [webFsSideOpen, setWebFsSideOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [activePopover, setActivePopover] = useState<'quality' | 'line' | null>(null);
  const [linePickerOpen, setLinePickerOpen] = useState(false);
  const [stageHeightPx, setStageHeightPx] = useState<number | null>(null);
  const [dmPopoverOpen, setDmPopoverOpen] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [showStageDanmaku, setShowStageDanmaku] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  const {
    settings: danmakuSettings,
    updateSettings: updateDanmakuSettings,
    resetSettings: resetDanmakuSettings,
  } = useLiveDanmakuSettings();

  const playerRef = useRef<LivePlayerHandle | null>(null);
  const danmakuOverlayRef = useRef<LiveDanmakuOverlayHandle | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const liveMediaSlotRef = useRef<HTMLDivElement | null>(null);
  const liveMediaHostRef = useRef<HTMLDivElement | null>(null);
  const hudPopRootRef = useRef<HTMLDivElement | null>(null);
  const linePickerRef = useRef<HTMLDivElement | null>(null);
  const hudHideTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(curr => (curr === msg ? null : curr)), 2200);
  }, []);

  const { installed: extInstalled, needsUpdate: extNeedsUpdate } = useDirectPlayExtension();

  // 实时拉取该场次与最新 365Scores 比分（每 25s 静默更新，不打断播放器）
  const matchQuery = useQuery({
    queryKey: ['sports', 'match', matchId, sportHint],
    queryFn: () => sportsApi.getMatch(matchId, sportHint, false).then(r => r.match),
    initialData: initialMatch || undefined,
    retry: 1,
    refetchInterval: 25_000,
    staleTime: 15_000,
  });

  const match = matchQuery.data || initialMatch;

  useDocumentTitle(match ? `${match.title} · 体育直播间` : '体育比赛直播间');

  // 同项目赛程（用于右侧「换场比赛」）
  const siblingQuery = useQuery({
    queryKey: ['sports', 'schedule', match?.sport || sportHint],
    queryFn: () => sportsApi.getSchedule(match?.sport || sportHint, false),
    staleTime: 45_000,
  });

  const siblingMatches = useMemo(() => {
    const fromServer = siblingQuery.data?.matches || [];
    if (fromServer.length > 0) return fromServer;
    return navState?.siblingMatches || [];
  }, [siblingQuery.data?.matches, navState?.siblingMatches]);

  // 检索相关平台解说房（B站 / 虎牙 / 斗鱼 / 抖音）
  const roomSearchKeyword = useMemo(() => {
    if (!match) return '';
    const candidate = [match.home, match.away].find(
      s => s && /[\u4e00-\u9fa5]{2,}/.test(s) && s.length <= 8,
    );
    if (candidate) return candidate;
    if (match.league && /[\u4e00-\u9fa5]{2,}/.test(match.league)) return match.league;
    return match.home || match.title.split(' ')[0] || '';
  }, [match]);

  const roomsQuery = useQuery({
    queryKey: ['sports', 'rooms', roomSearchKeyword],
    queryFn: () => sportsApi.searchRooms(roomSearchKeyword),
    enabled: Boolean(roomSearchKeyword),
    staleTime: 60_000,
  });

  // JRS 直播子线路（存在 jrskan 信号时拉取）
  const jrskanSignal = useMemo(() => {
    const jrs = match?.externalSignals.filter(s => s.provider === 'jrskan');
    return jrs?.find(s => s.rawId === preferredSignal?.rawId) || jrs?.[0] || null;
  }, [match?.externalSignals, preferredSignal]);

  const jrskanChannelsQuery = useQuery({
    queryKey: ['sports', 'jrskan', 'channels', jrskanSignal?.rawId || ''],
    queryFn: () => sportsApi.getJrskanChannels(jrskanSignal!.rawId),
    initialData: () =>
      jrskanSignal ? readCachedJrskanChannels(jrskanSignal.rawId) ?? undefined : undefined,
    enabled: Boolean(jrskanSignal?.rawId),
    staleTime: 55_000,
    retry: 1,
  });

  const waitingForJrskanChannels = Boolean(
    jrskanSignal && jrskanChannelsQuery.isLoading && !jrskanChannelsQuery.data,
  );

  // 组装统一线路列表：JRS 原生 HLS 直连（优先） + 90zhibo 外链信号 + JRS 备用外链 + 站内解说房
  const lines = useMemo<WatchLine[]>(() => {
    if (!match) return [];
    const list: WatchLine[] = [];
    const jrskanFallbackLines: WatchLine[] = [];

    if (jrskanSignal) {
      const jrskanChannels = jrskanChannelsQuery.data?.channels || [];
      if (jrskanChannels.length > 0) {
        for (const ch of jrskanChannels) {
          const pageUrl =
            ch.pageUrl ||
            jrskanChannelsQuery.data?.pageUrl ||
            jrskanSignal.pageUrl ||
            jrskanSignal.fallbackUrl;
          const isHd = ch.directPlayable && JRS_HD_CHANNEL_KINDS.has(ch.kind);
          const isHost = ch.directPlayable && ch.kind === 'sm';
          const group: WatchLineGroup = isHd ? 'jrs-hd' : isHost ? 'jrs-host' : 'zhibo90';
          const metaTag = isHd
            ? '官方直连'
            : isHost
              ? '主播直连'
              : ch.directPlayable
                ? 'JRS'
                : 'JRS 外链';
          const item: WatchLine = {
            key: `jrskan:${ch.steamId}:${ch.playPath}`,
            kind: 'web',
            provider: 'jrskan',
            group,
            label: ch.label,
            metaTag,
            steamId: ch.steamId,
            playPath: ch.playPath,
            channelKind: ch.kind,
            directPlayable: ch.directPlayable,
            pageUrl,
            fallbackUrl: pageUrl,
          };
          if (ch.directPlayable && Boolean(ch.playPath)) {
            list.push(item);
          } else {
            jrskanFallbackLines.push(item);
          }
        }
      } else if (jrskanChannelsQuery.isFetched) {
        const pageUrl =
          jrskanChannelsQuery.data?.pageUrl ||
          jrskanSignal.pageUrl ||
          jrskanSignal.fallbackUrl;
        jrskanFallbackLines.push({
          key: `jrskan:${jrskanSignal.rawId}:page`,
          kind: 'web',
          provider: 'jrskan',
          group: 'zhibo90',
          label: jrskanSignal.label || 'JRS 直播',
          metaTag: 'JRS 外链',
          steamId: jrskanSignal.rawId,
          playPath: '',
          channelKind: 'other',
          directPlayable: false,
          pageUrl,
          fallbackUrl: pageUrl,
        });
      }
    }

    match.externalSignals
      .filter(sig => sig.provider === '90zhibo')
      .forEach((sig, i) => {
        list.push({
          key: `web:${sig.rawId}:${i}`,
          kind: 'web',
          provider: '90zhibo',
          group: 'zhibo90',
          label: sig.label,
          metaTag: '外链/中继',
          rawId: sig.rawId,
          fallbackUrl: sig.fallbackUrl,
        });
      });

    if (jrskanFallbackLines.length > 0) {
      list.push(...jrskanFallbackLines);
    }

    const liveRooms = (roomsQuery.data?.items || []).filter(r => r.isLive).slice(0, 6);
    for (const room of liveRooms) {
      const pLabel = PLATFORM_META[room.platform]?.short || room.platform;
      list.push({
        key: `room:${room.platform}:${room.roomId}`,
        kind: 'room',
        group: 'room',
        label: `${pLabel} · ${room.anchorName}`,
        metaTag:
          typeof room.online === 'number' && room.online > 0
            ? formatOnlineCount(room.online)
            : '弹幕',
        room,
      });
    }

    return list;
  }, [
    match,
    jrskanSignal,
    jrskanChannelsQuery.data,
    jrskanChannelsQuery.isFetched,
    roomsQuery.data?.items,
  ]);

  const groupedLines = useMemo(
    () =>
      WATCH_LINE_GROUP_META.map(meta => ({
        ...meta,
        items: lines.filter(l => l.group === meta.id),
      })).filter(g => g.items.length > 0),
    [lines],
  );

  // 切换比赛时重置选中线路
  useEffect(() => {
    setSelectedLineKey('');
    setLinePickerOpen(false);
    setActiveSubSourceIdx(0);
    setRoomQuality(undefined);
    setRoomLine('');
    setPaused(false);
    setForceEmbedIframe(false);
    setCopiedWebUrl(false);
    setDanmakuItems([]);
    setDanmakuRoom(null);
    triedJrskanKeysRef.current.clear();
    userSelectedLineRef.current = false;
  }, [matchId]);

  useEffect(() => {
    setLinePickerOpen(false);
  }, [match?.id]);

  const activeLine = useMemo(() => {
    if (selectedLineKey) {
      const explicit = lines.find(l => l.key === selectedLineKey);
      if (explicit) return explicit;
    } else if (preferredSignal) {
      const preferred = lines.find(l =>
        l.kind === 'web' && l.provider === preferredSignal.provider &&
        (l.provider === 'jrskan'
          ? l.directPlayable && Boolean(l.playPath) && l.steamId === preferredSignal.rawId
          : l.rawId === preferredSignal.rawId),
      );
      if (preferred) return preferred;
    }
    if (waitingForJrskanChannels) return null;
    const firstPlayable = lines.find(
      l => l.kind === 'room' || l.provider === '90zhibo' || (l.directPlayable && Boolean(l.playPath)),
    );
    return firstPlayable || lines[0] || null;
  }, [lines, selectedLineKey, preferredSignal, waitingForJrskanChannels]);

  const activeIdx = useMemo(() => {
    if (!activeLine) return -1;
    return lines.findIndex(l => l.key === activeLine.key);
  }, [lines, activeLine]);

  // 进页立即并行预热 HLS 引擎 chunk，不等信号解析完才下载播放器代码
  useEffect(() => {
    void loadHls().catch(() => {});
  }, []);

  // 统一极速解析外链信号（同步命中 0ms 本地缓存 -> 合并悬停预热单飞 Promise -> 服务端共享缓存 -> 边缘/客户端极速解析）
  const [webResolveState, setWebResolveState] = useState<{
    loading: boolean;
    url: string;
    fallbackUrl: string;
    via?: string;
    error?: string;
  }>(() => ({ loading: false, url: '', fallbackUrl: '' }));

  const [webStreamState, setWebStreamState] = useState<{
    loading: boolean;
    sources: LiveStreamSource[];
    error?: string;
    expires?: number;
  }>(() => ({ loading: false, sources: [] }));

  const linesRef = useRef<WatchLine[]>(lines);
  linesRef.current = lines;

  // 仅在当前选中 90zhibo / 缺失 JRS 线路时才订阅对应依赖，避免 JRS 播放期间因无关配置刷新重建 LivePlayer
  const isActiveZhibo90 = activeLine?.kind === 'web' && activeLine.provider === '90zhibo';
  const activeZhibo90BaseUrl = isActiveZhibo90
    ? siblingQuery.data?.configSummary?.zhibo90BaseUrl
    : undefined;
  const activeZhibo90RelayUrl = isActiveZhibo90
    ? siblingQuery.data?.configSummary?.relayUrl
    : undefined;
  const activeZhibo90CanExt = isActiveZhibo90 ? extInstalled && !extNeedsUpdate : false;
  const activeJrskanMissingError =
    activeLine?.kind === 'web' && activeLine.provider === 'jrskan' && !activeLine.playPath
      ? jrskanChannelsQuery.data?.error
      : undefined;

  useEffect(() => {
    if (!activeLine || activeLine.kind !== 'web') {
      setWebResolveState({ loading: false, url: '', fallbackUrl: '' });
      setWebStreamState({ loading: false, sources: [] });
      return;
    }

    const forceRefresh = forceRefreshWebRef.current;
    forceRefreshWebRef.current = false;

    if (activeLine.provider === 'jrskan') {
      if (!activeLine.directPlayable || !activeLine.playPath) {
        const msg = activeLine.playPath
          ? '该 JRS 线路暂不支持站内直连，可切换其他线路或在新标签页打开原站。'
          : activeJrskanMissingError || '暂未获取到可用的 JRS 播放线路';
        setWebResolveState({
          loading: false,
          url: activeLine.pageUrl,
          fallbackUrl: activeLine.fallbackUrl,
          error: msg,
        });
        setWebStreamState({ loading: false, sources: [], error: msg });
        return;
      }

      if (!forceRefresh) {
        const cached = readCachedJrskanStream(activeLine.steamId, activeLine.playPath);
        if (cached && cached.ok && cached.url && !cached.offline) {
          const cachedUrl = cached.url;
          setWebResolveState({
            loading: false,
            url: cached.pageUrl || activeLine.pageUrl,
            fallbackUrl: activeLine.fallbackUrl,
            via: 'cache',
          });
          setWebStreamState(prev =>
            !prev.loading && prev.sources.length === 1 && prev.sources[0].url === cachedUrl
              ? prev
              : {
                  loading: false,
                  sources: [
                    {
                      url: cachedUrl,
                      type: 'hls',
                      quality: 0,
                      line: activeLine.label,
                      headers: cached.headers ?? {},
                    },
                  ],
                  expires: cached.expiresAt,
                },
          );
          return;
        }
      }

      let cancelled = false;
      triedJrskanKeysRef.current.add(activeLine.key);
      setWebResolveState({
        loading: true,
        url: activeLine.pageUrl,
        fallbackUrl: activeLine.fallbackUrl,
      });
      setWebStreamState({ loading: true, sources: [] });

      void sportsApi
        .resolveJrskanStream(activeLine.steamId, activeLine.playPath, { force: forceRefresh })
        .then(res => {
          if (cancelled) return;
          if (res.ok && res.url && !res.offline) {
            const resolvedUrl = res.url;
            setWebResolveState({
              loading: false,
              url: res.pageUrl || activeLine.pageUrl,
              fallbackUrl: activeLine.fallbackUrl,
              via: res.cached ? 'cache' : 'direct',
            });
            setWebStreamState(prev =>
              !forceRefresh &&
              !prev.loading &&
              prev.sources.length === 1 &&
              prev.sources[0].url === resolvedUrl
                ? prev
                : {
                    loading: false,
                    sources: [
                      {
                        url: resolvedUrl,
                        type: 'hls',
                        quality: 0,
                        line: activeLine.label,
                        headers: res.headers ?? {},
                      },
                    ],
                    expires: res.expiresAt,
                  },
            );
            return;
          }

          if (!forceRefresh && !userSelectedLineRef.current) {
            const nextJrskan = linesRef.current.find(
              l =>
                l.kind === 'web' &&
                l.provider === 'jrskan' &&
                l.directPlayable &&
                Boolean(l.playPath) &&
                !triedJrskanKeysRef.current.has(l.key),
            );
            if (nextJrskan) {
              setSelectedLineKey(nextJrskan.key);
              return;
            }
          }

          const errMsg = res.offline
            ? '当前 JRS 信号暂未开播或已离线，请切换其他线路'
            : res.error || 'JRS 直播流解析失败';
          setWebResolveState({
            loading: false,
            url: res.pageUrl || activeLine.pageUrl,
            fallbackUrl: activeLine.fallbackUrl,
            error: errMsg,
          });
          setWebStreamState({ loading: false, sources: [], error: errMsg });
        })
        .catch(err => {
          if (cancelled) return;
          if (!forceRefresh && !userSelectedLineRef.current) {
            const nextJrskan = linesRef.current.find(
              l =>
                l.kind === 'web' &&
                l.provider === 'jrskan' &&
                l.directPlayable &&
                Boolean(l.playPath) &&
                !triedJrskanKeysRef.current.has(l.key),
            );
            if (nextJrskan) {
              setSelectedLineKey(nextJrskan.key);
              return;
            }
          }
          const msg = err instanceof Error ? err.message : '解析 JRS 直播流失败';
          setWebResolveState({
            loading: false,
            url: activeLine.pageUrl,
            fallbackUrl: activeLine.fallbackUrl,
            error: msg,
          });
          setWebStreamState({ loading: false, sources: [], error: msg });
        });

      return () => {
        cancelled = true;
      };
    }

    // 90zhibo / wikisport 分支：同步命中浏览器缓存，第 0 帧直接挂载 LivePlayer，完全跳过 loading 闪烁
    if (!forceRefresh) {
      const hit = readCachedSportsWebSignal(activeLine.rawId);
      if (hit && hit.ok && hit.urls.length > 0) {
        const nextSources = buildWikisportSources(hit.urls);
        setWebResolveState({
          loading: false,
          url: hit.browseUrl,
          fallbackUrl: hit.fallbackUrl,
          via: hit.via,
        });
        setWebStreamState(prev =>
          !prev.loading &&
          prev.sources.length === nextSources.length &&
          prev.sources.every((s, idx) => s.url === nextSources[idx]?.url)
            ? prev
            : {
                loading: false,
                sources: nextSources,
                expires: hit.expires,
              },
        );
        return;
      }
    }

    let cancelled = false;
    setWebResolveState({
      loading: true,
      url: '',
      fallbackUrl: activeLine.fallbackUrl,
    });
    setWebStreamState({ loading: true, sources: [] });

    void resolveSportsWebSignal(activeLine.rawId, {
      baseUrl: activeZhibo90BaseUrl,
      relayUrl: activeZhibo90RelayUrl,
      canUseExtension: activeZhibo90CanExt,
      fallbackUrl: activeLine.fallbackUrl,
      forceRefresh,
    })
      .then(res => {
        if (cancelled) return;
        setWebResolveState({
          loading: false,
          url: res.browseUrl || activeLine.fallbackUrl,
          fallbackUrl: res.fallbackUrl || activeLine.fallbackUrl,
          via: res.via,
          error: res.ok ? undefined : res.error,
        });
        setWebStreamState({
          loading: false,
          sources: res.ok ? buildWikisportSources(res.urls) : [],
          error: res.ok ? undefined : res.error,
          expires: res.expires,
        });
      })
      .catch(err => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : '解析站内直播流失败';
        setWebResolveState({
          loading: false,
          url: activeLine.fallbackUrl,
          fallbackUrl: activeLine.fallbackUrl,
          error: msg,
        });
        setWebStreamState({
          loading: false,
          sources: [],
          error: msg,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeLine?.key,
    activeLine?.kind,
    iframeReloadSeq,
    activeZhibo90CanExt,
    activeZhibo90BaseUrl,
    activeZhibo90RelayUrl,
    activeJrskanMissingError,
  ]);

  // 主画面开始流畅播放后，静默预热相邻的 2 路 90zhibo 外链信号，切换信号 1 -> 信号 2 实现 0ms 秒切
  useEffect(() => {
    if (playerState !== 'playing') return;
    const siblingWebLines = lines.filter(
      (l): l is Extract<WatchLine, { kind: 'web'; provider: '90zhibo' }> =>
        l.kind === 'web' && l.provider === '90zhibo' && l.key !== activeLine?.key,
    );
    if (siblingWebLines.length === 0) return;
    const cfg = siblingQuery.data?.configSummary;
    const timer = window.setTimeout(() => {
      for (const sig of siblingWebLines.slice(0, 2)) {
        prefetchSportsWebSignal(sig.rawId, {
          baseUrl: cfg?.zhibo90BaseUrl,
          relayUrl: cfg?.relayUrl,
          canUseExtension: extInstalled && !extNeedsUpdate,
        });
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    playerState,
    lines,
    activeLine?.key,
    siblingQuery.data?.configSummary?.zhibo90BaseUrl,
    siblingQuery.data?.configSummary?.relayUrl,
    extInstalled,
    extNeedsUpdate,
  ]);

  // 当选中「解说房」时，复用现有 liveApi.resolveRoom 拉取播放流
  const resolveRoomQuery = useQuery({
    queryKey: [
      'sports',
      'watch-resolve',
      activeLine?.kind,
      activeLine?.kind === 'room'
        ? `${activeLine.room.platform}:${activeLine.room.roomId}`
        : '',
      activeLine?.kind === 'room' ? roomQuality : undefined,
      activeLine?.kind === 'room' ? roomLine : '',
    ],
    queryFn: () => {
      if (!activeLine || activeLine.kind !== 'room') return null;
      return liveApi.resolveRoom(
        activeLine.room.platform,
        activeLine.room.roomId,
        roomQuality,
        roomLine || undefined,
      );
    },
    enabled: Boolean(activeLine && activeLine.kind === 'room'),
    staleTime: 20_000,
    retry: 1,
  });

  useEffect(() => {
    setActiveSubSourceIdx(0);
    setRoomQuality(undefined);
    setRoomLine('');
    setPaused(false);
    setForceEmbedIframe(false);
    setCopiedWebUrl(false);
    setActivePopover(null);
  }, [activeLine?.key]);

  // 订阅实时弹幕（当前选解说房则直接跟该房，否则可挂载检索到的第一个在播解说房），同步推入右侧聊天与画内 Canvas 弹幕
  const activeDanmakuTarget = useMemo(() => {
    if (activeLine?.kind === 'room') return activeLine.room;
    if (danmakuRoom) return danmakuRoom;
    const firstRoom = (roomsQuery.data?.items || []).find(r => r.isLive);
    return firstRoom || null;
  }, [activeLine, danmakuRoom, roomsQuery.data?.items]);

  useEffect(() => {
    danmakuOverlayRef.current?.clear();
    if (!activeDanmakuTarget) {
      setDanmakuItems([]);
      return;
    }
    setDanmakuItems([]);
    const close = subscribeLiveDanmaku(
      activeDanmakuTarget.platform,
      activeDanmakuTarget.roomId,
      ev => {
        if (ev.type === 'message' || ev.type === 'superchat') {
          setDanmakuItems(prev => [...prev.slice(-79), ev]);
          danmakuOverlayRef.current?.push({
            text: ev.text,
            segments: ev.segments,
            color: ev.color,
            isSuperchat: ev.type === 'superchat',
            price: ev.price,
          });
        }
      },
    );
    return () => close();
  }, [activeDanmakuTarget?.platform, activeDanmakuTarget?.roomId]);

  // 每秒计算直播边缘延迟（与网络直播间一致）
  useEffect(() => {
    const timer = window.setInterval(() => {
      const video = playerRef.current?.getVideo();
      const ranges = playerRef.current?.getBufferedRanges() ?? [];
      if (video && ranges.length > 0 && !video.paused) {
        const edge = ranges[ranges.length - 1][1];
        const lag = Math.max(0, edge - video.currentTime);
        setLatencySec(Number.isFinite(lag) ? lag : null);
      } else {
        setLatencySec(null);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 点击外部或 Esc 关闭浮层/移动端抽屉（捕获阶段拦截 Esc，避免网页全屏下先退出全屏）
  useEffect(() => {
    if (!activePopover && !mobileSheetOpen && !linePickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (activePopover && hudPopRootRef.current && !hudPopRootRef.current.contains(target)) {
        setActivePopover(null);
      }
      if (linePickerOpen && linePickerRef.current && !linePickerRef.current.contains(target)) {
        setLinePickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setActivePopover(null);
        setLinePickerOpen(false);
        setMobileSheetOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [activePopover, linePickerOpen, mobileSheetOpen]);

  // 跟踪系统全屏状态
  useEffect(() => {
    const getFsElement = () =>
      document.fullscreenElement ||
      (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ||
      null;
    const onFsChange = () => {
      const fs = Boolean(getFsElement());
      setIsFullscreen(fs);
      if (fs) {
        setLinePickerOpen(false);
        setMobileSheetOpen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  const resolvedRoomData = resolveRoomQuery.data;
  const resolvedSources = resolvedRoomData?.sources || [];
  const isPlayingWebHls = activeLine?.kind === 'web' && webStreamState.sources.length > 0;
  const isPlayingIframe = activeLine?.kind === 'web' && !isPlayingWebHls && forceEmbedIframe;
  const activeVideoSources =
    activeLine?.kind === 'web' ? webStreamState.sources : resolvedSources;
  const hasVideoPlayer = Boolean(
    activeLine &&
      !isPlayingIframe &&
      (activeLine.kind === 'web'
        ? !webResolveState.loading && !webStreamState.loading && webStreamState.sources.length > 0
        : !resolveRoomQuery.isLoading && resolvedSources.length > 0),
  );

  const pinnedHud =
    paused ||
    playerState !== 'playing' ||
    activePopover !== null ||
    dmPopoverOpen ||
    mobileSheetOpen;

  const revealHud = useCallback(
    (autoHideMs = 2800) => {
      setHudVisible(true);
      if (hudHideTimerRef.current !== null) {
        window.clearTimeout(hudHideTimerRef.current);
        hudHideTimerRef.current = null;
      }
      if (!pinnedHud) {
        hudHideTimerRef.current = window.setTimeout(() => {
          setHudVisible(false);
          hudHideTimerRef.current = null;
        }, autoHideMs);
      }
    },
    [pinnedHud],
  );

  useEffect(() => {
    if (pinnedHud) {
      setHudVisible(true);
      if (hudHideTimerRef.current !== null) {
        window.clearTimeout(hudHideTimerRef.current);
        hudHideTimerRef.current = null;
      }
    } else {
      revealHud(2600);
    }
    return () => {
      if (hudHideTimerRef.current !== null) {
        window.clearTimeout(hudHideTimerRef.current);
        hudHideTimerRef.current = null;
      }
    };
  }, [pinnedHud, revealHud]);

  const webFs = useMobileLandscapeFullscreen({
    onEnter: () => {
      setMobileSheetOpen(false);
      setLinePickerOpen(false);
      revealHud(3600);
    },
    onExit: () => revealHud(2600),
  });
  const isWebFullscreen = webFs.active && !isFullscreen;
  const isAnyFullscreen = isFullscreen || webFs.active;

  // 非网页全屏态打开上弹线路面板时动态跟踪舞台高度，确保在手机/平板/小窗下绝不越界裁切
  useEffect(() => {
    if (!linePickerOpen || isWebFullscreen) {
      setStageHeightPx(null);
      return;
    }
    const el = stageContainerRef.current;
    if (!el) return;
    const sync = () => {
      const h = el.clientHeight;
      setStageHeightPx(h > 40 ? h : null);
    };
    sync();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(sync);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', sync, { passive: true });
    return () => window.removeEventListener('resize', sync);
  }, [linePickerOpen, isWebFullscreen]);
  const showWebFsSide = isWebFullscreen && !webFs.isRotated && webFsSideOpen;
  const activeSource =
    activeVideoSources[Math.min(activeSubSourceIdx, Math.max(0, activeVideoSources.length - 1))] ??
    activeVideoSources[0];
  const iosFallback = useIosLiveFallback({
    playbackKey: `${matchId}:${activeLine?.key}`,
    source: hasVideoPlayer ? activeSource : undefined,
    stageRef: stageContainerRef,
    showToast,
    isWebFullscreen,
    rotationDeg: webFs.rotationDeg,
  });
  const iosPlayer = iosFallback?.iosPlayer;

  const effectiveStageStyle = useMemo<CSSProperties | undefined>(() => {
    if (!isWebFullscreen) return undefined;
    if (webFs.isRotated) return webFs.stageStyle;
    return {
      ...webFs.stageStyle,
      ...(showWebFsSide
        ? {
            right: '344px',
            width: 'calc(100vw - 344px)',
          }
        : {}),
      transition:
        'width 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out',
    };
  }, [isWebFullscreen, showWebFsSide, webFs.isRotated, webFs.stageStyle]);

  const handleWebFullscreen = useCallback(() => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (typeof doc.exitFullscreen === 'function') {
        void doc.exitFullscreen().catch(() => {});
      } else {
        void doc.webkitExitFullscreen?.();
      }
      if (!webFs.active) {
        webFs.enter();
      }
      return;
    }
    webFs.toggle();
  }, [webFs]);

  const handleFullscreen = useCallback(() => {
    const el = stageContainerRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
      | null;
    if (!el) return;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const orientation = (
      screen as Screen & {
        orientation?: { unlock?: () => void };
      }
    ).orientation;
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (typeof doc.exitFullscreen === 'function') {
        void doc.exitFullscreen().catch(() => {});
      } else {
        void doc.webkitExitFullscreen?.();
      }
      try {
        orientation?.unlock?.();
      } catch {
        // ignore
      }
      return;
    }
    if (isMobileDevice()) {
      webFs.toggle();
      return;
    }
    if (typeof el.requestFullscreen === 'function') {
      if (webFs.active) {
        webFs.exit();
      }
      void el.requestFullscreen().catch(() => {
        webFs.enter();
      });
      return;
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      if (webFs.active) {
        webFs.exit();
      }
      try {
        void Promise.resolve(el.webkitRequestFullscreen()).catch(() => {
          webFs.enter();
        });
      } catch {
        webFs.enter();
      }
      return;
    }
    webFs.toggle();
  }, [webFs]);

  // 画中画小窗（支持 Document PiP 带弹幕置顶 / Desktop 原生小窗 / 标准 Video PiP，与网络直播间一致）
  const {
    isPip,
    pipMode,
    canPip,
    pipWindow,
    pipHudContainer,
    togglePip: rawTogglePip,
    exitPip,
  } = useDanmakuPip({
    mediaHostRef: liveMediaHostRef,
    mediaSlotRef: liveMediaSlotRef,
    getVideo: () => playerRef.current?.getVideo() ?? null,
    getDanmakuCanvas: () => danmakuOverlayRef.current?.getCanvas() ?? null,
    onCompositeTick: now => danmakuOverlayRef.current?.stepFrame(now),
    onRemotePlay: () => setPaused(false),
    onRemotePause: () => setPaused(true),
    title: match ? `${match.title}${activeLine ? ` · ${activeLine.label}` : ''}` : '体育直播',
    disabled: !hasVideoPlayer,
    onNotice: msg => showToast(msg),
  });

  const handleTogglePip = useCallback(() => {
    if (!isPip && webFs.active) {
      webFs.exit();
    }
    if (iosPlayer) {
      void iosPlayer.togglePiP?.().catch(() => {});
    } else {
      void rawTogglePip();
    }
  }, [iosPlayer, isPip, rawTogglePip, webFs]);

  const triggerForceRefreshWebLine = useCallback(
    (line: Extract<WatchLine, { kind: 'web' }>) => {
      if (line.provider === 'jrskan') {
        if (line.playPath) {
          invalidateJrskanStreamCache(line.steamId, line.playPath);
          forceRefreshWebRef.current = true;
          setIframeReloadSeq(s => s + 1);
        } else {
          invalidateJrskanStreamCache(line.steamId);
          void jrskanChannelsQuery.refetch();
        }
      } else {
        invalidateSportsWebSignalCache(line.rawId);
        forceRefreshWebRef.current = true;
        setIframeReloadSeq(s => s + 1);
      }
    },
    [jrskanChannelsQuery],
  );

  // 统一「刷新流」按钮：合并原重连流与刷新线路，一键追帧并在断流时自动刷新 token
  const handleRefreshStream = useCallback(() => {
    setReloading(true);
    setPaused(false);
    if (activeLine?.kind === 'web') {
      const expiresMs =
        typeof webStreamState.expires === 'number'
          ? webStreamState.expires < 1e12
            ? webStreamState.expires * 1000
            : webStreamState.expires
          : undefined;
      const nearExpiry = Boolean(expiresMs && Date.now() >= expiresMs - 15_000);
      if (webStreamState.sources.length > 0 && playerState !== 'error' && !nearExpiry) {
        playerRef.current?.reload();
      } else {
        triggerForceRefreshWebLine(activeLine);
      }
      window.setTimeout(() => setReloading(false), 500);
    } else {
      playerRef.current?.reload();
      void resolveRoomQuery.refetch().finally(() => {
        window.setTimeout(() => setReloading(false), 500);
      });
    }
    showToast('已刷新直播流并对齐最新画面');
  }, [
    activeLine,
    playerState,
    resolveRoomQuery,
    showToast,
    triggerForceRefreshWebLine,
    webStreamState.expires,
    webStreamState.sources.length,
  ]);

  const handleSelectWatchLine = useCallback(
    (line: WatchLine) => {
      userSelectedLineRef.current = true;
      setSelectedLineKey(line.key);
      setLinePickerOpen(false);
      showToast(`已切换线路：${line.label}`);
    },
    [showToast],
  );

  const handleStepWatchLine = useCallback(
    (delta: -1 | 1) => {
      if (lines.length <= 1) return;
      const currentIdx = activeLine ? lines.findIndex(l => l.key === activeLine.key) : -1;
      const nextIdx =
        currentIdx < 0
          ? delta > 0
            ? 0
            : lines.length - 1
          : (currentIdx + delta + lines.length) % lines.length;
      const nextLine = lines[nextIdx];
      if (!nextLine) return;
      userSelectedLineRef.current = true;
      setSelectedLineKey(nextLine.key);
      showToast(`已切换线路：${nextLine.label}`);
    },
    [activeLine, lines, showToast],
  );

  // 快捷键（与网络直播间一致，额外支持 L 键切换直播线路面板）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === ' ') {
        if (!hasVideoPlayer) return;
        e.preventDefault();
        setPaused(p => !p);
        revealHud();
      } else if (key === 'm') {
        if (!hasVideoPlayer) return;
        setMuted(m => !m);
        revealHud();
      } else if (key === 'f') {
        handleFullscreen();
      } else if (key === 'w') {
        if (!isPip) handleWebFullscreen();
      } else if (key === 't') {
        if (isWebFullscreen && !webFs.isRotated) {
          setWebFsSideOpen(v => !v);
        } else {
          setTheaterMode(v => !v);
        }
      } else if (key === 'd' && activeDanmakuTarget) {
        setShowStageDanmaku(v => !v);
        revealHud();
      } else if (key === 'p' && canPip && hasVideoPlayer) {
        e.preventDefault();
        void handleTogglePip();
      } else if (key === 'l') {
        if (
          isFullscreen ||
          webFs.isRotated ||
          (lines.length === 0 && !waitingForJrskanChannels)
        ) {
          return;
        }
        e.preventDefault();
        setActivePopover(null);
        setLinePickerOpen(v => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeDanmakuTarget,
    canPip,
    handleFullscreen,
    handleTogglePip,
    handleWebFullscreen,
    hasVideoPlayer,
    isFullscreen,
    isPip,
    isWebFullscreen,
    lines.length,
    revealHud,
    waitingForJrskanChannels,
    webFs.isRotated,
  ]);

  // 组装 HUD 画质与子线路选项（与网络直播间一致）
  const hudQualities = useMemo<LiveHudOption[]>(() => {
    if (activeLine?.kind !== 'room') return [];
    return (resolvedRoomData?.qualities ?? []).map(q => ({
      value: String(q.value),
      label: q.label,
    }));
  }, [activeLine?.kind, resolvedRoomData?.qualities]);

  const selectedQualityValue = useMemo(() => {
    if (activeLine?.kind !== 'room') return undefined;
    const q = roomQuality ?? resolvedRoomData?.requestedQuality;
    return q !== undefined ? String(q) : hudQualities[0]?.value;
  }, [activeLine?.kind, roomQuality, resolvedRoomData?.requestedQuality, hudQualities]);

  const hudLines = useMemo<LiveHudOption[]>(() => {
    if (activeLine?.kind === 'room' && activeLine.room.platform === 'douyu' && resolvedRoomData?.lines?.length) {
      return resolvedRoomData.lines.map(l => ({ value: l.value, label: l.label }));
    }
    if (activeLine?.kind !== 'web' && resolvedRoomData?.lines && resolvedRoomData.lines.length > 1) {
      return resolvedRoomData.lines.map(l => ({ value: l.value, label: l.label }));
    }
    return activeVideoSources.map((src, idx) => ({
      value: String(idx),
      label: src.line || (idx === 0 ? '主线' : `备线 ${idx}`),
    }));
  }, [activeLine, activeVideoSources, resolvedRoomData?.lines]);

  const selectedLineValue = useMemo(() => {
    if (activeLine?.kind === 'room' && activeLine.room.platform === 'douyu') {
      return roomLine || resolvedRoomData?.line || hudLines[0]?.value || '';
    }
    return String(Math.min(activeSubSourceIdx, Math.max(0, activeVideoSources.length - 1)));
  }, [
    activeLine,
    activeSubSourceIdx,
    activeVideoSources.length,
    hudLines,
    resolvedRoomData?.line,
    roomLine,
  ]);

  const handleSelectQuality = useCallback(
    (val: string, label: string) => {
      setRoomQuality(Number(val));
      setActiveSubSourceIdx(0);
      showToast(`已切换画质：${label}`);
    },
    [showToast],
  );

  const handleSelectSubLine = useCallback(
    (val: string, label: string) => {
      if (activeLine?.kind === 'room' && activeLine.room.platform === 'douyu') {
        setRoomLine(val);
      } else {
        setActiveSubSourceIdx(Number(val));
      }
      showToast(`已切换线路：${label}`);
    },
    [activeLine, showToast],
  );

  if (!match && matchQuery.isLoading) {
    return (
      <LiveShell fullBleed hideSubbarOnMobile>
        <div className="flex flex-col items-center justify-center gap-2 py-24 text-zinc-400">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
          <span className="text-xs">正在进入比赛直播间…</span>
        </div>
      </LiveShell>
    );
  }

  if (!match) {
    return (
      <LiveShell fullBleed>
        <div className="mx-auto max-w-lg px-4 py-20 text-center">
          <p className="text-sm font-medium text-zinc-200">未找到该场比赛</p>
          <p className="mt-1.5 text-xs text-zinc-500">赛程可能已刷新或过期，请返回体育大厅重新选择。</p>
          <button
            type="button"
            onClick={() => navigate('/live/sports')}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回体育赛程大厅
          </button>
        </div>
      </LiveShell>
    );
  }

  const sp = SPORT_LABEL_MAP[match.sport] || SPORT_LABEL_MAP.other;
  const webResolveError = webStreamState.error || webResolveState.error;
  const effectiveHudVisible = hudVisible || pinnedHud;
  const hasDanmaku = Boolean(activeDanmakuTarget);
  const mobileFullscreenActive = isMobileDevice() && isWebFullscreen;
  const activeWebExternalUrl =
    activeLine?.kind === 'web'
      ? activeLine.provider === 'jrskan'
        ? webResolveState.url || activeLine.pageUrl || sportsApi.getGoUrl(activeLine.steamId, 'jrskan')
        : webResolveState.url || sportsApi.getGoUrl(activeLine.rawId, '90zhibo')
      : '';

  const isLineTriggerLoading =
    waitingForJrskanChannels ||
    webStreamState.loading ||
    (activeLine?.kind === 'room' && resolveRoomQuery.isLoading);

  const hasLineTriggerError =
    !isLineTriggerLoading &&
    (playerState === 'error' ||
      (activeLine?.kind === 'web' && !isPlayingWebHls && !isPlayingIframe && Boolean(webResolveError)) ||
      (activeLine?.kind === 'room' && !resolveRoomQuery.isLoading && resolvedSources.length === 0));

  const lineTriggerToneCls =
    activeLine?.kind === 'web' && activeLine.provider === 'jrskan'
      ? 'border-emerald-400/35 bg-emerald-400/10 text-emerald-100 hover:border-emerald-400/55 hover:bg-emerald-400/16'
      : activeLine?.kind === 'web' && activeLine.provider === '90zhibo'
        ? 'border-amber-400/35 bg-amber-400/10 text-amber-100 hover:border-amber-400/55 hover:bg-amber-400/16'
        : activeLine?.kind === 'room'
          ? 'border-sky-400/35 bg-sky-400/10 text-sky-100 hover:border-sky-400/55 hover:bg-sky-400/16'
          : waitingForJrskanChannels
            ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200 hover:border-emerald-400/45'
            : 'border-white/[0.08] bg-[#171a24] text-zinc-400';

  const lineTriggerDotCls = hasLineTriggerError
    ? 'bg-red-400'
    : activeLine?.kind === 'web' && activeLine.provider === 'jrskan'
      ? 'bg-emerald-400'
      : activeLine?.kind === 'web' && activeLine.provider === '90zhibo'
        ? 'bg-amber-400'
        : activeLine?.kind === 'room'
          ? 'bg-sky-400'
          : 'bg-zinc-500';

  return (
    <LiveShell
      fullBleed
      hideSubbarOnMobile
      leftSlot={
        <button
          type="button"
          onClick={() => navigate('/live/sports')}
          title="返回体育赛程大厅"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#171a24] px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/15 hover:bg-[#202433] hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>返回</span>
        </button>
      }
    >
      {/* 主区域：与网络直播间一致的一屏布局（左视频舞台 + 右 344px 侧栏） */}
      <div
        className={`pv-room-view mx-auto flex h-[100dvh] max-w-[1680px] flex-col overflow-hidden bg-[#08090c] sm:h-auto sm:overflow-visible lg:grid lg:h-[calc(100dvh-108px)] lg:min-h-[540px] lg:overflow-hidden ${
          theaterMode ? 'lg:grid-cols-1' : 'lg:grid-cols-[minmax(0,1fr)_344px]'
        }`}
      >
        {/* 左侧：一屏视频舞台（含统一磨砂播控 HUD） + 紧凑赛事信息与底部线路切换条 */}
        <section
          className={`flex shrink-0 flex-col bg-[#050608] lg:min-h-0 lg:min-w-0 lg:shrink ${
            theaterMode ? '' : 'border-b border-white/[0.08] lg:border-b-0 lg:border-r'
          }`}
        >
          {/* 手机竖屏顶部状态栏纯黑安全区 */}
          {!isAnyFullscreen && (
            <div aria-hidden="true" className="safe-top shrink-0 bg-[#050608] sm:hidden" />
          )}

          {/* 网页全屏沉浸黑幕 */}
          {isWebFullscreen && (
            <div
              aria-hidden="true"
              className={`fixed inset-0 z-[58] bg-black transition-opacity duration-200 ${
                webFs.entered && !webFs.leaving ? 'opacity-100' : 'opacity-0'
              }`}
            />
          )}

          {/* 播放舞台（与网络直播间结构 1:1 统一） */}
          <div
            ref={stageContainerRef}
            data-cinebox-player-stage="true"
            style={effectiveStageStyle}
            onMouseMove={() => revealHud(2800)}
            onMouseLeave={() => {
              if (!pinnedHud) setHudVisible(false);
            }}
            onClick={e => {
              const target = e.target as HTMLElement;
              if (e.detail > 0 && !isTvShell()) {
                target.closest('button')?.blur();
              }
              if (target.closest('[data-hud-interactive="true"]')) return;
              if (isMobileDevice()) {
                if (hudVisible && !pinnedHud) setHudVisible(false);
                else revealHud(3600);
              } else {
                revealHud(2800);
              }
            }}
            onDoubleClick={e => {
              const target = e.target as HTMLElement;
              if (target.closest('[data-hud-interactive="true"]')) return;
              if (!hasVideoPlayer && !isPlayingIframe) return;
              if (isWebFullscreen) {
                webFs.exit();
                return;
              }
              handleFullscreen();
            }}
            className={
              isWebFullscreen
                ? 'group overflow-hidden bg-[#050608] select-none'
                : 'cb-live-stage group relative aspect-video w-full shrink-0 overflow-hidden bg-[#050608] lg:aspect-auto lg:min-h-0 lg:flex-1'
            }
          >
            {/* 持久化媒体层容器（供 Document PiP / 桌面原生小窗零断流搬移） */}
            <div ref={liveMediaSlotRef} className="absolute inset-0">
              <div ref={liveMediaHostRef} className="relative h-full w-full overflow-hidden">
                {hasVideoPlayer && (
                  <LivePlayer
                    ref={playerRef}
                    sources={activeVideoSources}
                    activeSourceIndex={Math.min(
                      activeSubSourceIdx,
                      Math.max(0, activeVideoSources.length - 1),
                    )}
                    muted={muted}
                    volume={volume / 100}
                    paused={paused}
                    label={activeLine?.label}
                    autoFallbackTimeoutMs={12_000}
                    {...iosFallback}
                    className="h-full w-full"
                    onStateChange={state => setPlayerState(state)}
                    onActiveSourceChange={setActiveSubSourceIdx}
                    onRequestRefreshSources={() => {
                      if (activeLine?.kind === 'web') {
                        triggerForceRefreshWebLine(activeLine);
                      } else {
                        const next = iosPlayer && getNextDouyuLine(resolvedRoomData, roomLine);
                        if (next) setRoomLine(next);
                        else void resolveRoomQuery.refetch();
                      }
                    }}
                  />
                )}

                {/* Canvas 画内弹幕层（有在播解说房弹幕源时自动生效） */}
                {hasVideoPlayer && hasDanmaku && (
                  <LiveDanmakuOverlay
                    ref={danmakuOverlayRef}
                    enabled={showStageDanmaku}
                    settings={danmakuSettings}
                    topPadding={44}
                    pipActive={isPip}
                    pipWindow={pipWindow}
                  />
                )}
              </div>
            </div>

            {/* 非视频直连态覆盖层：加载 JRS / 无信号 / 解析中 / iframe / 外链直达面板 */}
            {!activeLine && waitingForJrskanChannels ? (
              <div className="relative z-10 flex h-full flex-col items-center justify-center gap-2 text-zinc-300">
                <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
                <span className="text-xs">正在加载 JRS 直播信号…</span>
              </div>
            ) : !activeLine ? (
              <div className="relative z-10 flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-zinc-400">
                <p className="text-sm font-medium text-zinc-200">该场次暂未匹配到现成直播信号</p>
                <p className="text-xs text-zinc-500">
                  可稍后刷新重试，或在体育大厅「源与通道」中检查 JRS 直播 / 90zhibo 配置。
                </p>
              </div>
            ) : activeLine.kind === 'web' && (webResolveState.loading || webStreamState.loading) ? (
              <div className="relative z-10 flex h-full flex-col items-center justify-center gap-2 text-zinc-300">
                <Loader2
                  className={`h-7 w-7 animate-spin ${
                    activeLine.provider === 'jrskan' ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                />
                <span className="text-xs">
                  {activeLine.provider === 'jrskan'
                    ? '正在解析 JRS 站内直连直播流…'
                    : webResolveState.loading
                      ? '正在实时解析最新直播地址…'
                      : '正在解析站内直连直播流…'}
                </span>
              </div>
            ) : isPlayingIframe ? (
              <iframe
                key={`${activeLine.key}-${iframeReloadSeq}-${activeWebExternalUrl}`}
                src={activeWebExternalUrl}
                title={`${match.title} - ${activeLine.label}`}
                className="relative z-10 h-full w-full border-0 bg-black"
                allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                allowFullScreen
                referrerPolicy="no-referrer-when-downgrade"
              />
            ) : activeLine.kind === 'web' && !isPlayingWebHls ? (
              <div
                data-hud-interactive="true"
                className="relative z-10 flex h-full flex-col items-center justify-center bg-gradient-to-b from-[#131826] via-[#0c101a] to-[#080a10] px-6 text-center"
              >
                <div className="mb-3 hidden h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/35 bg-amber-400/12 text-amber-300 shadow-lg shadow-amber-500/10 sm:flex">
                  <MonitorPlay className="h-6 w-6" />
                </div>
                <h3 className="text-sm font-semibold text-zinc-100 sm:text-base">
                  {match.title} · {activeLine.label}
                </h3>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-400">
                  暂时无法播放，可重试或在新标签页打开原站。
                </p>

                {webResolveError && (
                  <p className="mt-2 rounded-md border border-amber-400/25 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-200">
                    {webResolveError}
                  </p>
                )}

                <div className="mt-2 flex flex-wrap items-center justify-center gap-2 sm:mt-4">
                  <button
                    type="button"
                    onClick={() => triggerForceRefreshWebLine(activeLine)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>重试解析</span>
                  </button>

                  <a
                    href={activeWebExternalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.07] px-3.5 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/[0.12]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>新标签页直开</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => setForceEmbedIframe(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#141824] px-3 text-xs text-zinc-300 hover:bg-[#1c2233] hover:text-white"
                  >
                    <span>尝试站内嵌入</span>
                  </button>

                  <button
                    type="button"
                    onClick={async () => {
                      const target = webResolveState.url || activeLine.fallbackUrl;
                      await copyTextToClipboard(target);
                      setCopiedWebUrl(true);
                      setTimeout(() => setCopiedWebUrl(false), 2000);
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#141824] px-3 text-xs text-zinc-300 hover:bg-[#1c2233] hover:text-white"
                  >
                    {copiedWebUrl ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedWebUrl ? '已复制' : '复制链接'}</span>
                  </button>
                </div>
              </div>
            ) : activeLine.kind !== 'web' && resolveRoomQuery.isLoading ? (
              <div className="relative z-10 flex h-full flex-col items-center justify-center gap-2 text-zinc-300">
                <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
                <span className="text-xs">正在连接 {activeLine.label} 直播流…</span>
              </div>
            ) : activeLine.kind !== 'web' && resolvedSources.length === 0 ? (
              <div
                data-hud-interactive="true"
                className="relative z-10 flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-zinc-400"
              >
                <p className="text-sm text-zinc-200">
                  {resolveRoomQuery.error instanceof Error
                    ? resolveRoomQuery.error.message
                    : '该线路暂无可用直播流'}
                </p>
                <button
                  type="button"
                  onClick={() => void resolveRoomQuery.refetch()}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重试解析
                </button>
              </div>
            ) : null}

            {/* Document PiP 开启时在主窗口展示置顶小窗占位引导 */}
            {pipMode === 'document' && (
              <PipStagePlaceholder
                danmakuEnabled={hasDanmaku && showStageDanmaku}
                onReturnToMain={() => void exitPip()}
              />
            )}

            {/* Document PiP / CineBox Desktop 原生置顶小窗内的精简直播播控 */}
            {(pipMode === 'document' || pipMode === 'desktop-mini') &&
              pipHudContainer &&
              createPortal(
                <PipMiniHud
                  kind="live"
                  title={match.title}
                  paused={paused}
                  muted={muted}
                  volume={volume / 100}
                  danmakuEnabled={hasDanmaku && showStageDanmaku}
                  pipWindow={pipWindow}
                  desktopMini={pipMode === 'desktop-mini'}
                  isLive
                  reloading={reloading}
                  onTogglePlay={() => setPaused(p => !p)}
                  onToggleMute={() => setMuted(m => !m)}
                  onVolumeChange={v01 => {
                    const pct = Math.round(v01 * 100);
                    setVolume(pct);
                    if (pct > 0 && muted) setMuted(false);
                    if (pct === 0 && !muted) setMuted(true);
                  }}
                  onToggleDanmaku={hasDanmaku ? () => setShowStageDanmaku(v => !v) : undefined}
                  onRefreshStream={handleRefreshStream}
                  onExitPip={() => void exitPip()}
                />,
                pipHudContainer,
              )}

            {/* 顶部轻浮状态条（与网络直播间一致） */}
            {(hasVideoPlayer || isPlayingIframe) && (
              <div
                style={isWebFullscreen ? webFs.safePaddingStyle.topBar : undefined}
                className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/75 via-black/25 to-transparent pb-5 transition-opacity duration-200 sm:pb-6 ${
                  isWebFullscreen ? '' : 'px-2.5 pt-2 sm:px-4 sm:pt-3'
                } ${isPlayingIframe || effectiveHudVisible ? 'opacity-100' : 'opacity-0'}`}
              >
                <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    data-hud-interactive="true"
                    onClick={() => {
                      if (isWebFullscreen) {
                        webFs.exit();
                      } else if (isFullscreen) {
                        handleFullscreen();
                      } else {
                        navigate('/live/sports');
                      }
                    }}
                    aria-label={
                      isAnyFullscreen
                        ? isWebFullscreen
                          ? '退出网页全屏'
                          : '退出全屏'
                        : '返回体育赛程'
                    }
                    className={`h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/12 bg-[#0a0c10]/65 text-zinc-100 backdrop-blur-md transition-colors hover:bg-white/15 ${
                      isAnyFullscreen ? 'inline-flex' : 'inline-flex md:hidden'
                    } ${isPlayingIframe || effectiveHudVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}
                  >
                    <ArrowLeft className="h-4 w-4" strokeWidth={2} />
                  </button>

                  <div className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-white/12 bg-[#0a0c10]/65 px-2.5 py-1 text-[11px] text-zinc-100 backdrop-blur-md">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        playerState === 'playing' || isPlayingIframe
                          ? 'bg-red-500 shadow-[0_0_0_3px_rgba(239,68,68,0.28)]'
                          : 'bg-amber-400'
                      }`}
                    />
                    <span className="font-mono font-semibold tracking-wide">
                      {playerState === 'playing' || isPlayingIframe ? 'LIVE' : 'LOADING'}
                    </span>
                    <span className="hidden text-white/25 sm:inline">|</span>
                    <span className="hidden truncate text-zinc-200 sm:inline">{match.title}</span>
                    {match.score && (
                      <>
                        <span className="text-white/25">·</span>
                        <span className="shrink-0 font-mono font-bold tabular-nums text-rose-200">
                          {match.score.homeScore}:{match.score.awayScore}
                        </span>
                      </>
                    )}
                    {activeSource?.type && (
                      <>
                        <span className="hidden text-white/25 sm:inline">·</span>
                        <span className="hidden font-mono uppercase text-zinc-300 sm:inline">
                          {activeSource.type}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {webFs.isRotated && (
                    <button
                      type="button"
                      data-hud-interactive="true"
                      onClick={() => {
                        webFs.flipOrientation();
                        revealHud(3600);
                      }}
                      title="翻转横屏方向"
                      aria-label="翻转横屏方向"
                      className={`inline-flex h-8 items-center gap-1 rounded-full border border-white/14 bg-[#0a0c10]/70 px-2.5 text-[11px] font-medium text-zinc-100 backdrop-blur-md transition-colors hover:bg-white/15 ${
                        effectiveHudVisible ? 'pointer-events-auto' : 'pointer-events-none'
                      }`}
                    >
                      <RotateCw className="h-3.5 w-3.5" strokeWidth={1.8} />
                      <span>翻转</span>
                    </button>
                  )}

                  {isPlayingIframe && (
                    <div
                      data-hud-interactive="true"
                      className="pointer-events-auto flex items-center gap-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => setForceEmbedIframe(false)}
                        className="inline-flex h-8 items-center rounded-lg border border-white/14 bg-[#0a0c10]/75 px-2.5 text-xs text-zinc-200 backdrop-blur-md hover:bg-white/15"
                      >
                        退出嵌入
                      </button>
                      <button
                        type="button"
                        onClick={handleWebFullscreen}
                        title={isWebFullscreen ? '退出网页全屏 (W)' : '网页全屏 (W)'}
                        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/14 bg-[#0a0c10]/75 backdrop-blur-md hover:bg-white/15 ${
                          isWebFullscreen ? 'text-amber-300' : 'text-zinc-100'
                        }`}
                      >
                        <Monitor className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={handleFullscreen}
                        title={isFullscreen || mobileFullscreenActive ? '退出全屏 (F)' : '全屏 (F)'}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/14 bg-[#0a0c10]/75 text-zinc-100 backdrop-blur-md hover:bg-white/15"
                      >
                        {isFullscreen || mobileFullscreenActive ? (
                          <Minimize2 className="h-4 w-4" />
                        ) : (
                          <Maximize2 className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  )}

                  {theaterMode && !isAnyFullscreen && !isPlayingIframe && (
                    <button
                      type="button"
                      data-hud-interactive="true"
                      onClick={() => setTheaterMode(false)}
                      className="pointer-events-auto hidden items-center gap-1.5 rounded-lg border border-white/14 bg-[#0a0c10]/70 px-2.5 py-1 text-xs font-medium text-zinc-100 backdrop-blur-md transition-colors hover:border-white/25 hover:bg-[#171a24]/90 lg:inline-flex"
                    >
                      <PanelRightOpen className="h-3.5 w-3.5 text-amber-300" strokeWidth={1.7} />
                      <span>展开侧栏</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 网页全屏态：右侧边缘展开/收起侧栏拉手（与网络直播间一致） */}
            {isWebFullscreen && !webFs.isRotated && (
              <button
                type="button"
                data-hud-interactive="true"
                onClick={e => {
                  e.stopPropagation();
                  setWebFsSideOpen(v => !v);
                }}
                onDoubleClick={e => e.stopPropagation()}
                aria-label={webFsSideOpen ? '收起右侧赛况栏' : '展开右侧赛况栏'}
                title={webFsSideOpen ? '收起右侧赛况栏 (T)' : '展开右侧赛况栏 (T)'}
                className={`group/tab absolute right-0 top-1/2 z-30 hidden h-20 w-5 -translate-y-1/2 items-center justify-center rounded-l-xl border border-r-0 border-white/14 bg-[#10121a]/75 text-zinc-300 shadow-lg backdrop-blur-md transition-all duration-200 hover:w-6 hover:border-amber-400/45 hover:bg-[#171a24]/95 hover:text-amber-300 md:flex ${
                  effectiveHudVisible || webFsSideOpen ? 'opacity-100' : 'opacity-30 hover:opacity-100'
                }`}
              >
                {webFsSideOpen ? (
                  <ChevronsRight className="h-3.5 w-3.5" strokeWidth={2} />
                ) : (
                  <ChevronsLeft className="h-3.5 w-3.5" strokeWidth={2} />
                )}
              </button>
            )}

            {/* 底部悬浮磨砂播控 HUD（与网络直播间 1:1 共用 LivePlayerHud） */}
            {hasVideoPlayer && (
              <LivePlayerHud
                popRootRef={hudPopRootRef}
                visible={effectiveHudVisible}
                isWebFullscreen={isWebFullscreen}
                isFullscreen={isFullscreen}
                isAnyFullscreen={isAnyFullscreen}
                isRotated={webFs.isRotated}
                bottomSafeStyle={webFs.safePaddingStyle.bottomBar}
                paused={paused}
                onTogglePaused={() => setPaused(p => !p)}
                reloading={reloading}
                onRefreshStream={handleRefreshStream}
                playerState={playerState}
                latencySec={latencySec}
                muted={muted}
                volume={volume}
                onToggleMuted={() => setMuted(m => !m)}
                onVolumeChange={v => {
                  setVolume(v);
                  if (v > 0 && muted) setMuted(false);
                }}
                danmakuAvailable={hasDanmaku}
                showStageDanmaku={showStageDanmaku}
                onToggleStageDanmaku={() => setShowStageDanmaku(v => !v)}
                danmakuSettings={danmakuSettings}
                onChangeDanmakuSettings={updateDanmakuSettings}
                onResetDanmakuSettings={resetDanmakuSettings}
                onDanmakuPopoverOpenChange={setDmPopoverOpen}
                qualities={hudQualities}
                selectedQuality={selectedQualityValue}
                onSelectQuality={handleSelectQuality}
                lines={hudLines}
                selectedLine={selectedLineValue}
                onSelectLine={handleSelectSubLine}
                activePopover={activePopover}
                onActivePopoverChange={next => {
                  setActivePopover(next);
                  if (next) setLinePickerOpen(false);
                }}
                theaterMode={theaterMode}
                webFsSideOpen={webFsSideOpen}
                sidebarLabel="赛况栏"
                onToggleSidebar={() => {
                  if (isWebFullscreen && !webFs.isRotated) {
                    setWebFsSideOpen(v => !v);
                  } else {
                    setTheaterMode(v => !v);
                  }
                }}
                canPip={canPip}
                isPip={isPip}
                onTogglePip={handleTogglePip}
                onToggleWebFullscreen={handleWebFullscreen}
                onToggleFullscreen={handleFullscreen}
                onOpenMobileSheet={() => setMobileSheetOpen(true)}
              />
            )}
          </div>

          {/* 紧凑赛事信息条 + 底部线路切换器与上弹分组网格面板 */}
          <div
            ref={linePickerRef}
            className="pv-room-caption relative flex shrink-0 flex-col items-stretch gap-2 border-t border-white/[0.08] bg-[#0f1117] px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4 sm:py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-amber-400/35 bg-amber-400/10 text-base sm:h-10 sm:w-10">
                {sp.icon}
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="flex min-w-0 items-center gap-1.5 truncate text-[13.5px] font-semibold leading-snug text-zinc-100 sm:text-sm">
                    {match.home && match.away && (match.homeLogo || match.awayLogo) ? (
                      <>
                        <TeamLogo src={match.homeLogo} alt={match.home} />
                        <span className="truncate">{match.home}</span>
                        <span className="text-[11px] font-normal text-zinc-500">vs</span>
                        <TeamLogo src={match.awayLogo} alt={match.away} />
                        <span className="truncate">{match.away}</span>
                      </>
                    ) : (
                      <span className="truncate">{match.title}</span>
                    )}
                  </h1>
                  {match.score && (
                    <span className="shrink-0 rounded-md border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-mono text-xs font-extrabold tabular-nums text-rose-200">
                      {match.score.homeScore} : {match.score.awayScore}
                    </span>
                  )}
                </div>

                <div className="mt-0.5 flex items-center gap-x-1.5 text-[11.5px] text-zinc-400 sm:flex-wrap sm:gap-x-2 sm:text-xs">
                  <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-zinc-300">
                    {match.league}
                  </span>
                  {(match.stage || match.score?.summary) && (
                    <span className="truncate font-mono text-[11px] text-amber-200/90">
                      {[match.stage, match.score?.summary].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  <span className="hidden shrink-0 text-zinc-600 sm:inline">·</span>
                  <span className="hidden shrink-0 font-mono text-[11px] text-zinc-500 sm:inline">
                    {match.date} {match.time}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex min-w-0 items-center gap-1.5 sm:shrink-0">
              {lines.length > 1 && (
                <button
                  type="button"
                  onClick={() => handleStepWatchLine(-1)}
                  aria-label="上一条线路"
                  title="上一条线路"
                  className="inline-flex h-8 w-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#171a24] text-zinc-300 transition-colors hover:border-white/15 hover:bg-[#202433] hover:text-white active:bg-[#252a3b]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              )}

              <button
                type="button"
                disabled={lines.length === 0 && !waitingForJrskanChannels}
                aria-expanded={linePickerOpen}
                aria-haspopup="dialog"
                title="切换直播线路 (快捷键 L)"
                onClick={() => {
                  setActivePopover(null);
                  setLinePickerOpen(v => !v);
                }}
                className={`inline-flex h-8 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 sm:flex-initial sm:justify-start ${lineTriggerToneCls}`}
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-initial">
                  {isLineTriggerLoading ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : (
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${lineTriggerDotCls}`} />
                  )}
                  <span className="min-w-0 flex-1 truncate text-left sm:flex-initial sm:max-w-[170px] lg:max-w-[220px]">
                    {waitingForJrskanChannels && !activeLine
                      ? '加载 JRS 信号…'
                      : activeLine?.label || '暂无信号'}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {lines.length > 0 && (
                    <span className="shrink-0 rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums opacity-90">
                      {activeIdx >= 0 ? `${activeIdx + 1}/${lines.length}` : `${lines.length}路`}
                    </span>
                  )}
                  {linePickerOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-80" strokeWidth={2} />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0 opacity-80" strokeWidth={2} />
                  )}
                </span>
              </button>

              {lines.length > 1 && (
                <button
                  type="button"
                  onClick={() => handleStepWatchLine(1)}
                  aria-label="下一条线路"
                  title="下一条线路"
                  className="inline-flex h-8 w-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#171a24] text-zinc-300 transition-colors hover:border-white/15 hover:bg-[#202433] hover:text-white active:bg-[#252a3b]"
                >
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              )}

              {hasVideoPlayer && (
                <button
                  type="button"
                  onClick={() => setMobileSheetOpen(true)}
                  aria-label="更多播放选项"
                  title="画质、线路、弹幕与更多操作"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#171a24] text-zinc-300 transition-colors active:bg-[#202433] md:hidden"
                >
                  <MoreHorizontal className="h-4 w-4" strokeWidth={1.8} />
                </button>
              )}
            </div>

            {/* 上弹分组线路网格浮层（普通态锚定于信息条上方；网页全屏按 L 键以 fixed 悬浮） */}
            {linePickerOpen && (
              <div
                role="dialog"
                aria-label="切换直播线路"
                data-hud-interactive="true"
                style={
                  !isWebFullscreen && stageHeightPx !== null
                    ? { maxHeight: `min(${Math.max(120, stageHeightPx - 16)}px, 65vh, 440px)` }
                    : undefined
                }
                className={`${
                  isWebFullscreen
                    ? 'fixed bottom-16 right-4 left-4 z-[65] max-h-[min(65vh,440px)] sm:left-auto sm:w-[min(600px,calc(100vw-32px))]'
                    : 'absolute bottom-[calc(100%+8px)] right-2 left-2 z-40 max-h-[min(calc(56.25vw-16px),65vh,440px)] [@media(min-width:640px)_and_(max-width:1023px)_and_(min-height:541px)]:max-h-[min(calc(56.25vw-16px),calc(100dvh-351px),440px)] sm:left-auto sm:right-4 sm:w-[min(640px,calc(100%-32px))] lg:max-h-[min(65vh,440px)]'
                } overflow-y-auto rounded-xl border border-white/[0.14] bg-[#0d1018]/96 p-3.5 shadow-2xl shadow-black/75 backdrop-blur-xl`}
              >
                <div className="mb-3 flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-xs font-semibold text-zinc-100">
                      切换直播线路（共 {lines.length} 路）
                    </span>
                    {waitingForJrskanChannels && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        <span>加载 JRS…</span>
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="hidden font-mono text-[10.5px] text-zinc-500 sm:inline">
                      快捷键 L · Esc 关闭
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinePickerOpen(false)}
                      aria-label="关闭线路选择"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={2} />
                    </button>
                  </div>
                </div>

                {groupedLines.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-xs text-zinc-400">
                    {waitingForJrskanChannels ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                        <span>正在加载 JRS 直播信号…</span>
                      </>
                    ) : (
                      <span>暂无可用直播线路</span>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {groupedLines.map(group => (
                      <div key={group.id} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-300">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${group.dotCls}`}
                            />
                            <span>{group.title}</span>
                            <span className="font-mono text-[10.5px] text-zinc-500">
                              ({group.items.length})
                            </span>
                          </div>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${group.hintBadgeCls}`}
                          >
                            {group.hint}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                          {group.items.map(line => {
                            const isSelected = activeLine?.key === line.key;
                            return (
                              <button
                                key={line.key}
                                type="button"
                                onClick={() => handleSelectWatchLine(line)}
                                className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                                  isSelected
                                    ? group.activeCardCls
                                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/20 hover:bg-white/[0.07] hover:text-white'
                                }`}
                              >
                                <span className="min-w-0 truncate font-medium">
                                  {line.label}
                                </span>
                                {isSelected ? (
                                  <span
                                    className={`inline-flex shrink-0 items-center gap-1 text-[10.5px] font-semibold ${group.activeStatusCls}`}
                                  >
                                    <Check className="h-3 w-3" strokeWidth={2.25} />
                                    <span>播放中</span>
                                  </span>
                                ) : (
                                  <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">
                                    {line.metaTag}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* 右侧三合一侧栏（支持剧场模式隐藏与网页全屏侧滑展开） */}
        {(!theaterMode || showWebFsSide) && (
          <aside
            className={
              showWebFsSide
                ? 'fixed inset-y-0 right-0 z-[61] hidden w-[344px] flex-col overflow-hidden border-l border-white/[0.08] bg-[#0f1117] shadow-2xl shadow-black/70 md:flex'
                : 'flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0f1117] sm:h-[420px] sm:flex-none lg:h-full lg:min-h-0'
            }
          >
            <div className="flex shrink-0 items-center border-b border-white/[0.08] text-xs">
              <div className="grid flex-1 grid-cols-3">
                {(
                  [
                    ['score', '实时赛况', BarChart3],
                    ['chat', '弹幕聊球', MessageSquare],
                    ['list', '换场比赛', List],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={sideTab === id}
                    onClick={() => setSideTab(id)}
                    className={`flex h-10 items-center justify-center gap-1.5 border-b-2 font-medium transition-colors ${
                      sideTab === id
                        ? 'border-amber-400 bg-white/[0.02] text-zinc-100'
                        : 'border-transparent text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (showWebFsSide) {
                    setWebFsSideOpen(false);
                  } else {
                    setTheaterMode(true);
                  }
                }}
                title="收起侧栏 (T)"
                aria-label="收起侧栏"
                className="mr-1.5 hidden h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 lg:inline-flex"
              >
                <PanelRightClose className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </div>

            {/* Tab 1: 实时赛况 */}
            {sideTab === 'score' && (
              <div className="pv-room-panel flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
                {match.score && match.score.periods.length > 0 ? (
                  <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#131722]">
                    <table className="w-full border-collapse text-center font-mono text-xs">
                      <thead>
                        <tr className="border-b border-white/[0.08] text-[11px] text-zinc-500">
                          <th className="px-2.5 py-2 text-left font-sans font-medium">对阵</th>
                          {match.score.periods.map(p => (
                            <th key={p.label} className="px-2 py-2 font-medium">
                              {p.label}
                            </th>
                          ))}
                          <th className="px-2.5 py-2 font-semibold text-amber-300">总分</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr className="border-b border-white/[0.06]">
                          <td className="max-w-[110px] truncate px-2.5 py-2 text-left font-sans font-semibold text-zinc-100">
                            <span className="inline-flex items-center gap-1.5">
                              <TeamLogo src={match.homeLogo} alt={match.home} />
                              <span className="truncate">{match.home}</span>
                            </span>
                          </td>
                          {match.score.periods.map(p => (
                            <td key={`h-${p.label}`} className="px-2 py-2 tabular-nums text-zinc-300">
                              {p.home}
                            </td>
                          ))}
                          <td className="px-2.5 py-2 font-bold tabular-nums text-amber-300">
                            {match.score.homeScore}
                          </td>
                        </tr>
                        <tr>
                          <td className="max-w-[110px] truncate px-2.5 py-2 text-left font-sans font-semibold text-zinc-100">
                            <span className="inline-flex items-center gap-1.5">
                              <TeamLogo src={match.awayLogo} alt={match.away || '-'} />
                              <span className="truncate">{match.away || '-'}</span>
                            </span>
                          </td>
                          {match.score.periods.map(p => (
                            <td key={`a-${p.label}`} className="px-2 py-2 tabular-nums text-zinc-300">
                              {p.away}
                            </td>
                          ))}
                          <td className="px-2.5 py-2 font-bold tabular-nums text-amber-300">
                            {match.score.awayScore}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="rounded-lg border border-white/[0.08] bg-[#131722] p-3 text-zinc-400">
                    {match.status === 'upcoming'
                      ? '比赛尚未开打，开赛后将自动同步实时比分。'
                      : '暂无分段比分明细（每 25 秒自动轮询更新）。'}
                  </div>
                )}

                <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-[#131722] p-3 text-[11.5px] text-zinc-400">
                  <div className="mb-1 flex items-center justify-between border-b border-white/[0.06] pb-1.5">
                    <span className="font-medium text-zinc-300">赛事信息</span>
                    <button
                      type="button"
                      onClick={() => void matchQuery.refetch()}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
                      title="立即刷新实时比分"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${matchQuery.isFetching ? 'animate-spin text-amber-300' : ''}`}
                      />
                      <span>刷新</span>
                    </button>
                  </div>
                  <div className="flex justify-between">
                    <span>赛事</span>
                    <span className="text-zinc-200">{match.league}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>开赛时间</span>
                    <span className="font-mono text-zinc-200">
                      {match.date} {match.time}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>数据来源</span>
                    <span className="text-zinc-200">{match.sources.join(' + ')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>可用信号</span>
                    <span className="text-zinc-200">{lines.length} 路</span>
                  </div>
                </div>

                {(roomsQuery.data?.items || []).filter(r => r.isLive).length > 0 && (
                  <div>
                    <div className="mb-2 text-[11px] font-semibold text-zinc-400">
                      在播二路解说房（点击可切换观看）
                    </div>
                    <div className="space-y-1.5">
                      {(roomsQuery.data?.items || [])
                        .filter(r => r.isLive)
                        .slice(0, 5)
                        .map(r => (
                          <button
                            key={`${r.platform}:${r.roomId}`}
                            type="button"
                            onClick={() => {
                              userSelectedLineRef.current = true;
                              setSelectedLineKey(`room:${r.platform}:${r.roomId}`);
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#131722] px-2.5 py-2 text-left hover:border-sky-400/40"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-zinc-100">
                                {r.title || r.anchorName}
                              </div>
                              <div className="mt-0.5 text-[11px] text-zinc-500">
                                {PLATFORM_META[r.platform]?.short} · {r.anchorName}
                              </div>
                            </div>
                            {typeof r.online === 'number' && r.online > 0 && (
                              <span className="shrink-0 font-mono text-[11px] text-zinc-400">
                                {formatOnlineCount(r.online)}
                              </span>
                            )}
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: 弹幕聊球 */}
            {sideTab === 'chat' && (
              <div className="pv-room-panel flex flex-1 flex-col overflow-hidden">
                <div className="border-b border-white/[0.06] px-3 py-2 text-[11px] text-zinc-400">
                  {activeDanmakuTarget ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">
                        弹幕来源：{PLATFORM_META[activeDanmakuTarget.platform]?.short} ·{' '}
                        <strong className="text-zinc-200">{activeDanmakuTarget.anchorName}</strong>
                      </span>
                      {(roomsQuery.data?.items || []).filter(r => r.isLive).length > 1 && (
                        <select
                          aria-label="切换弹幕源"
                          value={`${activeDanmakuTarget.platform}:${activeDanmakuTarget.roomId}`}
                          onChange={e => {
                            const found = (roomsQuery.data?.items || []).find(
                              r => `${r.platform}:${r.roomId}` === e.target.value,
                            );
                            if (found) setDanmakuRoom(found);
                          }}
                          className="rounded border border-white/10 bg-[#171b27] px-1.5 py-0.5 text-[11px] text-zinc-200"
                        >
                          {(roomsQuery.data?.items || [])
                            .filter(r => r.isLive)
                            .slice(0, 6)
                            .map(r => (
                              <option
                                key={`${r.platform}:${r.roomId}`}
                                value={`${r.platform}:${r.roomId}`}
                              >
                                {PLATFORM_META[r.platform]?.short} · {r.anchorName}
                              </option>
                            ))}
                        </select>
                      )}
                    </div>
                  ) : (
                    <span>暂未匹配到可挂载弹幕的在播解说房</span>
                  )}
                </div>
                <div className="flex-1 space-y-2 overflow-y-auto p-3 text-xs">
                  {danmakuItems.length === 0 ? (
                    <p className="py-10 text-center text-zinc-500">
                      {activeDanmakuTarget ? '已连接弹幕通道，等待新弹幕…' : '暂无弹幕源'}
                    </p>
                  ) : (
                    danmakuItems.map((ev, i) => (
                      <div key={ev.id || i} className="leading-relaxed">
                        <span className="mr-1.5 font-medium text-sky-300">
                          {ev.user || '观众'}:
                        </span>
                        <span className="text-zinc-200">
                          <LiveDanmakuContent text={ev.text} segments={ev.segments} compact />
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Tab 3: 换场比赛 */}
            {sideTab === 'list' && (
              <div className="pv-room-panel flex-1 space-y-1.5 overflow-y-auto p-3">
                {siblingMatches.length === 0 ? (
                  <p className="py-10 text-center text-xs text-zinc-500">暂无其他同项目场次</p>
                ) : (
                  siblingMatches.slice(0, 40).map(item => {
                    const isCurrent = item.id === match.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          cacheSportsMatchesInSession([item]);
                          navigate(
                            `/live/sports/watch/${encodeURIComponent(item.id)}?sport=${item.sport}`,
                            { state: { match: item, siblingMatches } },
                          );
                        }}
                        className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                          isCurrent
                            ? 'border-amber-400/45 bg-amber-400/10'
                            : 'border-white/[0.07] bg-[#131722] hover:border-white/15 hover:bg-[#181d2b]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="truncate text-zinc-400">{item.league}</span>
                          <span
                            className={`shrink-0 font-mono ${
                              item.status === 'live' ? 'font-semibold text-rose-300' : 'text-zinc-500'
                            }`}
                          >
                            {item.score
                              ? `${item.score.homeScore}:${item.score.awayScore}`
                              : item.time}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-xs font-medium text-zinc-100">
                          {item.title}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* 移动端播放设置抽屉（与网络直播间一致） */}
      {mobileSheetOpen &&
        !webFs.isRotated &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[75] flex items-end justify-center bg-black/65 backdrop-blur-[2px] md:hidden"
            onClick={() => setMobileSheetOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="播放与直播设置"
              onClick={e => e.stopPropagation()}
              className="cb-sheet-in safe-bottom-sheet flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141c] text-zinc-100 shadow-2xl"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">播放设置</span>
                  {activeSource?.type && (
                    <span className="rounded border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                      {activeSource.type}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setMobileSheetOpen(false)}
                  aria-label="关闭设置面板"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 active:bg-white/10"
                >
                  <X className="h-4 w-4" strokeWidth={2} />
                </button>
              </div>

              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
                <div className="space-y-2">
                  <div className="text-xs font-medium text-zinc-400">快捷操作</div>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileSheetOpen(false);
                        handleRefreshStream();
                      }}
                      className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2 py-2.5 text-xs text-zinc-200 active:bg-white/10"
                    >
                      <RefreshCw className="h-4 w-4 text-amber-300" strokeWidth={1.75} />
                      <span>刷新流</span>
                    </button>
                    {canPip && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileSheetOpen(false);
                          handleTogglePip();
                        }}
                        className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs active:bg-white/10 ${
                          isPip
                            ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                            : 'border-white/[0.08] bg-white/[0.04] text-zinc-200'
                        }`}
                      >
                        <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
                        <span>{isPip ? '退出画中画' : '画中画'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {groupedLines.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="text-xs font-medium text-zinc-400">
                      切换直播线路（共 {lines.length} 路）
                    </div>
                    <div className="space-y-2.5">
                      {groupedLines.map(group => (
                        <div key={group.id} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${group.dotCls}`}
                              />
                              <span>{group.title}</span>
                              <span className="font-mono text-[10px] text-zinc-500">
                                ({group.items.length})
                              </span>
                            </div>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] ${group.hintBadgeCls}`}
                            >
                              {group.hint}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 gap-1.5">
                            {group.items.map(line => {
                              const isSelected = activeLine?.key === line.key;
                              return (
                                <button
                                  key={line.key}
                                  type="button"
                                  onClick={() => {
                                    handleSelectWatchLine(line);
                                    setMobileSheetOpen(false);
                                  }}
                                  className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                                    isSelected
                                      ? group.activeCardCls
                                      : 'border-white/[0.08] bg-white/[0.04] text-zinc-200 active:bg-white/10'
                                  }`}
                                >
                                  <span className="min-w-0 truncate font-medium">
                                    {line.label}
                                  </span>
                                  {isSelected ? (
                                    <span
                                      className={`inline-flex shrink-0 items-center gap-1 text-[10.5px] font-semibold ${group.activeStatusCls}`}
                                    >
                                      <Check className="h-3 w-3" strokeWidth={2.25} />
                                      <span>播放中</span>
                                    </span>
                                  ) : (
                                    <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">
                                      {line.metaTag}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {hudQualities.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-zinc-400">画质选择</div>
                    <div className="flex flex-wrap gap-2">
                      {hudQualities.map(q => {
                        const selected = q.value === selectedQualityValue;
                        return (
                          <button
                            key={q.value}
                            type="button"
                            onClick={() => {
                              handleSelectQuality(q.value, q.label);
                              setMobileSheetOpen(false);
                            }}
                            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                              selected
                                ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                                : 'border-white/[0.08] bg-white/[0.04] text-zinc-200 active:bg-white/10'
                            }`}
                          >
                            <span>{q.label}</span>
                            {selected && <Check className="h-3.5 w-3.5" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {hudLines.length > 1 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-zinc-400">直播线路</div>
                    <div className="flex flex-wrap gap-2">
                      {hudLines.map(l => {
                        const selected = l.value === selectedLineValue;
                        return (
                          <button
                            key={l.value}
                            type="button"
                            onClick={() => {
                              handleSelectSubLine(l.value, l.label);
                              setMobileSheetOpen(false);
                            }}
                            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                              selected
                                ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                                : 'border-white/[0.08] bg-white/[0.04] text-zinc-200 active:bg-white/10'
                            }`}
                          >
                            <span className="max-w-[140px] truncate">{l.label}</span>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {hasDanmaku && (
                  <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-zinc-200">画内弹幕样式</span>
                      <button
                        type="button"
                        onClick={resetDanmakuSettings}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 active:bg-white/10"
                      >
                        <RotateCcw className="h-3 w-3" strokeWidth={1.6} />
                        <span>重置</span>
                      </button>
                    </div>

                    <label className="block space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-zinc-400">字号</span>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {danmakuSettings.fontSize}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={16}
                        max={32}
                        step={1}
                        value={danmakuSettings.fontSize}
                        onChange={e => updateDanmakuSettings({ fontSize: Number(e.target.value) })}
                        className="h-1.5 w-full accent-amber-400"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-zinc-400">不透明度</span>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {Math.round(danmakuSettings.opacity * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={100}
                        step={5}
                        value={Math.round(danmakuSettings.opacity * 100)}
                        onChange={e =>
                          updateDanmakuSettings({ opacity: Number(e.target.value) / 100 })
                        }
                        className="h-1.5 w-full accent-amber-400"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-zinc-400">滚动速度</span>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {danmakuSettings.speed <= 3
                            ? '较慢'
                            : danmakuSettings.speed <= 6
                              ? '适中'
                              : '较快'}{' '}
                          ({danmakuSettings.speed})
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={10}
                        step={1}
                        value={danmakuSettings.speed}
                        onChange={e => updateDanmakuSettings({ speed: Number(e.target.value) })}
                        className="h-1.5 w-full accent-amber-400"
                      />
                    </label>

                    <div className="space-y-1.5">
                      <div className="text-[11.5px] text-zinc-400">显示区域</div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(
                          [
                            { value: 25, label: '1/4 屏' },
                            { value: 50, label: '半屏' },
                            { value: 75, label: '3/4 屏' },
                            { value: 100, label: '全屏' },
                          ] as const
                        ).map(opt => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => updateDanmakuSettings({ area: opt.value })}
                            className={`rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                              danmakuSettings.area === opt.value
                                ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                                : 'border-white/8 bg-white/[0.03] text-zinc-400'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {toast && (
        <div className="safe-toast-play fixed left-1/2 z-[70] -translate-x-1/2 rounded-lg border border-amber-400/30 bg-[#14161f]/95 px-3.5 py-2 text-xs text-zinc-100 shadow-xl backdrop-blur-md">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
