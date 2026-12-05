import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { proxyImageUrl } from '../../lib/api';
import {
  formatOnlineCount,
  PLATFORM_META,
  type LiveFavoriteItem,
  type LiveRoomStatus,
  type LiveSourceRef,
} from '../../lib/liveTypes';

export interface LiveFavoritesPanelProps {
  mode: 'lobby' | 'multi' | 'dual';
  favorites: LiveFavoriteItem[];
  statuses?: Record<string, LiveRoomStatus>;
  isRefreshing?: boolean;
  onRefresh?: () => void;
  /** Lobby mode callbacks */
  onOpenWatch?: (fav: LiveFavoriteItem) => void;
  onAddToMulti?: (ref: LiveSourceRef) => void;
  onAssignDual?: (slot: 'a' | 'b', ref: LiveSourceRef) => void;
  onRemoveFavorite?: (fav: LiveFavoriteItem) => void;
  onOpenTop4Multi?: (refs: LiveSourceRef[]) => void;
  /** Multi mode props */
  selectedMultiKeys?: string[]; // ordered `${platform}:${roomId}`
  onToggleMultiSlot?: (ref: LiveSourceRef) => void;
  /** Dual mode props */
  dualKeyA?: string;
  dualKeyB?: string;
  /** Layout controls */
  collapsedLimit?: number;
  headerExtra?: React.ReactNode;
}

