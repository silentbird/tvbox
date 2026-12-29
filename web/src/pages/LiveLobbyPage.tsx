import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  Ellipsis,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { LiveFavoritesPanel } from '../components/live/LiveFavoritesPanel';
import { isPreview } from '../lib/preview';
import { currentAccount } from '../lib/accountSession';
import { LiveSpotlight } from '../components/live/LiveSpotlight';
import { LiveShell } from '../components/live/LiveShell';
import { proxyImageUrl } from '../lib/api';
import { liveApi } from '../lib/liveApi';
import {
  cancelHoverIntent,
  prefetchLiveWatchRoom,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery, writeSwrCache } from '../lib/swrCache';
import {
  addRoomToMultiSlots,
  assignDualSlot,
  formatOnlineCount,
  PLATFORM_META,
  saveMultiSlots,
  type LiveFavoriteItem,
  type LiveRoomCard,
  type LiveRoomStatus,
  type WebLivePlatform,
} from '../lib/liveTypes';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const PLATFORM_TABS: Array<{ id: WebLivePlatform | 'all'; label: string; dot?: string }> = [
  { id: 'all', label: '全部平台' },
  { id: 'bilibili', label: '哔哩哔哩', dot: PLATFORM_META.bilibili.dotColor },
  { id: 'huya', label: '虎牙', dot: PLATFORM_META.huya.dotColor },
  { id: 'douyu', label: '斗鱼', dot: PLATFORM_META.douyu.dotColor },
  { id: 'douyin', label: '抖音', dot: PLATFORM_META.douyin.dotColor },
];

