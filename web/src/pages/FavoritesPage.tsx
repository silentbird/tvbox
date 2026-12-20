import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  CheckCircle2,
  Film,
  Loader2,
  MessageSquare,
  Play,
  PlayCircle,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api, proxyImageUrl } from '../lib/api';
import {
  cancelHoverIntent,
  prefetchPlayFromHistory,
  prefetchSpiderDetail,
  prefetchTmdbDetail,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  estimateWatchedEpisodeNumber,
  findMatchingWatchHistory,
  WATCH_STATUS_META,
} from '../lib/watchStatus';
import type { FavoriteItem, TMDBMediaType, WatchHistoryItem, WatchStatus } from '../lib/types';

type TabValue = 'all' | WatchStatus;
type MediaFilter = 'all' | TMDBMediaType;
type SortBy = 'updatedAt' | 'rating' | 'createdAt';

const TABS: Array<{ id: TabValue; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'watching', label: '正在追' },
  { id: 'want', label: '想看' },
  { id: 'watched', label: '已看' },
];

const QUICK_STATUSES: Array<{ value: WatchStatus; label: string; Icon: typeof Bookmark }> = [
  { value: 'want', label: '想看', Icon: Bookmark },
  { value: 'watching', label: '在追', Icon: PlayCircle },
  { value: 'watched', label: '已看', Icon: CheckCircle2 },
];

function buildDetailUrl(item: FavoriteItem): string {
  if (item.tmdbType && item.tmdbId) {
    return `/tmdb/${item.tmdbType}/${item.tmdbId}${
      item.tmdbType === 'tv' && item.tmdbSeason ? `?season=${item.tmdbSeason}` : ''
    }`;
  }
  return `/detail/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}`;
}

function buildResumePlayUrl(history: WatchHistoryItem): string {
  const params = new URLSearchParams({
    source: String(history.sourceIndex),
    ep: String(history.episodeIndex),
  });
  if (history.playFlag) params.set('flag', history.playFlag);
  if (history.tmdbType && history.tmdbId) {
    params.set('tmdbType', history.tmdbType);
    params.set('tmdbId', String(history.tmdbId));
    if (history.tmdbSeason) params.set('season', String(history.tmdbSeason));
  }
  return `/play/${encodeURIComponent(history.siteKey)}/${encodeURIComponent(history.vodId)}?${params.toString()}`;
}

