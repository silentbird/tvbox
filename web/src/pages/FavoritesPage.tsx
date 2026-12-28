import { useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  Ellipsis,
  Film,
  Heart,
  Loader2,
  MessageSquare,
  Play,
  PlayCircle,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { navigateWithPosterTransition } from '../lib/viewTransition';
import { MediaActionMenu } from '../components/MediaActionMenu';
import { SlidingTabs } from '../components/SlidingTabs';
import { api, proxyImageUrl } from '../lib/api';
import {
  cancelHoverIntent,
  historyPlayUrl,
  prefetchPlayFromHistory,
  prefetchSpiderDetail,
  prefetchTmdbDetail,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import { formatDuration, formatRelativeDate } from '../lib/player';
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
  const dialog = useRef<HTMLDialogElement>(null);
  const [menu, setMenu] = useState<{ item: FavoriteItem; button: HTMLButtonElement }>();
  const [confirmRemove, setConfirmRemove] = useState(false);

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

  const action = useMutation({
    mutationFn: async (choice: WatchStatus | 'remove') => {
      if (!menu) return;
      if (choice === 'remove') await api.deleteFavorite(menu.item.id);
      else await api.updateFavorite(menu.item.id, { status: choice });
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
    },
    onSuccess: () => dialog.current?.close(),
  });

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
    <div className="pv-library mx-auto max-w-[1440px] px-4 pb-10 pt-4 sm:px-6 sm:pb-16 sm:pt-6">
      {/* 标题与分栏 Tab */}
      <div className="mb-4 flex flex-col gap-3 sm:mb-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-4">
        <div className="flex items-center gap-2.5">
          <h1 className="text-lg font-semibold text-white sm:text-xl">我的片单</h1>
          {counts.all > 0 && <span className="tabular-nums">{counts.all}</span>}
        </div>

        {allItems.length > 0 && (
          <SlidingTabs<TabValue>
            className="pv-library-tabs"
            variant="glass"
            value={activeTab}
            onChange={setActiveTab}
            items={TABS.map(tab => ({
              value: tab.id, label: <>{tab.label}<small>{counts[tab.id]}</small></>,
            }))}
          />
        )}
      </div>

      {allItems.length > 0 && (
        <div className="pv-library-filter mb-4 flex items-center gap-2 sm:mb-5">
          <div className="relative min-w-0 flex-1 sm:max-w-sm">
            <Search size={16} className="pointer-events-none absolute left-3 top-3 text-white/60" />
            <input
              type="search"
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              aria-label="筛选片名或短评"
              placeholder="搜索片单"
              className="w-full border pl-9 pr-2 text-sm placeholder:text-white/55"
            />
          </div>
          <label>
            <select aria-label="影片类型" value={mediaFilter} onChange={e => setMediaFilter(e.target.value as MediaFilter)}>
              <option value="all">全部</option>
              <option value="tv">剧集</option>
              <option value="movie">电影</option>
            </select>
            <ChevronDown />
          </label>
          <label>
            <select aria-label="片单排序" value={sortBy} onChange={e => setSortBy(e.target.value as SortBy)}>
              <option value="updatedAt">最近更新</option>
              <option value="rating">个人评分</option>
              <option value="createdAt">加入时间</option>
            </select>
            <ChevronDown />
          </label>
        </div>
      )}

      {isLoading ? (
        <div className="flex min-h-[240px] items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
        </div>
      ) : allItems.length === 0 ? (
        <div className="pv-library-empty">
          <Heart size={34} strokeWidth={1.6} />
          在影片详情页点「想看」即可加入片单
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="py-14 text-center text-sm text-white/70">当前筛选条件下暂无影片</div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {filteredItems.map(item => {
            const poster = proxyImageUrl(item.vodPic);
            const openDetail = (button: HTMLButtonElement) => {
              const previewItem = { vod_id: item.vodId, vod_name: item.vodName, vod_pic: item.vodPic };
              navigateWithPosterTransition(navigate, buildDetailUrl(item), { state: { previewItem } },
                button.closest('.pv-library-item')!.querySelector('[data-poster-key]'));
            };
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

            return (
              <div
                key={item.id}
                className="pv-library-item relative flex gap-3 p-2.5 transition-colors"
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
                  data-poster-key={item.id}
                  onClick={event => openDetail(event.currentTarget)}
                  aria-label={`查看 ${item.vodName} 详情`}
                  className="pv-library-cover relative shrink-0 overflow-hidden bg-black/20 ring-1 ring-white/10"
                >
                  <Film className="absolute inset-0 m-auto text-white/35" strokeWidth={1.5} />
                  {poster && (
                    <img
                      src={poster}
                      alt={item.vodName}
                      loading="lazy"
                      decoding="async"
                      onError={e => { e.currentTarget.hidden = true; }}
                      className="relative h-full w-full object-cover"
                    />
                  )}
                </button>

                <div className="flex min-w-0 flex-1 flex-col py-0.5">
                  <div className="flex items-start gap-1">
                    <button
                      type="button"
                      onClick={event => openDetail(event.currentTarget)}
                      className="min-w-0 flex-1 truncate text-left text-[15px] font-semibold text-white after:absolute after:inset-0 after:rounded-2xl"
                    >
                      {item.vodName}
                    </button>
                    <button type="button" className="relative -mr-2 -mt-2 -mb-2 grid size-10 shrink-0 place-items-center text-white/70 hover:bg-white/10"
                      aria-label={`${item.vodName} 的更多操作`} aria-haspopup="dialog" aria-expanded={menu?.item.id === item.id}
                      onClick={e => {
                        action.reset();
                        setConfirmRemove(false);
                        setMenu({ item, button: e.currentTarget });
                      }}>
                      <Ellipsis size={19} />
                    </button>
                  </div>
                  <p className="truncate text-xs leading-5 text-white/65">
                    {[
                      itemType && (itemType === 'tv' ? '剧集' : '电影'),
                      itemType === 'tv' && item.tmdbSeason ? `第${item.tmdbSeason}季` : null,
                      item.siteKey !== 'tmdb' && item.siteName,
                      formatRelativeDate(item.updatedAt || item.createdAt),
                    ].filter(Boolean).join(' · ')}
                  </p>
                  {item.note && <p className="my-1 line-clamp-2 text-xs leading-relaxed text-white/80">“{item.note}”</p>}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-white/75">
                    <span className="inline-flex items-center gap-1.5">
                      <i className={`size-1.5 rounded-full ${WATCH_STATUS_META[item.status].dotClass}`} />
                      {WATCH_STATUS_META[item.status].label}
                    </span>
                    {item.personalRating && (
                      <span className="inline-flex items-center gap-1 tabular-nums text-yellow-300">
                        <Star size={12} fill="currentColor" />{item.personalRating}
                      </span>
                    )}
                    {newEpCount > 0 ? (
                      <span className="text-emerald-200">更新至第 {updateInfo.airedEpisodes} 集 · +{newEpCount} 未看</span>
                    ) : updateInfo && item.status === 'watching' && (
                      <span>已播 {updateInfo.airedEpisodes}{updateInfo.totalEpisodes > updateInfo.airedEpisodes ? `/${updateInfo.totalEpisodes}` : ''} 集</span>
                    )}
                  </div>

                  {matchedHistory && (
                    <button
                      type="button"
                      className="pv-library-continue relative mt-auto flex min-h-10 items-center gap-1.5 text-xs text-white/85"
                      onPointerEnter={e => scheduleHoverIntent(e.currentTarget, () => prefetchPlayFromHistory(queryClient, matchedHistory))}
                      onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                      onPointerDown={() => prefetchPlayFromHistory(queryClient, matchedHistory)}
                      onClick={() => navigate(historyPlayUrl(matchedHistory), { state: { resumeHistory: matchedHistory } })}
                    >
                      <Play size={11} className="shrink-0" fill="currentColor" />
                      <span className="min-w-0 truncate">
                        看到 {matchedHistory.episodeTitle || matchedHistory.episodeName || `第 ${matchedHistory.episodeIndex + 1} 集`}
                        {matchedHistory.duration > 0 && (progressPct >= 95 ? ' · 已看完' : ` · ${formatDuration(matchedHistory.progress)}`)}
                      </span>
                      <span className="ml-auto shrink-0 font-medium">续播</span>
                      {progressPct > 0 && (
                        <span className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden rounded-full bg-white/20">
                          <i className="block h-full rounded-full bg-white" style={{ width: `${progressPct}%` }} />
                        </span>
                      )}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {menu && (
        <MediaActionMenu ref={dialog} anchor={menu.button} title={menu.item.vodName} onClose={() => setMenu(undefined)}>
          {QUICK_STATUSES.map(({ value, label, Icon }) => (
            <button key={value} type="button" aria-pressed={menu.item.status === value}
              disabled={action.isPending} onClick={() => {
                if (menu.item.status === value) dialog.current?.close();
                else action.mutate(value);
              }}>
              <Icon />{label}
              {menu.item.status === value && <CheckCircle2 className="ml-auto" />}
            </button>
          ))}
          <button type="button" disabled={action.isPending} onClick={() => { dialog.current?.close(); openEditor(menu.item); }}>
            <MessageSquare />评分与短评
          </button>
          <button type="button" className="pv-resume-remove" disabled={action.isPending}
            onClick={() => confirmRemove ? action.mutate('remove') : setConfirmRemove(true)}>
            <Trash2 />{confirmRemove ? '确认移出片单' : '移出片单'}
          </button>
          {action.isError && <p role="alert">操作失败，请重试</p>}
        </MediaActionMenu>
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