export function LiveLobbyPage() {
  useDocumentTitle('聚合直播');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [url, setUrl] = useSearchParams();
  const [local, setLocal] = useState(() => new URLSearchParams());
  const filters = isPreview ? url : local;
  const platform = PLATFORM_TABS.find(tab => tab.id === filters.get('platform'))?.id ?? 'all';
  const category = filters.get('category') || 'all';
  const page = Math.max(1, Number.parseInt(filters.get('page') || '1', 10) || 1);
  const searchKeyword = filters.get('q') || '';
  const [searchDraft, setSearchDraft] = useState('');
  const [panel, setPanel] = useState<'direct' | 'saved' | null>(null);
  const [actionRoom, setActionRoom] = useState('');

  const changeFeed = (key: 'platform' | 'category' | 'q' | 'page', value: string) => {
    const next = new URLSearchParams(filters);
    if (key !== 'page') next.delete('page');
    if (!value || (key === 'page' && value === '1')) next.delete(key);
    else next.set(key, value);
    setActionRoom('');
    if (isPreview) setUrl(next);
    else setLocal(next);
  };
  const [directInput, setDirectInput] = useState('');
  const [directError, setDirectError] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast(curr => (curr === msg ? null : curr));
    }, 2200);
  };

  const cachedCats = readSwrCache<{ categories: Array<{ id: string; label: string }> }>(
    'live:categories',
    7 * 24 * 3600_000,
  );
  const { data: catData } = useQuery({
    queryKey: ['live', 'categories'],
    queryFn: wrapSwrQuery('live:categories', liveApi.getCategories),
    staleTime: 60 * 60_000,
    initialData: cachedCats?.data,
    initialDataUpdatedAt: cachedCats?.savedAt,
  });

  const cachedLiveFavs = readSwrCache<{
    items: LiveFavoriteItem[];
    statuses: Record<string, LiveRoomStatus>;
  }>('live:favorites:status', 6 * 3600_000);
  const {
    data: favData,
    isFetching: favRefreshing,
    isError: favError,
  } = useQuery({
    queryKey: ['live', 'favorites', 'status'],
    queryFn: wrapSwrQuery('live:favorites:status', () => liveApi.getFavorites(true, false)),
    staleTime: 25_000,
    initialData: cachedLiveFavs?.data,
    initialDataUpdatedAt: cachedLiveFavs?.savedAt,
  });

  const { data: dualPresetsData, isError: presetsError, refetch: retryPresets } = useQuery({
    queryKey: ['live', 'presets', 'dual'],
    queryFn: liveApi.getDualPresets,
    enabled: !isPreview || panel === 'saved',
    staleTime: 30_000,
  });

  const isSearching = searchKeyword.trim().length > 0;

  const recommendSwrKey =
    !isSearching && page === 1 ? `live:recommend:${platform}:${category}:1` : null;
  const cachedRecommend = recommendSwrKey
    ? readSwrCache<{
        items: LiveRoomCard[];
        errors: Record<string, string>;
        hasMore: boolean;
      }>(recommendSwrKey, 30 * 60_000)
    : undefined;

  const {
    data: feedData,
    isLoading: feedLoading,
    isFetching: feedFetching,
    error: feedError,
    refetch: refetchFeed,
  } = useQuery({
    queryKey: ['live', isSearching ? 'search' : 'recommend', platform, isSearching ? searchKeyword : category, page],
    queryFn: () =>
      isSearching
        ? liveApi.searchRooms(searchKeyword, platform, page)
        : recommendSwrKey
          ? wrapSwrQuery(recommendSwrKey, () => liveApi.getRecommend(platform, category, page))()
          : liveApi.getRecommend(platform, category, page),
    staleTime: 25_000,
    retry: 1,
    initialData: cachedRecommend?.data,
    initialDataUpdatedAt: cachedRecommend?.savedAt,
  });

  const favSet = useMemo(() => {
    const s = new Set<string>();
    for (const f of favData?.items ?? []) s.add(f.id);
    return s;
  }, [favData?.items]);

  const refreshFavorites = useMutation({
    mutationFn: () => liveApi.getFavorites(true, true),
    onSuccess: data => {
      queryClient.setQueryData(['live', 'favorites', 'status'], data);
      writeSwrCache('live:favorites:status', data);
      showToast('已刷新收藏主播开播状态');
    },
    onError: () => showToast('收藏主播状态刷新失败，请重试'),
  });

  const removeFavoriteMut = useMutation({
    mutationFn: (fav: LiveFavoriteItem) => liveApi.removeFavorite(fav.id).then(() => fav.anchorName),
    onSuccess: name => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'favorites'] });
      showToast(`已取消收藏 ${name}`);
    },
  });

  const toggleFavoriteMut = useMutation({
    mutationFn: async (room: LiveRoomCard) => {
      const id = `${room.platform}:${room.roomId}`;
      if (favSet.has(id)) {
        await liveApi.removeFavorite(id);
        return { added: false, name: room.anchorName };
      }
      await liveApi.addFavorite({
        platform: room.platform,
        roomId: room.roomId,
        anchorName: room.anchorName,
        avatar: room.avatar,
        title: room.title,
      });
      return { added: true, name: room.anchorName };
    },
    onSuccess: res => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'favorites'] });
      showToast(res.added ? `已收藏 ${res.name}` : `已取消收藏 ${res.name}`);
    },
  });

  const removeDualPresetMut = useMutation({
    mutationFn: (id: string) => liveApi.removeDualPreset(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'presets', 'dual'] });
      showToast('已删除双房组合预设');
    },
  });

  const handleDirectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const raw = directInput.trim();
    if (!raw) return;
    setDirectError('');
    try {
      const parsed = await liveApi.parseInput(raw);
      setPanel(null);
      navigate(`/live/watch/${parsed.platform}/${encodeURIComponent(parsed.roomId)}`, { state: { fromLobby: true } });
    } catch (err) {
      setDirectError(err instanceof Error ? err.message : '无法解析该链接');
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    changeFeed('q', searchDraft.trim());
  };

  const handleAddToMulti = (room: { platform: LiveFavoriteItem['platform']; roomId: string; anchorName: string; avatar?: string; title?: string }) => {
    addRoomToMultiSlots(room);
    setActionRoom('');
    showToast(`已将 ${room.anchorName} 加入多屏列表`);
  };

  const handleAssignDual = (
    slot: 'a' | 'b',
    room: { platform: LiveFavoriteItem['platform']; roomId: string; anchorName: string; avatar?: string; title?: string },
  ) => {
    assignDualSlot(slot, room);
    showToast(`已将 ${room.anchorName} 设为合并 ${slot.toUpperCase()} 路`);
    navigate('/live/studio');
  };

  const openFavorite = (fav: LiveFavoriteItem) => {
    navigate(`/live/watch/${fav.platform}/${encodeURIComponent(fav.roomId)}`, { state: { fromLobby: true } });
  };

  const categories = catData?.categories ?? [{ id: 'all', label: '热门' }];
  const items = feedData?.items ?? [];
  const platformErrors = Object.entries(feedData?.errors ?? {});
  const spotlightRooms = useMemo(() => {
    if (!isPreview) return [];
    const favorites: LiveRoomCard[] = [];
    for (const fav of favData?.items ?? []) {
      const status = favData?.statuses?.[fav.id];
      if (!status?.isLive || !status.cover || fav.platform === 'iptv' || fav.platform === 'direct') continue;
      favorites.push({ ...status, platform: fav.platform, roomId: fav.roomId, category: '收藏主播' });
    }
    const feed = feedData?.items ?? [];
    return favorites.length > 0
      ? [...favorites, ...feed.filter(room => !favSet.has(`${room.platform}:${room.roomId}`))]
      : feed;
  }, [feedData, favData, favSet]);

  return (
    <LiveShell
      rightSlot={isPreview ? (
        <div className="pv-lobby-tools">
          <button type="button" aria-expanded={panel === 'direct'}
            onClick={() => setPanel(panel === 'direct' ? null : 'direct')}>
            <Link2 size={16} />链接直达
          </button>
          <button type="button" aria-controls="live-saved" aria-expanded={panel === 'saved'}
            onClick={() => setPanel(panel === 'saved' ? null : 'saved')}>
            <Bookmark size={16} fill={panel === 'saved' ? 'currentColor' : 'none'} />我的收藏
            {favSet.size > 0 && <span>{favSet.size}</span>}
          </button>
        </div>
      ) : (
        <form onSubmit={handleSearchSubmit} className="relative hidden w-60 sm:block">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
            strokeWidth={1.5}
          />
          <input
            type="search"
            value={searchDraft}
            onChange={e => setSearchDraft(e.target.value)}
            placeholder="搜索主播或房间"
            className="h-8 w-full rounded-lg border border-white/[0.08] bg-[#12141a] pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-white/20 focus:bg-[#191c24] focus:outline-none"
          />
          {searchDraft && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => {
                setSearchDraft('');
                changeFeed('q', '');
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          )}
        </form>
      )}
    >
      <div className="pv-lobby flex flex-col gap-5 sm:gap-6">
        {/* 移动端搜索框置顶，避免被收藏主播挤出首屏 */}
        <form hidden={isPreview} onSubmit={handleSearchSubmit} className="flex gap-2 sm:hidden">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
              strokeWidth={1.5}
            />
            <input
              type="search"
              enterKeyHint="search"
              value={searchDraft}
              onChange={e => setSearchDraft(e.target.value)}
              placeholder="搜索主播或房间"
              className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#12141a] pl-9 pr-3 text-base text-zinc-100 placeholder:text-zinc-500 focus:border-white/20 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="h-10 shrink-0 rounded-lg bg-zinc-100 px-4 text-sm font-medium text-[#0b0c10]"
          >
            搜索
          </button>
        </form>

        {/* 顶部直达输入条 */}
        <form
          hidden={isPreview && panel !== 'direct'}
          onSubmit={handleDirectSubmit}
          className="pv-live-direct flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#12141a] p-2 sm:flex-row sm:items-center"
        >
          <div className="flex flex-1 items-center gap-2 px-2">
            <Link2 className="h-4 w-4 shrink-0 text-zinc-500" strokeWidth={1.5} />
            <input
              type="text"
              enterKeyHint="go"
              value={directInput}
              onChange={e => {
                setDirectInput(e.target.value);
                if (directError) setDirectError('');
              }}
              aria-label="输入直播链接或 B 站房间号"
              placeholder={isPreview ? '直播链接、Wikisport 或房间号' : '粘贴 B 站房间号、抖音 / 虎牙 / 斗鱼 / B 站直播间链接、Wikisport 播放器地址或 M3U8 / FLV 直链'}
              className="h-9 w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none sm:h-8"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            {directError && <span className="px-2 text-xs text-red-400">{directError}</span>}
            <button
              type="submit"
              className="h-9 shrink-0 rounded-lg border border-white/10 bg-[#191c24] px-3.5 text-xs font-medium text-zinc-100 transition-colors hover:bg-[#212530] sm:h-8 sm:px-3"
            >
              解析进入
            </button>
          </div>
        </form>

        {/* 收藏主播和双房组合共用同一块浏览区。 */}
        <div hidden={isPreview && panel !== 'saved'} id="live-saved" className="pv-live-saved">
          <LiveFavoritesPanel
            mode="lobby"
            favorites={favData?.items ?? []}
            statuses={favData?.statuses}
            isRefreshing={favRefreshing || refreshFavorites.isPending}
            loadFailed={!favData && favError}
            onRefresh={() => refreshFavorites.mutate()}
            presets={dualPresetsData?.items}
            onRetryPresets={!dualPresetsData && presetsError ? () => void retryPresets() : undefined}
            onOpenPreset={id => navigate(id ? `/live/studio?preset=${encodeURIComponent(id)}` : '/live/studio')}
            onRemovePreset={id => removeDualPresetMut.mutate(id)}
            onOpenWatch={openFavorite}
            onAddToMulti={handleAddToMulti}
            onAssignDual={handleAssignDual}
            onRemoveFavorite={fav => removeFavoriteMut.mutate(fav)}
            onOpenTop4Multi={refs => {
              saveMultiSlots(refs);
              navigate('/live/multi');
            }}
          />
        </div>

        {isPreview && !panel && !isSearching && page === 1 && platform === 'all' && category === 'all' && (
          <LiveSpotlight rooms={spotlightRooms} favorites={favSet}
            busy={toggleFavoriteMut.isPending} onFavorite={room => toggleFavoriteMut.mutate(room)} />
        )}

        {/* 平台与分区筛选条 */}
        <div className="pv-live-filters flex flex-wrap items-center justify-between gap-3">
          <div className="no-scrollbar inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-[10px] border border-white/[0.08] bg-[#12141a] p-1">
            {PLATFORM_TABS.map(tab => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={platform === tab.id}
                onClick={() => changeFeed('platform', tab.id)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition-colors sm:h-7 ${
                  platform === tab.id
                    ? 'bg-[#191c24] text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {tab.dot && (
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tab.dot }} />
                )}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {!isSearching ? (
            <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
              {categories.map(cat => (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={category === cat.id}
                  onClick={() => changeFeed('category', cat.id)}
                  className={`h-8 shrink-0 rounded-lg border px-3 text-[13px] transition-colors ${
                    category === cat.id
                      ? 'border-white/15 bg-[#12141a] text-zinc-100'
                      : 'border-transparent text-zinc-400 hover:bg-[#12141a] hover:text-zinc-200'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <span>搜索：{searchKeyword}</span>
              <button
                type="button"
                onClick={() => {
                  setSearchDraft('');
                  changeFeed('q', '');
                }}
                className="rounded-md border border-white/10 bg-[#191c24] px-2 py-1 text-zinc-200 hover:bg-[#212530]"
              >
                返回热门
              </button>
            </div>
          )}
        </div>

        {/* 部分平台报错/受限提示（非阻塞） */}
        {platformErrors.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/[0.08] bg-[#12141a] px-3 py-2 text-xs text-zinc-400">
            {platformErrors.map(([p, msg]) => {
              const isNotice = msg.includes('Cookie') || msg.includes('登录态');
              return (
                <span key={p} className="inline-flex flex-wrap items-center gap-1.5">
                  <span>
                    {PLATFORM_META[p as WebLivePlatform]?.short || p}
                    {isNotice ? '：' : ' 加载异常：'}
                    {msg}
                  </span>
                  {isNotice && currentAccount()?.role !== 'member' && (
                    <button
                      type="button"
                      onClick={() => navigate('/settings')}
                      className="rounded border border-amber-400/35 bg-amber-400/12 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-400/20"
                    >
                      去设置 Cookie
                    </button>
                  )}
                </span>
              );
            })}
            <button
              type="button"
              onClick={() => void refetchFeed()}
              className="ml-auto text-amber-400 hover:underline"
            >
              重试
            </button>
          </div>
        )}

        {/* 直播房间卡片网格 */}
        {feedLoading ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" strokeWidth={1.75} />
              <span>正在加载直播列表…</span>
            </div>
            <div className="pv-room-grid grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#12141a]"
                >
                  <div className="aspect-video bg-[#191c24]" />
                  <div className="space-y-2 p-4">
                    <div className="h-4 w-4/5 rounded bg-[#191c24]" />
                    <div className="h-3 w-1/2 rounded bg-[#191c24]" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : feedError ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/[0.08] bg-[#12141a] py-16 text-center">
            <p className="text-sm text-red-400">
              {feedError instanceof Error ? feedError.message : '加载直播列表失败'}
            </p>
            <button
              type="button"
              onClick={() => void refetchFeed()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs text-zinc-200 hover:bg-[#212530]"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>重新加载</span>
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/[0.08] bg-[#12141a] py-16 text-center">
            <p className="text-sm text-zinc-400">
              {isSearching ? '未找到匹配的主播或直播间' : '当前分类暂无可显示的直播间'}
            </p>
            <button
              type="button"
              onClick={() => void refetchFeed()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs text-zinc-200 hover:bg-[#212530]"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>刷新列表</span>
            </button>
          </div>
        ) : (
          <>
            <div className="pv-room-grid grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {items.map(room => {
                const favId = `${room.platform}:${room.roomId}`;
                const isFav = favSet.has(favId);
                const meta = PLATFORM_META[room.platform];
                const coverSrc = proxyImageUrl(room.cover);
                const avatarSrc = proxyImageUrl(room.avatar);

                return (
                  <article
                    key={favId}
                    onPointerEnter={e =>
                      scheduleHoverIntent(
                        e.currentTarget,
                        () => prefetchLiveWatchRoom(queryClient, room.platform, room.roomId),
                        110,
                      )
                    }
                    onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                    onPointerDown={e => {
                      if (!isPreview || !(e.target as Element).closest('.pv-room-actions, .pv-room-more')) {
                        prefetchLiveWatchRoom(queryClient, room.platform, room.roomId);
                      }
                    }}
                    className="flex flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#12141a] transition-colors hover:border-white/15 hover:bg-[#151820]"
                  >
                    <div
                      role="button"
                      aria-label={'观看 ' + room.title}
                      tabIndex={0}
                      onClick={() =>
                        navigate(`/live/watch/${room.platform}/${encodeURIComponent(room.roomId)}`, {
                          state: { previewRoom: room, fromLobby: true },
                        })
                      }
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          navigate(
                            `/live/watch/${room.platform}/${encodeURIComponent(room.roomId)}`,
                            { state: { previewRoom: room, fromLobby: true } },
                          );
                        }
                      }}
                      className="relative aspect-video cursor-pointer overflow-hidden bg-[#08090d]"
                    >
                      {coverSrc ? (
                        <img
                          src={coverSrc}
                          onError={e => { e.currentTarget.hidden = true; }}
                          alt={room.title}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-xs text-zinc-600">
                          无封面
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between p-2.5">
                        <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-white/10 bg-[#08090d]/80 px-2 text-xs text-zinc-100">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: meta.dotColor }}
                          />
                          <span>{meta.short}</span>
                        </span>
                        <span className="inline-flex h-6 items-center rounded-md bg-[#08090d]/80 px-2 font-mono text-xs tabular-nums text-zinc-100">
                          {room.isLive ? formatOnlineCount(room.online) : '未开播'}
                        </span>
                      </div>
                    </div>

                    <div className="pv-room-info flex flex-1 flex-col justify-between gap-3 p-3.5"
                      onKeyDown={e => { if (e.key === 'Escape') setActionRoom(''); }}
                      onBlur={e => {
                        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setActionRoom('');
                      }}>
                      <button
                        type="button"
                        onClick={() =>
                          navigate(
                            `/live/watch/${room.platform}/${encodeURIComponent(room.roomId)}`,
                            { state: { previewRoom: room, fromLobby: true } },
                          )
                        }
                        className="flex items-start gap-2.5 text-left"
                      >
                        <div className="h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#08090d]">
                          {avatarSrc ? (
                            <img
                              src={avatarSrc}
                              onError={e => { e.currentTarget.hidden = true; }}
                              alt={room.anchorName}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-xs text-zinc-400">
                              {room.anchorName.slice(0, 1)}
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3
                            title={room.title}
                            className="truncate text-sm font-medium text-zinc-100"
                          >
                            {room.title || `${room.anchorName} 的直播间`}
                          </h3>
                          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-500">
                            <span className="truncate text-zinc-400">{room.anchorName}</span>
                            {room.category && (
                              <>
                                <span>·</span>
                                <span className="truncate">{room.category}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </button>

                      {isPreview && (
                        <button type="button" className="pv-room-more"
                          aria-label={room.anchorName + ' 的直播操作'} aria-expanded={actionRoom === favId}
                          onClick={() => setActionRoom(actionRoom === favId ? '' : favId)}>
                          <Ellipsis size={18} />
                        </button>
                      )}
                      <div className="pv-room-actions flex items-center gap-1.5 border-t border-white/[0.06] pt-2.5">
                        <button
                          type="button"
                          onClick={() => handleAddToMulti(room)}
                          className="h-9 flex-1 rounded-md border border-white/[0.08] bg-[#191c24] px-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/15 hover:bg-[#212530] sm:h-7"
                        >
                          {isPreview ? '多屏' : '+ 多屏'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAssignDual('a', room)}
                          title="设为双房合并 A 路（通常为二路解说）"
                          className="h-9 rounded-md border border-white/[0.08] bg-[#191c24] px-2.5 font-mono text-xs text-[#5bb8f5] transition-colors hover:border-[#5bb8f5]/40 hover:bg-[#212530] sm:h-7 sm:px-2"
                        >
                          设 A
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAssignDual('b', room)}
                          title="设为双房合并 B 路（通常为主画面）"
                          className="h-9 rounded-md border border-white/[0.08] bg-[#191c24] px-2.5 font-mono text-xs text-amber-400 transition-colors hover:border-amber-400/40 hover:bg-[#212530] sm:h-7 sm:px-2"
                        >
                          设 B
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleFavoriteMut.mutate(room)}
                          title={isFav ? '取消收藏' : '收藏主播'}
                          aria-label={isFav ? '取消收藏' : '收藏主播'}
                          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border transition-colors sm:h-7 sm:w-7 ${
                            isFav
                              ? 'border-amber-400/35 bg-amber-400/10 text-amber-400'
                              : 'border-white/[0.08] bg-[#191c24] text-zinc-400 hover:border-white/15 hover:text-zinc-100'
                          }`}
                        >
                          <Bookmark
                            className="h-3.5 w-3.5"
                            strokeWidth={1.5}
                            fill={isFav ? 'currentColor' : 'none'}
                          />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* 分页 */}
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                disabled={page <= 1 || feedFetching}
                onClick={() => {
                  changeFeed('page', String(page - 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-8 rounded-lg border border-white/[0.08] bg-[#12141a] px-3 text-xs text-zinc-300 transition-colors hover:bg-[#191c24] disabled:opacity-40"
              >
                上一页
              </button>
              <span className="font-mono text-xs tabular-nums text-zinc-400">
                第 {page} 页 {feedFetching && <Loader2 className="ml-1 inline h-3 w-3 animate-spin" />}
              </span>
              <button
                type="button"
                disabled={
                  feedFetching ||
                  (feedData && 'hasMore' in feedData ? feedData.hasMore === false : items.length < 10)
                }
                onClick={() => {
                  changeFeed('page', String(page + 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-8 rounded-lg border border-white/[0.08] bg-[#12141a] px-3 text-xs text-zinc-300 transition-colors hover:bg-[#191c24] disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </>
        )}
      </div>

      {toast && (
        <div className="safe-toast-nav fixed left-1/2 z-50 -translate-x-1/2 rounded-lg border border-white/15 bg-[#191c24] px-3.5 py-2 text-xs text-zinc-100 shadow-lg">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