function formatRelativeDate(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

export function FavoritesPage() {
  useDocumentTitle('我的片单');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const tabParam = searchParams.get('tab');
  const activeTab: TabValue =
    tabParam === 'watching' || tabParam === 'want' || tabParam === 'watched' ? tabParam : 'all';

  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all');
  const [sortBy, setSortBy] = useState<SortBy>('updatedAt');
  const [keyword, setKeyword] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // 编辑个人评分/短评弹窗
  const [editingItem, setEditingItem] = useState<FavoriteItem | null>(null);
  const [ratingDraft, setRatingDraft] = useState<number>(0);
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState(false);

  useBodyScrollLock(Boolean(editingItem));
  useEscapeKey(Boolean(editingItem), () => setEditingItem(null));

  const cachedFavorites = readSwrCache<{
    items: FavoriteItem[];
    counts: Record<WatchStatus | 'all', number>;
  }>('home:favorites');
  const { data, isLoading } = useQuery({
    queryKey: ['favorites'],
    queryFn: wrapSwrQuery('home:favorites', () => api.getFavorites()),
    staleTime: 30_000,
    initialData: cachedFavorites?.data,
    initialDataUpdatedAt: cachedFavorites?.savedAt,
  });

  const cachedHistory = readSwrCache<{ items: WatchHistoryItem[] }>('home:history:v2');
  const { data: historyData } = useQuery({
    queryKey: ['history'],
    queryFn: wrapSwrQuery('home:history:v2', api.getHistory),
    staleTime: 15_000,
    initialData: cachedHistory?.data,
    initialDataUpdatedAt: cachedHistory?.savedAt,
  });

  const allItems = data?.items ?? [];
  const counts = data?.counts ?? {
    all: allItems.length,
    want: allItems.filter(i => i.status === 'want').length,
    watching: allItems.filter(i => i.status === 'watching').length,
    watched: allItems.filter(i => i.status === 'watched').length,
  };

  const hasWatchingTv = useMemo(
    () => allItems.some(i => i.status === 'watching' && (i.tmdbType ?? i.mediaType) === 'tv' && i.tmdbId),
    [allItems],
  );

  const { data: updatesData } = useQuery({
    queryKey: ['watchlist', 'updates'],
    queryFn: api.getWatchlistUpdates,
    enabled: hasWatchingTv,
    staleTime: 10 * 60_000,
  });

  const updatesMap = updatesData?.updates ?? {};
  const historyItems = historyData?.items ?? [];

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    const list = allItems.filter(item => {
      if (activeTab !== 'all' && item.status !== activeTab) return false;
      const itemType = item.tmdbType ?? item.mediaType;
      if (mediaFilter !== 'all' && itemType !== mediaFilter) return false;
      if (q) {
        const hay = `${item.vodName} ${item.note ?? ''} ${item.siteName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'rating') {
        const ra = a.personalRating ?? 0;
        const rb = b.personalRating ?? 0;
        if (ra !== rb) return rb - ra;
      }
      if (sortBy === 'createdAt') {
        return (b.createdAt ?? 0) - (a.createdAt ?? 0);
      }
      return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
    });
  }, [allItems, activeTab, mediaFilter, sortBy, keyword]);

  const setActiveTab = (tab: TabValue) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'all') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  const handleStatusChange = async (item: FavoriteItem, status: WatchStatus) => {
    if (item.status === status) return;
    setBusyId(item.id);
    try {
      await api.updateFavorite(item.id, { status });
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (id: string) => {
    if (confirmRemoveId !== id) {
      setConfirmRemoveId(id);
      return;
    }
    setConfirmRemoveId(null);
    setBusyId(id);
    try {
      await api.deleteFavorite(id);
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
    } finally {
      setBusyId(null);
    }
  };

  const openEditor = (item: FavoriteItem) => {
    setEditingItem(item);
    setRatingDraft(item.personalRating ?? 0);
    setNoteDraft(item.note ?? '');
  };

  const handleSaveEditor = async () => {
    if (!editingItem) return;
    setSavingEdit(true);
    try {
      await api.updateFavorite(editingItem.id, {
        personalRating: ratingDraft > 0 ? ratingDraft : null,
        note: noteDraft.trim() ? noteDraft.trim() : null,
      });
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
      setEditingItem(null);
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-10 pt-4 sm:px-6 sm:pb-16 sm:pt-6">
      {/* 标题与分栏 Tab */}
      <div className="mb-4 flex flex-col gap-3 sm:mb-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-4">
        <div className="flex items-center gap-2.5">
          <Bookmark className="h-5 w-5 text-amber-400" strokeWidth={1.75} />
          <h1 className="text-lg font-semibold text-white sm:text-xl">我的片单</h1>
          <span className="rounded-md bg-white/8 px-2 py-0.5 text-xs text-zinc-400 tabular-nums">
            {counts.all}
          </span>
        </div>

        <div className="no-scrollbar flex items-center gap-1 overflow-x-auto rounded-xl border border-white/8 bg-[#12141a] p-1">
          {TABS.map(tab => {
            const active = activeTab === tab.id;
            const count = counts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-amber-400 text-zinc-950'
                    : 'text-zinc-300 hover:bg-white/8 hover:text-white'
                }`}
              >
                {tab.id !== 'all' && !active && (
                  <span className={`h-1.5 w-1.5 rounded-full ${WATCH_STATUS_META[tab.id].dotClass}`} />
                )}
                <span>{tab.label}</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[11px] leading-none tabular-nums ${
                    active ? 'bg-black/15 text-zinc-950' : 'bg-white/8 text-zinc-400'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 筛选与排序栏 */}
      <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-3.5 sm:mb-6 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4 sm:py-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto text-xs">
            <span className="mr-1 shrink-0 text-zinc-500">类型</span>
            {(
              [
                { value: 'all', label: '全部' },
                { value: 'tv', label: '剧集' },
                { value: 'movie', label: '电影' },
              ] as const
            ).map(opt => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setMediaFilter(opt.value)}
                className={`h-8 shrink-0 rounded-lg px-2.5 transition-colors ${
                  mediaFilter === opt.value
                    ? 'bg-amber-400/18 font-medium text-amber-300 ring-1 ring-amber-400/35'
                    : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="hidden h-4 w-px bg-white/10 sm:block" />

          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto text-xs">
            <span className="mr-1 shrink-0 text-zinc-500">排序</span>
            {(
              [
                { value: 'updatedAt', label: '最近更新' },
                { value: 'rating', label: '个人评分' },
                { value: 'createdAt', label: '加入时间' },
              ] as const
            ).map(opt => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setSortBy(opt.value)}
                className={`h-8 shrink-0 rounded-lg px-2.5 transition-colors ${
                  sortBy === opt.value
                    ? 'bg-white/14 font-medium text-white'
                    : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative w-full sm:w-56">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
            strokeWidth={1.75}
          />
          <input
            type="search"
            value={keyword}
            onChange={e => setKeyword(e.target.value)}
            placeholder="筛片名或短评"
            className="h-9 w-full rounded-lg border border-white/10 bg-black/25 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
          />
        </div>
      </div>

      {isLoading ? (
        <div className="flex min-h-[240px] items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-white/8 bg-[#12141a] p-10 text-center text-sm text-zinc-400 sm:p-14">
          {allItems.length === 0
            ? '片单还是空的，在影片详情页点击「想看 / 正在追 / 已看」即可加入管理'
            : '当前筛选条件下暂无影片'}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filteredItems.map(item => {
            const poster = proxyImageUrl(item.vodPic);
            const detailUrl = buildDetailUrl(item);
            const matchedHistory = findMatchingWatchHistory(item, historyItems);
            const updateInfo = updatesMap[item.id];
            const itemType = item.tmdbType ?? item.mediaType;
            const watchedEpNum = estimateWatchedEpisodeNumber(matchedHistory);
            const newEpCount =
              item.status === 'watching' &&
              itemType === 'tv' &&
              updateInfo &&
              updateInfo.airedEpisodes > watchedEpNum
                ? updateInfo.airedEpisodes - watchedEpNum
                : 0;
            const progressPct =
              matchedHistory && matchedHistory.duration > 0
                ? Math.min(100, Math.round((matchedHistory.progress / matchedHistory.duration) * 100))
                : 0;
            const isBusy = busyId === item.id;

            return (
              <div
                key={item.id}
                className="group flex gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-3 transition-colors hover:border-white/16 sm:gap-3.5 sm:p-3.5"
              >
                {/* 海报 */}
                <button
                  type="button"
                  onPointerEnter={e =>
                    scheduleHoverIntent(e.currentTarget, () => {
                      if (item.tmdbType && item.tmdbId) {
                        prefetchTmdbDetail(
                          queryClient,
                          item.tmdbType,
                          item.tmdbId,
                          item.tmdbSeason ?? 1,
                        );
                      } else {
                        prefetchSpiderDetail(queryClient, item.siteKey, item.vodId);
                      }
                    })
                  }
                  onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                  onPointerDown={() => {
                    if (item.tmdbType && item.tmdbId) {
                      prefetchTmdbDetail(
                        queryClient,
                        item.tmdbType,
                        item.tmdbId,
                        item.tmdbSeason ?? 1,
                      );
                    } else {
                      prefetchSpiderDetail(queryClient, item.siteKey, item.vodId);
                    }
                  }}
                  onClick={() => navigate(detailUrl)}
                  className="relative h-32 w-20 shrink-0 overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/10 sm:h-36 sm:w-24"
                >
                  {poster ? (
                    <img
                      src={poster}
                      alt={item.vodName}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      <Film className="h-6 w-6" strokeWidth={1.5} />
                    </div>
                  )}
                  <span
                    className={`absolute left-1.5 top-1.5 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${WATCH_STATUS_META[item.status].badgeClass}`}
                  >
                    {WATCH_STATUS_META[item.status].shortLabel}
                  </span>
                  {item.personalRating && (
                    <span className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-0.5 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 tabular-nums backdrop-blur-sm">
                      <Star className="h-2.5 w-2.5 fill-current" />
                      {item.personalRating}
                    </span>
                  )}
                </button>

                {/* 右侧信息与操作 */}
                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => navigate(detailUrl)}
                        className="line-clamp-1 text-left text-sm font-medium text-white transition-colors hover:text-amber-300"
                      >
                        {item.vodName}
                      </button>
                      <span className="shrink-0 text-[11px] text-zinc-500">
                        {formatRelativeDate(item.updatedAt || item.createdAt)}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {itemType && (
                        <span className="rounded bg-white/8 px-1.5 py-0.5 text-zinc-300">
                          {itemType === 'tv' ? '剧集' : '电影'}
                          {itemType === 'tv' && item.tmdbSeason ? ` · 第${item.tmdbSeason}季` : ''}
                        </span>
                      )}
                      {item.siteName && item.siteKey !== 'tmdb' && (
                        <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-zinc-400">
                          {item.siteName}
                        </span>
                      )}
                      {newEpCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/18 px-1.5 py-0.5 font-medium text-emerald-300 ring-1 ring-emerald-400/25 tabular-nums">
                          更新至第 {updateInfo.airedEpisodes} 集 · +{newEpCount} 未看
                        </span>
                      )}
                      {newEpCount === 0 && updateInfo && item.status === 'watching' && (
                        <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-zinc-400 tabular-nums">
                          已播 {updateInfo.airedEpisodes}
                          {updateInfo.totalEpisodes > updateInfo.airedEpisodes
                            ? `/${updateInfo.totalEpisodes}`
                            : ''}{' '}
                          集
                        </span>
                      )}
                    </div>

                    {/* 追剧进度条 */}
                    {matchedHistory && (
                      <div className="mt-2 rounded-lg border border-white/6 bg-black/25 px-2.5 py-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="flex min-w-0 text-zinc-300 tabular-nums">
                            <span className="truncate">
                              看到 {matchedHistory.episodeTitle || matchedHistory.episodeName || `第 ${matchedHistory.episodeIndex + 1} 集`}
                            </span>
                            {matchedHistory.duration > 0 && (
                              <span className="shrink-0 whitespace-pre">
                                {progressPct >= 95 ? ' · 已看完' : ` · ${formatDuration(matchedHistory.progress)}`}
                              </span>
                            )}
                          </span>
                          <button
                            type="button"
                            onPointerEnter={e =>
                              scheduleHoverIntent(e.currentTarget, () =>
                                prefetchPlayFromHistory(queryClient, matchedHistory),
                              )
                            }
                            onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                            onPointerDown={() =>
                              prefetchPlayFromHistory(queryClient, matchedHistory)
                            }
                            onClick={() => navigate(buildResumePlayUrl(matchedHistory))}
                            className="inline-flex h-6 shrink-0 items-center gap-1 rounded bg-amber-400/20 px-2 text-[11px] font-medium text-amber-300 transition-colors hover:bg-amber-400/30"
                          >
                            <Play className="h-2.5 w-2.5 fill-current" />
                            续播
                          </button>
                        </div>
                        {progressPct > 0 && (
                          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full bg-amber-400"
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* 个人短评 */}
                    {item.note && (
                      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-zinc-400">
                        “{item.note}”
                      </p>
                    )}
                  </div>

                  {/* 底部状态切换与操作 */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-white/6 pt-2">
                    <div className="inline-flex items-center gap-1">
                      {QUICK_STATUSES.map(({ value, label, Icon }) => {
                        const active = item.status === value;
                        return (
                          <button
                            key={value}
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleStatusChange(item, value)}
                            className={`inline-flex h-8 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:opacity-50 sm:h-7 ${
                              active
                                ? WATCH_STATUS_META[value].pillActiveClass
                                : 'border-transparent bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                            }`}
                          >
                            <Icon className="h-3 w-3" />
                            {label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditor(item)}
                        title="编辑个人评分与短评"
                        className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] text-zinc-400 transition-colors hover:bg-white/10 hover:text-amber-200 sm:h-7"
                      >
                        <MessageSquare className="h-3 w-3" />
                        {item.personalRating || item.note ? '编辑' : '短评'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRemove(item.id)}
                        title={confirmRemoveId === item.id ? '再次点击确认移出片单' : '移出片单'}
                        aria-label={confirmRemoveId === item.id ? '确认移出片单' : '移出片单'}
                        className={`inline-flex h-8 items-center justify-center rounded-md transition-colors disabled:opacity-50 sm:h-7 ${
                          confirmRemoveId === item.id
                            ? 'bg-rose-500/20 px-2 text-[11px] font-medium text-rose-200'
                            : 'w-8 text-zinc-500 hover:bg-rose-500/20 hover:text-rose-300 sm:w-7'
                        }`}
                      >
                        {confirmRemoveId === item.id ? '确认移出' : <Trash2 className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 个人评分/短评编辑弹窗（手机端底部抽屉） */}
      {editingItem && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setEditingItem(null)}
        >
          <div
            className="safe-bottom-sheet max-h-[88dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl border-t border-white/12 bg-[#12141a] p-5 sm:rounded-2xl sm:border"
            onClick={e => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15 sm:hidden" />
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate text-base font-medium text-white">{editingItem.vodName}</h2>
                <p className="mt-0.5 text-xs text-zinc-400">记录你的个人评分与观影短评</p>
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setEditingItem(null)}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4">
              <div className="mb-2 flex items-center justify-between text-xs text-zinc-400">
                <span>个人评分（1~10 分）</span>
                {ratingDraft > 0 && (
                  <button
                    type="button"
                    onClick={() => setRatingDraft(0)}
                    className="text-zinc-400 hover:text-zinc-200"
                  >
                    清除评分
                  </button>
                )}
              </div>
              <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRatingDraft(ratingDraft === n ? 0 : n)}
                    className={`h-9 rounded-lg text-xs font-medium tabular-nums transition-colors sm:h-8 ${
                      ratingDraft === n
                        ? 'bg-amber-400 text-zinc-950'
                        : n <= ratingDraft
                          ? 'bg-amber-400/20 text-amber-200'
                          : 'bg-white/[0.05] text-zinc-400 hover:bg-white/12 hover:text-white'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-5">
              <label className="mb-1.5 block text-xs text-zinc-400">短评（最多 300 字）</label>
              <textarea
                rows={3}
                maxLength={300}
                value={noteDraft}
                onChange={e => setNoteDraft(e.target.value)}
                placeholder="写点观影感受或看点记录"
                className="w-full resize-none rounded-lg border border-white/10 bg-black/30 px-3 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="h-9 rounded-lg border border-white/10 px-4 text-xs text-zinc-300 hover:bg-white/10"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => void handleSaveEditor()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {savingEdit && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
