import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  BookmarkPlus,
  CalendarDays,
  Check,
  ChevronRight,
  Compass,
  Disc3,
  Download,
  HardDrive,
  Heart,
  LayoutGrid,
  Loader2,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { isPreview } from '../lib/preview';
import { currentAccount } from '../lib/accountSession';
import { musicApi } from '../lib/musicApi';
import { clientCache } from '../lib/clientCache';
import { musicDownloadQueue } from '../lib/musicDownloadQueue';
import {
  getMusicOfflineVersion,
  musicOfflineStore,
  musicOwner,
  subscribeMusicOffline,
} from '../lib/musicOffline';
import { useMusicPlayer } from '../lib/musicPlayerContext';
import type {
  MusicAlbumSummary,
  MusicArtistRef,
  MusicArtistSummary,
  MusicChartDetail,
  MusicDailyRecommendResponse,
  MusicHomeResponse,
  MusicImportPreview,
  MusicPlatform,
  MusicPlaylist,
  MusicQuality,
  MusicRecommendTrack,
  MusicSearchType,
  MusicTrack,
} from '../lib/musicTypes';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { formatMusicTime, MusicCover } from '../components/music/MusicCover';
import {
  buildMusicAlbumParams,
  buildMusicArtistParams,
  MusicArtistLinks,
} from '../components/music/MusicArtistLinks';
import { MusicAiRadioView } from '../components/music/MusicAiRadioView';
import { MusicOfflineView } from '../components/music/MusicOfflineView';

type MusicView =
  | 'home'
  | 'daily'
  | 'discover'
  | 'discoverPlaylist'
  | 'aiRadio'
  | 'charts'
  | 'playlist'
  | 'favorites'
  | 'offline'
  | 'import'
  | 'sources'
  | 'search'
  | 'artist'
  | 'album';

const VALID_VIEWS = new Set<MusicView>([
  'home',
  'daily',
  'discover',
  'discoverPlaylist',
  'aiRadio',
  'charts',
  'playlist',
  'favorites',
  'offline',
  'import',
  'sources',
  'search',
  'artist',
  'album',
]);

const QUALITY_OPTIONS: Array<{ id: MusicQuality; label: string }> = [
  { id: 'hires', label: 'Hi-Res 母带' },
  { id: 'flac', label: '无损 FLAC' },
  { id: '320k', label: '高品 320k' },
  { id: '128k', label: '标准 128k' },
];

const SEARCH_PLATFORMS: Array<{ id: MusicPlatform | 'all'; label: string }> = [
  { id: 'all', label: '全平台聚合' },
  { id: 'tx', label: 'QQ 音乐' },
  { id: 'kw', label: '酷我音乐' },
  { id: 'wy', label: '网易云' },
];

const SEARCH_TYPES: Array<{ id: MusicSearchType; label: string }> = [
  { id: 'all', label: '综合' },
  { id: 'song', label: '单曲' },
  { id: 'artist', label: '歌手' },
  { id: 'album', label: '专辑' },
];

function parsePlatformParam(raw: string | null): MusicPlatform | undefined {
  if (raw === 'tx' || raw === 'wy' || raw === 'kw' || raw === 'bili') return raw;
  return undefined;
}

function platformLabel(platform: MusicPlatform): string {
  if (platform === 'tx') return 'QQ 音乐';
  if (platform === 'wy') return '网易云';
  if (platform === 'kw') return '酷我';
  return 'B站';
}

