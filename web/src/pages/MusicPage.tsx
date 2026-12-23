import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  ChevronRight,
  Compass,
  Disc3,
  Download,
  Heart,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shuffle,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { musicApi } from '../lib/musicApi';
import { useMusicPlayer } from '../lib/musicPlayerContext';
import type {
  MusicImportPreview,
  MusicPlatform,
  MusicPlaylist,
  MusicQuality,
  MusicTrack,
} from '../lib/musicTypes';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { formatMusicTime, MusicCover } from '../components/music/MusicCover';

type MusicView = 'home' | 'charts' | 'playlist' | 'favorites' | 'import' | 'sources' | 'search';

const QUALITY_OPTIONS: Array<{ id: MusicQuality; label: string }> = [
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

export function MusicPage() {
  useDocumentTitle('音乐');
  const queryClient = useQueryClient();
  const {
    currentTrack,
    resolved,
    status,
    preferredQuality,
    playQueue,
    toggleFavorite,
    isFavorite,
    openNowPlaying,
    setPreferredQuality,
  } = useMusicPlayer();

  const [view, setView] = useState<MusicView>('home');
  const [activeChartId, setActiveChartId] = useState('qq:26');
  const [activePlaylistId, setActivePlaylistId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [searchPlatform, setSearchPlatform] = useState<MusicPlatform | 'all'>('all');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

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

  // 首页 & 音乐库数据
  const { data: homeData, isLoading: homeLoading } = useQuery({
    queryKey: ['music', 'home'],
    queryFn: musicApi.getHome,
    staleTime: 60_000,
  });

  const { data: libraryData } = useQuery({
    queryKey: ['music', 'library'],
    queryFn: musicApi.getLibrary,
    staleTime: 30_000,
  });

  const { data: sourcesData } = useQuery({
    queryKey: ['music', 'sources'],
    queryFn: musicApi.getSources,
    staleTime: 30_000,
  });

  const {
    data: chartDetail,
    isLoading: chartLoading,
    error: chartError,
  } = useQuery({
    queryKey: ['music', 'chart', activeChartId],
    queryFn: () => musicApi.getChartDetail(activeChartId),
    enabled: view === 'charts' || view === 'home',
    staleTime: 20 * 60_000,
  });

  const {
    data: searchData,
    isLoading: searchLoading,
    error: searchError,
  } = useQuery({
    queryKey: ['music', 'search', submittedSearch, searchPlatform],
    queryFn: () => musicApi.search(submittedSearch, searchPlatform, 1),
    enabled: view === 'search' && submittedSearch.length > 0,
    staleTime: 2 * 60_000,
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
      setActivePlaylistId(created.id);
      setView('playlist');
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
    setSubmittedSearch(q);
    setView('search');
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
    tracks: MusicTrack[],
    contextLabel: string,
    opts?: { showRank?: boolean; removablePlaylistId?: string },
  ) => {
    if (tracks.length === 0) {
      return (
        <div className="rounded-xl border border-white/8 bg-[#13151c] px-6 py-12 text-center text-sm text-[#6c707a]">
          暂无曲目
        </div>
      );
    }

    return (
      <div className="w-full">
        <div className="mb-1 grid grid-cols-[36px_minmax(0,1fr)_52px_40px] items-center gap-3 border-b border-white/8 px-3 pb-2 text-xs text-[#6c707a] md:grid-cols-[40px_minmax(0,2.2fr)_minmax(0,1.2fr)_80px_56px_44px]">
          <div className="pr-1 text-right">#</div>
          <div>曲目</div>
          <div className="hidden md:block">专辑</div>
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
                onClick={() => playQueue(tracks, idx, contextLabel)}
                className={`group grid h-12 cursor-pointer grid-cols-[36px_minmax(0,1fr)_52px_40px] items-center gap-3 rounded-lg px-3 transition-colors md:grid-cols-[40px_minmax(0,2.2fr)_minmax(0,1.2fr)_80px_56px_44px] ${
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
                  {isCur && status === 'loading' ? (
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
                    <div className="truncate text-xs text-[#6c707a]">{track.artist || '未知歌手'}</div>
                  </div>
                </div>

                <div className="hidden truncate text-[13px] text-[#9b9fa8] md:block">
                  {track.album || '—'}
                </div>

                <div className="hidden font-mono text-[11px] text-[#6c707a] md:block">
                  {isCur && resolved ? (
                    <span className="inline-flex items-center gap-1.5 text-[#ededf0]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          resolved.actualQuality === 'FLAC' ? 'bg-[#4cc38a]' : 'bg-[#d9a441]'
                        }`}
                      />
                      {resolved.actualQuality}
                    </span>
                  ) : (
                    platLabel
                  )}
                </div>

                <div className="text-right font-mono text-xs tabular-nums text-[#6c707a]">
                  {track.durationSec > 0 ? formatMusicTime(track.durationSec) : '--:--'}
                </div>

                <div className="flex items-center justify-end gap-1">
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

  const featuredTrack = chartDetail?.tracks?.[0] ?? recent[0] ?? favorites[0] ?? null;

  return (
    <div
      className={`mx-auto flex w-full max-w-[1440px] flex-col md:flex-row ${
        currentTrack ? 'pb-24 sm:pb-24' : 'pb-8'
      }`}
    >
      {/* 桌面端左侧音乐栏 */}
      <aside className="hidden w-[228px] shrink-0 border-r border-white/8 bg-[#0e1015]/60 px-3 py-5 md:flex md:min-h-[calc(100dvh-60px)] md:flex-col">
        <div className="flex flex-col gap-0.5">
          <div className="px-2.5 pb-2 text-xs font-medium text-[#6c707a]">浏览</div>
          {(
            [
              ['home', '首页', Compass],
              ['charts', '榜单', BarChart3],
              ['favorites', '我喜欢的音乐', Heart],
              ['import', '导入歌单', Download],
              ['sources', '音源管理', SlidersHorizontal],
            ] as const
          ).map(([id, label, Icon]) => {
            const active = view === id;
            return (
              <button
                key={id}
                type="button"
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
                  onClick={() => {
                    setActivePlaylistId(pl.id);
                    setView('playlist');
                  }}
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
      <div className="min-w-0 flex-1 px-4 py-5 sm:px-7 sm:py-6">
        {/* 顶部音乐内嵌搜索栏 + 音源状态入口 + 移动端切换条 */}
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
        <div className="no-scrollbar mb-5 flex items-center gap-1.5 overflow-x-auto md:hidden">
          {(
            [
              ['home', '首页'],
              ['charts', '榜单'],
              ['favorites', '喜欢'],
              ['import', '导入歌单'],
              ['sources', '音源'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={`h-8 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors ${
                view === id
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
              onClick={() => {
                setActivePlaylistId(pl.id);
                setView('playlist');
              }}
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
          <div className="space-y-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">音乐</h1>
                <p className="mt-1 text-[13px] text-[#9b9fa8]">
                  多音源无损解析，自动校验音频头与体积并过滤试听切片
                </p>
              </div>
              {featuredTrack && (
                <button
                  type="button"
                  onClick={() =>
                    playQueue(
                      chartDetail?.tracks?.length ? chartDetail.tracks : recent,
                      0,
                      chartDetail?.tracks?.length ? `榜单 · ${chartDetail.title}` : '最近播放',
                    )
                  }
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10] transition-opacity hover:opacity-90"
                >
                  <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                  <span>立即播放</span>
                </button>
              )}
            </div>

            {/* 非对称首屏主推 + 最近播放 */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
              <div className="flex flex-col gap-5 rounded-[14px] border border-white/8 bg-[#171a22] p-5 sm:flex-row sm:items-center">
                <MusicCover
                  src={featuredTrack?.cover ?? charts[0]?.cover}
                  alt={featuredTrack?.title ?? '今日精选'}
                  className="h-28 w-28 rounded-[10px] sm:h-32 sm:w-32"
                />
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex items-center gap-2 font-mono text-xs text-[#6c707a]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#4cc38a]" />
                    <span>{preferredQuality.toUpperCase()} 优先 · 自动跨源兜底</span>
                  </div>
                  <h2 className="truncate text-xl font-medium tracking-[-0.015em] text-[#ededf0]">
                    {featuredTrack ? `${featuredTrack.title} · ${featuredTrack.artist}` : '正在加载精选曲目'}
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

              <div className="flex flex-col rounded-[14px] border border-white/8 bg-[#171a22] p-4">
                <div className="flex items-center justify-between px-1 pb-2.5 text-[13px] font-medium text-[#9b9fa8]">
                  <span>最近播放</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#6c707a]">
                    {recent.length} 首
                  </span>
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
                          onClick={() => playQueue(recent, idx, '最近播放')}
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
                            <div className="truncate text-xs text-[#6c707a]">{t.artist}</div>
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

            {/* 榜单区 */}
            <section>
              <div className="mb-3.5 flex items-baseline justify-between">
                <h2 className="text-base font-medium text-[#ededf0]">榜单</h2>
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
                      onClick={() => {
                        setActiveChartId(c.id);
                        setView('charts');
                      }}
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
              <div className="mb-3.5 flex items-baseline justify-between">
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
                    onClick={() => {
                      setActivePlaylistId(pl.id);
                      setView('playlist');
                    }}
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
                    onClick={() => setActiveChartId(c.id)}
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
                  <div className="mt-4 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => playQueue(favorites, 0, '我喜欢的音乐')}
                      className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10]"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                      <span>播放全部</span>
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
                  {searchData ? `共找到 ${searchData.tracks.length} 首曲目` : '正在检索曲库…'}
                </p>
              </div>
              <div className="inline-flex gap-1 rounded-[10px] border border-white/8 bg-[#13151c] p-1">
                {SEARCH_PLATFORMS.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSearchPlatform(p.id)}
                    className={`h-7 rounded-md px-3 text-xs font-medium ${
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

            {searchLoading ? (
              <div className="flex items-center justify-center gap-2 py-20 text-sm text-[#6c707a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在搜索…</span>
              </div>
            ) : searchError ? (
              <div className="rounded-xl border border-white/8 bg-[#171a22] py-14 text-center text-sm text-[#e5484d]">
                {searchError instanceof Error ? searchError.message : '搜索失败'}
              </div>
            ) : (
              renderTrackTable(searchData?.tracks ?? [], `搜索 · ${submittedSearch}`)
            )}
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
