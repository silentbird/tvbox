import { accountKey, currentAccount } from '../lib/accountSession';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpDown,
  Bookmark,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  LayoutGrid,
  ListVideo,
  Loader2,
  Maximize2,
  PictureInPicture2,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Signal,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { IptvSourceModal } from '../components/live/IptvSourceModal';
import { LivePlayer, type LivePlayerHandle } from '../components/live/LivePlayer';
import { LiveShell } from '../components/live/LiveShell';
import { proxyImageUrl } from '../lib/api';
import { liveApi } from '../lib/liveApi';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import {
  addRoomToMultiSlots,
  assignDualSlot,
  type EpgProgram,
  type IptvChannel,
  type IptvChannelsResponse,
  type IptvSourcesResponse,
  type LiveFavoriteItem,
  type LiveSourceRef,
  type LiveStreamSource,
} from '../lib/liveTypes';
import { isNativeShell } from '../lib/nativeShellBridge';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useIosLiveFallback } from '../lib/useIosLiveFallback';

const LAST_CHANNEL_KEY = 'cinebox-iptv-last-channel-v1';
const SORT_MODE_KEY = 'cinebox-iptv-sort-mode-v1';

type IptvSortMode = 'default' | 'name' | 'lines' | 'https';

const NATURAL_NAME_COLLATOR = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base',
});

function formatHm(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function getProgramProgress(prog?: EpgProgram, now = Date.now()): number {
  if (!prog || prog.end <= prog.start) return 0;
  return Math.max(0, Math.min(100, ((now - prog.start) / (prog.end - prog.start)) * 100));
}

function ChannelLogo({ name, logo, size = 'md' }: { name: string; logo?: string; size?: 'sm' | 'md' | 'lg' }) {
  const [failed, setFailed] = useState(false);
  const dim =
    size === 'sm' ? 'h-8 w-8 text-[10px]' : size === 'lg' ? 'h-11 w-11 text-xs' : 'h-9 w-9 text-[11px]';

  useEffect(() => {
    setFailed(false);
  }, [logo]);

  if (logo && !failed) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/[0.08] bg-[#0b0c10] p-1 ${dim}`}
      >
        <img
          src={proxyImageUrl(logo)}
          alt={name}
          loading="lazy"
          onLoad={e => {
            if (e.currentTarget.naturalWidth <= 1 || e.currentTarget.naturalHeight <= 1) {
              setFailed(true);
            }
          }}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      </div>
    );
  }

  const badgeText = name.replace(/^CCTV-?/i, 'C').slice(0, 3);
  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#181c26] font-mono font-semibold text-zinc-300 ${dim}`}
    >
      {badgeText}
    </div>
  );
}