function formatPlayCount(count?: number): string | null {
  if (!count || count <= 0) return null;
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿`;
  if (count >= 10_000) return `${Math.round(count / 10_000)}万`;
  return String(count);
}

export function MusicPage() {
  useDocumentTitle('音乐');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    currentTrack,
    resolved,
    status,
    preferredQuality,
    roamingMode,
    roamingLoading,
    playQueue,
    togglePlay,
    startRoaming,
    toggleFavorite,
    isFavorite,
    openNowPlaying,
    setPreferredQuality,
  } = useMusicPlayer();

  const rawView = searchParams.get('view') as MusicView | null;
  const canManageSources = currentAccount()?.role !== 'member';
  const view: MusicView = rawView && VALID_VIEWS.has(rawView) && (canManageSources || rawView !== 'sources') ? rawView : 'home';
  const activeChartId = searchParams.get('chart') || 'qq:26';
  const activePlaylistId = searchParams.get('playlist') || '';
  const activeDiscoverCat = searchParams.get('cat') || '全部精选';
  const activeDiscoverPlaylistId = searchParams.get('dp') || '';
  const submittedSearch = (searchParams.get('q') || '').trim();
  const rawSearchPlatform = searchParams.get('platform');
  const searchPlatform: MusicPlatform | 'all' =
    rawSearchPlatform === 'tx' || rawSearchPlatform === 'wy' || rawSearchPlatform === 'kw'
      ? rawSearchPlatform
      : 'all';
  const rawSearchType = searchParams.get('type');
  const searchType: MusicSearchType =
    rawSearchType === 'song' || rawSearchType === 'artist' || rawSearchType === 'album'
      ? rawSearchType
      : 'all';

  const artistParamPlatform = parsePlatformParam(searchParams.get('platform'));
  const artistParamId = (searchParams.get('id') || '').trim() || undefined;
  const artistParamName = (searchParams.get('name') || '').trim() || undefined;

  const albumParamPlatform = parsePlatformParam(searchParams.get('platform'));
  const albumParamId = (searchParams.get('id') || '').trim() || undefined;
  const albumParamTitle = (searchParams.get('title') || '').trim() || undefined;
  const albumParamArtist = (searchParams.get('artist') || '').trim() || undefined;

  const [searchInput, setSearchInput] = useState(submittedSearch);
  const [artistTab, setArtistTab] = useState<'songs' | 'albums'>('songs');
  const [bioExpanded, setBioExpanded] = useState(false);
  const [albumDescExpanded, setAlbumDescExpanded] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    if (view === 'search' && submittedSearch) {
      setSearchInput(submittedSearch);
    }
  }, [view, submittedSearch]);

  useEffect(() => {
    setArtistTab('songs');
    setBioExpanded(false);
  }, [artistParamPlatform, artistParamId, artistParamName]);

  useEffect(() => {
    setAlbumDescExpanded(false);
  }, [albumParamPlatform, albumParamId, albumParamTitle]);

  const setView = (nextView: MusicView) => {
    if (nextView === 'home') {
      setSearchParams({});
      return;
    }
    const next = new URLSearchParams({ view: nextView });
    if (nextView === 'charts' && activeChartId) next.set('chart', activeChartId);
    if (nextView === 'playlist' && activePlaylistId) next.set('playlist', activePlaylistId);
    if (nextView === 'discover' && activeDiscoverCat) next.set('cat', activeDiscoverCat);
    if (nextView === 'discoverPlaylist' && activeDiscoverPlaylistId) {
      next.set('dp', activeDiscoverPlaylistId);
    }
    if (nextView === 'search' && submittedSearch) {
      next.set('q', submittedSearch);
      next.set('type', searchType);
      next.set('platform', searchPlatform);
    }
    setSearchParams(next);
  };

  const openDiscoverCat = (cat: string) => {
    setSearchParams({ view: 'discover', cat });
  };

  const openDiscoverPlaylist = (dpId: string) => {
    setSearchParams({ view: 'discoverPlaylist', dp: dpId });
  };

  const openChart = (chartId: string) => {
    setSearchParams({ view: 'charts', chart: chartId });
  };

  const openPlaylist = (playlistId: string) => {
    setSearchParams({ view: 'playlist', playlist: playlistId });
  };

  const openSearch = (q: string, nextType: MusicSearchType = searchType, nextPlatform: MusicPlatform | 'all' = searchPlatform) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setSearchParams({
      view: 'search',
      q: trimmed,
      type: nextType,
      platform: nextPlatform,
    });
  };

  const handleOpenArtist = (artist: MusicArtistRef) => {
    setSearchParams(buildMusicArtistParams(artist));
  };

  const handleOpenAlbum = (album: {
    platform?: MusicPlatform;
    id?: string;
    title?: string;
    artist?: string;
  }) => {
    setSearchParams(buildMusicAlbumParams(album));
  };

  const handleGoBack = () => {
    const histIdx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (histIdx > 0) {
      navigate(-1);
    } else {
      setSearchParams({});
    }
  };

  // 导入歌单状态
  const [importMode, setImportMode] = useState<'link' | 'text'>('link');
  const [importContent, setImportContent] = useState('');
  const [importName, setImportName] = useState('');
  const [importPreview, setImportPreview] = useState<MusicImportPreview | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // 音源管理输入状态
  const [newSourceName, setNewSourceName] = useState('');
  const [newSourceUrl, setNewSourceUrl] = useState('');

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg(prev => (prev === msg ? null : prev));
    }, 2600);
  };

  // 本机离线曲库索引与后台下载队列状态
  const mOwner = musicOwner();
  const offlineVersion = useSyncExternalStore(
    subscribeMusicOffline,
    getMusicOfflineVersion,
    getMusicOfflineVersion,
  );
  const musicTasks = useSyncExternalStore(
    musicDownloadQueue.subscribe,
    musicDownloadQueue.getSnapshot,
    musicDownloadQueue.getSnapshot,
  );
  const [offlineTrackIds, setOfflineTrackIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let active = true;
    void musicOfflineStore
      .listBucket('offline', mOwner)
      .then(list => {
        if (active) setOfflineTrackIds(new Set(list.map(e => e.trackId)));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [mOwner, offlineVersion]);

  const ownerDownloadMap = useMemo(() => {
    const map = new Map<string, (typeof musicTasks)[number]>();
    for (const t of musicTasks) {
      if (t.owner === mOwner) map.set(t.track.id, t);
    }
    return map;
  }, [mOwner, musicTasks]);
  const activeDownloadCount = useMemo(
    () =>
      musicTasks.filter(
        t => t.owner === mOwner && (t.status === 'downloading' || t.status === 'queued'),
      ).length,
    [mOwner, musicTasks],
  );

  const handleDownloadTrack = (track: MusicTrack) => {
    if (offlineTrackIds.has(track.id)) {
      showToast(`「${track.title}」已在离线音乐库中`);
      return;
    }
    const existing = ownerDownloadMap.get(track.id);
    if (existing && (existing.status === 'downloading' || existing.status === 'queued')) {
      musicDownloadQueue.cancel(track.id, mOwner);
      showToast(`已取消下载「${track.title}」`);
      return;
    }
    musicDownloadQueue.enqueueTrack(track, preferredQuality, mOwner);
    showToast(`已加入后台离线下载：「${track.title}」`);
  };

  const handleDownloadBatch = (tracks: MusicTrack[], label: string) => {
    const pending = tracks.filter(t => !offlineTrackIds.has(t.id));
    if (pending.length === 0) {
      showToast(`「${label}」全部曲目均已离线`);
      return;
    }
    const added = musicDownloadQueue.enqueueBatch(pending, preferredQuality, mOwner);
    showToast(`已加入 ${added} 首曲目到后台离线下载队列`);
  };

  // 首页 & 音乐库数据（优先复用本机缓存镜像，切页返回 0ms 秒出并后台静默刷新）
  const cachedMusicHome = clientCache.peek<MusicHomeResponse>('music', 'home', 12 * 3600_000);
  const { data: homeData, isLoading: homeLoading } = useQuery({
    queryKey: ['music', 'home'],
    queryFn: musicApi.getHome,
    staleTime: 60_000,
    initialData: cachedMusicHome?.data,
    initialDataUpdatedAt: cachedMusicHome?.savedAt,
  });

  const cachedMusicLibrary = clientCache.peek<{
    preferredQuality: MusicQuality;
    favorites: MusicTrack[];
    recent: MusicTrack[];
    playlists: MusicPlaylist[];
  }>('music', 'library', 12 * 3600_000);
  const { data: libraryData } = useQuery({
    queryKey: ['music', 'library'],
    queryFn: musicApi.getLibrary,
    staleTime: 30_000,
    initialData: cachedMusicLibrary?.data,
    initialDataUpdatedAt: cachedMusicLibrary?.savedAt,
  });

  const { data: sourcesData } = useQuery({
    queryKey: ['music', 'sources'],
    queryFn: musicApi.getSources,
    enabled: !isPreview || view === 'sources',
    staleTime: 30_000,
  });

  const cachedChartDetail = clientCache.peek<MusicChartDetail>(
    'music',
    `chart:${activeChartId}`,
    6 * 3600_000,
  );
  const {
    data: chartDetail,
    isLoading: chartLoading,
    error: chartError,
  } = useQuery({
    queryKey: ['music', 'chart', activeChartId],
    queryFn: () => musicApi.getChartDetail(activeChartId),
    enabled: view === 'charts' || view === 'home',
    staleTime: 20 * 60_000,
    initialData: cachedChartDetail?.data,
    initialDataUpdatedAt: cachedChartDetail?.savedAt,
  });

  const cachedDaily = clientCache.peek<MusicDailyRecommendResponse>(
    'music',
    'daily',
    6 * 3600_000,
  );
  const {
    data: dailyData,
    isLoading: dailyLoading,
    isFetching: dailyFetching,
    error: dailyError,
  } = useQuery({
    queryKey: ['music', 'daily'],
    queryFn: () => musicApi.getDailyRecommendations(false),
    enabled: view === 'home' || view === 'daily',
    staleTime: 30 * 60_000,
    initialData: cachedDaily?.data,
    initialDataUpdatedAt: cachedDaily?.savedAt,
  });

  const refreshDailyMutation = useMutation({
    mutationFn: () => musicApi.getDailyRecommendations(true),
    onSuccess: fresh => {
      queryClient.setQueryData(['music', 'daily'], fresh);
      showToast('已刷新今日推荐');
    },
    onError: err => {
      showToast(err instanceof Error ? err.message : '刷新失败');
    },
  });

  const {
    data: discoverData,
    isLoading: discoverLoading,
    error: discoverError,
    refetch: refetchDiscover,
  } = useQuery({
    queryKey: ['music', 'discover', view === 'home' ? '全部精选' : activeDiscoverCat],
    queryFn: () =>
      musicApi.getDiscoverPlaylists(view === 'home' ? '全部精选' : activeDiscoverCat),
    enabled: view === 'home' || view === 'discover',
    staleTime: 15 * 60_000,
  });

  const {
    data: discoverDetail,
    isLoading: discoverDetailLoading,
    error: discoverDetailError,
    refetch: refetchDiscoverDetail,
  } = useQuery({
    queryKey: ['music', 'discover-detail', activeDiscoverPlaylistId],
    queryFn: () => musicApi.getDiscoverPlaylistDetail(activeDiscoverPlaylistId),
    enabled: view === 'discoverPlaylist' && Boolean(activeDiscoverPlaylistId),
    staleTime: 20 * 60_000,
  });

  const saveExternalPlaylistMutation = useMutation({
    mutationFn: (input: {
      name: string;
      cover?: string | null;
      origin: string;
      description?: string;
      tracks: MusicTrack[];
    }) => musicApi.createPlaylist(input),
    onSuccess: created => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
      showToast(`已收藏到我的歌单「${created.name}」`);
    },
    onError: err => {
      showToast(err instanceof Error ? err.message : '收藏歌单失败');
    },
  });

  const handleStartRoaming = (seedTrack?: MusicTrack) => {
    void startRoaming({ seedTrack, openOverlay: true })
      .then(() => {
        showToast(seedTrack ? `已基于《${seedTrack.title}》开启漫游` : '已开启私人漫游');
      })
      .catch(err => {
        showToast(err instanceof Error ? err.message : '开启漫游失败');
      });
  };

  const {
    data: searchData,
    isLoading: searchLoading,
    error: searchError,
  } = useQuery({
    queryKey: ['music', 'search', submittedSearch, searchPlatform, searchType],
    queryFn: () => musicApi.search(submittedSearch, searchPlatform, searchType, 1),
    enabled: view === 'search' && submittedSearch.length > 0,
    staleTime: 2 * 60_000,
  });

  const {
    data: artistDetail,
    isLoading: artistLoading,
    error: artistError,
    refetch: refetchArtist,
  } = useQuery({
    queryKey: ['music', 'artist', artistParamPlatform ?? '', artistParamId ?? '', artistParamName ?? ''],
    queryFn: () =>
      musicApi.getArtistDetail({
        platform: artistParamPlatform,
        id: artistParamId,
        name: artistParamName,
      }),
    enabled: view === 'artist' && Boolean(artistParamId || artistParamName),
    staleTime: 20 * 60_000,
  });

  const {
    data: albumDetail,
    isLoading: albumLoading,
    error: albumError,
    refetch: refetchAlbum,
  } = useQuery({
    queryKey: [
      'music',
      'album',
      albumParamPlatform ?? '',
      albumParamId ?? '',
      albumParamTitle ?? '',
      albumParamArtist ?? '',
    ],
    queryFn: () =>
      musicApi.getAlbumDetail({
        platform: albumParamPlatform,
        id: albumParamId,
        title: albumParamTitle,
        artist: albumParamArtist,
      }),
    enabled: view === 'album' && Boolean(albumParamId || albumParamTitle),
    staleTime: 20 * 60_000,
  });

  const playlists = libraryData?.playlists ?? homeData?.playlists ?? [];
  const favorites = libraryData?.favorites ?? homeData?.favorites ?? [];
  const recent = libraryData?.recent ?? homeData?.recent ?? [];
  const charts = homeData?.charts ?? [];
  const sources = sourcesData?.sources ?? homeData?.sources ?? [];

  const activeSourcesCount = useMemo(
    () => sources.filter(s => s.enabled && s.kind !== 'bilibili').length,
    [sources],
  );

  const activePlaylist: MusicPlaylist | null = useMemo(
    () => playlists.find(p => p.id === activePlaylistId) ?? playlists[0] ?? null,
    [activePlaylistId, playlists],
  );

  // Mutations
  const parseImportMutation = useMutation({
    mutationFn: () =>
      musicApi.parseImport({
        mode: importMode,
        content: importContent,
        name: importName || undefined,
      }),
    onSuccess: data => {
      setImportPreview(data);
      setImportError(null);
      showToast(`解析完成，共 ${data.tracks.length} 首曲目`);
    },
    onError: err => {
      setImportError(err instanceof Error ? err.message : '解析失败');
    },
  });

  const confirmImportMutation = useMutation({
    mutationFn: () => {
      if (!importPreview) throw new Error('请先解析歌单');
      return musicApi.createPlaylist({
        name: importName.trim() || importPreview.name,
        cover: importPreview.cover,
        origin: importPreview.origin,
        description: importPreview.description,
        tracks: importPreview.tracks,
      });
    },
    onSuccess: created => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
      setImportPreview(null);
      setImportContent('');
      setImportName('');
      openPlaylist(created.id);
      showToast(`已导入歌单「${created.name}」`);
    },
    onError: err => {
      showToast(err instanceof Error ? err.message : '导入失败');
    },
  });

  const deletePlaylistMutation = useMutation({
    mutationFn: (id: string) => musicApi.deletePlaylist(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
      setView('home');
      showToast('歌单已删除');
    },
  });

  const addSourceMutation = useMutation({
    mutationFn: () =>
      musicApi.addSource({
        name: newSourceName.trim() || undefined,
        url: newSourceUrl.trim(),
      }),
    onSuccess: created => {
      setNewSourceName('');
      setNewSourceUrl('');
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      showToast(`已添加音源「${created.name}」`);
    },
    onError: err => {
      showToast(err instanceof Error ? err.message : '添加音源失败');
    },
  });

  const toggleSourceMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      musicApi.updateSource(id, { enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
    },
  });

  const reorderSourcesMutation = useMutation({
    mutationFn: (ids: string[]) => musicApi.reorderSources(ids),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
    },
  });

  const deleteSourceMutation = useMutation({
    mutationFn: (id: string) => musicApi.deleteSource(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      showToast('音源已移除');
    },
  });

  const probeSourcesMutation = useMutation({
    mutationFn: () => musicApi.probeSources(),
    onSuccess: res => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      const okCount = res.sources.filter(s => s.lastStatus === 'ok').length;
      showToast(`体检完成：${okCount} / ${res.sources.length} 条音源通过真实音频校验`);
    },
    onError: err => {
      showToast(err instanceof Error ? err.message : '体检失败');
    },
  });

  const resetSourcesMutation = useMutation({
    mutationFn: () => musicApi.resetSources(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      showToast('已恢复默认推荐音源');
    },
  });

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = searchInput.trim();
    if (!q) return;
    openSearch(q, view === 'search' ? searchType : 'all', searchPlatform);
  };

  const handleMoveSource = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sources.length) return;
    const ids = sources.map(s => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    reorderSourcesMutation.mutate(ids);
  };

  const renderTrackTable = (
    tracks: MusicRecommendTrack[],
    contextLabel: string,
    opts?: { showRank?: boolean; removablePlaylistId?: string; showReason?: boolean },
  ) => {
    if (tracks.length === 0) {
      return (
        <div className="rounded-xl border border-white/8 bg-[#13151c] px-6 py-12 text-center text-sm text-[#6c707a]">
          暂无曲目
        </div>
      );
    }

    return (
      <div className="pv-track-list w-full">
        <div className="mb-1 grid grid-cols-[36px_minmax(0,1fr)_52px_40px] items-center gap-3 border-b border-white/8 px-3 pb-2 text-xs text-[#6c707a] md:grid-cols-[40px_minmax(0,2.2fr)_minmax(0,1.2fr)_80px_56px_72px]">
          <div className="pr-1 text-right">#</div>
          <div>曲目</div>
          <div className="hidden md:block">{opts?.showReason ? '推荐理由 / 专辑' : '专辑'}</div>
          <div className="hidden md:block">来源</div>
          <div className="text-right">时长</div>
          <div />
        </div>
        <div className="flex flex-col gap-0.5">
          {tracks.map((track, idx) => {
            const isCur = currentTrack?.id === track.id;
            const liked = isFavorite(track.id);
            const platLabel =
              track.platform === 'tx'
                ? 'QQ'
                : track.platform === 'wy'
                  ? '网易云'
                  : track.platform === 'kw'
                    ? '酷我'
                    : 'B站';

            return (
              <div
                key={`${track.id}-${idx}`}
                aria-current={isCur ? 'true' : undefined}
                onClick={() => isPreview && isCur ? togglePlay() : playQueue(tracks, idx, contextLabel)}
                className={`pv-track group grid min-h-12 cursor-pointer grid-cols-[36px_minmax(0,1fr)_52px_40px] items-center gap-3 rounded-lg px-3 py-1 transition-colors md:grid-cols-[40px_minmax(0,2.2fr)_minmax(0,1.2fr)_80px_56px_72px] ${
                  isCur
                    ? 'bg-[#1f232e] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                    : 'hover:bg-white/5'
                }`}
              >
                <div
                  className={`pr-1 text-right font-mono text-xs tabular-nums ${
                    isCur ? 'text-[#d9a441]' : 'text-[#6c707a]'
                  }`}
                >
                  {isPreview ? (
                    <button
                      type="button"
                      className="pv-track-play"
                      aria-label={`${isCur && status === 'playing' ? '暂停' : '播放'} ${track.title}`}
                    >
                      {isCur && status === 'loading' ? <Loader2 size={16} className="animate-spin" />
                        : isCur && status === 'playing' ? <Pause size={15} fill="currentColor" />
                        : <>
                            <span>{String(idx + 1).padStart(2, '0')}</span>
                            <Play size={15} fill="currentColor" />
                          </>}
                    </button>
                  ) : isCur && status === 'loading' ? (
                    <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin text-[#d9a441]" />
                  ) : opts?.showRank ? (
                    String(idx + 1).padStart(2, '0')
                  ) : (
                    idx + 1
                  )}
                </div>

                <div className="flex min-w-0 items-center gap-2.5">
                  <MusicCover src={track.cover} alt={track.title} className="h-8 w-8 rounded-md" />
                  <div className="min-w-0">
                    <div
                      className={`truncate text-[13px] font-medium ${
                        isCur ? 'text-[#d9a441]' : 'text-[#ededf0]'
                      }`}
                    >
                      {track.title}
                    </div>
                    <div className="truncate text-xs text-[#6c707a]">
                      <MusicArtistLinks
                        artist={track.artist}
                        artists={track.artists}
                        platform={track.platform}
                        onArtistClick={handleOpenArtist}
                      />
                    </div>
                  </div>
                </div>

                <div className="hidden truncate text-[13px] text-[#9b9fa8] md:block">
                  {opts?.showReason && track.reason ? (
                    <span
                      title={track.reason}
                      className="inline-block max-w-full truncate rounded-md bg-white/[0.04] px-2 py-0.5 text-xs text-[#a9adb8]"
                    >
                      {track.reason}
                    </span>
                  ) : track.album ? (
                    <button
                      type="button"
                      title={`查看专辑：${track.album}`}
                      onClick={e => {
                        e.stopPropagation();
                        handleOpenAlbum({
                          platform: track.platform,
                          id:
                            track.albumMid ||
                            (track.albumId !== undefined ? String(track.albumId) : undefined),
                          title: track.album,
                          artist: track.artist,
                        });
                      }}
                      className="max-w-full cursor-pointer truncate text-left transition-colors hover:text-[#ededf0] hover:underline"
                    >
                      {track.album}
                    </button>
                  ) : (
                    '—'
                  )}
                </div>

                <div className="hidden overflow-hidden font-mono text-[11px] text-[#6c707a] md:block">
                  {isCur && resolved ? (
                    <span className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap text-[#ededf0]">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          resolved.actualQuality === 'FLAC' ? 'bg-[#4cc38a]' : 'bg-[#d9a441]'
                        }`}
                      />
                      <span className="truncate">{resolved.actualQuality}</span>
                    </span>
                  ) : (
                    platLabel
                  )}
                </div>

                <div className="text-right font-mono text-xs tabular-nums text-[#6c707a]">
                  {track.durationSec > 0 ? formatMusicTime(track.durationSec) : '--:--'}
                </div>

                <div className="flex items-center justify-end gap-0.5">
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      handleStartRoaming(track);
                    }}
                    title="以此歌开启相似漫游"
                    className="hidden h-8 w-8 items-center justify-center rounded-lg text-[#6c707a] transition-colors hover:bg-white/6 hover:text-[#d9a441] group-hover:md:inline-flex"
                  >
                    <Radio className="h-3.5 w-3.5" strokeWidth={1.6} />
                  </button>
                  {(() => {
                    const isOffline = offlineTrackIds.has(track.id);
                    const dlTask = ownerDownloadMap.get(track.id);
                    const isDlBusy = dlTask?.status === 'downloading' || dlTask?.status === 'queued';
                    return (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          handleDownloadTrack(track);
                        }}
                        title={
                          isOffline
                            ? '已离线缓存'
                            : isDlBusy
                              ? `下载中 ${Math.round(dlTask?.percent ?? 0)}%（点击取消）`
                              : '离线下载到本机'
                        }
                        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-white/6 ${
                          isOffline
                            ? 'text-[#4cc38a]'
                            : isDlBusy
                              ? 'text-[#d9a441]'
                              : 'text-[#6c707a] hover:text-[#ededf0]'
                        }`}
                      >
                        {isDlBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.7} />
                        ) : isOffline ? (
                          <Check className="h-3.5 w-3.5" strokeWidth={2} />
                        ) : (
                          <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
                        )}
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      void toggleFavorite(track).then(ok =>
                        showToast(ok ? `已喜欢「${track.title}」` : `已取消喜欢「${track.title}」`),
                      );
                    }}
                    title={liked ? '取消喜欢' : '喜欢'}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#6c707a] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
                  >
                    <Heart
                      className={`h-4 w-4 ${liked ? 'fill-[#e5484d] text-[#e5484d]' : ''}`}
                      strokeWidth={1.5}
                    />
                  </button>
                  {opts?.removablePlaylistId && (
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        void musicApi
                          .removeTrackFromPlaylist(opts.removablePlaylistId!, track.id)
                          .then(() => {
                            void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
                            void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
                            showToast(`已从歌单移除「${track.title}」`);
                          });
                      }}
                      title="移出歌单"
                      className="hidden h-8 w-8 items-center justify-center rounded-lg text-[#6c707a] transition-colors hover:bg-white/6 hover:text-[#e5484d] group-hover:inline-flex"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderArtistCards = (artists: MusicArtistSummary[], compact = false) => {
    if (artists.length === 0) {
      return (
        <div className="rounded-xl border border-white/8 bg-[#13151c] px-6 py-12 text-center text-sm text-[#6c707a]">
          未找到相关歌手
        </div>
      );
    }
    if (compact) {
      return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {artists.map(artist => (
            <button
              key={artist.id}
              type="button"
              onClick={() =>
                handleOpenArtist({
                  name: artist.name,
                  id: artist.artistId,
                  mid: artist.platform === 'tx' ? artist.artistId : undefined,
                  platform: artist.platform,
                })
              }
              className="group flex items-center gap-3 rounded-xl border border-white/8 bg-[#171a22] p-3 text-left transition-colors hover:border-white/16 hover:bg-[#1f232e]"
            >
              <MusicCover
                src={artist.avatar}
                alt={artist.name}
                fallbackIcon="artist"
                className="h-12 w-12 rounded-full"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-[#ededf0] group-hover:text-white">
                  {artist.name}
                </div>
                <div className="mt-0.5 truncate text-xs text-[#6c707a]">
                  {[
                    artist.songCount ? `${artist.songCount} 首单曲` : null,
                    artist.albumCount ? `${artist.albumCount} 张专辑` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || platformLabel(artist.platform)}
                </div>
              </div>
              <ChevronRight
                className="h-4 w-4 shrink-0 text-[#6c707a] transition-transform group-hover:translate-x-0.5 group-hover:text-[#ededf0]"
                strokeWidth={1.5}
              />
            </button>
          ))}
        </div>
      );
    }

    return (
      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5">
        {artists.map(artist => (
          <button
            key={artist.id}
            type="button"
            onClick={() =>
              handleOpenArtist({
                name: artist.name,
                id: artist.artistId,
                mid: artist.platform === 'tx' ? artist.artistId : undefined,
                platform: artist.platform,
              })
            }
            className="group flex flex-col items-center gap-3 rounded-xl border border-white/8 bg-[#171a22] p-4 text-center transition-colors hover:border-white/16 hover:bg-[#1f232e]"
          >
            <MusicCover
              src={artist.avatar}
              alt={artist.name}
              fallbackIcon="artist"
              className="h-24 w-24 rounded-full sm:h-28 sm:w-28"
            />
            <div className="w-full min-w-0">
              <div className="truncate text-[13px] font-medium text-[#ededf0]">{artist.name}</div>
              {artist.alias && (
                <div className="mt-0.5 truncate text-[11px] text-[#6c707a]">{artist.alias}</div>
              )}
              <div className="mt-1 truncate font-mono text-[11px] tabular-nums text-[#6c707a]">
                {[
                  artist.songCount ? `${artist.songCount} 曲` : null,
                  artist.albumCount ? `${artist.albumCount} 专` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || platformLabel(artist.platform)}
              </div>
            </div>
          </button>
        ))}
      </div>
    );
  };

  const renderAlbumCards = (albums: MusicAlbumSummary[], showArtist = true) => {
    if (albums.length === 0) {
      return (
        <div className="rounded-xl border border-white/8 bg-[#13151c] px-6 py-12 text-center text-sm text-[#6c707a]">
          未找到相关专辑
        </div>
      );
    }
    return (
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {albums.map(album => (
          <div
            key={album.id}
            role="button"
            tabIndex={0}
            onClick={() =>
              handleOpenAlbum({
                platform: album.platform,
                id: album.albumId,
                title: album.title,
                artist: album.artist,
              })
            }
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleOpenAlbum({
                  platform: album.platform,
                  id: album.albumId,
                  title: album.title,
                  artist: album.artist,
                });
              }
            }}
            className="group flex cursor-pointer flex-col gap-2.5 rounded-xl border border-white/8 bg-[#171a22] p-3 text-left transition-colors hover:border-white/16 hover:bg-[#1f232e]"
          >
            <div className="relative aspect-square w-full overflow-hidden rounded-lg">
              <MusicCover src={album.cover} alt={album.title} className="h-full w-full rounded-lg" />
              <span className="absolute bottom-2 right-2 grid h-8 w-8 translate-y-1 place-items-center rounded-lg border border-white/14 bg-[#0b0c10]/85 text-[#ededf0] opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-y-0 group-hover:opacity-100">
                <Disc3 className="h-3.5 w-3.5" strokeWidth={1.5} />
              </span>
            </div>
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium text-[#ededf0]">{album.title}</div>
              {showArtist && album.artist && (
                <div className="mt-0.5 truncate text-xs text-[#9b9fa8]">
                  <MusicArtistLinks
                    artist={album.artist}
                    artists={album.artists}
                    platform={album.platform}
                    onArtistClick={handleOpenArtist}
                    asSpan
                  />
                </div>
              )}
              <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[#6c707a]">
                {[
                  album.publishDate,
                  album.songCount ? `${album.songCount} 首` : null,
                  album.albumType,
                ]
                  .filter(Boolean)
                  .join(' · ') || platformLabel(album.platform)}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  };

  const featuredTrack = chartDetail?.tracks?.[0] ?? recent[0] ?? favorites[0] ?? null;
  const hasDaily = Boolean(dailyData?.tracks.length);
  const spotlight = dailyData?.tracks.length ? dailyData.tracks : chartDetail?.tracks ?? [];
  const spotlightTitle = hasDaily || dailyLoading ? '每日推荐'
    : spotlight.length && chartDetail ? chartDetail.title : '发现音乐';

  return (
    <div
      data-view={view}
      className={`pv-music mx-auto flex w-full max-w-[1440px] flex-col md:flex-row ${
        currentTrack ? 'pb-24 sm:pb-24' : 'pb-8'
      }`}
    >
      {/* 桌面端左侧音乐栏 */}
      <aside className="pv-music-rail hidden w-[228px] shrink-0 border-r border-white/8 bg-[#0e1015]/60 px-3 py-5 md:flex md:min-h-[calc(100dvh-60px)] md:flex-col">
        <div className="flex flex-col gap-0.5">
          <div className="px-2.5 pb-2 text-xs font-medium text-[#6c707a]">浏览</div>
          {(
            [
              ['home', isPreview ? '发现音乐' : '首页', Compass],
              ['daily', '每日推荐', CalendarDays],
              ['discover', '精选歌单', LayoutGrid],
              ['aiRadio', 'AI 心情电台', Sparkles],
              ['charts', '榜单', BarChart3],
              ['favorites', '我喜欢的音乐', Heart],
              ['offline', '离线音乐', HardDrive],
              ['import', '导入歌单', Download],
              ['sources', '音源管理', SlidersHorizontal],
            ] as const
          ).map(([id, label, Icon]) => {
            if (!canManageSources && id === 'sources') return null;
            const active =
              view === id || (id === 'discover' && view === 'discoverPlaylist');
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setView(id)}
                className={`flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors ${
                  active
                    ? 'bg-[#1f232e] text-[#ededf0] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                    : 'text-[#9b9fa8] hover:bg-white/5 hover:text-[#ededf0]'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-[#d9a441]' : 'text-[#6c707a]'}`}
                  strokeWidth={1.5}
                />
                <span className="truncate">{label}</span>
                {id === 'favorites' && favorites.length > 0 && (
                  <span className="ml-auto font-mono text-[11px] tabular-nums text-[#6c707a]">
                    {favorites.length}
                  </span>
                )}
                {id === 'offline' && (offlineTrackIds.size > 0 || activeDownloadCount > 0) && (
                  <span className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-[#6c707a]">
                    {activeDownloadCount > 0 && (
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#d9a441]" />
                    )}
                    {offlineTrackIds.size}
                  </span>
                )}
                {id === 'sources' && (
                  <span className="ml-auto font-mono text-[11px] tabular-nums text-[#6c707a]">
                    {activeSourcesCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="mt-6 flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-2.5 pb-2 text-xs font-medium text-[#6c707a]">
            <span>我的歌单</span>
            <button
              type="button"
              onClick={() => setView('import')}
              title="导入外部歌单"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#6c707a] hover:bg-white/6 hover:text-[#ededf0]"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
          {playlists.length === 0 ? (
            <button
              type="button"
              onClick={() => setView('import')}
              className="rounded-lg border border-dashed border-white/10 px-3 py-2.5 text-left text-xs text-[#6c707a] transition-colors hover:border-white/20 hover:text-[#9b9fa8]"
            >
              导入网易云 / QQ 歌单
            </button>
          ) : (
            playlists.map(pl => {
              const active = view === 'playlist' && activePlaylist?.id === pl.id;
              return (
                <button
                  key={pl.id}
                  type="button"
                  aria-current={view === 'playlist' && activePlaylist?.id === pl.id ? 'page' : undefined}
                onClick={() => openPlaylist(pl.id)}
                  className={`flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors ${
                    active
                      ? 'bg-[#1f232e] text-[#ededf0] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                      : 'text-[#9b9fa8] hover:bg-white/5 hover:text-[#ededf0]'
                  }`}
                >
                  <MusicCover src={pl.cover} alt={pl.name} className="h-5 w-5 rounded-[4px]" />
                  <span className="truncate">{pl.name}</span>
                  <span className="ml-auto font-mono text-[11px] tabular-nums text-[#6c707a]">
                    {pl.tracks.length}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {currentTrack && (
          <div className="mt-auto pt-4">
            <button
              type="button"
              onClick={() => openNowPlaying('lyrics')}
              className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-[#9b9fa8] transition-colors hover:bg-white/5 hover:text-[#ededf0]"
            >
              <Disc3 className="h-4 w-4 text-[#d9a441]" strokeWidth={1.5} />
              <span className="truncate">展开播放页</span>
            </button>
          </div>
        )}
      </aside>

      {/* 主内容区 */}
      <div className="pv-music-content min-w-0 flex-1 px-4 py-5 sm:px-7 sm:py-6">
        {/* 顶部音乐内嵌搜索栏 + 音源状态入口 + 移动端切换条 */}
        <div hidden={isPreview} className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <form onSubmit={handleSearchSubmit} className="relative w-full sm:max-w-[340px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6c707a]"
              strokeWidth={1.5}
            />
            <input
              type="search"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              placeholder="搜索歌曲、歌手或专辑"
              className="h-9 w-full rounded-lg border border-white/10 bg-[#13151c] pl-9 pr-3 text-[13px] text-[#ededf0] placeholder:text-[#6c707a] transition-colors focus:border-white/20 focus:bg-[#171a22] focus:outline-none"
            />
          </form>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setView('sources')}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/8 bg-[#13151c] px-3 text-xs font-medium text-[#9b9fa8] transition-colors hover:border-white/16 hover:text-[#ededf0]"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  activeSourcesCount > 0 ? 'bg-[#4cc38a]' : 'bg-[#d9a441]'
                }`}
              />
              <span>{activeSourcesCount} 条主音源已启用</span>
            </button>
            <button
              type="button"
              onClick={() => setView('import')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3 text-xs font-medium text-[#ededf0] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors hover:bg-[#262b38]"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>导入歌单</span>
            </button>
          </div>
        </div>

        {/* 移动端横向子导航 */}
        <div className="pv-music-tabs no-scrollbar mb-5 flex items-center gap-1.5 overflow-x-auto md:hidden">
          {(
            [
              ['home', isPreview ? '推荐' : '首页'],
              ['daily', '每日推荐'],
              ['discover', '精选歌单'],
              ['aiRadio', 'AI 电台'],
              ['charts', '榜单'],
              ['favorites', '喜欢'],
              ['offline', '离线'],
              ['import', '导入歌单'],
              ['sources', '音源'],
            ] as const
          ).filter(([id]) => canManageSources || id !== 'sources').map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-current={view === id || (id === 'discover' && view === 'discoverPlaylist') ? 'page' : undefined}
              onClick={() => setView(id)}
              className={`h-8 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors ${
                view === id || (id === 'discover' && view === 'discoverPlaylist')
                  ? 'bg-[#1f232e] text-[#ededf0]'
                  : 'border border-white/8 bg-[#13151c] text-[#9b9fa8]'
              }`}
            >
              {label}
            </button>
          ))}
          {playlists.map(pl => (
            <button
              key={pl.id}
              type="button"
              aria-current={view === 'playlist' && activePlaylist?.id === pl.id ? 'page' : undefined}
              onClick={() => openPlaylist(pl.id)}
              className={`h-8 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors ${
                view === 'playlist' && activePlaylist?.id === pl.id
                  ? 'bg-[#1f232e] text-[#ededf0]'
                  : 'border border-white/8 bg-[#13151c] text-[#9b9fa8]'
              }`}
            >
              {pl.name}
            </button>
          ))}
        </div>

        {/* 视图 1：首页 */}
        {view === 'home' && (
          <div className="pv-music-home space-y-8">
            {isPreview ? (
              <section className="pv-vinyl">
                <img src="/preview-vinyl.webp" alt="" fetchPriority="high" />
                <div>
                  <div className="pv-kicker">
                    <Disc3 size={18} />
                    {hasDaily && dailyData?.dateKey ? dailyData.dateKey.replaceAll('-', ' / ') : '音乐精选'}
                  </div>
                  <h1>{spotlightTitle}</h1>
                  <p>{dailyLoading ? '正在准备今日推荐…' : spotlight.length
                    ? `${spotlight.length} 首 · ${[...new Set(spotlight.slice(0, 5).map(track => track.artist))].slice(0, 3).join('、')}`
                    : '从精选歌单开始，找到喜欢的声音'}</p>
                  <div className="pv-actions">
                    {spotlight.length && !dailyLoading ? (
                      <button type="button" onClick={() => playQueue(spotlight, 0, spotlightTitle)}>
                        <Play size={16} fill="currentColor" />{hasDaily ? '播放推荐' : '播放热榜'}
                      </button>
                    ) : (
                      <button type="button" onClick={() => setView('discover')}>
                        <LayoutGrid size={16} />浏览歌单
                      </button>
                    )}
                    <button type="button" disabled={roamingLoading}
                      onClick={() => roamingMode !== 'off' ? openNowPlaying('lyrics') : handleStartRoaming()}>
                      {roamingLoading ? <Loader2 size={16} className="animate-spin" /> : <Radio size={17} />}
                      {roamingMode !== 'off' ? '漫游中' : '私人漫游'}
                    </button>
                  </div>
                </div>
              </section>
            ) : (
            <>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">音乐</h1>
                <p className="mt-1 text-[13px] text-[#9b9fa8]">
                  多音源无损解析 · 私人漫游、多路推荐与 AI 心情电台
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={roamingLoading}
                  onClick={() => handleStartRoaming()}
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {roamingLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Radio className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  <span>{roamingMode !== 'off' ? '私人漫游中' : '开启私人漫游'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setView('aiRadio')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0] hover:bg-[#262b38]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#d9a441]" strokeWidth={1.6} />
                  <span>AI 心情电台</span>
                </button>
              </div>
            </div>

            {/* 推荐快捷入口：今日推荐 + 私人漫游 + AI 心情电台 */}
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
              {/* 卡片 1：每日推荐 */}
              <div
                onClick={() => setView('daily')}
                className="group flex cursor-pointer items-center gap-4 rounded-[14px] border border-white/8 bg-[#171a22] p-4 transition-colors hover:border-white/16 hover:bg-[#1c202a]"
              >
                <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-[#13151c]">
                  {dailyData?.tracks?.[0]?.cover ? (
                    <MusicCover
                      src={dailyData.tracks[0].cover}
                      alt="每日推荐"
                      className="h-full w-full rounded-xl"
                    />
                  ) : (
                    <div className="grid h-full w-full place-items-center text-[#d9a441]">
                      <CalendarDays className="h-6 w-6" strokeWidth={1.5} />
                    </div>
                  )}
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0b0c10]/55 font-mono">
                    <span className="text-[10px] uppercase text-[#c5c8d0]">
                      {(dailyData?.dateKey || '').slice(5, 7) || 'TODAY'}
                    </span>
                    <span className="text-lg font-semibold leading-none text-[#ededf0]">
                      {(dailyData?.dateKey || '').slice(8, 10) || new Date().getDate()}
                    </span>
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[14px] font-medium text-[#ededf0]">每日推荐</span>
                    <button
                      type="button"
                      disabled={!dailyData?.tracks?.length}
                      onClick={e => {
                        e.stopPropagation();
                        if (dailyData?.tracks?.length) {
                          playQueue(dailyData.tracks, 0, `每日推荐 · ${dailyData.dateKey}`);
                        }
                      }}
                      title="播放今日推荐"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#ededf0] text-[#0b0c10] opacity-90 transition-transform hover:scale-105 disabled:opacity-40"
                    >
                      <Play className="ml-0.5 h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                    </button>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-[#9b9fa8]">
                    {dailyData?.seedSummary || '结合收藏与最近常听，每天为你多路召回 24 首好歌'}
                  </p>
                </div>
              </div>

              {/* 卡片 2：私人漫游 */}
              <div
                onClick={() => handleStartRoaming()}
                className="group flex cursor-pointer items-center gap-4 rounded-[14px] border border-white/8 bg-[#171a22] p-4 transition-colors hover:border-[#d9a441]/35 hover:bg-[#1c202a]"
              >
                <div className="grid h-16 w-16 shrink-0 place-items-center rounded-xl border border-[#d9a441]/25 bg-[#d9a441]/10 text-[#d9a441]">
                  {roamingLoading ? (
                    <Loader2 className="h-6 w-6 animate-spin" />
                  ) : (
                    <Radio
                      className={`h-6 w-6 ${roamingMode !== 'off' ? 'animate-pulse' : ''}`}
                      strokeWidth={1.6}
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-medium text-[#ededf0]">私人漫游 FM</span>
                    {roamingMode !== 'off' && (
                      <span className="rounded bg-[#d9a441]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#d9a441]">
                        续播中
                      </span>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-[#9b9fa8]">
                    点击即听、播完自动续推相似好歌，跨平台去重且避免连播同歌手
                  </p>
                </div>
              </div>

              {/* 卡片 3：AI 心情电台 */}
              <div
                onClick={() => setView('aiRadio')}
                className="group flex cursor-pointer items-center gap-4 rounded-[14px] border border-white/8 bg-[#171a22] p-4 transition-colors hover:border-white/16 hover:bg-[#1c202a]"
              >
                <div className="grid h-16 w-16 shrink-0 place-items-center rounded-xl border border-white/10 bg-[#13151c] text-[#ededf0]">
                  <Sparkles className="h-6 w-6 text-[#d9a441]" strokeWidth={1.5} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[14px] font-medium text-[#ededf0]">AI 心情电台</span>
                    <ChevronRight
                      className="h-4 w-4 text-[#6c707a] transition-transform group-hover:translate-x-0.5 group-hover:text-[#ededf0]"
                      strokeWidth={1.5}
                    />
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-[#9b9fa8]">
                    一句话说出此刻天气、场景或心情，让 AI 策展带推荐理由的专属歌单
                  </p>
                </div>
              </div>
            </div>

            </>
            )}

            {/* 非对称首屏主推 + 最近播放 */}
            <div hidden={isPreview && !recent.length}
              className={isPreview ? 'pv-recent' : 'grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]'}>
              {!isPreview && (
              <div className="pv-music-banner flex flex-col gap-5 rounded-[14px] border border-white/8 bg-[#171a22] p-5 sm:flex-row sm:items-center">
                <MusicCover
                  src={featuredTrack?.cover ?? charts[0]?.cover}
                  alt={featuredTrack?.title ?? '今日精选'}
                  className="h-28 w-28 rounded-[10px] sm:h-32 sm:w-32"
                />
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex items-center gap-2 font-mono text-xs text-[#6c707a]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#4cc38a]" />
                    <span>
                      {preferredQuality === 'hires' ? 'Hi-Res' : preferredQuality.toUpperCase()} 优先 · 自动跨源兜底
                    </span>
                  </div>
                  <h2 className="truncate text-xl font-medium tracking-[-0.015em] text-[#ededf0]">
                    {featuredTrack ? (
                      <>
                        <span>{featuredTrack.title}</span>
                        {featuredTrack.artist && (
                          <>
                            <span className="mx-1.5 text-[#6c707a]">·</span>
                            <MusicArtistLinks
                              artist={featuredTrack.artist}
                              artists={featuredTrack.artists}
                              platform={featuredTrack.platform}
                              onArtistClick={handleOpenArtist}
                              className="text-[#c5c8d0]"
                            />
                          </>
                        )}
                      </>
                    ) : (
                      '正在加载精选曲目'
                    )}
                  </h2>
                  <p className="mt-1.5 line-clamp-2 text-[13px] text-[#9b9fa8]">
                    {chartDetail
                      ? `${chartDetail.title}第 1 名，共 ${chartDetail.tracks.length} 首曲目，支持直接切源与同步歌词。`
                      : '聚合华语热榜与全球榜单，自动匹配可用无损直链。'}
                  </p>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!chartDetail?.tracks?.length}
                      onClick={() =>
                        chartDetail?.tracks?.length &&
                        playQueue(chartDetail.tracks, 0, `榜单 · ${chartDetail.title}`)
                      }
                      className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                      <span>播放热榜</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setView('charts')}
                      className="inline-flex h-9 items-center rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0] hover:bg-[#262b38]"
                    >
                      浏览全部榜单
                    </button>
                  </div>
                </div>
              </div>

              )}
              <div className="flex flex-col rounded-[14px] border border-white/8 bg-[#171a22] p-4">
                <div className="flex items-center justify-between px-1 pb-2.5 text-[13px] font-medium text-[#9b9fa8]">
                  <span>最近播放</span>
                  {isPreview ? (
                    <button type="button" onClick={() => playQueue(recent, 0, '最近播放')}>
                      <Play size={13} fill="currentColor" />播放全部
                    </button>
                  ) : <span className="font-mono text-[11px] tabular-nums text-[#6c707a]">{recent.length} 首</span>}
                </div>
                {recent.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center py-8 text-xs text-[#6c707a]">
                    播放任意歌曲后，记录会同步保存在服务端
                  </div>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {recent.slice(0, 4).map((t, idx) => {
                      const isCur = currentTrack?.id === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          aria-current={isCur ? 'true' : undefined}
                          onClick={() => isPreview && isCur ? togglePlay() : playQueue(recent, idx, '最近播放')}
                          className={`flex h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors ${
                            isCur ? 'bg-[#1f232e]' : 'hover:bg-white/5'
                          }`}
                        >
                          <MusicCover src={t.cover} alt={t.title} className="h-8 w-8 rounded-md" />
                          <div className="min-w-0 flex-1">
                            <div
                              className={`truncate text-[13px] font-medium ${
                                isCur ? 'text-[#d9a441]' : 'text-[#ededf0]'
                              }`}
                            >
                              {t.title}
                            </div>
                            <div className="truncate text-xs text-[#6c707a]">
                              <MusicArtistLinks
                                artist={t.artist}
                                artists={t.artists}
                                platform={t.platform}
                                onArtistClick={handleOpenArtist}
                                asSpan
                              />
                            </div>
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-[#6c707a]">
                            {formatMusicTime(t.durationSec)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* 精选歌单预览 */}
            <section hidden={isPreview && !discoverLoading && !discoverData?.items.length}>
              <div className="pv-music-section-title mb-3.5 flex items-baseline justify-between">
                <h2 className="text-base font-medium text-[#ededf0]">精选歌单</h2>
                <button
                  type="button"
                  onClick={() => openDiscoverCat('全部精选')}
                  className="inline-flex items-center gap-1 text-xs text-[#6c707a] hover:text-[#ededf0]"
                >
                  <span>发现更多</span>
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
              {discoverLoading ? (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-[0.82] rounded-xl border border-white/6 bg-[#171a22]"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {(discoverData?.items ?? []).slice(0, isPreview ? 5 : 10).map(pl => {
                    const playText = formatPlayCount(pl.playCount);
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => openDiscoverPlaylist(pl.id)}
                        className="group flex flex-col gap-2.5 rounded-xl border border-white/8 bg-[#171a22] p-3 text-left transition-colors hover:border-white/14 hover:bg-[#1f232e]"
                      >
                        <div className="relative aspect-square w-full overflow-hidden rounded-lg">
                          <MusicCover src={pl.cover} alt={pl.name} className="h-full w-full rounded-lg" />
                          {playText && (
                            <span className="absolute right-1.5 top-1.5 rounded bg-[#0b0c10]/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#ededf0] backdrop-blur-sm">
                              {playText}
                            </span>
                          )}
                          <span className="absolute bottom-2 right-2 grid h-8 w-8 translate-y-1 place-items-center rounded-lg border border-white/14 bg-[#0b0c10]/85 text-[#ededf0] opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-y-0 group-hover:opacity-100">
                            <Play className="ml-0.5 h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                          </span>
                        </div>
                        <div className="min-w-0">
                          <div className="line-clamp-2 text-[13px] font-medium leading-snug text-[#ededf0]">
                            {pl.name}
                          </div>
                          <div className="mt-1 truncate text-[11px] text-[#6c707a]">
                            {pl.creator}
                            {pl.trackCount ? ` · ${pl.trackCount} 首` : ''}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 榜单区 */}
            <section hidden={isPreview && !homeLoading && !charts.length}>
              <div className="pv-music-section-title mb-3.5 flex items-baseline justify-between">
                <h2 className="text-base font-medium text-[#ededf0]">榜单</h2>
                {isPreview && Boolean(chartDetail?.tracks.length) && (
                  <button type="button" className="pv-play-chart"
                    onClick={() => chartDetail && playQueue(chartDetail.tracks, 0, chartDetail.title)}>
                    <Play size={13} fill="currentColor" />播放热榜
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setView('charts')}
                  className="inline-flex items-center gap-1 text-xs text-[#6c707a] hover:text-[#ededf0]"
                >
                  <span>查看全部</span>
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
              {homeLoading && charts.length === 0 ? (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-[0.82] rounded-xl border border-white/6 bg-[#171a22]"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {charts.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => openChart(c.id)}
                      className="group flex flex-col gap-2.5 rounded-xl border border-white/8 bg-[#171a22] p-3 text-left transition-colors hover:border-white/14 hover:bg-[#1f232e]"
                    >
                      <div className="relative aspect-square w-full overflow-hidden rounded-lg">
                        <MusicCover src={c.cover} alt={c.title} className="h-full w-full rounded-lg" />
                        <span className="absolute bottom-2 right-2 grid h-8 w-8 translate-y-1 place-items-center rounded-lg border border-white/14 bg-[#0b0c10]/85 text-[#ededf0] opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-y-0 group-hover:opacity-100">
                          <Play className="ml-0.5 h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-[#ededf0]">{c.title}</div>
                        <div className="mt-0.5 truncate text-xs text-[#6c707a]">{c.subtitle}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* 我的歌单与喜欢 */}
            <section>
              <div className="pv-music-section-title mb-3.5 flex items-baseline justify-between">
                <h2 className="text-base font-medium text-[#ededf0]">我的歌单</h2>
                <button
                  type="button"
                  onClick={() => setView('import')}
                  className="inline-flex items-center gap-1 text-xs text-[#6c707a] hover:text-[#ededf0]"
                >
                  <span>导入外部歌单</span>
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                <button
                  type="button"
                  onClick={() => setView('favorites')}
                  className="group flex flex-col gap-2.5 rounded-xl border border-white/8 bg-[#171a22] p-3 text-left transition-colors hover:border-white/14 hover:bg-[#1f232e]"
                >
                  <MusicCover
                    src={favorites[0]?.cover}
                    alt="我喜欢的音乐"
                    className="aspect-square w-full rounded-lg"
                  />
                  <div>
                    <div className="truncate text-[13px] font-medium text-[#ededf0]">我喜欢的音乐</div>
                    <div className="mt-0.5 font-mono text-xs tabular-nums text-[#6c707a]">
                      {favorites.length} 首曲目
                    </div>
                  </div>
                </button>
                {playlists.map(pl => (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => openPlaylist(pl.id)}
                    className="group flex flex-col gap-2.5 rounded-xl border border-white/8 bg-[#171a22] p-3 text-left transition-colors hover:border-white/14 hover:bg-[#1f232e]"
                  >
                    <MusicCover
                      src={pl.cover}
                      alt={pl.name}
                      className="aspect-square w-full rounded-lg"
                    />
                    <div>
                      <div className="truncate text-[13px] font-medium text-[#ededf0]">{pl.name}</div>
                      <div className="mt-0.5 truncate text-xs text-[#6c707a]">
                        {pl.origin} · {pl.tracks.length} 首
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* 视图 1.2：每日推荐 */}
        {view === 'daily' && (
          <div className="space-y-5">
            <div className="pv-music-banner flex flex-col gap-5 rounded-[14px] border border-white/8 bg-[#171a22] p-5 sm:flex-row sm:items-center">
              <div className="relative h-28 w-28 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-[#13151c] sm:h-32 sm:w-32">
                {dailyData?.tracks?.[0]?.cover ? (
                  <MusicCover
                    src={dailyData.tracks[0].cover}
                    alt="每日推荐"
                    className="h-full w-full rounded-xl"
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-[#d9a441]">
                    <CalendarDays className="h-9 w-9" strokeWidth={1.5} />
                  </div>
                )}
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0b0c10]/55 font-mono">
                  <span className="text-xs uppercase tracking-wider text-[#c5c8d0]">
                    {(dailyData?.dateKey || '').slice(0, 7) || 'DAILY'}
                  </span>
                  <span className="text-3xl font-semibold leading-tight text-[#ededf0]">
                    {(dailyData?.dateKey || '').slice(8, 10) || new Date().getDate()}
                  </span>
                </div>
              </div>

              <div className="min-w-0 flex-1">
                <div className="font-mono text-xs text-[#d9a441]">
                  {!isPreview && 'DAILY MIX · '}{dailyData?.dateKey || ''}
                </div>
                <h1 className="mt-1 text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">
                  每日推荐
                </h1>
                <p className="mt-1.5 text-[13px] text-[#9b9fa8]">
                  {dailyData?.seedSummary || '正在根据收藏与最近播放挑选歌曲…'}
                </p>
                {dailyData?.seedTracks && dailyData.seedTracks.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {dailyData.seedTracks.map(s => (
                      <span
                        key={s.id}
                        className="rounded-md border border-white/8 bg-[#13151c] px-2 py-0.5 text-[11px] text-[#9b9fa8]"
                      >
                        {isPreview ? '常听 · ' : '种子：'}{s.title} - {s.artist}
                      </span>
                    ))}
                  </div>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!dailyData?.tracks?.length}
                    onClick={() =>
                      dailyData?.tracks?.length &&
                      playQueue(dailyData.tracks, 0, `每日推荐 · ${dailyData.dateKey}`)
                    }
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                    <span>播放全部</span>
                  </button>
                  <button
                    type="button"
                    disabled={roamingLoading}
                    onClick={() => handleStartRoaming()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#d9a441]/40 bg-[#d9a441]/10 px-3.5 text-[13px] font-medium text-[#d9a441] hover:bg-[#d9a441]/16 disabled:opacity-50"
                  >
                    <Radio className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>私人漫游</span>
                  </button>
                  <button
                    type="button"
                    disabled={refreshDailyMutation.isPending || dailyFetching}
                    onClick={() => refreshDailyMutation.mutate()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0] hover:bg-[#262b38] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${
                        refreshDailyMutation.isPending || dailyFetching ? 'animate-spin' : ''
                      }`}
                      strokeWidth={1.5}
                    />
                    <span>换一批</span>
                  </button>
                  {dailyData?.tracks?.length ? (
                    <button
                      type="button"
                      disabled={saveExternalPlaylistMutation.isPending}
                      onClick={() =>
                        saveExternalPlaylistMutation.mutate({
                          name: `每日推荐 ${dailyData.dateKey}`,
                          cover: dailyData.tracks[0]?.cover ?? null,
                          origin: '每日推荐',
                          description: dailyData.seedSummary,
                          tracks: dailyData.tracks,
                        })
                      }
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#13151c] px-3 text-[13px] font-medium text-[#9b9fa8] hover:border-white/20 hover:text-[#ededf0] disabled:opacity-50"
                    >
                      <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>存为歌单</span>
                    </button>
                  ) : null}
                </div>
              </div>
            </div>

            {dailyLoading ? (
              <div className="flex items-center justify-center gap-2 py-20 text-sm text-[#6c707a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在准备今日推荐…</span>
              </div>
            ) : dailyError ? (
              <div className="rounded-xl border border-white/8 bg-[#171a22] p-10 text-center text-sm text-[#e5484d]">
                {dailyError instanceof Error ? dailyError.message : '加载今日推荐失败'}
              </div>
            ) : (
              renderTrackTable(dailyData?.tracks ?? [], `每日推荐 · ${dailyData?.dateKey || ''}`, {
                showRank: true,
                showReason: true,
              })
            )}
          </div>
        )}

        {/* 视图 1.3：精选歌单发现页 */}
        {view === 'discover' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">精选歌单</h1>
                <p className="mt-1 text-[13px] text-[#9b9fa8]">
                  聚合网易云与 QQ 音乐精品歌单，按语种、流派与使用场景随心逛歌
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-[#6c707a]">
                {activeDiscoverCat} · {discoverData?.items?.length ?? 0} 张歌单
              </span>
            </div>

            {/* 分类胶囊栏 */}
            <div className="flex flex-wrap gap-1.5">
              {(discoverData?.categories ?? ['全部精选', '华语', '欧美', '粤语', '日语', '夜晚', '学习', '摇滚', '民谣', '怀旧']).map(
                cat => {
                  const active = activeDiscoverCat === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => openDiscoverCat(cat)}
                      className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[#ededf0] text-[#0b0c10]'
                          : 'border border-white/8 bg-[#13151c] text-[#9b9fa8] hover:border-white/16 hover:text-[#ededf0]'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                },
              )}
            </div>

            {discoverLoading ? (
              <div className="flex items-center justify-center gap-2 py-20 text-sm text-[#6c707a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在加载「{activeDiscoverCat}」精选歌单…</span>
              </div>
            ) : discoverError ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/8 bg-[#171a22] py-16 text-center">
                <div className="text-sm text-[#e5484d]">
                  {discoverError instanceof Error ? discoverError.message : '加载精选歌单失败'}
                </div>
                <button
                  type="button"
                  onClick={() => void refetchDiscover()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3 text-xs font-medium text-[#ededf0]"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>重试</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                {(discoverData?.items ?? []).map(pl => {
                  const playText = formatPlayCount(pl.playCount);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => openDiscoverPlaylist(pl.id)}
                      className="group flex flex-col gap-2.5 rounded-xl border border-white/8 bg-[#171a22] p-3 text-left transition-colors hover:border-white/16 hover:bg-[#1f232e]"
                    >
                      <div className="relative aspect-square w-full overflow-hidden rounded-lg">
                        <MusicCover src={pl.cover} alt={pl.name} className="h-full w-full rounded-lg" />
                        {playText && (
                          <span className="absolute right-1.5 top-1.5 rounded bg-[#0b0c10]/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#ededf0] backdrop-blur-sm">
                            {playText}
                          </span>
                        )}
                        <span className="absolute bottom-2 right-2 grid h-8 w-8 translate-y-1 place-items-center rounded-lg border border-white/14 bg-[#0b0c10]/85 text-[#ededf0] opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-y-0 group-hover:opacity-100">
                          <Play className="ml-0.5 h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="line-clamp-2 text-[13px] font-medium leading-snug text-[#ededf0]">
                          {pl.name}
                        </div>
                        <div className="mt-1 truncate text-[11px] text-[#6c707a]">
                          {pl.creator}
                          {pl.trackCount ? ` · ${pl.trackCount} 首` : ''}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 视图 1.4：精选歌单详情页 */}
        {view === 'discoverPlaylist' && (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleGoBack}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>返回精选歌单</span>
              </button>
              {discoverDetail && (
                <span className="font-mono text-[11px] text-[#6c707a]">
                  {discoverDetail.creator}
                </span>
              )}
            </div>

            {discoverDetailLoading ? (
              <div className="flex items-center justify-center gap-2 py-24 text-sm text-[#6c707a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在拉取完整歌单曲目…</span>
              </div>
            ) : discoverDetailError ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/8 bg-[#171a22] py-16 text-center">
                <div className="text-sm text-[#e5484d]">
                  {discoverDetailError instanceof Error ? discoverDetailError.message : '加载歌单失败'}
                </div>
                <button
                  type="button"
                  onClick={() => void refetchDiscoverDetail()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3 text-xs font-medium text-[#ededf0]"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>重试</span>
                </button>
              </div>
            ) : discoverDetail ? (
              <>
                <div className="pv-music-banner flex flex-col gap-5 rounded-[14px] border border-white/8 bg-[#171a22] p-5 sm:flex-row sm:items-center">
                  <MusicCover
                    src={discoverDetail.cover}
                    alt={discoverDetail.name}
                    className="h-28 w-28 rounded-xl sm:h-32 sm:w-32"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[#6c707a]">
                      <span>{discoverDetail.platform === 'tx' ? 'QQ 音乐精选' : '网易云精选'}</span>
                      <span>·</span>
                      <span className="tabular-nums">{discoverDetail.tracks.length} 首曲目</span>
                    </div>
                    <h1 className="mt-1 text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">
                      {discoverDetail.name}
                    </h1>
                    {discoverDetail.description && (
                      <p className="mt-1.5 line-clamp-2 whitespace-pre-line text-[13px] text-[#9b9fa8]">
                        {discoverDetail.description}
                      </p>
                    )}
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={discoverDetail.tracks.length === 0}
                        onClick={() =>
                          playQueue(discoverDetail.tracks, 0, `精选 · ${discoverDetail.name}`)
                        }
                        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                        <span>播放全部</span>
                      </button>
                      <button
                        type="button"
                        disabled={discoverDetail.tracks.length === 0}
                        onClick={() => {
                          const idx = Math.floor(Math.random() * discoverDetail.tracks.length);
                          playQueue(discoverDetail.tracks, idx, `精选 · ${discoverDetail.name}`);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0] hover:bg-[#262b38] disabled:opacity-50"
                      >
                        <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>随机播放</span>
                      </button>
                      <button
                        type="button"
                        disabled={saveExternalPlaylistMutation.isPending}
                        onClick={() =>
                          saveExternalPlaylistMutation.mutate({
                            name: discoverDetail.name,
                            cover: discoverDetail.cover,
                            origin: discoverDetail.creator,
                            description: discoverDetail.description,
                            tracks: discoverDetail.tracks,
                          })
                        }
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#13151c] px-3.5 text-[13px] font-medium text-[#9b9fa8] hover:border-white/20 hover:text-[#ededf0] disabled:opacity-50"
                      >
                        {saveExternalPlaylistMutation.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                        )}
                        <span>收藏到我的歌单</span>
                      </button>
                    </div>
                  </div>
                </div>
                {renderTrackTable(discoverDetail.tracks, `精选 · ${discoverDetail.name}`)}
              </>
            ) : null}
          </div>
        )}

        {/* 视图 1.5：AI 心情电台 */}
        {view === 'aiRadio' && (
          <MusicAiRadioView
            onOpenArtist={handleOpenArtist}
            onOpenAlbum={handleOpenAlbum}
            onToast={showToast}
            onPlaylistSaved={openPlaylist}
          />
        )}

        {/* 视图 2：榜单 */}
        {view === 'charts' && (
          <div className="space-y-5">
            <div>
              <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">榜单</h1>
              <p className="mt-1 text-[13px] text-[#9b9fa8]">
                华语热榜与 Spotify / Apple Music 全球榜，播放时自动调度无损音源
              </p>
            </div>
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
              <div className="flex gap-1.5 overflow-x-auto rounded-xl border border-white/8 bg-[#171a22] p-2 lg:flex-col">
                {charts.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => openChart(c.id)}
                    className={`flex shrink-0 items-center gap-2.5 rounded-lg p-2.5 text-left transition-colors lg:w-full ${
                      c.id === activeChartId
                        ? 'bg-[#1f232e] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                        : 'hover:bg-white/5'
                    }`}
                  >
                    <MusicCover src={c.cover} alt={c.title} className="h-9 w-9 rounded-md" />
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-[#ededf0]">{c.title}</div>
                      <div className="mt-0.5 truncate text-[11px] text-[#6c707a]">{c.subtitle}</div>
                    </div>
                  </button>
                ))}
              </div>

              <div className="rounded-[14px] border border-white/8 bg-[#171a22] p-5">
                {chartLoading ? (
                  <div className="flex items-center justify-center gap-2 py-20 text-sm text-[#6c707a]">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在加载榜单曲目（全球榜首次匹配稍慢）…</span>
                  </div>
                ) : chartError ? (
                  <div className="py-16 text-center text-sm text-[#e5484d]">
                    {chartError instanceof Error ? chartError.message : '加载榜单失败'}
                  </div>
                ) : chartDetail ? (
                  <>
                    <div className="mb-5 flex flex-col gap-5 border-b border-white/8 pb-5 sm:flex-row sm:items-center">
                      <MusicCover
                        src={chartDetail.cover}
                        alt={chartDetail.title}
                        className="h-28 w-28 rounded-xl"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-xs text-[#6c707a]">{chartDetail.subtitle}</div>
                        <h2 className="mt-1 text-xl font-medium text-[#ededf0]">
                          {chartDetail.title}
                        </h2>
                        <p className="mt-1 text-[13px] text-[#9b9fa8]">{chartDetail.description}</p>
                        <div className="mt-4 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              playQueue(chartDetail.tracks, 0, `榜单 · ${chartDetail.title}`)
                            }
                            className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10]"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                            <span>播放全部</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const rand = Math.floor(Math.random() * chartDetail.tracks.length);
                              playQueue(chartDetail.tracks, rand, `榜单 · ${chartDetail.title}`);
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0]"
                          >
                            <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
                            <span>随机播放</span>
                          </button>
                        </div>
                      </div>
                    </div>
                    {renderTrackTable(chartDetail.tracks, `榜单 · ${chartDetail.title}`, {
                      showRank: true,
                    })}
                  </>
                ) : null}
              </div>
            </div>
          </div>
        )}

        {/* 视图 3：我喜欢的音乐 */}
        {view === 'favorites' && (
          <div className="space-y-5">
            <div className="flex flex-col gap-5 border-b border-white/8 pb-5 sm:flex-row sm:items-center">
              <MusicCover
                src={favorites[0]?.cover}
                alt="我喜欢的音乐"
                className="h-28 w-28 rounded-xl"
              />
              <div className="min-w-0 flex-1">
                <div className="font-mono text-xs text-[#6c707a]">
                  服务端持久化 · {favorites.length} 首曲目
                </div>
                <h1 className="mt-1 text-2xl font-medium text-[#ededf0]">我喜欢的音乐</h1>
                <p className="mt-1 text-[13px] text-[#9b9fa8]">
                  跨设备自动同步的个人收藏曲目，更换音源站不会丢失收藏。
                </p>
                {favorites.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => playQueue(favorites, 0, '我喜欢的音乐')}
                      className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10]"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                      <span>播放全部</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadBatch(favorites, '我喜欢的音乐')}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1a1d27] px-3.5 text-[13px] font-medium text-[#ededf0] transition-colors hover:bg-[#242836]"
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
                      <span>离线全部</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
            {renderTrackTable(favorites, '我喜欢的音乐')}
          </div>
        )}

        {/* 视图 4：歌单详情 */}
        {view === 'playlist' && activePlaylist && (
          <div className="space-y-5">
            <div className="flex flex-col gap-5 border-b border-white/8 pb-5 sm:flex-row sm:items-center">
              <MusicCover
                src={activePlaylist.cover}
                alt={activePlaylist.name}
                className="h-28 w-28 rounded-xl"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs text-[#6c707a]">
                  <span>{activePlaylist.origin}</span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">{activePlaylist.tracks.length} 首曲目</span>
                </div>
                <h1 className="mt-1 text-2xl font-medium text-[#ededf0]">{activePlaylist.name}</h1>
                {activePlaylist.description && (
                  <p className="mt-1 line-clamp-2 text-[13px] text-[#9b9fa8]">
                    {activePlaylist.description}
                  </p>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={activePlaylist.tracks.length === 0}
                    onClick={() =>
                      playQueue(activePlaylist.tracks, 0, `歌单 · ${activePlaylist.name}`)
                    }
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                    <span>播放全部</span>
                  </button>
                  {activePlaylist.tracks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => handleDownloadBatch(activePlaylist.tracks, activePlaylist.name)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1a1d27] px-3.5 text-[13px] font-medium text-[#ededf0] transition-colors hover:bg-[#242836]"
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
                      <span>离线全部</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => deletePlaylistMutation.mutate(activePlaylist.id)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-[#9b9fa8] hover:bg-white/6 hover:text-[#e5484d]"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>删除歌单</span>
                  </button>
                </div>
              </div>
            </div>
            {renderTrackTable(activePlaylist.tracks, `歌单 · ${activePlaylist.name}`, {
              removablePlaylistId: activePlaylist.id,
            })}
          </div>
        )}

        {/* 视图 4.5：离线音乐与边听边存 */}
        {view === 'offline' && <MusicOfflineView onShowToast={showToast} />}

        {/* 视图 5：导入歌单 */}
        {view === 'import' && (
          <div className="space-y-5">
            <div>
              <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">导入歌单</h1>
              <p className="mt-1 text-[13px] text-[#9b9fa8]">
                支持粘贴网易云 / QQ 音乐公开歌单链接或 ID，也支持纯文本列表逐行匹配曲库
              </p>
            </div>

            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
              <div className="rounded-[14px] border border-white/8 bg-[#171a22] p-5">
                <div className="mb-4 inline-flex gap-1 rounded-[10px] border border-white/8 bg-[#13151c] p-1">
                  <button
                    type="button"
                    onClick={() => setImportMode('link')}
                    className={`h-7 rounded-md px-3 text-xs font-medium ${
                      importMode === 'link'
                        ? 'bg-[#1f232e] text-[#ededf0]'
                        : 'text-[#9b9fa8] hover:text-[#ededf0]'
                    }`}
                  >
                    歌单链接 / ID
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportMode('text')}
                    className={`h-7 rounded-md px-3 text-xs font-medium ${
                      importMode === 'text'
                        ? 'bg-[#1f232e] text-[#ededf0]'
                        : 'text-[#9b9fa8] hover:text-[#ededf0]'
                    }`}
                  >
                    纯文本歌单
                  </button>
                </div>

                {importMode === 'link' ? (
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-[#9b9fa8]">
                        外部歌单链接或纯数字 ID
                      </label>
                      <input
                        type="text"
                        value={importContent}
                        onChange={e => setImportContent(e.target.value)}
                        placeholder="https://music.163.com/#/playlist?id=... 或 QQ 歌单链接"
                        className="h-10 w-full rounded-lg border border-white/12 bg-[#13151c] px-3 font-mono text-[13px] text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                      />
                    </div>
                    <p className="text-xs text-[#6c707a]">
                      歌单曲目导入后持久保存在你的服务端；后续切换或更新音源脚本时无需重新导入。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-[#9b9fa8]">
                        每行一首（格式：歌名 - 歌手，单次最多 60 首）
                      </label>
                      <textarea
                        rows={6}
                        value={importContent}
                        onChange={e => setImportContent(e.target.value)}
                        placeholder={'晴天 - 周杰伦\n三人游 - 方大同\nFirst Love - 宇多田ヒカル'}
                        className="w-full rounded-lg border border-white/12 bg-[#13151c] p-3 text-[13px] leading-relaxed text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div className="mt-3">
                  <label className="mb-1.5 block text-xs font-medium text-[#9b9fa8]">
                    自定义歌单名（可选，留空则沿用原歌单名）
                  </label>
                  <input
                    type="text"
                    value={importName}
                    onChange={e => setImportName(e.target.value)}
                    placeholder="例如：深夜无损收藏"
                    className="h-9 w-full rounded-lg border border-white/12 bg-[#13151c] px-3 text-[13px] text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                  />
                </div>

                {importError && <p className="mt-3 text-xs text-[#e5484d]">{importError}</p>}

                <div className="mt-5 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={parseImportMutation.isPending || !importContent.trim()}
                    onClick={() => parseImportMutation.mutate()}
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                  >
                    {parseImportMutation.isPending && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>解析预览</span>
                  </button>
                </div>
              </div>

              <div className="rounded-[14px] border border-white/8 bg-[#171a22] p-5">
                {!importPreview ? (
                  <div className="py-16 text-center text-sm text-[#6c707a]">
                    在左侧粘贴歌单链接或曲目文本后点击「解析预览」
                  </div>
                ) : (
                  <div>
                    <div className="mb-4 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate text-[15px] font-medium text-[#ededf0]">
                          {importName.trim() || importPreview.name}
                        </div>
                        <div className="mt-0.5 text-xs text-[#6c707a]">
                          {importPreview.origin} · 共 {importPreview.tracks.length} 首
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={confirmImportMutation.isPending}
                        onClick={() => confirmImportMutation.mutate()}
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                      >
                        {confirmImportMutation.isPending && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        <span>确认导入</span>
                      </button>
                    </div>
                    <div className="max-h-[400px] divide-y divide-white/6 overflow-y-auto pr-1">
                      {importPreview.tracks.map((t, idx) => (
                        <div key={`${t.id}-${idx}`} className="flex items-center gap-3 py-2.5">
                          <span className="w-6 text-right font-mono text-[11px] tabular-nums text-[#6c707a]">
                            {idx + 1}
                          </span>
                          <MusicCover src={t.cover} alt={t.title} className="h-8 w-8 rounded-md" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium text-[#ededf0]">
                              {t.title}
                            </div>
                            <div className="truncate text-xs text-[#6c707a]">
                              {[t.artist, t.album].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-[#6c707a]">
                            {formatMusicTime(t.durationSec)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 视图 6：音源管理 */}
        {view === 'sources' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">音源管理</h1>
                <p className="mt-1 text-[13px] text-[#9b9fa8]">
                  兼容洛雪自定义源 (.js) 与 Meting / GD 聚合站，播放时按顺序调度并自动过滤试听与提示音
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => resetSourcesMutation.mutate()}
                  className="inline-flex h-9 items-center rounded-lg px-3 text-xs font-medium text-[#9b9fa8] hover:bg-white/6 hover:text-[#ededf0]"
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  disabled={probeSourcesMutation.isPending}
                  onClick={() => probeSourcesMutation.mutate()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-xs font-medium text-[#ededf0] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${probeSourcesMutation.isPending ? 'animate-spin' : ''}`}
                    strokeWidth={1.5}
                  />
                  <span>{probeSourcesMutation.isPending ? '正在体检…' : '一键真实体检'}</span>
                </button>
              </div>
            </div>

            {/* 默认偏好音质 */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#171a22] px-4 py-3">
              <div className="text-[13px] font-medium text-[#ededf0]">默认偏好音质</div>
              <div className="inline-flex gap-1 rounded-[10px] border border-white/8 bg-[#13151c] p-1">
                {QUALITY_OPTIONS.map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void setPreferredQuality(opt.id)}
                    className={`h-7 rounded-md px-3 text-xs font-medium transition-colors ${
                      preferredQuality === opt.id
                        ? 'bg-[#1f232e] text-[#ededf0]'
                        : 'text-[#9b9fa8] hover:text-[#ededf0]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 导入新音源 */}
            <div className="rounded-xl border border-white/8 bg-[#171a22] p-4">
              <div className="mb-2.5 text-xs font-medium text-[#9b9fa8]">
                添加洛雪音源 (.js 订阅链接) 或 HTTP 聚合 API
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[180px_minmax(0,1fr)_auto]">
                <input
                  type="text"
                  value={newSourceName}
                  onChange={e => setNewSourceName(e.target.value)}
                  placeholder="音源名称（可选）"
                  className="h-9 rounded-lg border border-white/12 bg-[#13151c] px-3 text-[13px] text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                />
                <input
                  type="text"
                  value={newSourceUrl}
                  onChange={e => setNewSourceUrl(e.target.value)}
                  placeholder="https://lx-ms.pages.dev/src/suyin/latest.js"
                  className="h-9 rounded-lg border border-white/12 bg-[#13151c] px-3 font-mono text-xs text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={addSourceMutation.isPending || !newSourceUrl.trim()}
                  onClick={() => addSourceMutation.mutate()}
                  className="inline-flex h-9 items-center justify-center rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                >
                  添加音源
                </button>
              </div>
            </div>

            {/* 音源列表 */}
            <div className="flex flex-col gap-2">
              {sources.map((src, idx) => {
                const dotColor =
                  src.lastStatus === 'ok'
                    ? 'bg-[#4cc38a]'
                    : src.lastStatus === 'warn'
                      ? 'bg-[#d9a441]'
                      : src.lastStatus === 'dead'
                        ? 'bg-[#e5484d]'
                        : 'bg-[#6c707a]';
                const kindLabel =
                  src.kind === 'lx'
                    ? 'LX 脚本'
                    : src.kind === 'bilibili'
                      ? '内置兜底'
                      : src.kind.toUpperCase();

                return (
                  <div
                    key={src.id}
                    className={`grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-white/8 bg-[#171a22] px-4 py-3.5 transition-opacity sm:grid-cols-[28px_minmax(0,1.5fr)_140px_136px] ${
                      src.enabled ? '' : 'opacity-50'
                    }`}
                  >
                    <div className="font-mono text-xs tabular-nums text-[#6c707a]">
                      {String(idx + 1).padStart(2, '0')}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-medium text-[#ededf0]">
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                        <span className="truncate">{src.name}</span>
                        <span className="shrink-0 font-mono text-[11px] text-[#6c707a]">
                          {kindLabel}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[#6c707a]">
                        {src.url}
                      </div>
                    </div>

                    <div className="hidden text-right sm:block">
                      <div
                        className={`font-mono text-xs tabular-nums ${
                          src.lastStatus === 'ok'
                            ? 'text-[#4cc38a]'
                            : src.lastStatus === 'dead'
                              ? 'text-[#e5484d]'
                              : 'text-[#d9a441]'
                        }`}
                      >
                        {src.lastLatencyMs ? `${src.lastLatencyMs} ms` : src.lastStatus === 'dead' ? '不可用' : '就绪'}
                      </div>
                      <div className="truncate text-[11px] text-[#6c707a]">{src.lastNote || '—'}</div>
                    </div>

                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveSource(idx, -1)}
                        title="提高优先级"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#6c707a] hover:bg-white/6 hover:text-[#ededf0] disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === sources.length - 1}
                        onClick={() => handleMoveSource(idx, 1)}
                        title="降低优先级"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#6c707a] hover:bg-white/6 hover:text-[#ededf0] disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                      {src.kind !== 'bilibili' && (
                        <button
                          type="button"
                          onClick={() => deleteSourceMutation.mutate(src.id)}
                          title="删除音源"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#6c707a] hover:bg-white/6 hover:text-[#e5484d]"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          toggleSourceMutation.mutate({ id: src.id, enabled: !src.enabled })
                        }
                        aria-label={`切换 ${src.name}`}
                        className={`relative ml-1 h-5 w-9 rounded-full border transition-colors ${
                          src.enabled
                            ? 'border-[#d9a441] bg-[#d9a441]/15'
                            : 'border-white/14 bg-[#1f232e]'
                        }`}
                      >
                        <span
                          className={`absolute left-0.5 top-0.5 h-3.5 w-3.5 rounded-full transition-transform ${
                            src.enabled ? 'translate-x-4 bg-[#d9a441]' : 'bg-[#9b9fa8]'
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 视图 7：音乐搜索 */}
        {view === 'search' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">
                  搜索「{submittedSearch}」
                </h1>
                <p className="mt-1 text-[13px] text-[#9b9fa8]">
                  {searchData
                    ? searchType === 'all'
                      ? `找到 ${searchData.tracks.length} 首单曲 · ${searchData.artists.length} 位歌手 · ${searchData.albums.length} 张专辑`
                      : searchType === 'song'
                        ? `共找到 ${searchData.tracks.length} 首单曲`
                        : searchType === 'artist'
                          ? `共找到 ${searchData.artists.length} 位歌手`
                          : `共找到 ${searchData.albums.length} 张专辑`
                    : '正在检索曲库…'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex gap-1 rounded-[10px] border border-white/8 bg-[#13151c] p-1">
                  {SEARCH_TYPES.map(t => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => openSearch(submittedSearch, t.id, searchPlatform)}
                      className={`h-7 rounded-md px-3 text-xs font-medium transition-colors ${
                        searchType === t.id
                          ? 'bg-[#1f232e] text-[#ededf0]'
                          : 'text-[#9b9fa8] hover:text-[#ededf0]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="inline-flex gap-1 rounded-[10px] border border-white/8 bg-[#13151c] p-1">
                  {SEARCH_PLATFORMS.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => openSearch(submittedSearch, searchType, p.id)}
                      className={`h-7 rounded-md px-3 text-xs font-medium transition-colors ${
                        searchPlatform === p.id
                          ? 'bg-[#1f232e] text-[#ededf0]'
                          : 'text-[#9b9fa8] hover:text-[#ededf0]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {searchLoading ? (
              <div className="flex items-center justify-center gap-2 py-20 text-sm text-[#6c707a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在搜索…</span>
              </div>
            ) : searchError ? (
              <div className="rounded-xl border border-white/8 bg-[#171a22] py-14 text-center text-sm text-[#e5484d]">
                {searchError instanceof Error ? searchError.message : '搜索失败'}
              </div>
            ) : searchType === 'artist' ? (
              renderArtistCards(searchData?.artists ?? [], false)
            ) : searchType === 'album' ? (
              renderAlbumCards(searchData?.albums ?? [], true)
            ) : searchType === 'song' ? (
              renderTrackTable(searchData?.tracks ?? [], `搜索 · ${submittedSearch}`)
            ) : (
              <div className="space-y-8">
                {(searchData?.artists?.length ?? 0) > 0 && (
                  <section>
                    <div className="mb-3 flex items-baseline justify-between">
                      <h2 className="text-base font-medium text-[#ededf0]">歌手</h2>
                      <button
                        type="button"
                        onClick={() => openSearch(submittedSearch, 'artist', searchPlatform)}
                        className="inline-flex items-center gap-1 text-xs text-[#6c707a] hover:text-[#ededf0]"
                      >
                        <span>更多歌手</span>
                        <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                    {renderArtistCards((searchData?.artists ?? []).slice(0, 4), true)}
                  </section>
                )}

                {(searchData?.albums?.length ?? 0) > 0 && (
                  <section>
                    <div className="mb-3 flex items-baseline justify-between">
                      <h2 className="text-base font-medium text-[#ededf0]">专辑</h2>
                      <button
                        type="button"
                        onClick={() => openSearch(submittedSearch, 'album', searchPlatform)}
                        className="inline-flex items-center gap-1 text-xs text-[#6c707a] hover:text-[#ededf0]"
                      >
                        <span>更多专辑</span>
                        <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                    {renderAlbumCards((searchData?.albums ?? []).slice(0, 5), true)}
                  </section>
                )}

                <section>
                  <div className="mb-3 flex items-baseline justify-between">
                    <h2 className="text-base font-medium text-[#ededf0]">单曲</h2>
                    {(searchData?.tracks?.length ?? 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => openSearch(submittedSearch, 'song', searchPlatform)}
                        className="inline-flex items-center gap-1 text-xs text-[#6c707a] hover:text-[#ededf0]"
                      >
                        <span>只看单曲</span>
                        <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                  {renderTrackTable(searchData?.tracks ?? [], `搜索 · ${submittedSearch}`)}
                </section>
              </div>
            )}
          </div>
        )}

        {/* 视图 8：歌手详情页 */}
        {view === 'artist' && (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleGoBack}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>返回</span>
              </button>
              {artistDetail && (
                <span className="font-mono text-[11px] text-[#6c707a]">
                  曲库来源 · {platformLabel(artistDetail.platform)}
                </span>
              )}
            </div>

            {artistLoading ? (
              <div className="flex items-center justify-center gap-2 py-24 text-sm text-[#6c707a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>
                  正在加载歌手{artistParamName ? `「${artistParamName}」` : ''}…
                </span>
              </div>
            ) : artistError ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/8 bg-[#171a22] px-6 py-16 text-center">
                <div className="text-sm text-[#e5484d]">
                  {artistError instanceof Error ? artistError.message : '加载歌手详情失败'}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void refetchArtist()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3 text-xs font-medium text-[#ededf0] hover:bg-[#262b38]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>重试</span>
                  </button>
                  {artistParamName && (
                    <button
                      type="button"
                      onClick={() => openSearch(artistParamName, 'all', 'all')}
                      className="inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium text-[#9b9fa8] hover:bg-white/6 hover:text-[#ededf0]"
                    >
                      搜索「{artistParamName}」
                    </button>
                  )}
                </div>
              </div>
            ) : artistDetail ? (
              <>
                <div className="pv-music-banner flex flex-col gap-5 rounded-[14px] border border-white/8 bg-[#171a22] p-5 sm:flex-row sm:items-center">
                  <MusicCover
                    src={artistDetail.avatar}
                    alt={artistDetail.name}
                    fallbackIcon="artist"
                    className="h-28 w-28 rounded-full sm:h-32 sm:w-32"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[#6c707a]">
                      <span>歌手</span>
                      {artistDetail.songCount ? (
                        <>
                          <span>·</span>
                          <span className="tabular-nums">{artistDetail.songCount} 首歌曲</span>
                        </>
                      ) : null}
                      {artistDetail.albumCount ? (
                        <>
                          <span>·</span>
                          <span className="tabular-nums">{artistDetail.albumCount} 张专辑</span>
                        </>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-baseline gap-2.5">
                      <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">
                        {artistDetail.name}
                      </h1>
                      {artistDetail.alias && (
                        <span className="text-xs text-[#9b9fa8]">{artistDetail.alias}</span>
                      )}
                    </div>
                    {artistDetail.bio && (
                      <div className="mt-2">
                        <p
                          className={`whitespace-pre-line text-[13px] leading-relaxed text-[#9b9fa8] ${
                            bioExpanded ? '' : 'line-clamp-2'
                          }`}
                        >
                          {artistDetail.bio}
                        </p>
                        {artistDetail.bio.length > 85 && (
                          <button
                            type="button"
                            onClick={() => setBioExpanded(prev => !prev)}
                            className="mt-1 text-xs font-medium text-[#d9a441] hover:underline"
                          >
                            {bioExpanded ? '收起简介' : '展开简介'}
                          </button>
                        )}
                      </div>
                    )}
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={artistDetail.hotTracks.length === 0}
                        onClick={() =>
                          playQueue(artistDetail.hotTracks, 0, `歌手 · ${artistDetail.name}`)
                        }
                        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                        <span>播放热门歌曲</span>
                      </button>
                      <button
                        type="button"
                        disabled={artistDetail.hotTracks.length === 0}
                        onClick={() => {
                          const rand = Math.floor(Math.random() * artistDetail.hotTracks.length);
                          playQueue(artistDetail.hotTracks, rand, `歌手 · ${artistDetail.name}`);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0] hover:bg-[#262b38] disabled:opacity-50"
                      >
                        <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>随机播放</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="inline-flex gap-1 rounded-[10px] border border-white/8 bg-[#13151c] p-1">
                    <button
                      type="button"
                      onClick={() => setArtistTab('songs')}
                      className={`h-7 rounded-md px-3.5 text-xs font-medium transition-colors ${
                        artistTab === 'songs'
                          ? 'bg-[#1f232e] text-[#ededf0]'
                          : 'text-[#9b9fa8] hover:text-[#ededf0]'
                      }`}
                    >
                      热门歌曲 ({artistDetail.hotTracks.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setArtistTab('albums')}
                      className={`h-7 rounded-md px-3.5 text-xs font-medium transition-colors ${
                        artistTab === 'albums'
                          ? 'bg-[#1f232e] text-[#ededf0]'
                          : 'text-[#9b9fa8] hover:text-[#ededf0]'
                      }`}
                    >
                      专辑 ({artistDetail.albums.length})
                    </button>
                  </div>
                </div>

                {artistTab === 'songs'
                  ? renderTrackTable(artistDetail.hotTracks, `歌手 · ${artistDetail.name}`, {
                      showRank: true,
                    })
                  : renderAlbumCards(artistDetail.albums, false)}
              </>
            ) : null}
          </div>
        )}

        {/* 视图 9：专辑详情页 */}
        {view === 'album' && (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleGoBack}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>返回</span>
              </button>
              {albumDetail && (
                <span className="font-mono text-[11px] text-[#6c707a]">
                  曲库来源 · {platformLabel(albumDetail.platform)}
                </span>
              )}
            </div>

            {albumLoading ? (
              <div className="flex items-center justify-center gap-2 py-24 text-sm text-[#6c707a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>
                  正在加载专辑{albumParamTitle ? `《${albumParamTitle}》` : ''}…
                </span>
              </div>
            ) : albumError ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/8 bg-[#171a22] px-6 py-16 text-center">
                <div className="text-sm text-[#e5484d]">
                  {albumError instanceof Error ? albumError.message : '加载专辑详情失败'}
                </div>
                <button
                  type="button"
                  onClick={() => void refetchAlbum()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3 text-xs font-medium text-[#ededf0] hover:bg-[#262b38]"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>重试</span>
                </button>
              </div>
            ) : albumDetail ? (
              <>
                <div className="pv-music-banner flex flex-col gap-5 rounded-[14px] border border-white/8 bg-[#171a22] p-5 sm:flex-row sm:items-center">
                  <MusicCover
                    src={albumDetail.cover}
                    alt={albumDetail.title}
                    className="h-28 w-28 rounded-xl sm:h-32 sm:w-32"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[#6c707a]">
                      <span>{albumDetail.albumType || '专辑'}</span>
                      {albumDetail.publishDate && (
                        <>
                          <span>·</span>
                          <span>{albumDetail.publishDate}</span>
                        </>
                      )}
                      {albumDetail.company && (
                        <>
                          <span>·</span>
                          <span>{albumDetail.company}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="tabular-nums">{albumDetail.tracks.length} 首曲目</span>
                    </div>
                    <h1 className="mt-1 text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">
                      {albumDetail.title}
                    </h1>
                    {albumDetail.artist && (
                      <div className="mt-1.5 text-[13px] text-[#9b9fa8]">
                        <span className="mr-1.5 text-[#6c707a]">歌手</span>
                        <MusicArtistLinks
                          artist={albumDetail.artist}
                          artists={albumDetail.artists}
                          platform={albumDetail.platform}
                          onArtistClick={handleOpenArtist}
                        />
                      </div>
                    )}
                    {albumDetail.description && (
                      <div className="mt-2">
                        <p
                          className={`whitespace-pre-line text-[13px] leading-relaxed text-[#9b9fa8] ${
                            albumDescExpanded ? '' : 'line-clamp-2'
                          }`}
                        >
                          {albumDetail.description}
                        </p>
                        {albumDetail.description.length > 85 && (
                          <button
                            type="button"
                            onClick={() => setAlbumDescExpanded(prev => !prev)}
                            className="mt-1 text-xs font-medium text-[#d9a441] hover:underline"
                          >
                            {albumDescExpanded ? '收起介绍' : '展开介绍'}
                          </button>
                        )}
                      </div>
                    )}
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={albumDetail.tracks.length === 0}
                        onClick={() =>
                          playQueue(albumDetail.tracks, 0, `专辑 · ${albumDetail.title}`)
                        }
                        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                        <span>播放全部</span>
                      </button>
                      <button
                        type="button"
                        disabled={albumDetail.tracks.length === 0}
                        onClick={() => {
                          const rand = Math.floor(Math.random() * albumDetail.tracks.length);
                          playQueue(albumDetail.tracks, rand, `专辑 · ${albumDetail.title}`);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0] hover:bg-[#262b38] disabled:opacity-50"
                      >
                        <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>随机播放</span>
                      </button>
                    </div>
                  </div>
                </div>
                {renderTrackTable(albumDetail.tracks, `专辑 · ${albumDetail.title}`)}
              </>
            ) : null}
          </div>
        )}
      </div>

      {/* 轻量 Toast */}
      {toastMsg && (
        <div className="safe-toast-nav fixed left-1/2 z-50 -translate-x-1/2 rounded-lg border border-white/14 bg-[#1f232e] px-4 py-2 text-xs text-[#ededf0] shadow-lg">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
