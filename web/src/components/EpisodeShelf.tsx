import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Link2,
  List,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import { tmdbImageUrl } from '../lib/api';
import {
  cleanEpisodeName,
  extractEpisodeNumber,
  formatEpisodeCardTitle,
  matchEpisodeRef,
  resolveEpisodeByRef,
  shouldNumberByOrder,
} from '../lib/tmdbMatcher';
import type { TMDBEpisode, VodMetadata, VodPlayItem } from '../lib/types';
import { EpisodeMatchModal } from './EpisodeMatchModal';

interface EpisodeShelfProps {
  episodes: VodPlayItem[];
  metadata: VodMetadata | null;
  posterUrl?: string;
  activeIndex?: number;
  activeProgress?: { progress: number; duration: number } | null;
  episodeOverrides?: Record<string, string>;
  aiMatches?: Record<string, string>;
  isAiMatching?: boolean;
  onPlay: (episodeIndex: number) => void;
  onSetEpisodeOverride?: (episodeName: string, ref: string | null) => Promise<void> | void;
}

function extractMovieFileBadges(name: string): string[] {
  const tags: string[] = [];
  const resMatch = name.match(/\b(4K|2160p|1080p|720p|480p)\b/i);
  if (resMatch) tags.push(resMatch[1].toUpperCase() === '2160P' ? '4K' : resMatch[1]);
  const sizeMatch = name.match(/(\d+(?:\.\d+)?\s*[GM]B)/i);
  if (sizeMatch) tags.push(sizeMatch[1].replace(/\s+/g, '').toUpperCase());
  if (/remux/i.test(name)) tags.push('REMUX');
  else if (/dv|dolby\s*vision|杜比视界/i.test(name)) tags.push('DV');
  else if (/hdr/i.test(name)) tags.push('HDR');
  if (/国语|普通话/.test(name)) tags.push('国语');
  else if (/粤语/.test(name)) tags.push('粤语');
  return tags.slice(0, 3);
}

