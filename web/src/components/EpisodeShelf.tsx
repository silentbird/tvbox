import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Flame,
  LayoutGrid,
  Link2,
  List,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import { isPreview } from '../lib/preview';
import { tmdbImageUrl } from '../lib/api';
import { cancelHoverIntent, scheduleHoverIntent } from '../lib/routePrefetch';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import {
  cleanEpisodeName,
  extractEpisodeNumber,
  groupEpisodesByTmdb,
  type TmdbEpisodeGrouping,
} from '../lib/tmdbMatcher';
import {
  computeTvSeasonSchedule,
  getEpisodeUpcomingMeta,
  type TvSeasonSchedule,
} from '../lib/tvSchedule';
import type { TMDBEpisode, VodMetadata, VodPlayItem } from '../lib/types';
import { EpisodeMatchModal } from './EpisodeMatchModal';

interface EpisodeShelfProps {
  episodes: VodPlayItem[];
  metadata: VodMetadata | null;
  posterUrl?: string;
  schedule?: TvSeasonSchedule | null;
  tmdbGrouping?: TmdbEpisodeGrouping | null;
  activeIndex?: number;
  activeProgress?: { progress: number; duration: number } | null;
  episodeOverrides?: Record<string, string>;
  aiMatches?: Record<string, string>;
  isAiMatching?: boolean;
  onPlay: (episodeIndex: number) => void;
  onPrepare?: (episodeIndex: number) => void;
  onSetEpisodeOverride?: (episodeName: string, ref: string | null) => Promise<void> | void;
}

interface TrailingUpcomingCardData {
  key: string;
  code: string;
  shortNum: string;
  title: string;
  dateDesc: string;
  countdownShort: string;
  isToday: boolean;
  isTbd: boolean;
  stillPath?: string;
  overview?: string;
}