export function LiveIptvPage() {
  useDocumentTitle('电视 IPTV · 频道直播');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canManageSources = currentAccount()?.role !== 'member';

  const playerRef = useRef<LivePlayerHandle | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const isHttpsBrowser =
    typeof window !== 'undefined' && window.location.protocol === 'https:' && !isNativeShell();

  const [selectedGroup, setSelectedGroup] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [httpsOnly, setHttpsOnly] = useState<boolean>(isHttpsBrowser);
  const [sortMode, setSortMode] = useState<IptvSortMode>(() => {
    try {
      const saved = localStorage.getItem(accountKey(SORT_MODE_KEY));
      if (saved === 'default' || saved === 'name' || saved === 'lines' || saved === 'https') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'default';
  });
  const [viewMode, setViewMode] = useState<'split' | 'grid'>('split');
  const [sourceModalOpen, setSourceModalOpen] = useState(false);

  const [activeChannelId, setActiveChannelId] = useState<string>(() => {
    try {
      return localStorage.getItem(accountKey(LAST_CHANNEL_KEY)) || '';
    } catch {
      return '';
    }
  });
  const [selectedLineIdx, setSelectedLineIdx] = useState(0);
  const [playingLineIdx, setPlayingLineIdx] = useState(0);
  const [playerState, setPlayerState] = useState<'loading' | 'playing' | 'error' | 'idle'>('idle');
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(85);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(curr => (curr === msg ? null : curr)), 2400);
  }, []);

  // Tick every 30s to keep EPG progress bars fresh
  useEffect(() => {
    const timer = window.setInterval(() => setNowTs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const iptvSwrKey =
    selectedGroup === 'all' && !httpsOnly ? 'iptv:channels:all:0' : null;
  const cachedIptvChannels = iptvSwrKey
    ? readSwrCache<IptvChannelsResponse>(iptvSwrKey, 12 * 3600_000)
    : undefined;
  const {
    data: channelsData,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ['iptv', 'channels', selectedGroup, httpsOnly],
    queryFn: () => {
      const fetcher = () =>
        liveApi.getIptvChannels({
          group: selectedGroup === 'favorites' || selectedGroup === 'all' ? undefined : selectedGroup,
          favoritesOnly: selectedGroup === 'favorites',
          httpsOnly,
        });
      return iptvSwrKey ? wrapSwrQuery(iptvSwrKey, fetcher)() : fetcher();
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    initialData: cachedIptvChannels?.data,
    initialDataUpdatedAt: cachedIptvChannels?.savedAt,
  });

  const cachedSourcesMeta = readSwrCache<IptvSourcesResponse>('iptv:sources', 12 * 3600_000);
  const { data: sourcesMeta } = useQuery({
    queryKey: ['iptv', 'sources'],
    enabled: canManageSources,
    queryFn: wrapSwrQuery('iptv:sources', liveApi.getIptvSources),
    staleTime: 60_000,
    initialData: cachedSourcesMeta?.data,
    initialDataUpdatedAt: cachedSourcesMeta?.savedAt,
  });

  const cachedLiveFavs = readSwrCache<{ items: LiveFavoriteItem[] }>('live:favorites');
  const { data: favData } = useQuery({
    queryKey: ['live', 'favorites'],
    queryFn: wrapSwrQuery('live:favorites', () => liveApi.getFavorites(false)),
    staleTime: 30_000,
    initialData: cachedLiveFavs?.data,
    initialDataUpdatedAt: cachedLiveFavs?.savedAt,
  });

  const favIptvIds = useMemo(
    () =>
      new Set(
        (favData?.items ?? [])
          .filter(f => f.platform === 'iptv')
          .map(f => f.roomId),
      ),
    [favData?.items],
  );

  // Client-side instant filtering & sorting
  const visibleChannels = useMemo(() => {
    const rawList = channelsData?.channels ?? [];
    const q = searchInput.trim().toLowerCase();
    const filtered = q
      ? rawList.filter(
          ch =>
            ch.name.toLowerCase().includes(q) ||
            ch.id.includes(q) ||
            ch.group.toLowerCase().includes(q) ||
            ch.currentProgram?.title.toLowerCase().includes(q) ||
            ch.nextProgram?.title.toLowerCase().includes(q),
        )
      : rawList;

    if (sortMode === 'default') return filtered;

    const sorted = [...filtered];
    if (sortMode === 'name') {
      sorted.sort((a, b) => NATURAL_NAME_COLLATOR.compare(a.name, b.name));
    } else if (sortMode === 'lines') {
      sorted.sort((a, b) => {
        if (b.lines.length !== a.lines.length) return b.lines.length - a.lines.length;
        if (a.hasHttps !== b.hasHttps) return a.hasHttps ? -1 : 1;
        return NATURAL_NAME_COLLATOR.compare(a.name, b.name);
      });
    } else if (sortMode === 'https') {
      sorted.sort((a, b) => {
        if (a.hasHttps !== b.hasHttps) return a.hasHttps ? -1 : 1;
        return 0;
      });
    }
    return sorted;
  }, [channelsData?.channels, searchInput, sortMode]);

  useEffect(() => {
    try {
      localStorage.setItem(accountKey(SORT_MODE_KEY), sortMode);
    } catch {
      // ignore
    }
  }, [sortMode]);

  // Auto-select first channel in split mode when none is active
  const activeChannel: IptvChannel | null = useMemo(() => {
    if (visibleChannels.length === 0) return null;
    const hit = visibleChannels.find(c => c.id === activeChannelId);
    if (hit) return hit;
    // Also check unfiltered list so searching doesn't kill the currently playing stream
    const inAll = (channelsData?.channels ?? []).find(c => c.id === activeChannelId);
    if (inAll) return inAll;
    return visibleChannels[0];
  }, [visibleChannels, channelsData?.channels, activeChannelId]);

  useEffect(() => {
    if (!activeChannel) return;
    setSelectedLineIdx(0);
    setPlayingLineIdx(0);
    try {
      localStorage.setItem(accountKey(LAST_CHANNEL_KEY), activeChannel.id);
    } catch {
      // ignore
    }
  }, [activeChannel?.id]);

  // Fetch full today's EPG schedule for the active channel
  const { data: epgDetail, isLoading: loadingEpg } = useQuery({
    queryKey: ['iptv', 'epg', activeChannel?.id],
    queryFn: () => liveApi.getIptvChannelEpg(activeChannel!.id),
    enabled: Boolean(activeChannel?.id),
    staleTime: 120_000,
    refetchOnWindowFocus: false,
  });

  const playerSources: LiveStreamSource[] = useMemo(() => {
    if (!activeChannel) return [];
    return activeChannel.lines.map((l, idx) => ({
      url: l.url,
      type: l.format,
      quality: 0,
      line: `线路 ${idx + 1} · ${l.protocol.toUpperCase()}${l.isIpv6 ? '/IPv6' : ''}`,
      ...(l.headers && Object.keys(l.headers).length > 0 ? { headers: l.headers } : {}),
    }));
  }, [activeChannel]);

  const iosFallback = useIosLiveFallback({
    playbackKey: activeChannel?.id ?? '',
    source: viewMode === 'split' ? playerSources[playingLineIdx] ?? playerSources[0] : undefined,
    stageRef,
    showToast,
  });

  const selectChannel = useCallback((ch: IptvChannel, switchToSplit = false) => {
    setActiveChannelId(ch.id);
    setSelectedLineIdx(0);
    setPlayingLineIdx(0);
    if (switchToSplit) setViewMode('split');
  }, []);

  const zapChannel = useCallback(
    (delta: number) => {
      if (visibleChannels.length <= 1 || !activeChannel) return;
      const idx = visibleChannels.findIndex(c => c.id === activeChannel.id);
      const nextIdx =
        idx < 0
          ? 0
          : (idx + delta + visibleChannels.length) % visibleChannels.length;
      selectChannel(visibleChannels[nextIdx]);
    },
    [visibleChannels, activeChannel, selectChannel],
  );

  // Keyboard ↑ / ↓ channel zapping in split view
  useEffect(() => {
    if (viewMode !== 'split' || sourceModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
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
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        zapChannel(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        zapChannel(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, sourceModalOpen, zapChannel]);

  const toggleFavMut = useMutation({
    mutationFn: async (ch: IptvChannel) => {
      const id = `iptv:${ch.id}`;
      if (favIptvIds.has(ch.id)) {
        await liveApi.removeFavorite(id);
        return { added: false, name: ch.name };
      }
      await liveApi.addFavorite({
        platform: 'iptv',
        roomId: ch.id,
        anchorName: ch.name,
        avatar: ch.logo || '',
        title: ch.currentProgram?.title || ch.group,
      });
      return { added: true, name: ch.name };
    },
    onSuccess: ({ added, name }) => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'favorites'] });
      if (selectedGroup === 'favorites') {
        void queryClient.invalidateQueries({ queryKey: ['iptv', 'channels'] });
      }
      showToast(added ? `已收藏频道「${name}」` : `已取消收藏「${name}」`);
    },
  });

  const refreshMut = useMutation({
    mutationFn: () => liveApi.refreshIptv({ forceEpg: true }),
    onSuccess: data => {
      void queryClient.invalidateQueries({ queryKey: ['iptv', 'sources'] });
      void queryClient.invalidateQueries({ queryKey: ['iptv', 'channels'] });
      showToast(`已刷新订阅源与 EPG，共 ${data.totalChannels} 个频道`);
    },
    onError: err => {
      showToast(err instanceof Error ? err.message : '刷新失败');
    },
  });

  const toLiveRef = (ch: IptvChannel): LiveSourceRef => ({
    platform: 'iptv',
    roomId: ch.id,
    anchorName: ch.name,
    avatar: ch.logo || '',
    title: ch.currentProgram?.title || `${ch.group} · 电视直播`,
  });

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {});
    }
  };

  const enabledSourceCount = (sourcesMeta?.settings.sources ?? []).filter(s => s.enabled).length;
  const groups = channelsData?.groups ?? [];
  const activePrograms = epgDetail?.programs ?? [];
  const activeIsFav = activeChannel ? favIptvIds.has(activeChannel.id) : false;

  return (
    <LiveShell
      fullBleed
      rightSlot={
        <div className="pv-iptv-tools flex items-center gap-2">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              aria-label="搜索频道或节目"
              placeholder="搜频道或正在播出的节目…"
              className="h-8 w-44 rounded-lg border border-white/[0.08] bg-[#141720] pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-[#4cc38a]/50 focus:outline-none sm:w-56"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="absolute right-2 text-zinc-500 hover:text-zinc-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="relative inline-flex h-8 shrink-0 items-center">
            <ArrowUpDown className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
            <select
              aria-label="频道排序方式"
              value={sortMode}
              onChange={e => setSortMode(e.target.value as IptvSortMode)}
              className="h-8 appearance-none rounded-lg border border-white/[0.08] bg-[#141720] pl-7 pr-6 text-xs text-zinc-200 transition-colors hover:border-white/15 focus:border-[#4cc38a]/50 focus:outline-none"
            >
              <option value="default">智能排序</option>
              <option value="lines">线路最多</option>
              <option value="name">名称排序</option>
              <option value="https">HTTPS 优先</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 h-3 w-3 text-zinc-500" />
          </div>

          <button
            type="button"
            aria-pressed={httpsOnly}
            onClick={() => setHttpsOnly(v => !v)}
            title={
              httpsOnly
                ? '当前仅显示支持 HTTPS 的频道（浏览器 HTTPS 页面推荐）'
                : '当前显示全部 HTTP/HTTPS 频道'
            }
            className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs transition-colors ${
              httpsOnly
                ? 'border-emerald-400/35 bg-emerald-400/12 text-[#4cc38a]'
                : 'border-white/[0.08] bg-[#141720] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>仅 HTTPS</span>
          </button>

          <div className="hidden items-center rounded-lg border border-white/[0.08] bg-[#141720] p-0.5 sm:inline-flex">
            <button
              type="button"
              aria-pressed={viewMode === 'split'}
              onClick={() => setViewMode('split')}
              title="电视换台视图"
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors ${
                viewMode === 'split'
                  ? 'bg-[#222736] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <ListVideo className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">换台</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
              title="频道墙总览"
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors ${
                viewMode === 'grid'
                  ? 'bg-[#222736] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">频道墙</span>
            </button>
          </div>

          {canManageSources && (
            <>
              <button
                type="button"
                disabled={refreshMut.isPending || isFetching}
                onClick={() => refreshMut.mutate()}
                title="刷新直播源列表与 EPG"
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141720] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-[#1d212e] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshMut.isPending || isFetching ? 'animate-spin' : ''}`}
                />
                <span className="hidden md:inline">刷新</span>
              </button>

              <button
                type="button"
                onClick={() => setSourceModalOpen(true)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#4cc38a] px-3 text-xs font-medium text-[#07140d] transition-colors hover:bg-[#5ed39c]"
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>源管理</span>
                {enabledSourceCount > 0 && (
                  <span className="rounded bg-black/20 px-1 font-mono text-[10px]">
                    {enabledSourceCount}
                  </span>
                )}
              </button>
            </>
          )}
        </div>
      }
    >
      {/* Group Filter Strip */}
      <div className="pv-iptv-groups border-b border-white/[0.06] bg-[#0e1016]/90">
        <div className="mx-auto flex max-w-[1680px] items-center gap-1.5 overflow-x-auto px-4 py-2.5 no-scrollbar sm:px-6">
          <button
            type="button"
            aria-pressed={selectedGroup === 'favorites'}
            onClick={() => setSelectedGroup('favorites')}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors ${
              selectedGroup === 'favorites'
                ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                : 'border-white/[0.08] bg-[#151822] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Bookmark className="h-3 w-3" />
            <span>收藏</span>
            <span className="font-mono text-[10px] opacity-75">{favIptvIds.size}</span>
          </button>

          <button
            type="button"
            aria-pressed={selectedGroup === 'all'}
            onClick={() => setSelectedGroup('all')}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors ${
              selectedGroup === 'all'
                ? 'border-emerald-400/40 bg-emerald-400/15 text-[#4cc38a]'
                : 'border-white/[0.08] bg-[#151822] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <span>全部频道</span>
            <span className="font-mono text-[10px] opacity-75">{channelsData?.total ?? 0}</span>
          </button>

          {groups.map(g => (
            <button
              key={g.name}
              type="button"
              aria-pressed={selectedGroup === g.name}
              onClick={() => setSelectedGroup(g.name)}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors ${
                selectedGroup === g.name
                  ? 'border-emerald-400/40 bg-emerald-400/15 text-[#4cc38a]'
                  : 'border-white/[0.08] bg-[#151822] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span>{g.name}</span>
              <span className="font-mono text-[10px] opacity-75">{g.count}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Content */}
      <div className="pv-iptv mx-auto max-w-[1680px]">
        {isLoading ? (
          <div className="flex min-h-[55vh] flex-col items-center justify-center gap-3 text-zinc-400">
            <Loader2 className="h-6 w-6 animate-spin text-[#4cc38a]" />
            <div className="text-xs">正在同步 GitHub 高星 IPTV 直播源与 EPG 节目单…</div>
          </div>
        ) : error ? (
          <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-sm text-red-400">
              {error instanceof Error ? error.message : '加载 IPTV 频道失败'}
            </p>
            <button
              type="button"
              onClick={() => void refetch()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#171a24] px-4 text-xs text-zinc-200 hover:bg-[#202433]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>重试</span>
            </button>
          </div>
        ) : visibleChannels.length === 0 ? (
          <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 p-6 text-center">
            <Tv className="h-9 w-9 text-zinc-600" strokeWidth={1.3} />
            <div className="text-sm font-medium text-zinc-300">
              {selectedGroup === 'favorites'
                ? '还没有收藏的 IPTV 频道'
                : httpsOnly
                  ? '当前筛选下没有匹配的 HTTPS 频道'
                  : '当前没有可显示的频道'}
            </div>
            <p className="max-w-md text-xs text-zinc-500">
              {!canManageSources ? '请调整筛选条件，或联系管理员检查直播源。' : httpsOnly
                ? '你可以关闭「仅 HTTPS」查看全部 IPv4 频道（桌面端 / 移动端 App 支持直接播放 HTTP 源），或在「源管理」添加更多高星源。'
                : '可以点击右上角「源管理」启用 GitHub 高星直播源或导入自定义 M3U / TVBox TXT 订阅。'}
            </p>
            <div className="mt-1 flex flex-wrap justify-center gap-2">
              {httpsOnly && (
                <button
                  type="button"
                  onClick={() => setHttpsOnly(false)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#171a24] px-3 text-xs text-zinc-200 hover:bg-[#222634]"
                >
                  <span>显示全部 HTTP/HTTPS 频道</span>
                </button>
              )}
              {canManageSources && (
                <button
                  type="button"
                  onClick={() => setSourceModalOpen(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#4cc38a] px-3.5 text-xs font-medium text-[#07140d] hover:bg-[#5ed39c]"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  <span>打开源管理</span>
                </button>
              )}
            </div>
          </div>
        ) : viewMode === 'grid' ? (
          /* ==================== Grid Channel Wall ==================== */
          <div className="pv-channel-grid grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 sm:p-6 lg:grid-cols-3 xl:grid-cols-4">
            {visibleChannels.map(ch => {
              const progress = getProgramProgress(ch.currentProgram, nowTs);
              const isFav = favIptvIds.has(ch.id);
              const isCurrent = activeChannel?.id === ch.id;
              return (
                <div
                  key={ch.id}
                  role="button"
                  tabIndex={0}
                  aria-current={isCurrent || undefined}
                  onKeyDown={e => {
                    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                    e.preventDefault();
                    selectChannel(ch, true);
                  }}
                  onClick={() => selectChannel(ch, true)}
                  className={`group flex cursor-pointer flex-col justify-between rounded-xl border p-3.5 transition-all ${
                    isCurrent
                      ? 'border-emerald-400/45 bg-[#151b22]'
                      : 'border-white/[0.07] bg-[#12141a] hover:border-white/20 hover:bg-[#171a24]'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ChannelLogo name={ch.name} logo={ch.logo} />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-zinc-100 group-hover:text-white">
                            {ch.name}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
                            <span>{ch.group}</span>
                            <span>·</span>
                            <span className="font-mono">{ch.lines.length} 线路</span>
                            {ch.hasHttps && (
                              <span className="rounded bg-emerald-400/12 px-1 font-mono text-[10px] text-[#4cc38a]">
                                HTTPS
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          toggleFavMut.mutate(ch);
                        }}
                        title={isFav ? '取消收藏' : '收藏频道'}
                        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
                          isFav
                            ? 'text-amber-400 hover:bg-amber-400/10'
                            : 'text-zinc-500 opacity-70 hover:bg-white/10 hover:text-zinc-200 group-hover:opacity-100'
                        }`}
                      >
                        <Bookmark className="h-3.5 w-3.5" fill={isFav ? 'currentColor' : 'none'} />
                      </button>
                    </div>

                    {/* EPG Current / Next */}
                    <div className="mt-3 rounded-lg border border-white/[0.05] bg-[#0b0c10]/80 px-2.5 py-2">
                      {ch.currentProgram ? (
                        <>
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="truncate font-medium text-zinc-200">
                              {ch.currentProgram.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                              {formatHm(ch.currentProgram.start)}-{formatHm(ch.currentProgram.end)}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                              className="h-full rounded-full bg-[#4cc38a] transition-all"
                              style={{ width: `${progress}%` }}
                            />
                          </div>
                          {ch.nextProgram && (
                            <div className="mt-1 truncate text-[10px] text-zinc-500">
                              稍后 {formatHm(ch.nextProgram.start)} · {ch.nextProgram.title}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="text-[11px] text-zinc-500">暂无实时节目单信息</div>
                      )}
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-end gap-1.5 opacity-85 group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        assignDualSlot('b', toLiveRef(ch));
                        navigate('/live/studio');
                      }}
                      className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.08] bg-[#191d28] px-2 text-[10px] text-[#67c2ff] hover:bg-[#222736]"
                    >
                      <PictureInPicture2 className="h-3 w-3" />
                      <span>双房合并</span>
                    </button>
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        navigate(`/live/watch/iptv/${encodeURIComponent(ch.id)}`);
                      }}
                      className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.08] bg-[#191d28] px-2 text-[10px] text-zinc-300 hover:bg-[#222736]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>独立页</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* ==================== Split TV Zapping Workspace ==================== */
          <div className="grid grid-cols-1 lg:h-[calc(100dvh-154px)] lg:min-h-[580px] lg:grid-cols-[336px_minmax(0,1fr)]">
            {/* Left Channel List */}
            <aside className="order-2 flex flex-col border-t border-white/[0.08] bg-[#0d0f14] lg:order-1 lg:h-full lg:min-h-0 lg:border-r lg:border-t-0">
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-3.5 py-2 text-[11px] text-zinc-500">
                <span>
                  共 <span className="font-mono text-zinc-300">{visibleChannels.length}</span> 个频道
                </span>
                <span className="font-mono text-[10px] text-zinc-500">
                  {sortMode === 'default'
                    ? '智能序 · ↑/↓ 换台'
                    : sortMode === 'lines'
                      ? '线路数降序'
                      : sortMode === 'name'
                        ? '名称自然序'
                        : 'HTTPS 优先'}
                </span>
              </div>

              <div className="max-h-[46vh] flex-1 overflow-y-auto divide-y divide-white/[0.04] lg:max-h-none">
                {visibleChannels.map(ch => {
                  const selected = activeChannel?.id === ch.id;
                  const isFav = favIptvIds.has(ch.id);
                  const progress = getProgramProgress(ch.currentProgram, nowTs);
                  return (
                    <div
                      key={ch.id}
                      role="button"
                      tabIndex={0}
                      aria-current={selected || undefined}
                      onKeyDown={e => {
                        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                        e.preventDefault();
                        selectChannel(ch);
                      }}
                      onClick={() => selectChannel(ch)}
                      className={`group flex cursor-pointer items-center gap-2.5 px-3.5 py-2.5 transition-colors ${
                        selected
                          ? 'bg-emerald-400/10 text-zinc-100'
                          : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <ChannelLogo name={ch.name} logo={ch.logo} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`truncate text-xs font-medium ${
                              selected ? 'text-[#5cd49b]' : 'text-zinc-200'
                            }`}
                          >
                            {ch.name}
                          </span>
                          {ch.hasHttps && (
                            <span className="shrink-0 rounded bg-emerald-400/12 px-1 font-mono text-[9px] text-[#4cc38a]">
                              HTTPS
                            </span>
                          )}
                          <span className="ml-auto shrink-0 font-mono text-[10px] text-zinc-500">
                            {ch.lines.length}线
                          </span>
                        </div>
                        {ch.currentProgram ? (
                          <div className="mt-1">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                              <span className="truncate">{ch.currentProgram.title}</span>
                              <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                                {formatHm(ch.currentProgram.start)}
                              </span>
                            </div>
                            <div className="mt-1 h-0.5 overflow-hidden rounded-full bg-white/[0.08]">
                              <div
                                className="h-full rounded-full bg-[#4cc38a]/80"
                                style={{ width: `${progress}%` }}
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="mt-0.5 truncate text-[11px] text-zinc-500">
                            {ch.group}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          toggleFavMut.mutate(ch);
                        }}
                        className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors ${
                          isFav
                            ? 'text-amber-400'
                            : 'text-zinc-600 opacity-0 hover:text-zinc-300 group-hover:opacity-100'
                        }`}
                        title={isFav ? '取消收藏' : '收藏'}
                      >
                        <Bookmark className="h-3.5 w-3.5" fill={isFav ? 'currentColor' : 'none'} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </aside>

            {/* Right Player + Lines + EPG Stage */}
            <section className="order-1 flex min-w-0 flex-col overflow-y-auto bg-[#07080c] lg:order-2 lg:h-full lg:min-h-0">
              {activeChannel && (
                <>
                  {/* Video Stage */}
                  <div
                    ref={stageRef}
                    data-cinebox-player-stage={iosFallback?.iosPlayer ? 'true' : undefined}
                    className="group relative aspect-video w-full shrink-0 bg-black lg:max-h-[58vh]"
                  >
                    <LivePlayer
                      ref={playerRef}
                      sources={playerSources}
                      activeSourceIndex={selectedLineIdx}
                      muted={muted}
                      volume={volume / 100}
                      autoFallbackTimeoutMs={8000}
                      {...iosFallback}
                      label={`${activeChannel.name} · 线路 ${playingLineIdx + 1}`}
                      onStateChange={state => setPlayerState(state)}
                      onActiveSourceChange={idx => setPlayingLineIdx(idx)}
                      onRequestRefreshSources={() => void refetch()}
                    />

                    {/* Minimal Hover Overlay Bar */}
                    <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/75 via-black/30 to-transparent px-4 py-3 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            playerState === 'playing'
                              ? 'bg-[#4cc38a] shadow-[0_0_8px_#4cc38a]'
                              : playerState === 'error'
                                ? 'bg-red-400'
                                : 'bg-amber-400 animate-pulse'
                          }`}
                        />
                        <span className="truncate text-xs font-medium text-white">
                          {activeChannel.name}
                        </span>
                        <span className="hidden rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200 sm:inline">
                          线路 {playingLineIdx + 1}/{activeChannel.lines.length}
                        </span>
                      </div>

                      <div className="pointer-events-auto flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => zapChannel(-1)}
                          title="上一台 (↑)"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-zinc-200 hover:bg-white/20"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => zapChannel(1)}
                          title="下一台 (↓)"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-zinc-200 hover:bg-white/20"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setMuted(m => !m)}
                          title={muted ? '取消静音' : '静音'}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-zinc-200 hover:bg-white/20"
                        >
                          {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={muted ? 0 : volume}
                          onChange={e => {
                            const v = Number(e.target.value);
                            setVolume(v);
                            if (v > 0 && muted) setMuted(false);
                          }}
                          className="hidden h-1 w-16 accent-[#4cc38a] sm:block"
                        />
                        <button
                          type="button"
                          onClick={() => playerRef.current?.reload()}
                          title="重新加载当前线路"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-zinc-200 hover:bg-white/20"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={handleFullscreen}
                          title="全屏"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-zinc-200 hover:bg-white/20"
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Channel Meta & Quick Actions Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#101219] px-4 py-3 sm:px-5">
                    <div className="flex min-w-0 items-center gap-3">
                      <ChannelLogo name={activeChannel.name} logo={activeChannel.logo} size="lg" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h1 className="truncate text-sm font-semibold text-zinc-100 sm:text-base">
                            {activeChannel.name}
                          </h1>
                          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">
                            {activeChannel.group}
                          </span>
                          {activeChannel.lines[playingLineIdx] && (
                            <span className="rounded bg-emerald-400/12 px-1.5 py-0.5 font-mono text-[10px] text-[#4cc38a]">
                              {activeChannel.lines[playingLineIdx].protocol.toUpperCase()}
                              {activeChannel.lines[playingLineIdx].isIpv6 ? ' · IPv6' : ''}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-400">
                          {activeChannel.currentProgram ? (
                            <>
                              <Radio className="h-3 w-3 shrink-0 text-[#4cc38a]" />
                              <span className="truncate">
                                正在播出：{activeChannel.currentProgram.title}
                              </span>
                              <span className="hidden shrink-0 font-mono text-[11px] text-zinc-500 sm:inline">
                                ({formatHm(activeChannel.currentProgram.start)} -{' '}
                                {formatHm(activeChannel.currentProgram.end)})
                              </span>
                            </>
                          ) : (
                            <span className="text-zinc-500">电视直播信号 · 客户端直连</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="pv-channel-actions flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleFavMut.mutate(activeChannel)}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                          activeIsFav
                            ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                            : 'border-white/[0.08] bg-[#171a24] text-zinc-200 hover:bg-[#202433]'
                        }`}
                      >
                        <Bookmark className="h-3.5 w-3.5" fill={activeIsFav ? 'currentColor' : 'none'} />
                        <span>{activeIsFav ? '已收藏' : '收藏'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          addRoomToMultiSlots(toLiveRef(activeChannel));
                          navigate('/live/multi');
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#171a24] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-[#202433]"
                      >
                        <LayoutGrid className="h-3.5 w-3.5" />
                        <span>加入多屏</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          assignDualSlot('b', toLiveRef(activeChannel));
                          navigate('/live/studio');
                        }}
                        title="作为 B 路高清主画面进入双房合并（可搭配虎牙/B站二路解说）"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#171a24] px-2.5 text-xs text-[#67c2ff] transition-colors hover:bg-[#202433]"
                      >
                        <PictureInPicture2 className="h-3.5 w-3.5" />
                        <span>双房合并</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          navigate(`/live/watch/iptv/${encodeURIComponent(activeChannel.id)}`)
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-medium text-[#0b0c10] transition-colors hover:bg-white"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>独立大屏页</span>
                      </button>
                    </div>
                  </div>

                  {/* Lines Selector & Today EPG Schedule */}
                  <div className="grid grid-cols-1 gap-4 p-4 sm:p-5 xl:grid-cols-2">
                    {/* Multi-line Switcher */}
                    <div className="rounded-xl border border-white/[0.07] bg-[#111319] p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                          <Signal className="h-3.5 w-3.5 text-[#4cc38a]" />
                          <span>可用信号线路 ({activeChannel.lines.length})</span>
                        </div>
                        <span className="text-[11px] text-zinc-500">卡顿或超时 8s 自动切线</span>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {activeChannel.lines.map((line, idx) => {
                          const isCurrent = playingLineIdx === idx;
                          return (
                            <button
                              key={`${line.url}_${idx}`}
                              type="button"
                              onClick={() => {
                                setSelectedLineIdx(idx);
                                setPlayingLineIdx(idx);
                              }}
                              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
                                isCurrent
                                  ? 'border-emerald-400/45 bg-emerald-400/12 text-zinc-100'
                                  : 'border-white/[0.07] bg-[#0b0c10] text-zinc-300 hover:border-white/15 hover:bg-[#171a24]'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-xs font-medium">
                                  <span>线路 {idx + 1}</span>
                                  {line.label && (
                                    <span className="rounded bg-white/[0.08] px-1 font-mono text-[10px] text-amber-300">
                                      {line.label}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 truncate text-[10px] text-zinc-500">
                                  {line.sourceName}
                                </div>
                              </div>
                              <div className="flex shrink-0 flex-col items-end gap-0.5 font-mono text-[10px]">
                                <span
                                  className={
                                    line.protocol === 'https'
                                      ? 'text-[#4cc38a]'
                                      : 'text-zinc-400'
                                  }
                                >
                                  {line.protocol.toUpperCase()}
                                </span>
                                {line.isIpv6 && <span className="text-amber-300">IPv6</span>}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* EPG Schedule Panel */}
                    <div className="rounded-xl border border-white/[0.07] bg-[#111319] p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                          <CalendarClock className="h-3.5 w-3.5 text-amber-400" />
                          <span>今日节目单 (EPG)</span>
                        </div>
                        {channelsData?.epgStatus?.dateKey && (
                          <span className="font-mono text-[11px] text-zinc-500">
                            {channelsData.epgStatus.dateKey}
                          </span>
                        )}
                      </div>

                      {loadingEpg ? (
                        <div className="flex items-center justify-center py-8 text-zinc-500">
                          <Loader2 className="h-4 w-4 animate-spin" />
                        </div>
                      ) : activePrograms.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-white/[0.08] py-8 text-center text-xs text-zinc-500">
                          该频道暂无匹配的 EPG 节目单，可在「源管理 → 自定义源 &amp; EPG」补充 XMLTV 地址
                        </div>
                      ) : (
                        <div className="max-h-60 space-y-1 overflow-y-auto pr-1">
                          {activePrograms.map((prog, idx) => {
                            const isLive = prog.start <= nowTs && prog.end > nowTs;
                            const isPast = prog.end <= nowTs;
                            const progress = isLive ? getProgramProgress(prog, nowTs) : 0;
                            return (
                              <div
                                key={`${prog.start}_${idx}`}
                                className={`rounded-lg px-2.5 py-2 text-xs ${
                                  isLive
                                    ? 'border border-emerald-400/30 bg-emerald-400/10 text-zinc-100'
                                    : isPast
                                      ? 'text-zinc-500'
                                      : 'text-zinc-300 hover:bg-white/[0.03]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <span className="shrink-0 font-mono text-[11px] tabular-nums opacity-80">
                                      {formatHm(prog.start)}
                                    </span>
                                    <span className="truncate font-medium">{prog.title}</span>
                                  </div>
                                  {isLive && (
                                    <span className="shrink-0 rounded bg-emerald-400/20 px-1.5 py-0.5 text-[10px] font-medium text-[#4cc38a]">
                                      播出中
                                    </span>
                                  )}
                                </div>
                                {isLive && (
                                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
                                    <div
                                      className="h-full rounded-full bg-[#4cc38a]"
                                      style={{ width: `${progress}%` }}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Source Manager Modal */}
      <IptvSourceModal
        open={sourceModalOpen}
        onClose={() => setSourceModalOpen(false)}
        onUpdated={() => void refetch()}
      />

      {/* Toast */}
      {toast && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full border border-white/15 bg-[#151822]/95 px-4 py-2 text-xs font-medium text-zinc-100 shadow-xl backdrop-blur-md sm:bottom-8">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