export function LiveFavoritesPanel({
  mode,
  favorites,
  statuses = {},
  isRefreshing = false,
  onRefresh,
  onOpenWatch,
  onAddToMulti,
  onAssignDual,
  onRemoveFavorite,
  onOpenTop4Multi,
  selectedMultiKeys = [],
  onToggleMultiSlot,
  dualKeyA,
  dualKeyB,
  collapsedLimit = 6,
  headerExtra,
}: LiveFavoritesPanelProps) {
  const [filterMode, setFilterMode] = useState<'live' | 'all'>('all');
  const [searchText, setSearchText] = useState('');
  const [expanded, setExpanded] = useState(mode !== 'lobby');

  const sorted = useMemo(() => {
    return [...favorites].sort((a, b) => {
      const aLive = statuses[a.id]?.isLive ? 1 : 0;
      const bLive = statuses[b.id]?.isLive ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      const aOnline = statuses[a.id]?.online ?? 0;
      const bOnline = statuses[b.id]?.online ?? 0;
      if (aLive && bLive && aOnline !== bOnline) return bOnline - aOnline;
      return b.addedAt - a.addedAt;
    });
  }, [favorites, statuses]);

  const liveCount = useMemo(
    () => sorted.filter(f => statuses[f.id]?.isLive).length,
    [sorted, statuses],
  );

  const filtered = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return sorted.filter(fav => {
      const st = statuses[fav.id];
      const isLive = Boolean(st?.isLive);
      if (filterMode === 'live' && !isLive) return false;
      if (!kw) return true;
      const name = (st?.anchorName || fav.anchorName || '').toLowerCase();
      const title = (st?.title || fav.title || '').toLowerCase();
      const plat = PLATFORM_META[fav.platform]?.name.toLowerCase() || '';
      const shortPlat = PLATFORM_META[fav.platform]?.short.toLowerCase() || '';
      return (
        name.includes(kw) ||
        title.includes(kw) ||
        fav.roomId.toLowerCase().includes(kw) ||
        plat.includes(kw) ||
        shortPlat.includes(kw)
      );
    });
  }, [sorted, statuses, filterMode, searchText]);

  const showAll = expanded || searchText.trim().length > 0;
  const visible = showAll ? filtered : filtered.slice(0, collapsedLimit);
  const hiddenCount = Math.max(0, filtered.length - collapsedLimit);

  const toSourceRef = (fav: LiveFavoriteItem): LiveSourceRef => {
    const st = statuses[fav.id];
    return {
      platform: fav.platform,
      roomId: fav.roomId,
      anchorName: st?.anchorName || fav.anchorName,
      avatar: st?.avatar || fav.avatar,
      title: st?.title || fav.title,
    };
  };

  const gridColsClass =
    mode === 'lobby'
      ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

  const topLiveRefs = useMemo(
    () =>
      sorted
        .filter(f => statuses[f.id]?.isLive)
        .slice(0, 4)
        .map(fav => {
          const st = statuses[fav.id];
          return {
            platform: fav.platform,
            roomId: fav.roomId,
            anchorName: st?.anchorName || fav.anchorName,
            avatar: st?.avatar || fav.avatar,
            title: st?.title || fav.title,
          };
        }),
    [sorted, statuses],
  );

  return (
    <section className="rounded-xl border border-white/[0.08] bg-[#12141a] p-4">
      {/* Header: Title + Stats + Live/All Filter + Search + Actions */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-medium text-zinc-100">
            {mode === 'multi'
              ? '从收藏选房（点击加入 / 移出）'
              : mode === 'dual'
                ? '从收藏选择 A / B 路'
                : '收藏主播'}
          </h2>
          <span className="font-mono text-xs tabular-nums text-zinc-500">
            {liveCount} 直播中 / {favorites.length}
          </span>

          {favorites.length > 0 && (
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-[#0b0c10] p-0.5">
              <button
                type="button"
                onClick={() => setFilterMode('live')}
                className={`h-6 rounded-md px-2 text-xs transition-colors ${
                  filterMode === 'live'
                    ? 'bg-[#191c24] font-medium text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                直播中
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`h-6 rounded-md px-2 text-xs transition-colors ${
                  filterMode === 'all'
                    ? 'bg-[#191c24] font-medium text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                全部
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {favorites.length > 0 && (
            <div className="relative w-40 sm:w-44">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
                strokeWidth={1.5}
              />
              <input
                type="text"
                value={searchText}
                onChange={e => setSearchText(e.target.value)}
                placeholder="搜索收藏主播"
                className="h-7 w-full rounded-lg border border-white/[0.08] bg-[#0b0c10] pl-8 pr-6 text-xs text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-white/20 focus:outline-none"
              />
              {searchText && (
                <button
                  type="button"
                  aria-label="清空收藏搜索"
                  onClick={() => setSearchText('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                >
                  <X className="h-3 w-3" strokeWidth={1.5} />
                </button>
              )}
            </div>
          )}

          {mode === 'lobby' && onOpenTop4Multi && topLiveRefs.length >= 2 && (
            <button
              type="button"
              onClick={() => onOpenTop4Multi(topLiveRefs)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-400 transition-colors hover:bg-[#191c24] hover:text-zinc-100"
              title="将当前在线的前几个收藏主播一键载入多屏墙"
            >
              <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span className="hidden sm:inline">前{topLiveRefs.length}开播进多屏</span>
            </button>
          )}

          {headerExtra}

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-400 transition-colors hover:bg-[#191c24] hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
              <span>刷新</span>
            </button>
          )}
        </div>
      </div>

      {/* Body Grid */}
      {favorites.length === 0 ? (
        <div className="flex h-16 items-center justify-center rounded-lg border border-dashed border-white/[0.08] text-xs text-zinc-500">
          在直播大厅卡片或直播间内点击书签即可收藏常看主播
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex h-16 items-center justify-center gap-2 rounded-lg border border-dashed border-white/[0.08] text-xs text-zinc-500">
          <span>
            {searchText.trim()
              ? `未找到包含「${searchText.trim()}」的收藏主播`
              : '当前暂无正在开播的收藏主播'}
          </span>
          {filterMode === 'live' && !searchText.trim() && (
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className="text-amber-400 hover:underline"
            >
              查看全部
            </button>
          )}
        </div>
      ) : (
        <div className={`grid gap-2 ${gridColsClass}`}>
          {visible.map(fav => {
            const st = statuses[fav.id];
            const isLive = Boolean(st?.isLive);
            const meta = PLATFORM_META[fav.platform];
            const anchorName = st?.anchorName || fav.anchorName;
            const title = st?.title || fav.title || (isLive ? '正在直播' : '当前未开播');
            const avatarSrc = proxyImageUrl(st?.avatar || fav.avatar);
            const multiSlotIdx = selectedMultiKeys.indexOf(fav.id);
            const isSelectedMulti = mode === 'multi' && multiSlotIdx >= 0;
            const isDualA = mode === 'dual' && dualKeyA === fav.id;
            const isDualB = mode === 'dual' && dualKeyB === fav.id;

            const handleCardClick = () => {
              const ref = toSourceRef(fav);
              if (mode === 'lobby') {
                onOpenWatch?.(fav);
              } else if (mode === 'multi') {
                onToggleMultiSlot?.(ref);
              } else if (mode === 'dual') {
                // Default click fills whichever slot is empty, else A
                onAssignDual?.(!dualKeyA ? 'a' : !dualKeyB ? 'b' : 'a', ref);
              }
            };

            return (
              <div
                key={fav.id}
                role="button"
                tabIndex={0}
                onClick={handleCardClick}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleCardClick();
                  }
                }}
                className={`group relative flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border px-2.5 py-2 transition-colors sm:flex-row sm:items-center sm:gap-2.5 ${
                  isSelectedMulti
                    ? 'border-amber-400/55 bg-amber-400/[0.08]'
                    : isDualA
                      ? 'border-[#5bb8f5]/50 bg-[#5bb8f5]/[0.08]'
                      : isDualB
                        ? 'border-amber-400/50 bg-amber-400/[0.08]'
                        : 'border-white/[0.08] bg-[#191c24] hover:border-white/15 hover:bg-[#212530]'
                } ${!isLive && Object.keys(statuses).length > 0 ? 'opacity-60 hover:opacity-95' : ''}`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {/* Avatar wrapper WITHOUT overflow-hidden so the live dot stays crisp and unclipped */}
                <div className="relative h-9 w-9 shrink-0">
                  <div className="h-9 w-9 overflow-hidden rounded-lg border border-white/[0.08] bg-[#08090d]">
                    {avatarSrc ? (
                      <img
                        src={avatarSrc}
                        alt={anchorName}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs font-medium text-zinc-400">
                        {anchorName.slice(0, 1)}
                      </div>
                    )}
                  </div>
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#191c24] transition-colors group-hover:border-[#212530] ${
                      isLive ? 'bg-[#4cc38a]' : 'bg-zinc-600'
                    }`}
                  />
                </div>

                {/* Info */}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-[13px] font-medium text-zinc-100">
                      {anchorName}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-500">
                      {isLive ? formatOnlineCount(st?.online) : '离线'}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: meta.dotColor }}
                    />
                    <span className="truncate">{title}</span>
                  </div>
                </div>
                </div>

                {/* Mode-specific right indicator / actions (移动端直接展示底部操作条，桌面端悬停浮现) */}
                {mode === 'lobby' && (
                  <div
                    onClick={e => e.stopPropagation()}
                    className="flex items-center justify-end gap-1.5 border-t border-white/[0.06] pt-1.5 sm:pointer-events-none sm:absolute sm:right-1.5 sm:top-1/2 sm:-translate-y-1/2 sm:border-t-0 sm:bg-gradient-to-r sm:from-[#212530]/0 sm:via-[#212530] sm:to-[#212530] sm:py-1 sm:pl-3 sm:pr-1 sm:opacity-0 sm:transition-opacity sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100"
                  >
                    {onAddToMulti && (
                      <button
                        type="button"
                        onClick={() => onAddToMulti(toSourceRef(fav))}
                        title="加入多屏同看"
                        className="h-7 rounded border border-white/15 bg-[#12141a] px-2 font-mono text-[11px] text-zinc-200 hover:bg-[#191c24] sm:h-6 sm:px-1.5"
                      >
                        +屏
                      </button>
                    )}
                    {onAssignDual && (
                      <>
                        <button
                          type="button"
                          onClick={() => onAssignDual('a', toSourceRef(fav))}
                          title="设为双房合并 A 路"
                          className="h-7 rounded border border-white/15 bg-[#12141a] px-2 font-mono text-[11px] text-[#5bb8f5] hover:border-[#5bb8f5]/45 sm:h-6 sm:px-1.5"
                        >
                          A
                        </button>
                        <button
                          type="button"
                          onClick={() => onAssignDual('b', toSourceRef(fav))}
                          title="设为双房合并 B 路"
                          className="h-7 rounded border border-white/15 bg-[#12141a] px-2 font-mono text-[11px] text-amber-400 hover:border-amber-400/45 sm:h-6 sm:px-1.5"
                        >
                          B
                        </button>
                      </>
                    )}
                    {onRemoveFavorite && (
                      <button
                        type="button"
                        onClick={() => onRemoveFavorite(fav)}
                        title="取消收藏"
                        aria-label={`取消收藏 ${anchorName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-white/15 bg-[#12141a] text-zinc-400 hover:border-red-400/45 hover:text-red-400 sm:h-6 sm:w-6"
                      >
                        <X className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                )}

                {mode === 'multi' && (
                  <div className="shrink-0">
                    {isSelectedMulti ? (
                      <span className="inline-flex h-5 min-w-[24px] items-center justify-center rounded bg-amber-400 px-1.5 font-mono text-[11px] font-semibold text-[#0b0c10]">
                        #{multiSlotIdx + 1}
                      </span>
                    ) : (
                      <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-white/10 bg-[#12141a] text-zinc-400 group-hover:border-white/20 group-hover:text-zinc-100">
                        <Plus className="h-3 w-3" strokeWidth={1.75} />
                      </span>
                    )}
                  </div>
                )}

                {mode === 'dual' && onAssignDual && (
                  <div
                    onClick={e => e.stopPropagation()}
                    className="flex shrink-0 items-center gap-1"
                  >
                    <button
                      type="button"
                      onClick={() => onAssignDual('a', toSourceRef(fav))}
                      className={`h-6 rounded border px-1.5 font-mono text-[11px] font-medium transition-colors ${
                        isDualA
                          ? 'border-transparent bg-[#5bb8f5] text-[#0b0c10]'
                          : 'border-white/12 bg-[#12141a] text-[#5bb8f5] hover:border-[#5bb8f5]/45'
                      }`}
                    >
                      A
                    </button>
                    <button
                      type="button"
                      onClick={() => onAssignDual('b', toSourceRef(fav))}
                      className={`h-6 rounded border px-1.5 font-mono text-[11px] font-medium transition-colors ${
                        isDualB
                          ? 'border-transparent bg-amber-400 text-[#0b0c10]'
                          : 'border-white/12 bg-[#12141a] text-amber-400 hover:border-amber-400/45'
                      }`}
                    >
                      B
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Footer: Expand / Collapse when items exceed collapsedLimit */}
      {hiddenCount > 0 && !searchText.trim() && (
        <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2.5">
          <span className="text-[11px] text-zinc-500">
            {mode === 'lobby'
              ? '点卡片进入直播间，可直接 +屏、设 A/B 或取消收藏'
              : mode === 'multi'
                ? '点击卡片即可加入或移出多屏墙'
                : '点击右侧 A / B 即可填入对应合并通道'}
          </span>
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-300 transition-colors hover:bg-[#212530] hover:text-zinc-100"
          >
            {expanded ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>收起列表</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>展开全部（还有 {hiddenCount} 位）</span>
              </>
            )}
          </button>
        </div>
      )}
    </section>
  );
}