/** 1:1 复刻 iOS DetailView 的 16:9 分集海报横向画廊 + 海报模糊占位 + 全部选集弹窗 */
export function EpisodeShelf({
  episodes,
  metadata,
  posterUrl,
  activeIndex,
  activeProgress,
  episodeOverrides = {},
  aiMatches = {},
  isAiMatching = false,
  onPlay,
  onSetEpisodeOverride,
}: EpisodeShelfProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<'shelf' | 'grid'>('shelf');
  const [sortMode, setSortMode] = useState<'tmdb' | 'source'>('tmdb');
  const [showAllModal, setShowAllModal] = useState(false);
  const [matchTarget, setMatchTarget] = useState<{
    name: string;
    ref: string | null;
    isManual: boolean;
  } | null>(null);

  const byOrder = useMemo(() => shouldNumberByOrder(episodes.map(e => e.name)), [episodes]);

  const resolvedList = useMemo(() => {
    const isMovie = metadata?.mediaType === 'movie';
    const mapped = episodes.map((ep, idx) => {
      if (isMovie && metadata) {
        const badges = extractMovieFileBadges(ep.name);
        const movieEp: TMDBEpisode = {
          number: idx + 1,
          name: metadata.title,
          stillPath: metadata.backdropPath,
          runtime: metadata.runtime,
        };
        const title =
          episodes.length === 1
            ? [metadata.title, ...badges.slice(0, 2)].join(' · ')
            : badges.length > 0
              ? `版本 ${idx + 1} · ${badges.join(' · ')}`
              : `${metadata.title} · 版本 ${idx + 1}`;
        return {
          ep,
          idx,
          ref: null as string | null,
          isManual: false,
          isSpecial: false,
          movieBadge: badges.length > 0 ? badges.join(' · ') : '正片',
          tmdbEp: movieEp,
          parsedNum: null as number | null,
          title,
          sortBucket: 0,
          sortOrder: idx,
        };
      }

      const manualRef = episodeOverrides[ep.name];
      const ruleRef = manualRef === undefined ? matchEpisodeRef(ep.name, idx, byOrder, metadata) : null;
      const aiRef = manualRef === undefined && !ruleRef ? aiMatches[ep.name] ?? null : null;
      const ref = manualRef ?? ruleRef ?? aiRef;
      const tmdbEp = resolveEpisodeByRef(metadata, ref);
      const parsedNum = extractEpisodeNumber(ep.name);
      const title = formatEpisodeCardTitle(ep.name, ref, tmdbEp);

      let sortBucket = 2; // 0: 正片 (E#), 1: 特别篇 (S0E#), 2: 未匹配
      let sortOrder = idx;
      let isSpecial = false;
      if (tmdbEp && ref) {
        const upper = ref.toUpperCase();
        if (upper.startsWith('S0E')) {
          sortBucket = 1;
          sortOrder = tmdbEp.number;
          isSpecial = true;
        } else if (upper.startsWith('E')) {
          sortBucket = 0;
          sortOrder = tmdbEp.number;
        }
      }

      return {
        ep,
        idx,
        ref,
        isManual: manualRef !== undefined,
        isSpecial,
        movieBadge: null as string | null,
        tmdbEp,
        parsedNum,
        title,
        sortBucket,
        sortOrder,
      };
    });

    if (!isMovie && sortMode === 'tmdb' && mapped.some(m => m.tmdbEp !== null)) {
      return [...mapped].sort((a, b) => {
        if (a.sortBucket !== b.sortBucket) return a.sortBucket - b.sortBucket;
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.idx - b.idx;
      });
    }
    return mapped;
  }, [episodes, metadata, episodeOverrides, aiMatches, byOrder, sortMode]);

  const matchedCount = useMemo(
    () => resolvedList.filter(item => Boolean(item.tmdbEp)).length,
    [resolvedList],
  );

  // 自动滚到上次看到的那一集（按排序后的展示位置定位）
  useEffect(() => {
    if (viewMode !== 'shelf' || activeIndex === undefined) return;
    const displayIdx = resolvedList.findIndex(item => item.idx === activeIndex);
    if (displayIdx <= 0) return;
    const container = scrollRef.current;
    if (!container) return;
    const cardWidth = 224 + 12;
    container.scrollTo({ left: Math.max(0, displayIdx * cardWidth - 40), behavior: 'smooth' });
  }, [activeIndex, viewMode, resolvedList]);

  const scrollShelf = (dir: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(460, el.clientWidth * 0.75), behavior: 'smooth' });
  };

  return (
    <div>
      {/* 顶部小状态栏 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-zinc-400">
          {metadata && metadata.mediaType === 'tv' && (
            <span className="tabular-nums">
              TMDB 分集已匹配{' '}
              <strong className="font-medium text-zinc-200">
                {matchedCount}/{episodes.length}
              </strong>
            </span>
          )}
          {isAiMatching && (
            <span className="inline-flex items-center gap-1 text-amber-300">
              <Sparkles className="h-3.5 w-3.5" />
              AI 匹配集名中…
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {matchedCount > 0 && metadata?.mediaType === 'tv' && (
            <button
              type="button"
              onClick={() => setSortMode(m => (m === 'tmdb' ? 'source' : 'tmdb'))}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-black/30 px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
              title="切换按 TMDB 集序（正片优先、特别篇在后）或站点原序显示"
            >
              <ArrowDownUp className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
              {sortMode === 'tmdb' ? 'TMDB 序' : '原序'}
            </button>
          )}

          <div className="flex rounded-lg border border-white/10 bg-black/30 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('shelf')}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs transition-colors ${
                viewMode === 'shelf' ? 'bg-white/14 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="16:9 剧照画廊"
            >
              <List className="h-3.5 w-3.5" strokeWidth={1.75} />
              画廊
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs transition-colors ${
                viewMode === 'grid' ? 'bg-white/14 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="多列剧照卡片"
            >
              <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.75} />
              展开
            </button>
          </div>

          {episodes.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAllModal(true)}
              className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-white/10 tabular-nums"
            >
              全部 {episodes.length} 集
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 画廊模式（默认，对应 iOS ShelfScrollView）或展开多列剧照网格 */}
      {viewMode === 'shelf' ? (
        <div className="group/shelf relative">
          <button
            type="button"
            onClick={() => scrollShelf(-1)}
            aria-label="向左滚动"
            className="absolute -left-2 top-[58px] z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/80 text-white opacity-0 backdrop-blur-sm transition-opacity group-hover/shelf:opacity-100 hover:bg-black sm:flex"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>

          <div
            ref={scrollRef}
            className="no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2"
          >
            {resolvedList.map(item => {
              const isCurrent = activeIndex === item.idx;
              const stillUrl = tmdbImageUrl(
                metadata?.imageBase,
                item.tmdbEp?.stillPath,
                metadata?.mediaType === 'movie' ? 'w780' : 'w300',
              );
              const fraction =
                isCurrent && activeProgress && activeProgress.duration > 0
                  ? Math.min(1, activeProgress.progress / activeProgress.duration)
                  : 0;
              const remainingMin =
                isCurrent && activeProgress && activeProgress.duration > 0
                  ? Math.max(1, Math.floor((activeProgress.duration - activeProgress.progress) / 60))
                  : 0;
              const displayShortLabel =
                item.parsedNum !== null
                  ? String(item.parsedNum).padStart(2, '0')
                  : cleanEpisodeName(item.ep.name) || item.ep.name;

              return (
                <div
                  key={`${item.ep.name}_${item.idx}`}
                  className="group relative w-44 shrink-0 snap-start sm:w-56"
                >
                  <button
                    type="button"
                    onClick={() => onPlay(item.idx)}
                    className="block w-full text-left transition-transform duration-150 active:scale-[0.98] focus:outline-none"
                  >
                    {/* 16:9 海报/剧照卡片 */}
                    <div
                      className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#16181f] transition-colors ${
                        isCurrent
                          ? 'ring-2 ring-amber-400'
                          : 'ring-1 ring-white/10 group-hover:ring-amber-400/50'
                      }`}
                    >
                      {stillUrl ? (
                        <img
                          src={stillUrl}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#16181f]">
                          {posterUrl && (
                            <img
                              src={posterUrl}
                              alt=""
                              loading="lazy"
                              className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-md"
                            />
                          )}
                          <div className="absolute inset-0 bg-black/45" />
                          <span
                            className={`relative z-10 line-clamp-2 px-3 text-center font-semibold tracking-tight text-white/90 tabular-nums ${
                              item.parsedNum !== null ? 'text-2xl sm:text-3xl' : 'text-xs leading-snug'
                            }`}
                          >
                            {displayShortLabel}
                          </span>
                        </div>
                      )}

                      {/* 悬停播放图标 */}
                      <div className="pointer-events-none absolute inset-0 hidden items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100 sm:flex">
                        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-black/65 backdrop-blur-sm">
                          <Play className="ml-0.5 h-5 w-5 fill-white text-white" />
                        </div>
                      </div>

                      {/* 上次看到 / 电影画质 / 特别篇角标 */}
                      {isCurrent ? (
                        <span className="absolute left-2 top-2 rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-medium text-zinc-950">
                          上次看到
                        </span>
                      ) : item.movieBadge ? (
                        <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-amber-200 backdrop-blur-sm">
                          {item.movieBadge}
                        </span>
                      ) : item.isSpecial ? (
                        <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
                          特别篇
                        </span>
                      ) : null}

                      {/* 时长角标 */}
                      {item.tmdbEp?.runtime && !fraction && (
                        <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 tabular-nums backdrop-blur-sm">
                          {item.tmdbEp.runtime} 分钟
                        </span>
                      )}

                      {/* 进度条 */}
                      {fraction > 0 && (
                        <div className="absolute inset-x-2 bottom-2 space-y-1">
                          <div className="flex justify-end">
                            <span className="rounded bg-black/75 px-1.5 py-0.5 text-[11px] text-white tabular-nums">
                              {fraction >= 0.95 ? '已看完' : `剩 ${remainingMin} 分钟`}
                            </span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-white/30">
                            <div
                              className="h-full rounded-full bg-amber-400"
                              style={{ width: `${Math.max(4, Math.round(fraction * 100))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 标题 & 分集简介 */}
                    <p
                      className="mt-2 line-clamp-1 text-xs font-medium text-white transition-colors group-hover:text-amber-300 sm:text-sm"
                      title={item.title}
                    >
                      {item.title}
                    </p>
                    {item.tmdbEp?.overview ? (
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                        {item.tmdbEp.overview}
                      </p>
                    ) : (
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-500" title={item.ep.name}>
                        {item.ep.name}
                      </p>
                    )}
                  </button>

                  {/* 手动对应 TMDB 分集小按钮（触屏端浅显可见，桌面端悬停显示） */}
                  {metadata && metadata.mediaType === 'tv' && onSetEpisodeOverride && (
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        setMatchTarget({
                          name: item.ep.name,
                          ref: item.ref,
                          isManual: item.isManual,
                        });
                      }}
                      title="手动对应 TMDB 分集"
                      aria-label="手动对应 TMDB 分集"
                      className="absolute right-1.5 top-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-lg bg-black/70 text-zinc-200 opacity-80 backdrop-blur-sm transition-opacity sm:opacity-0 sm:group-hover:opacity-100 hover:bg-amber-400 hover:text-zinc-950"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => scrollShelf(1)}
            aria-label="向右滚动"
            className="absolute -right-2 top-[58px] z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/80 text-white opacity-0 backdrop-blur-sm transition-opacity group-hover/shelf:opacity-100 hover:bg-black sm:flex"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
          {resolvedList.map(item => {
            const isCurrent = activeIndex === item.idx;
            const stillUrl = tmdbImageUrl(
              metadata?.imageBase,
              item.tmdbEp?.stillPath,
              metadata?.mediaType === 'movie' ? 'w780' : 'w300',
            );
            const displayShortLabel =
              item.parsedNum !== null
                ? String(item.parsedNum).padStart(2, '0')
                : cleanEpisodeName(item.ep.name) || item.ep.name;

            return (
              <div key={`${item.ep.name}_${item.idx}`} className="group relative">
                <button
                  type="button"
                  onClick={() => onPlay(item.idx)}
                  className="block w-full text-left transition-transform duration-150 active:scale-[0.98] focus:outline-none"
                >
                  <div
                    className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#16181f] transition-colors ${
                      isCurrent
                        ? 'ring-2 ring-amber-400'
                        : 'ring-1 ring-white/10 group-hover:ring-amber-400/50'
                    }`}
                  >
                    {stillUrl ? (
                      <img
                        src={stillUrl}
                        alt={item.title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#16181f]">
                        {posterUrl && (
                          <img
                            src={posterUrl}
                            alt=""
                            loading="lazy"
                            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-md"
                          />
                        )}
                        <div className="absolute inset-0 bg-black/45" />
                        <span
                          className={`relative z-10 line-clamp-2 px-2 text-center font-semibold text-white/90 tabular-nums ${
                            item.parsedNum !== null ? 'text-2xl' : 'text-[11px]'
                          }`}
                        >
                          {displayShortLabel}
                        </span>
                      </div>
                    )}
                    {item.isSpecial && !isCurrent && (
                      <span className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
                        特别篇
                      </span>
                    )}
                    {item.tmdbEp?.runtime && (
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[11px] text-zinc-200 tabular-nums">
                        {item.tmdbEp.runtime}m
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 line-clamp-1 text-xs font-medium text-white group-hover:text-amber-300">
                    {item.title}
                  </p>
                  {item.tmdbEp?.overview && (
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-zinc-400">
                      {item.tmdbEp.overview}
                    </p>
                  )}
                </button>
                {metadata && metadata.mediaType === 'tv' && onSetEpisodeOverride && (
                  <button
                    type="button"
                    onClick={() =>
                      setMatchTarget({
                        name: item.ep.name,
                        ref: item.ref,
                        isManual: item.isManual,
                      })
                    }
                    title="手动对应 TMDB 分集"
                    aria-label="手动对应 TMDB 分集"
                    className="absolute right-1.5 top-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-md bg-black/75 text-zinc-200 opacity-80 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 hover:bg-amber-400 hover:text-zinc-950"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 全部选集弹窗（手机端底部抽屉） */}
      {showAllModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setShowAllModal(false)}
        >
          <div
            className="safe-bottom flex max-h-[84dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
              <h2 className="text-base font-medium text-white tabular-nums">全部 {episodes.length} 集</h2>
              <button
                type="button"
                onClick={() => setShowAllModal(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-2 overflow-y-auto p-4 sm:grid-cols-3 md:grid-cols-4">
              {resolvedList.map(item => (
                <button
                  key={`${item.ep.name}_${item.idx}`}
                  type="button"
                  onClick={() => {
                    setShowAllModal(false);
                    onPlay(item.idx);
                  }}
                  title={item.ep.name}
                  className={`min-h-[40px] truncate rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                    activeIndex === item.idx
                      ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
                      : 'border-white/8 bg-white/[0.04] text-zinc-200 hover:border-amber-400/40 hover:bg-white/10'
                  }`}
                >
                  {item.title}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 手动对应 TMDB 分集弹窗 */}
      {metadata && matchTarget && onSetEpisodeOverride && (
        <EpisodeMatchModal
          open={Boolean(matchTarget)}
          episodeName={matchTarget.name}
          metadata={metadata}
          currentRef={matchTarget.ref}
          isManual={matchTarget.isManual}
          onClose={() => setMatchTarget(null)}
          onSelect={ref => onSetEpisodeOverride(matchTarget.name, ref)}
        />
      )}
    </div>
  );
}

/** 尚未加载出可播站点片源时，先用 TMDB 当季分集剧照占位展示（对应 iOS placeholderShelf） */
export function TMDBPlaceholderShelf({
  episodes,
  imageBase,
  posterUrl,
}: {
  episodes: TMDBEpisode[];
  imageBase?: string;
  posterUrl?: string;
}) {
  if (episodes.length === 0) return null;

  return (
    <div className="no-scrollbar mt-4 flex gap-3 overflow-x-auto pb-2 opacity-50">
      {episodes.map(ep => {
        const still = tmdbImageUrl(imageBase, ep.stillPath, 'w300');
        const label = [`E${String(ep.number).padStart(2, '0')}`, ep.name].filter(Boolean).join(' · ');
        return (
          <div key={ep.number} className="w-44 shrink-0 sm:w-56">
            <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/10">
              {still ? (
                <img src={still} alt={label} loading="lazy" className="h-full w-full object-cover" />
              ) : (
                <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#16181f]">
                  {posterUrl && (
                    <img
                      src={posterUrl}
                      alt=""
                      loading="lazy"
                      className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-md"
                    />
                  )}
                  <div className="absolute inset-0 bg-black/45" />
                  <span className="relative z-10 text-2xl font-semibold text-white/90 tabular-nums sm:text-3xl">
                    {String(ep.number).padStart(2, '0')}
                  </span>
                </div>
              )}
            </div>
            <p className="mt-2 line-clamp-1 text-xs font-medium text-white sm:text-sm">{label}</p>
            {ep.overview && (
              <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                {ep.overview}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