function buildTrailingUpcomingCard(
  schedule: TvSeasonSchedule | null,
  alreadyHasNextCard: boolean,
  alreadyHasAnyUnairedCard: boolean,
): TrailingUpcomingCardData | null {
  if (!schedule) return null;

  if (schedule.nextEpisode && !alreadyHasNextCard) {
    const next = schedule.nextEpisode;
    const dateDesc = next.shortDate
      ? [next.shortDate, next.weekday ? `(${next.weekday})` : null].filter(Boolean).join(' ') +
        ' 播出'
      : '播出日期待定';
    const title = next.name
      ? `${next.code} · ${next.name}`
      : next.isNextSeasonPremiere
        ? `第 ${next.seasonNumber} 季第 ${next.episodeNumber} 集`
        : `第 ${next.episodeNumber} 集`;
    return {
      key: `upcoming_${next.code}`,
      code: next.code,
      shortNum: `E${String(next.episodeNumber).padStart(2, '0')}`,
      title,
      dateDesc,
      countdownShort: next.countdownShort,
      isToday: next.isToday && !next.isNextSeasonPremiere,
      isTbd: false,
      stillPath: next.stillPath,
      overview: next.overview,
    };
  }

  if (schedule.state === 'airing' && !schedule.nextEpisode && !alreadyHasAnyUnairedCard) {
    const hasKnownNextNum =
      schedule.airedCount > 0 &&
      (schedule.totalCount === 0 || schedule.airedCount < schedule.totalCount);
    const nextNum = hasKnownNextNum ? schedule.airedCount + 1 : null;
    return {
      key: `upcoming_tbd_S${schedule.seasonNumber}`,
      code: nextNum ? `E${String(nextNum).padStart(2, '0')}` : '待播',
      shortNum: nextNum ? `E${String(nextNum).padStart(2, '0')}` : 'TBD',
      title: nextNum ? `第 ${nextNum} 集 · 排期待定` : '下一集 · 排期待定',
      dateDesc: schedule.cadenceText ? `推测：${schedule.cadenceText}` : '播出日期暂未公布',
      countdownShort: '待定',
      isToday: false,
      isTbd: true,
    };
  }

  return null;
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
  schedule,
  tmdbGrouping: externalTmdbGrouping,
  activeIndex,
  activeProgress,
  episodeOverrides = {},
  aiMatches = {},
  isAiMatching = false,
  onPlay,
  onPrepare,
  onSetEpisodeOverride,
}: EpisodeShelfProps) {
  const prepareOnIntent = (index: number | null) => index !== null && onPrepare ? {
    onPointerEnter: (event: React.PointerEvent) => {
      const button = event.currentTarget;
      if (event.pointerType === 'mouse') scheduleHoverIntent(button, () => {
        if (button.isConnected) onPrepare(index);
      }, 150);
    },
    onPointerLeave: (event: React.PointerEvent) => cancelHoverIntent(event.currentTarget),
    onFocus: (event: React.FocusEvent) => {
      if (event.currentTarget.matches(':focus-visible')) onPrepare(index);
    },
  } : {};

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<'shelf' | 'grid'>('shelf');
  const [scrollState, setScrollState] = useState({
    canLeft: false,
    canRight: false,
    fadeLeft: false,
  });
  const [showAllModal, setShowAllModal] = useState(false);
  useBodyScrollLock(showAllModal);
  useEscapeKey(showAllModal, () => setShowAllModal(false));
  const [matchTarget, setMatchTarget] = useState<{
    name: string;
    ref: string | null;
    isManual: boolean;
  } | null>(null);

  const tmdbGrouping = useMemo(
    () =>
      externalTmdbGrouping ??
      groupEpisodesByTmdb(episodes, metadata, episodeOverrides, aiMatches),
    [externalTmdbGrouping, episodes, metadata, episodeOverrides, aiMatches],
  );

  // 卡片占位底图仅需 w154 小图即可完成模糊占位，避免 100+ 集卡片同时对 w500 海报做 GPU blur-md
  const posterBlurUrl = useMemo(
    () => tmdbImageUrl(metadata?.imageBase, metadata?.posterPath, 'w154') || posterUrl,
    [metadata?.imageBase, metadata?.posterPath, posterUrl],
  );

  const resolvedList = useMemo(() => {
    const isMovie = metadata?.mediaType === 'movie';
    if (isMovie && metadata) {
      return episodes.map((ep, idx) => {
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
          key: `${ep.name}_${idx}`,
          ep,
          idx,
          candidateIndices: [idx],
          ref: null as string | null,
          isManual: false,
          isSpecial: false,
          movieBadge: badges.length > 0 ? badges.join(' · ') : '正片',
          tmdbEp: movieEp,
          parsedNum: null as number | null,
          title,
        };
      });
    }

    if (tmdbGrouping.isTmdbCanonical) {
      return tmdbGrouping.items.map(canonical => ({
        key: canonical.ref,
        ep: canonical.primary?.ep ?? null,
        idx: canonical.primary ? canonical.primary.idx : null,
        candidateIndices: canonical.candidates.map(c => c.idx),
        ref: canonical.ref as string | null,
        isManual: canonical.primary?.isManual ?? false,
        isSpecial: canonical.isSpecial,
        movieBadge: null as string | null,
        tmdbEp: canonical.tmdbEp as TMDBEpisode | null,
        parsedNum: canonical.isSpecial ? null : canonical.tmdbEp.number,
        title: canonical.title,
      }));
    }

    return episodes.map((ep, idx) => ({
      key: `${ep.name}_${idx}`,
      ep: ep as VodPlayItem | null,
      idx: idx as number | null,
      candidateIndices: [idx],
      ref: null as string | null,
      isManual: false,
      isSpecial: false,
      movieBadge: null as string | null,
      tmdbEp: null as TMDBEpisode | null,
      parsedNum: extractEpisodeNumber(ep.name),
      title: ep.name,
    }));
  }, [episodes, metadata, tmdbGrouping]);

  const effectiveSchedule = useMemo(
    () => (schedule !== undefined ? schedule : computeTvSeasonSchedule(metadata)),
    [schedule, metadata],
  );

  const trailingUpcomingCard = useMemo(() => {
    if (!effectiveSchedule || metadata?.mediaType !== 'tv') return null;
    const nextRef = effectiveSchedule.nextEpisode?.refInCurrentSeason ?? null;
    const alreadyHasNextCard = Boolean(
      nextRef &&
        resolvedList.some(
          item =>
            item.idx === null &&
            item.ref === nextRef &&
            Boolean(item.tmdbEp?.airDate && item.tmdbEp.airDate >= effectiveSchedule.todayStr),
        ),
    );
    const alreadyHasAnyUnairedCard = resolvedList.some(
      item =>
        item.idx === null &&
        getEpisodeUpcomingMeta(item.tmdbEp, item.ref, effectiveSchedule, item.isSpecial) !== null,
    );
    return buildTrailingUpcomingCard(
      effectiveSchedule,
      alreadyHasNextCard,
      alreadyHasAnyUnairedCard,
    );
  }, [effectiveSchedule, metadata?.mediaType, resolvedList]);

  const totalShelfCards = resolvedList.length + (trailingUpcomingCard ? 1 : 0);

  // 自动滚到上次看到的那一集（按实际卡片位置精准左对齐，不留半截残条）
  useEffect(() => {
    if (viewMode !== 'shelf' || activeIndex === undefined) return;
    const displayIdx = resolvedList.findIndex(item => item.candidateIndices.includes(activeIndex));
    if (displayIdx <= 0) return;
    const container = scrollRef.current;
    if (!container) return;
    const target = container.children[displayIdx] as HTMLElement | undefined;
    if (!target) return;
    const targetLeft = Math.max(0, target.offsetLeft - 4);
    container.scrollTo({ left: targetLeft, behavior: 'smooth' });
  }, [activeIndex, viewMode, resolvedList]);

  // 跟踪画廊左右可滚动状态，控制翻页按钮显隐与边缘渐隐遮罩
  useEffect(() => {
    if (viewMode !== 'shelf') return;
    const el = scrollRef.current;
    if (!el) return;

    const updateScrollState = () => {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      const canLeft = el.scrollLeft > 4;
      const canRight = maxScroll - el.scrollLeft > 4;
      const firstCard = el.children[0] as HTMLElement | undefined;
      const cardStep = (firstCard?.offsetWidth ?? 224) + 12;
      const rem = el.scrollLeft % cardStep;
      const fadeLeft = canLeft && rem > 8 && cardStep - rem > 8;
      setScrollState(prev =>
        prev.canLeft === canLeft && prev.canRight === canRight && prev.fadeLeft === fadeLeft
          ? prev
          : { canLeft, canRight, fadeLeft },
      );
    };

    updateScrollState();
    el.addEventListener('scroll', updateScrollState, { passive: true });
    const ro = new ResizeObserver(updateScrollState);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', updateScrollState);
      ro.disconnect();
    };
  }, [viewMode, totalShelfCards]);

  const shelfMaskStyle = useMemo<CSSProperties | undefined>(() => {
    const { fadeLeft, canRight } = scrollState;
    if (!fadeLeft && !canRight) return undefined;
    const leftStop = fadeLeft ? 'transparent 0px, #000 32px' : '#000 0px';
    const rightStop = canRight ? '#000 calc(100% - 40px), transparent 100%' : '#000 100%';
    const mask = `linear-gradient(to right, ${leftStop}, ${rightStop})`;
    return { maskImage: mask, WebkitMaskImage: mask };
  }, [scrollState]);

  const scrollShelf = (dir: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const firstCard = el.children[0] as HTMLElement | undefined;
    const cardStep = (firstCard?.offsetWidth ?? 224) + 12;
    const visibleCards = Math.max(1, Math.floor((el.clientWidth - 8) / cardStep));
    const jumpCards = Math.max(1, visibleCards - 1);
    const currentIdx = Math.round(el.scrollLeft / cardStep);
    const nextIdx = Math.max(0, Math.min(totalShelfCards - 1, currentIdx + dir * jumpCards));
    const target = el.children[nextIdx] as HTMLElement | undefined;
    const targetLeft = target
      ? Math.max(0, target.offsetLeft - 4)
      : Math.max(0, nextIdx * cardStep);
    el.scrollTo({ left: targetLeft, behavior: 'smooth' });
  };

  if (isPreview && metadata?.mediaType === 'movie' && episodes.length === 1) {
    const badges = extractMovieFileBadges(episodes[0].name);
    return badges.length ? (
      <button type="button" className="pv-edition" {...prepareOnIntent(0)} onClick={() => onPlay(0)}>
        <Play size={14} fill="currentColor" />正片 · {badges.join(' · ')}
      </button>
    ) : null;
  }

  return (
    <div className="pv-episodes">
      {/* 顶部小状态栏 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-zinc-400">
          {metadata && metadata.mediaType === 'tv' && (
            <span className="tabular-nums">
              {tmdbGrouping.isTmdbCanonical ? (
                tmdbGrouping.overflowCount > 0 ? (
                  <>
                    可播{' '}
                    <strong className="font-medium text-zinc-200">
                      {tmdbGrouping.regularCount}
                    </strong>{' '}
                    集
                    <span className="ml-1 text-zinc-500">
                      （TMDB 仅收录 {tmdbGrouping.totalRegularCount} 集，已自动补全源站后续分集）
                    </span>
                    {tmdbGrouping.totalSpecialCount > 0 && (
                      <>
                        {' '}
                        · 特别篇{' '}
                        <strong className="font-medium text-zinc-200">
                          {tmdbGrouping.specialCount}/{tmdbGrouping.totalSpecialCount}
                        </strong>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    TMDB 正片{' '}
                    <strong className="font-medium text-zinc-200">
                      {tmdbGrouping.regularCount}/{tmdbGrouping.totalRegularCount}
                    </strong>
                    {tmdbGrouping.totalSpecialCount > 0 && (
                      <>
                        {' '}
                        · 特别篇{' '}
                        <strong className="font-medium text-zinc-200">
                          {tmdbGrouping.specialCount}/{tmdbGrouping.totalSpecialCount}
                        </strong>
                      </>
                    )}
                  </>
                )
              ) : (
                <>
                  共 <strong className="font-medium text-zinc-200">{episodes.length}</strong> 集
                </>
              )}
            </span>
          )}
          {effectiveSchedule?.nextEpisode && (
            <span
              className={`inline-flex items-center gap-1 tabular-nums ${
                effectiveSchedule.nextEpisode.isToday &&
                !effectiveSchedule.nextEpisode.isNextSeasonPremiere
                  ? 'text-amber-300'
                  : 'text-sky-300/90'
              }`}
            >
              <span className="text-white/20">·</span>
              {effectiveSchedule.nextEpisode.isToday &&
              !effectiveSchedule.nextEpisode.isNextSeasonPremiere
                ? `今日更新 ${effectiveSchedule.nextEpisode.code}`
                : `下集 ${effectiveSchedule.nextEpisode.code}${
                    effectiveSchedule.nextEpisode.shortDate
                      ? ` · ${effectiveSchedule.nextEpisode.shortDate} (${effectiveSchedule.nextEpisode.countdownShort})`
                      : ''
                  }`}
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
          <div className="flex h-8 items-center rounded-lg border border-white/10 bg-black/30 p-0.5">
            <button
              type="button"
              aria-pressed={viewMode === 'shelf'}
              onClick={() => setViewMode('shelf')}
              className={`inline-flex h-full items-center gap-1 rounded-md px-2.5 text-xs transition-colors ${
                viewMode === 'shelf' ? 'bg-white/14 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="16:9 剧照画廊"
            >
              <List className="h-3.5 w-3.5" strokeWidth={1.75} />
              画廊
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
              className={`inline-flex h-full items-center gap-1 rounded-md px-2.5 text-xs transition-colors ${
                viewMode === 'grid' ? 'bg-white/14 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="多列剧照卡片"
            >
              <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.75} />
              展开
            </button>
          </div>

          {resolvedList.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAllModal(true)}
              className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-white/10 tabular-nums"
            >
              全部 {resolvedList.length} 集
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 画廊模式（默认，对应 iOS ShelfScrollView）或展开多列剧照网格 */}
      {viewMode === 'shelf' ? (
        <div className="group/shelf relative">
          {scrollState.canLeft && (
            <button
              type="button"
              onClick={() => scrollShelf(-1)}
              aria-label="向左滚动"
              className="absolute -left-3.5 top-[63px] z-20 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#12141a]/90 text-white shadow-lg shadow-black/50 opacity-0 backdrop-blur-md transition-all group-hover/shelf:opacity-100 hover:border-white/25 hover:bg-zinc-900 sm:flex"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}

          <div
            ref={scrollRef}
            data-tv-row=""
            style={shelfMaskStyle}
            className="no-scrollbar relative -mx-1 -mt-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pt-1 pb-0.5 scroll-pl-1"
          >
            {resolvedList.map(item => {
              const playable = item.idx !== null;
              const upcoming = playable
                ? null
                : getEpisodeUpcomingMeta(item.tmdbEp, item.ref, effectiveSchedule, item.isSpecial);
              const isCurrent =
                playable && activeIndex !== undefined && item.candidateIndices.includes(activeIndex);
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
                  : tmdbGrouping.isTmdbCanonical
                    ? item.title
                    : (item.ep ? cleanEpisodeName(item.ep.name) || item.ep.name : item.title);

              return (
                <div
                  key={item.key}
                  style={{ contentVisibility: 'auto', containIntrinsicSize: '224px 168px' }}
                  className={`group relative w-44 shrink-0 snap-start sm:w-56 ${
                    playable || upcoming?.isNext ? '' : upcoming ? 'opacity-80' : 'opacity-50'
                  }`}
                >
                  <button
                    type="button"
                    disabled={!playable}
                    data-tv-episode={item.idx ?? undefined}
                    aria-current={isCurrent || undefined}
                    {...prepareOnIntent(item.idx)}
                    onClick={() => {
                      if (item.idx !== null) onPlay(item.idx);
                    }}
                    className={`block w-full text-left focus:outline-none ${
                      playable
                        ? 'transition-transform duration-150 active:scale-[0.98]'
                        : 'cursor-not-allowed'
                    }`}
                  >
                    {/* 16:9 海报/剧照卡片 */}
                    <div
                      className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#16181f] transition-colors ${
                        isCurrent
                          ? 'ring-2 ring-amber-400'
                          : playable
                            ? 'ring-1 ring-white/10 group-hover:ring-amber-400/50'
                            : upcoming?.isToday
                              ? 'border border-dashed border-amber-400/55 bg-gradient-to-br from-amber-400/[0.10] to-[#16181f]'
                              : upcoming?.isNext
                                ? 'border border-dashed border-sky-400/45 bg-gradient-to-br from-sky-400/[0.08] to-[#16181f]'
                                : upcoming
                                  ? 'border border-dashed border-white/15 bg-[#16181f]'
                                  : 'ring-1 ring-white/8'
                      }`}
                    >
                      {stillUrl ? (
                        <img
                          src={stillUrl}
                          alt={item.title}
                          loading="lazy"
                          decoding="async"
                          className={`h-full w-full object-cover ${
                            playable ? '' : upcoming ? 'opacity-70 grayscale-[20%]' : 'grayscale-[45%]'
                          }`}
                        />
                      ) : (
                        <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#16181f]">
                          {posterBlurUrl && (
                            <img
                              src={posterBlurUrl}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className={`absolute inset-0 h-full w-full scale-110 object-cover blur-md ${
                                upcoming ? 'opacity-30' : 'opacity-50'
                              }`}
                            />
                          )}
                          <div
                            className={`absolute inset-0 ${
                              upcoming?.isToday
                                ? 'bg-gradient-to-br from-amber-500/15 via-black/45 to-black/65'
                                : upcoming?.isNext
                                  ? 'bg-gradient-to-br from-sky-500/15 via-black/45 to-black/65'
                                  : 'bg-black/45'
                            }`}
                          />
                          <span
                            className={`relative z-10 line-clamp-2 px-3 text-center font-semibold tracking-tight tabular-nums ${
                              item.parsedNum !== null ? 'text-2xl sm:text-3xl' : 'text-xs leading-snug'
                            } ${
                              upcoming?.isToday
                                ? 'text-amber-200/90'
                                : upcoming?.isNext
                                  ? 'text-sky-200/90'
                                  : 'text-white/90'
                            }`}
                          >
                            {displayShortLabel}
                          </span>
                        </div>
                      )}

                      {/* 悬停播放图标（仅可播集展示） */}
                      {playable && (
                        <div className="pointer-events-none absolute inset-0 hidden items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100 sm:flex">
                          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-black/75">
                            <Play className="ml-0.5 h-5 w-5 fill-white text-white" />
                          </div>
                        </div>
                      )}

                      {/* 上次看到 / 待播预告 / 暂无资源 / 电影画质 / 特别篇角标 */}
                      {isCurrent ? (
                        <span className="absolute left-2 top-2 rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-medium text-zinc-950">
                          上次看到
                        </span>
                      ) : upcoming ? (
                        <>
                          <span
                            className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${
                              upcoming.isToday
                                ? 'bg-amber-400/25 text-amber-200 ring-1 ring-amber-400/40'
                                : upcoming.isNext
                                  ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/35'
                                  : 'bg-black/75 text-zinc-300 ring-1 ring-white/10'
                            }`}
                          >
                            {upcoming.isToday ? (
                              <Flame className="h-3 w-3" />
                            ) : (
                              <Calendar className="h-3 w-3" />
                            )}
                            {upcoming.badgeLabel}
                          </span>
                          <span
                            className={`absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums backdrop-blur-sm ${
                              upcoming.isToday
                                ? 'bg-amber-400 text-zinc-950'
                                : upcoming.isNext
                                  ? 'bg-sky-400/25 text-sky-200 ring-1 ring-sky-400/40'
                                  : 'bg-black/75 text-zinc-300'
                            }`}
                          >
                            {upcoming.isNext ? upcoming.countdownShort : upcoming.shortDate}
                          </span>
                        </>
                      ) : !playable ? (
                        <span className="absolute left-2 top-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-zinc-300 backdrop-blur-sm">
                          {item.isSpecial ? '特别篇 · 暂无资源' : '暂无资源'}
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
                      {metadata?.mediaType !== 'tv' && item.tmdbEp?.runtime && !fraction && (
                        <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 tabular-nums backdrop-blur-sm">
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

                    {/* 标题 & 分集简介 / 待播时间 */}
                    {metadata?.mediaType === 'tv' && item.tmdbEp && <EpisodeFacts episode={item.tmdbEp} />}
                    <p
                      className={`mt-2 line-clamp-1 text-xs font-medium sm:text-sm ${
                        isCurrent
                          ? 'text-amber-300'
                          : playable
                            ? 'text-white transition-colors group-hover:text-amber-300'
                            : upcoming?.isToday
                              ? 'text-amber-200'
                              : upcoming?.isNext
                                ? 'text-sky-200'
                                : 'text-zinc-400'
                      }`}
                      title={item.title}
                    >
                      {item.title}
                    </p>
                    {upcoming ? (
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-400 tabular-nums sm:text-xs">
                        {upcoming.dateDesc}
                      </p>
                    ) : item.tmdbEp?.overview ? (
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-zinc-400 sm:text-xs">
                        {item.tmdbEp.overview}
                      </p>
                    ) : !tmdbGrouping.isTmdbCanonical && item.ep && (!isPreview || item.ep.name !== item.title) ? (
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-500" title={item.ep.name}>
                        {item.ep.name}
                      </p>
                    ) : null}
                  </button>

                  {/* 手动对应 TMDB 分集小按钮（触屏端浅显可见，桌面端悬停显示） */}
                  {metadata && metadata.mediaType === 'tv' && onSetEpisodeOverride && item.ep && (
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        if (!item.ep) return;
                        setMatchTarget({
                          name: item.ep.name,
                          ref: item.ref,
                          isManual: item.isManual,
                        });
                      }}
                      title="手动对应 TMDB 分集"
                      aria-label="手动对应 TMDB 分集"
                      className="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-lg bg-black/75 text-zinc-200 opacity-80 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 hover:bg-amber-400 hover:text-zinc-950"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}

            {/* 方案 C 末尾待播占位卡（当下一集不在当前分集列表内时自动追加） */}
            {trailingUpcomingCard && (
              <div key={trailingUpcomingCard.key} className="w-44 shrink-0 snap-start sm:w-56">
                <div
                  className={`relative aspect-video w-full overflow-hidden rounded-xl border border-dashed ${
                    trailingUpcomingCard.isToday
                      ? 'border-amber-400/55 bg-gradient-to-br from-amber-400/[0.12] to-[#16181f]'
                      : trailingUpcomingCard.isTbd
                        ? 'border-white/18 bg-white/[0.025]'
                        : 'border-sky-400/45 bg-gradient-to-br from-sky-400/[0.09] to-[#16181f]'
                  }`}
                >
                  {trailingUpcomingCard.stillPath ? (
                    <img
                      src={tmdbImageUrl(metadata?.imageBase, trailingUpcomingCard.stillPath, 'w300')}
                      alt={trailingUpcomingCard.title}
                      loading="lazy"
                      className="h-full w-full object-cover opacity-55"
                    />
                  ) : (
                    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
                      {posterBlurUrl && (
                        <img
                          src={posterBlurUrl}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="absolute inset-0 h-full w-full scale-110 object-cover opacity-20 blur-md"
                        />
                      )}
                      <span
                        className={`relative z-10 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl ${
                          trailingUpcomingCard.isToday
                            ? 'text-amber-200/90'
                            : trailingUpcomingCard.isTbd
                              ? 'text-zinc-400'
                              : 'text-sky-200/90'
                        }`}
                      >
                        {trailingUpcomingCard.shortNum}
                      </span>
                    </div>
                  )}

                  <span
                    className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${
                      trailingUpcomingCard.isToday
                        ? 'bg-amber-400/25 text-amber-200 ring-1 ring-amber-400/40'
                        : trailingUpcomingCard.isTbd
                          ? 'bg-black/70 text-zinc-300 ring-1 ring-white/10'
                          : 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/35'
                    }`}
                  >
                    {trailingUpcomingCard.isToday ? (
                      <Flame className="h-3 w-3" />
                    ) : (
                      <Calendar className="h-3 w-3" />
                    )}
                    {trailingUpcomingCard.isToday
                      ? '今日更新'
                      : trailingUpcomingCard.isTbd
                        ? '即将更新'
                        : '即将播出'}
                  </span>

                  <span
                    className={`absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums backdrop-blur-sm ${
                      trailingUpcomingCard.isToday
                        ? 'bg-amber-400 text-zinc-950'
                        : trailingUpcomingCard.isTbd
                          ? 'bg-white/10 text-zinc-300'
                          : 'bg-sky-400/25 text-sky-200 ring-1 ring-sky-400/40'
                    }`}
                  >
                    {trailingUpcomingCard.countdownShort}
                  </span>
                </div>
                <p
                  className={`mt-2 line-clamp-1 text-xs font-medium sm:text-sm ${
                    trailingUpcomingCard.isToday
                      ? 'text-amber-200'
                      : trailingUpcomingCard.isTbd
                        ? 'text-zinc-300'
                        : 'text-sky-200'
                  }`}
                  title={trailingUpcomingCard.title}
                >
                  {trailingUpcomingCard.title}
                </p>
                <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-400 tabular-nums sm:text-xs">
                  {trailingUpcomingCard.dateDesc}
                </p>
              </div>
            )}
          </div>

          {scrollState.canRight && (
            <button
              type="button"
              onClick={() => scrollShelf(1)}
              aria-label="向右滚动"
              className="absolute -right-3.5 top-[63px] z-20 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#12141a]/90 text-white shadow-lg shadow-black/50 opacity-0 backdrop-blur-md transition-all group-hover/shelf:opacity-100 hover:border-white/25 hover:bg-zinc-900 sm:flex"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
          {resolvedList.map(item => {
            const playable = item.idx !== null;
            const upcoming = playable
              ? null
              : getEpisodeUpcomingMeta(item.tmdbEp, item.ref, effectiveSchedule, item.isSpecial);
            const isCurrent =
              playable && activeIndex !== undefined && item.candidateIndices.includes(activeIndex);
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
                : tmdbGrouping.isTmdbCanonical
                  ? item.title
                  : (item.ep ? cleanEpisodeName(item.ep.name) || item.ep.name : item.title);

            return (
              <div
                key={item.key}
                style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 168px' }}
                className={`group relative ${
                  playable || upcoming?.isNext ? '' : upcoming ? 'opacity-80' : 'opacity-50'
                }`}
              >
                <button
                  type="button"
                  disabled={!playable}
                  data-tv-episode={item.idx ?? undefined}
                  aria-current={isCurrent || undefined}
                  {...prepareOnIntent(item.idx)}
                  onClick={() => {
                    if (item.idx !== null) onPlay(item.idx);
                  }}
                  className={`block w-full text-left focus:outline-none ${
                    playable
                      ? 'transition-transform duration-150 active:scale-[0.98]'
                      : 'cursor-not-allowed'
                  }`}
                >
                  <div
                    className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#16181f] transition-colors ${
                      isCurrent
                        ? 'ring-2 ring-amber-400'
                        : playable
                          ? 'ring-1 ring-white/10 group-hover:ring-amber-400/50'
                          : upcoming?.isToday
                            ? 'border border-dashed border-amber-400/55 bg-gradient-to-br from-amber-400/[0.10] to-[#16181f]'
                            : upcoming?.isNext
                              ? 'border border-dashed border-sky-400/45 bg-gradient-to-br from-sky-400/[0.08] to-[#16181f]'
                              : upcoming
                                ? 'border border-dashed border-white/15 bg-[#16181f]'
                                : 'ring-1 ring-white/8'
                    }`}
                  >
                    {stillUrl ? (
                      <img
                        src={stillUrl}
                        alt={item.title}
                        loading="lazy"
                        decoding="async"
                        className={`h-full w-full object-cover ${
                          playable ? '' : upcoming ? 'opacity-70 grayscale-[20%]' : 'grayscale-[45%]'
                        }`}
                      />
                    ) : (
                      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#16181f]">
                        {posterBlurUrl && (
                          <img
                            src={posterBlurUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className={`absolute inset-0 h-full w-full scale-110 object-cover blur-md ${
                              upcoming ? 'opacity-30' : 'opacity-50'
                            }`}
                          />
                        )}
                        <div
                          className={`absolute inset-0 ${
                            upcoming?.isToday
                              ? 'bg-gradient-to-br from-amber-500/15 via-black/45 to-black/65'
                              : upcoming?.isNext
                                ? 'bg-gradient-to-br from-sky-500/15 via-black/45 to-black/65'
                                : 'bg-black/45'
                          }`}
                        />
                        <span
                          className={`relative z-10 line-clamp-2 px-2 text-center font-semibold tabular-nums ${
                            item.parsedNum !== null ? 'text-2xl' : 'text-[11px]'
                          } ${
                            upcoming?.isToday
                              ? 'text-amber-200/90'
                              : upcoming?.isNext
                                ? 'text-sky-200/90'
                                : 'text-white/90'
                          }`}
                        >
                          {displayShortLabel}
                        </span>
                      </div>
                    )}
                    {playable && (
                      <div className="pointer-events-none absolute inset-0 hidden items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100 sm:flex">
                        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-black/75">
                          <Play className="ml-0.5 h-5 w-5 fill-white text-white" />
                        </div>
                      </div>
                    )}
                    {isCurrent ? (
                      <span className="absolute left-2 top-2 rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-medium text-zinc-950">
                        上次看到
                      </span>
                    ) : upcoming ? (
                      <>
                        <span
                          className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${
                            upcoming.isToday
                              ? 'bg-amber-400/25 text-amber-200 ring-1 ring-amber-400/40'
                              : upcoming.isNext
                                ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/35'
                                : 'bg-black/75 text-zinc-300 ring-1 ring-white/10'
                          }`}
                        >
                          {upcoming.isToday ? (
                            <Flame className="h-3 w-3" />
                          ) : (
                            <Calendar className="h-3 w-3" />
                          )}
                          {upcoming.badgeLabel}
                        </span>
                        <span
                          className={`absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums backdrop-blur-sm ${
                            upcoming.isToday
                              ? 'bg-amber-400 text-zinc-950'
                              : upcoming.isNext
                                ? 'bg-sky-400/25 text-sky-200 ring-1 ring-sky-400/40'
                                : 'bg-black/75 text-zinc-300'
                          }`}
                        >
                          {upcoming.isNext ? upcoming.countdownShort : upcoming.shortDate}
                        </span>
                      </>
                    ) : !playable ? (
                      <span className="absolute left-2 top-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-zinc-300 backdrop-blur-sm">
                        {item.isSpecial ? '特别篇 · 暂无资源' : '暂无资源'}
                      </span>
                    ) : item.isSpecial ? (
                      <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
                        特别篇
                      </span>
                    ) : null}
                    {item.tmdbEp?.runtime && !fraction && (
                      <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 tabular-nums backdrop-blur-sm">
                        {item.tmdbEp.runtime} 分钟
                      </span>
                    )}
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
                  <p
                    className={`mt-1.5 line-clamp-1 text-xs font-medium ${
                      isCurrent
                        ? 'text-amber-300'
                        : playable
                          ? 'text-white transition-colors group-hover:text-amber-300'
                          : upcoming?.isToday
                            ? 'text-amber-200'
                            : upcoming?.isNext
                              ? 'text-sky-200'
                              : 'text-zinc-400'
                    }`}
                  >
                    {item.title}
                  </p>
                  {upcoming ? (
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-400 tabular-nums">
                      {upcoming.dateDesc}
                    </p>
                  ) : item.tmdbEp?.overview ? (
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-zinc-400">
                      {item.tmdbEp.overview}
                    </p>
                  ) : null}
                </button>
                {metadata && metadata.mediaType === 'tv' && onSetEpisodeOverride && item.ep && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!item.ep) return;
                      setMatchTarget({
                        name: item.ep.name,
                        ref: item.ref,
                        isManual: item.isManual,
                      });
                    }}
                    title="手动对应 TMDB 分集"
                    aria-label="手动对应 TMDB 分集"
                    className="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-lg bg-black/75 text-zinc-200 opacity-80 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 hover:bg-amber-400 hover:text-zinc-950"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}

          {trailingUpcomingCard && (
            <div key={trailingUpcomingCard.key}>
              <div
                className={`relative aspect-video w-full overflow-hidden rounded-xl border border-dashed ${
                  trailingUpcomingCard.isToday
                    ? 'border-amber-400/55 bg-gradient-to-br from-amber-400/[0.12] to-[#16181f]'
                    : trailingUpcomingCard.isTbd
                      ? 'border-white/18 bg-white/[0.025]'
                      : 'border-sky-400/45 bg-gradient-to-br from-sky-400/[0.09] to-[#16181f]'
                }`}
              >
                {trailingUpcomingCard.stillPath ? (
                  <img
                    src={tmdbImageUrl(metadata?.imageBase, trailingUpcomingCard.stillPath, 'w300')}
                    alt={trailingUpcomingCard.title}
                    loading="lazy"
                    className="h-full w-full object-cover opacity-55"
                  />
                ) : (
                  <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
                    {posterBlurUrl && (
                      <img
                        src={posterBlurUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-20 blur-md"
                      />
                    )}
                    <span
                      className={`relative z-10 text-xl font-semibold tracking-tight tabular-nums ${
                        trailingUpcomingCard.isToday
                          ? 'text-amber-200/90'
                          : trailingUpcomingCard.isTbd
                            ? 'text-zinc-400'
                            : 'text-sky-200/90'
                      }`}
                    >
                      {trailingUpcomingCard.shortNum}
                    </span>
                  </div>
                )}
                <span
                  className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${
                    trailingUpcomingCard.isToday
                      ? 'bg-amber-400/25 text-amber-200 ring-1 ring-amber-400/40'
                      : trailingUpcomingCard.isTbd
                        ? 'bg-black/70 text-zinc-300 ring-1 ring-white/10'
                        : 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/35'
                  }`}
                >
                  {trailingUpcomingCard.isToday ? (
                    <Flame className="h-3 w-3" />
                  ) : (
                    <Calendar className="h-3 w-3" />
                  )}
                  {trailingUpcomingCard.isToday
                    ? '今日更新'
                    : trailingUpcomingCard.isTbd
                      ? '即将更新'
                      : '即将播出'}
                </span>
                <span
                  className={`absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums backdrop-blur-sm ${
                    trailingUpcomingCard.isToday
                      ? 'bg-amber-400 text-zinc-950'
                      : trailingUpcomingCard.isTbd
                        ? 'bg-white/10 text-zinc-300'
                        : 'bg-sky-400/25 text-sky-200 ring-1 ring-sky-400/40'
                  }`}
                >
                  {trailingUpcomingCard.countdownShort}
                </span>
              </div>
              <p
                className={`mt-1.5 line-clamp-1 text-xs font-medium ${
                  trailingUpcomingCard.isToday
                    ? 'text-amber-200'
                    : trailingUpcomingCard.isTbd
                      ? 'text-zinc-300'
                      : 'text-sky-200'
                }`}
              >
                {trailingUpcomingCard.title}
              </p>
              <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-400 tabular-nums">
                {trailingUpcomingCard.dateDesc}
              </p>
            </div>
          )}
        </div>
      )}

      {/* 全部选集弹窗（手机端底部抽屉） */}
      {showAllModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="全部选集"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setShowAllModal(false)}
        >
          <div
            className="safe-bottom flex max-h-[84dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
            onClick={e => e.stopPropagation()}
          >
            <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-white/15 sm:hidden" />
            <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
              <h2 className="text-base font-medium text-white tabular-nums">
                全部 {resolvedList.length} 集
              </h2>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setShowAllModal(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-2 overflow-y-auto overscroll-contain p-4 sm:grid-cols-3 md:grid-cols-4">
              {resolvedList.map(item => {
                const playable = item.idx !== null;
                const upcoming = playable
                  ? null
                  : getEpisodeUpcomingMeta(item.tmdbEp, item.ref, effectiveSchedule, item.isSpecial);
                return (
                  <button
                    key={item.key}
                    type="button"
                    disabled={!playable}
                    data-tv-episode={item.idx ?? undefined}
                    aria-current={activeIndex !== undefined && item.candidateIndices.includes(activeIndex) || undefined}
                    {...prepareOnIntent(item.idx)}
                    onClick={() => {
                      if (item.idx === null) return;
                      setShowAllModal(false);
                      onPlay(item.idx);
                    }}
                    title={
                      playable
                        ? item.title
                        : upcoming
                          ? `${item.title}（${upcoming.dateDesc}）`
                          : `${item.title}（当前线路暂无资源）`
                    }
                    className={`flex min-h-[40px] items-center justify-between gap-1.5 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                      upcoming
                        ? upcoming.isToday
                          ? 'cursor-not-allowed border-dashed border-amber-400/45 bg-amber-400/[0.08] text-amber-200'
                          : upcoming.isTbd
                            ? 'cursor-not-allowed border-dashed border-white/15 bg-white/[0.025] text-zinc-400'
                            : 'cursor-not-allowed border-dashed border-sky-400/35 bg-sky-400/[0.06] text-sky-200'
                        : !playable
                          ? 'cursor-not-allowed border-white/5 bg-white/[0.02] text-zinc-500 opacity-55'
                          : activeIndex !== undefined && item.candidateIndices.includes(activeIndex)
                            ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
                            : 'border-white/8 bg-white/[0.04] text-zinc-200 hover:border-amber-400/40 hover:bg-white/10'
                    }`}
                  >
                    <span className="truncate">{item.title}</span>
                    {upcoming && (
                      <span className="shrink-0 text-[10px] opacity-85 tabular-nums">
                        {upcoming.isToday ? '今日' : upcoming.shortDate}
                      </span>
                    )}
                  </button>
                );
              })}
              {trailingUpcomingCard && (
                <div
                  title={`${trailingUpcomingCard.title}（${trailingUpcomingCard.dateDesc}）`}
                  className={`flex min-h-[40px] items-center justify-between gap-1.5 rounded-lg border border-dashed px-3 py-2 text-left text-xs font-medium ${
                    trailingUpcomingCard.isToday
                      ? 'border-amber-400/45 bg-amber-400/[0.08] text-amber-200'
                      : trailingUpcomingCard.isTbd
                        ? 'border-white/15 bg-white/[0.025] text-zinc-400'
                        : 'border-sky-400/35 bg-sky-400/[0.06] text-sky-200'
                  }`}
                >
                  <span className="truncate">{trailingUpcomingCard.title}</span>
                  <span className="shrink-0 text-[10px] opacity-85 tabular-nums">
                    {trailingUpcomingCard.countdownShort}
                  </span>
                </div>
              )}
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

function EpisodeFacts({ episode }: { episode: TMDBEpisode }) {
  const facts = [episode.airDate, episode.runtime && `${episode.runtime} 分钟`].filter(Boolean);
  return facts.length ? <p className="pv-episode-facts">{facts.join(' · ')}</p> : null;
}

/** 尚未加载出可播站点片源时，先用 TMDB 当季分集剧照占位展示（对应 iOS placeholderShelf） */
export function TMDBPlaceholderShelf({
  episodes,
  imageBase,
  posterUrl,
  schedule = null,
}: {
  episodes: TMDBEpisode[];
  imageBase?: string;
  posterUrl?: string;
  schedule?: TvSeasonSchedule | null;
}) {
  if (episodes.length === 0 && !schedule?.nextEpisode) return null;

  const nextRef = schedule?.nextEpisode?.refInCurrentSeason ?? null;
  const alreadyHasNextCard = Boolean(
    nextRef &&
      episodes.some(
        ep =>
          `E${ep.number}` === nextRef &&
          Boolean(ep.airDate && schedule && ep.airDate >= schedule.todayStr),
      ),
  );
  const alreadyHasAnyUnairedCard = Boolean(
    schedule && episodes.some(ep => Boolean(ep.airDate && ep.airDate >= schedule.todayStr)),
  );
  const trailingUpcoming = buildTrailingUpcomingCard(
    schedule,
    alreadyHasNextCard,
    alreadyHasAnyUnairedCard,
  );

  return (
    <div className="no-scrollbar -mx-1 mt-3 flex gap-3 overflow-x-auto px-1 pt-1 pb-0.5">
      {episodes.map(ep => {
        const still = tmdbImageUrl(imageBase, ep.stillPath, 'w300');
        const label = [`E${String(ep.number).padStart(2, '0')}`, ep.name].filter(Boolean).join(' · ');
        const upcoming = getEpisodeUpcomingMeta(ep, `E${ep.number}`, schedule);
        return (
          <div
            key={ep.number}
            className={`w-44 shrink-0 sm:w-56 ${upcoming?.isNext ? 'opacity-95' : 'opacity-55'}`}
          >
            <div
              className={`relative aspect-video w-full overflow-hidden rounded-xl bg-[#16181f] ${
                upcoming?.isToday
                  ? 'border border-dashed border-amber-400/55'
                  : upcoming?.isNext
                    ? 'border border-dashed border-sky-400/45'
                    : upcoming
                      ? 'border border-dashed border-white/15'
                      : 'ring-1 ring-white/10'
              }`}
            >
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
              {upcoming && (
                <>
                  <span
                    className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${
                      upcoming.isToday
                        ? 'bg-amber-400/25 text-amber-200 ring-1 ring-amber-400/40'
                        : upcoming.isNext
                          ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/35'
                          : 'bg-black/75 text-zinc-300'
                    }`}
                  >
                    {upcoming.badgeLabel}
                  </span>
                  <span
                    className={`absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums backdrop-blur-sm ${
                      upcoming.isToday
                        ? 'bg-amber-400 text-zinc-950'
                        : upcoming.isNext
                          ? 'bg-sky-400/25 text-sky-200 ring-1 ring-sky-400/40'
                          : 'bg-black/75 text-zinc-300'
                    }`}
                  >
                    {upcoming.isNext ? upcoming.countdownShort : upcoming.shortDate}
                  </span>
                </>
              )}
            </div>
            <EpisodeFacts episode={ep} />
            <p
              className={`mt-2 line-clamp-1 text-xs font-medium sm:text-sm ${
                upcoming?.isToday
                  ? 'text-amber-200'
                  : upcoming?.isNext
                    ? 'text-sky-200'
                    : 'text-white'
              }`}
            >
              {label}
            </p>
            {upcoming ? (
              <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-400 tabular-nums sm:text-xs">
                {upcoming.dateDesc}
              </p>
            ) : ep.overview ? (
              <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
                {ep.overview}
              </p>
            ) : null}
          </div>
        );
      })}
      {trailingUpcoming && (
        <div key={trailingUpcoming.key} className="w-44 shrink-0 sm:w-56">
          <div
            className={`relative aspect-video w-full overflow-hidden rounded-xl border border-dashed ${
              trailingUpcoming.isToday
                ? 'border-amber-400/55 bg-gradient-to-br from-amber-400/[0.12] to-[#16181f]'
                : trailingUpcoming.isTbd
                  ? 'border-white/18 bg-white/[0.025]'
                  : 'border-sky-400/45 bg-gradient-to-br from-sky-400/[0.09] to-[#16181f]'
            }`}
          >
            <div className="flex h-full w-full items-center justify-center">
              <span
                className={`text-xl font-semibold tabular-nums sm:text-2xl ${
                  trailingUpcoming.isToday
                    ? 'text-amber-200/90'
                    : trailingUpcoming.isTbd
                      ? 'text-zinc-400'
                      : 'text-sky-200/90'
                }`}
              >
                {trailingUpcoming.shortNum}
              </span>
            </div>
            <span
              className={`absolute left-2 top-2 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${
                trailingUpcoming.isToday
                  ? 'bg-amber-400/25 text-amber-200'
                  : trailingUpcoming.isTbd
                    ? 'bg-black/70 text-zinc-300'
                    : 'bg-sky-500/25 text-sky-200'
              }`}
            >
              {trailingUpcoming.isToday ? '今日更新' : trailingUpcoming.isTbd ? '即将更新' : '即将播出'}
            </span>
            <span
              className={`absolute right-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                trailingUpcoming.isToday
                  ? 'bg-amber-400 text-zinc-950'
                  : trailingUpcoming.isTbd
                    ? 'bg-white/10 text-zinc-300'
                    : 'bg-sky-400/25 text-sky-200'
              }`}
            >
              {trailingUpcoming.countdownShort}
            </span>
          </div>
          <p
            className={`mt-2 line-clamp-1 text-xs font-medium sm:text-sm ${
              trailingUpcoming.isToday
                ? 'text-amber-200'
                : trailingUpcoming.isTbd
                  ? 'text-zinc-300'
                  : 'text-sky-200'
            }`}
          >
            {trailingUpcoming.title}
          </p>
          <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-400 tabular-nums sm:text-xs">
            {trailingUpcoming.dateDesc}
          </p>
        </div>
      )}
    </div>
  );
}
