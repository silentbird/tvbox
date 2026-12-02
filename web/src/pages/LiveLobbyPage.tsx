import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { LiveShell } from '../components/live/LiveShell';
import { proxyImageUrl } from '../lib/api';
import { liveApi } from '../lib/liveApi';
import {
  addRoomToMultiSlots,
  assignDualSlot,
  formatOnlineCount,
  PLATFORM_META,
  type LiveFavoriteItem,
  type LiveRoomCard,
  type WebLivePlatform,
} from '../lib/liveTypes';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const PLATFORM_TABS: Array<{ id: WebLivePlatform | 'all'; label: string; dot?: string }> = [
  { id: 'all', label: '全部平台' },
  { id: 'bilibili', label: '哔哩哔哩', dot: PLATFORM_META.bilibili.dotColor },
  { id: 'huya', label: '虎牙', dot: PLATFORM_META.huya.dotColor },
  { id: 'douyu', label: '斗鱼', dot: PLATFORM_META.douyu.dotColor },
];

export function LiveLobbyPage() {
  useDocumentTitle('聚合直播');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [platform, setPlatform] = useState<WebLivePlatform | 'all'>('all');
  const [category, setCategory] = useState('all');
  const [page, setPage] = useState(1);
  const [searchDraft, setSearchDraft] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [directInput, setDirectInput] = useState('');
  const [directError, setDirectError] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast(curr => (curr === msg ? null : curr));
    }, 2200);
  };

  const { data: catData } = useQuery({
    queryKey: ['live', 'categories'],
    queryFn: liveApi.getCategories,
    staleTime: 60 * 60_000,
  });

  const {
    data: favData,
    isFetching: favRefreshing,
    refetch: refetchFavs,
  } = useQuery({
    queryKey: ['live', 'favorites', 'status'],
    queryFn: () => liveApi.getFavorites(true, false),
    staleTime: 25_000,
  });

  const { data: dualPresetsData } = useQuery({
    queryKey: ['live', 'presets', 'dual'],
    queryFn: liveApi.getDualPresets,
    staleTime: 30_000,
  });

  const isSearching = searchKeyword.trim().length > 0;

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
        : liveApi.getRecommend(platform, category, page),
    staleTime: 20_000,
    retry: 1,
  });

  const favSet = useMemo(() => {
    const s = new Set<string>();
    for (const f of favData?.items ?? []) s.add(f.id);
    return s;
  }, [favData?.items]);

  const sortedFavorites = useMemo(() => {
    const items = favData?.items ?? [];
    const statuses = favData?.statuses ?? {};
    return [...items].sort((a, b) => {
      const aLive = statuses[a.id]?.isLive ? 1 : 0;
      const bLive = statuses[b.id]?.isLive ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      return b.addedAt - a.addedAt;
    });
  }, [favData]);

  const onlineFavCount = useMemo(() => {
    const statuses = favData?.statuses ?? {};
    return (favData?.items ?? []).filter(f => statuses[f.id]?.isLive).length;
  }, [favData]);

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
      navigate(`/live/watch/${parsed.platform}/${encodeURIComponent(parsed.roomId)}`);
    } catch (err) {
      setDirectError(err instanceof Error ? err.message : '无法解析该链接');
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setSearchKeyword(searchDraft.trim());
  };

  const handleAddToMulti = (room: { platform: LiveRoomCard['platform']; roomId: string; anchorName: string; avatar?: string; title?: string }) => {
    addRoomToMultiSlots(room);
    showToast(`已将 ${room.anchorName} 加入多屏列表`);
  };

  const handleAssignDual = (
    slot: 'a' | 'b',
    room: { platform: LiveRoomCard['platform']; roomId: string; anchorName: string; avatar?: string; title?: string },
  ) => {
    assignDualSlot(slot, room);
    showToast(`已将 ${room.anchorName} 设为合并 ${slot.toUpperCase()} 路`);
    navigate('/live/studio');
  };

  const openFavorite = (fav: LiveFavoriteItem) => {
    navigate(`/live/watch/${fav.platform}/${encodeURIComponent(fav.roomId)}`);
  };

  const categories = catData?.categories ?? [{ id: 'all', label: '热门' }];
  const items = feedData?.items ?? [];
  const platformErrors = Object.entries(feedData?.errors ?? {});

  return (
    <LiveShell
      rightSlot={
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
                setSearchKeyword('');
                setPage(1);
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          )}
        </form>
      }
    >
      <div className="flex flex-col gap-6">
        {/* 顶部直达输入条 */}
        <form
          onSubmit={handleDirectSubmit}
          className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#12141a] p-2 sm:flex-row sm:items-center"
        >
          <div className="flex flex-1 items-center gap-2 px-2">
            <Link2 className="h-4 w-4 shrink-0 text-zinc-500" strokeWidth={1.5} />
            <input
              type="text"
              value={directInput}
              onChange={e => {
                setDirectInput(e.target.value);
                if (directError) setDirectError('');
              }}
              placeholder="粘贴 B 站房间号，或虎牙 / 斗鱼 / B 站直播间完整链接直达播放"
              className="h-8 w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            {directError && <span className="px-2 text-xs text-red-400">{directError}</span>}
            <button
              type="submit"
              className="h-8 shrink-0 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs font-medium text-zinc-100 transition-colors hover:bg-[#212530]"
            >
              解析进入
            </button>
          </div>
        </form>

        {/* 收藏主播 + 双房组合预设 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.55fr_1fr]">
          {/* 收藏主播 */}
          <section className="rounded-xl border border-white/[0.08] bg-[#12141a] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-medium text-zinc-100">收藏主播</h2>
                <span className="font-mono text-xs tabular-nums text-zinc-500">
                  {onlineFavCount} 直播中 / {sortedFavorites.length}
                </span>
              </div>
              <button
                type="button"
                onClick={async () => {
                  await liveApi.getFavorites(true, true);
                  await refetchFavs();
                  showToast('已刷新收藏主播开播状态');
                }}
                disabled={favRefreshing}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-400 transition-colors hover:bg-[#191c24] hover:text-zinc-100 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${favRefreshing ? 'animate-spin' : ''}`}
                  strokeWidth={1.5}
                />
                <span>刷新状态</span>
              </button>
            </div>

            {sortedFavorites.length === 0 ? (
              <div className="flex h-16 items-center justify-center rounded-lg border border-dashed border-white/[0.08] text-xs text-zinc-500">
                在下方直播卡片或直播间内点击书签即可收藏常看主播
              </div>
            ) : (
              <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                {sortedFavorites.map(fav => {
                  const st = favData?.statuses?.[fav.id];
                  const isLive = Boolean(st?.isLive);
                  const meta = PLATFORM_META[fav.platform];
                  const avatarSrc = proxyImageUrl(st?.avatar || fav.avatar);
                  return (
                    <div
                      key={fav.id}
                      onClick={() => openFavorite(fav)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') openFavorite(fav);
                      }}
                      className="group flex shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#191c24] py-2 pl-2 pr-3 transition-colors hover:border-white/15 hover:bg-[#212530]"
                    >
                      <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#08090d]">
                        {avatarSrc ? (
                          <img
                            src={avatarSrc}
                            alt={fav.anchorName}
                            className="h-full w-full object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-xs font-medium text-zinc-400">
                            {fav.anchorName.slice(0, 1)}
                          </div>
                        )}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#191c24] ${
                            isLive ? 'bg-[#4cc38a]' : 'bg-zinc-600'
                          }`}
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="max-w-[120px] truncate text-[13px] font-medium text-zinc-100">
                          {st?.anchorName || fav.anchorName}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: meta.dotColor }}
                          />
                          <span>{meta.short}</span>
                          <span className="font-mono tabular-nums text-zinc-500">
                            {isLive ? formatOnlineCount(st?.online) : '未开播'}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 双房组合预设 */}
          <section className="rounded-xl border border-white/[0.08] bg-[#12141a] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-medium text-zinc-100">双房组合预设</h2>
                <span className="font-mono text-xs tabular-nums text-zinc-500">
                  {(dualPresetsData?.items ?? []).length} 组
                </span>
              </div>
              <button
                type="button"
                onClick={() => navigate('/live/studio')}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-zinc-400 transition-colors hover:bg-[#191c24] hover:text-zinc-100"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>新建组合</span>
              </button>
            </div>

            {(dualPresetsData?.items ?? []).length === 0 ? (
              <div className="flex h-16 items-center justify-center rounded-lg border border-dashed border-white/[0.08] text-xs text-zinc-500">
                在双房合并工作台保存 A/B 组合与对齐偏移后会出现在此
              </div>
            ) : (
              <div className="flex max-h-28 flex-col gap-2 overflow-y-auto">
                {(dualPresetsData?.items ?? []).map(preset => (
                  <div
                    key={preset.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#191c24] px-3 py-2 transition-colors hover:border-white/15 hover:bg-[#212530]"
                  >
                    <button
                      type="button"
                      onClick={() => navigate(`/live/studio?preset=${encodeURIComponent(preset.id)}`)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className="inline-flex h-5 items-center rounded border border-[#5bb8f5]/30 bg-[#5bb8f5]/15 px-1.5 font-mono text-[10px] font-semibold text-[#5bb8f5]">
                        A
                      </span>
                      <span className="inline-flex h-5 items-center rounded border border-amber-400/30 bg-amber-400/15 px-1.5 font-mono text-[10px] font-semibold text-amber-400">
                        B
                      </span>
                      <span className="truncate text-[13px] font-medium text-zinc-100">
                        {preset.name}
                      </span>
                    </button>
                    <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-400">
                      {preset.offset > 0 ? `+${preset.offset.toFixed(1)}s` : `${preset.offset.toFixed(1)}s`}
                    </span>
                    <button
                      type="button"
                      aria-label={`删除组合 ${preset.name}`}
                      onClick={() => removeDualPresetMut.mutate(preset.id)}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-white/[0.06] hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* 移动端搜索框 */}
        <form onSubmit={handleSearchSubmit} className="flex gap-2 sm:hidden">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
              strokeWidth={1.5}
            />
            <input
              type="search"
              value={searchDraft}
              onChange={e => setSearchDraft(e.target.value)}
              placeholder="搜索主播或房间"
              className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#12141a] pl-9 pr-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-white/20 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="h-10 shrink-0 rounded-lg bg-zinc-100 px-4 text-sm font-medium text-[#0b0c10]"
          >
            搜索
          </button>
        </form>

        {/* 平台与分区筛选条 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 rounded-[10px] border border-white/[0.08] bg-[#12141a] p-1">
            {PLATFORM_TABS.map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setPlatform(tab.id);
                  setPage(1);
                }}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition-colors ${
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
                  onClick={() => {
                    setCategory(cat.id);
                    setPage(1);
                  }}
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
                  setSearchKeyword('');
                  setPage(1);
                }}
                className="rounded-md border border-white/10 bg-[#191c24] px-2 py-1 text-zinc-200 hover:bg-[#212530]"
              >
                返回热门
              </button>
            </div>
          )}
        </div>

        {/* 部分平台报错提示（非阻塞） */}
        {platformErrors.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/[0.08] bg-[#12141a] px-3 py-2 text-xs text-zinc-400">
            {platformErrors.map(([p, msg]) => (
              <span key={p}>
                {PLATFORM_META[p as WebLivePlatform]?.short || p} 加载异常：{msg}
              </span>
            ))}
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {items.map(room => {
                const favId = `${room.platform}:${room.roomId}`;
                const isFav = favSet.has(favId);
                const meta = PLATFORM_META[room.platform];
                const coverSrc = proxyImageUrl(room.cover);
                const avatarSrc = proxyImageUrl(room.avatar);

                return (
                  <article
                    key={favId}
                    className="flex flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#12141a] transition-colors hover:border-white/15 hover:bg-[#151820]"
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        navigate(`/live/watch/${room.platform}/${encodeURIComponent(room.roomId)}`)
                      }
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          navigate(
                            `/live/watch/${room.platform}/${encodeURIComponent(room.roomId)}`,
                          );
                        }
                      }}
                      className="relative aspect-video cursor-pointer overflow-hidden bg-[#08090d]"
                    >
                      {coverSrc ? (
                        <img
                          src={coverSrc}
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

                    <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                      <div className="flex items-start gap-2.5">
                        <div className="h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#08090d]">
                          {avatarSrc ? (
                            <img
                              src={avatarSrc}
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
                      </div>

                      <div className="flex items-center gap-1.5 border-t border-white/[0.06] pt-2.5">
                        <button
                          type="button"
                          onClick={() => handleAddToMulti(room)}
                          className="h-7 flex-1 rounded-md border border-white/[0.08] bg-[#191c24] px-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/15 hover:bg-[#212530]"
                        >
                          + 多屏
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAssignDual('a', room)}
                          title="设为双房合并 A 路（通常为二路解说）"
                          className="h-7 rounded-md border border-white/[0.08] bg-[#191c24] px-2 font-mono text-xs text-[#5bb8f5] transition-colors hover:border-[#5bb8f5]/40 hover:bg-[#212530]"
                        >
                          设 A
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAssignDual('b', room)}
                          title="设为双房合并 B 路（通常为主画面）"
                          className="h-7 rounded-md border border-white/[0.08] bg-[#191c24] px-2 font-mono text-xs text-amber-400 transition-colors hover:border-amber-400/40 hover:bg-[#212530]"
                        >
                          设 B
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleFavoriteMut.mutate(room)}
                          title={isFav ? '取消收藏' : '收藏主播'}
                          aria-label={isFav ? '取消收藏' : '收藏主播'}
                          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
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
                  setPage(p => Math.max(1, p - 1));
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
                  setPage(p => p + 1);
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
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-white/15 bg-[#191c24] px-3.5 py-2 text-xs text-zinc-100 shadow-lg">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
