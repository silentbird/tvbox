import { Calendar, CheckCircle2, Flame, Sparkles } from 'lucide-react';
import type { TvSeasonSchedule } from '../lib/tvSchedule';

interface TvScheduleStatusPillProps {
  schedule: TvSeasonSchedule;
  compact?: boolean;
}

/** 方案 A 顶部元信息栏状态 + 集数胶囊 */
export function TvScheduleStatusPill({ schedule, compact = false }: TvScheduleStatusPillProps) {
  const isToday = schedule.state === 'today';
  const isAiring = schedule.state === 'airing';
  const isUpcoming = schedule.state === 'upcoming';

  const toneClass = isToday
    ? 'bg-amber-400/18 text-amber-200 ring-1 ring-amber-400/40'
    : isAiring
      ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30'
      : isUpcoming
        ? 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-400/30'
        : 'bg-white/8 text-zinc-300 ring-1 ring-white/15';

  const dotClass = isToday
    ? 'bg-amber-400 shadow-[0_0_0_3px_rgba(251,191,36,0.28)]'
    : isAiring
      ? 'bg-emerald-400 shadow-[0_0_0_3px_rgba(52,211,153,0.22)]'
      : isUpcoming
        ? 'bg-sky-400 shadow-[0_0_0_3px_rgba(56,189,248,0.22)]'
        : '';

  const text = [schedule.statusLabel, schedule.episodeBadgeText].filter(Boolean).join(' · ');

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded font-medium tabular-nums ${
        compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-0.5 text-xs'
      } ${toneClass}`}
    >
      {dotClass && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />}
      {text}
    </span>
  );
}

interface TvScheduleStripProps {
  schedule: TvSeasonSchedule;
  /** 剧集总季数（用于决定文案写「第 X 季」还是「本剧」） */
  seasonCount: number;
  /** 当前所选片源线路已匹配可播的正片集数 */
  playableRegularCount?: number;
  /** 当天更新的那一集是否已在当前线路匹配到可播资源 */
  todayEpisodePlayable?: boolean;
}

/** 方案 A 轻量毛玻璃更新提示条（位于多季栏与操作按钮之间） */
export function TvScheduleStrip({
  schedule,
  seasonCount,
  playableRegularCount,
  todayEpisodePlayable = false,
}: TvScheduleStripProps) {
  const { nextEpisode, state, cadenceText, airDateRange, airedCount, totalCount, seasonNumber } =
    schedule;

  // 1. 有明确下集预告（今日更新 / 连载中下集 / 即将开播 / 下一季首播）
  if (nextEpisode) {
    const isToday = nextEpisode.isToday && !nextEpisode.isNextSeasonPremiere;
    const isNextSeason = nextEpisode.isNextSeasonPremiere;

    const stripClass = isToday
      ? 'border-amber-400/35 bg-gradient-to-r from-amber-400/[0.14] via-[#12141a]/85 to-[#12141a]/85'
      : isNextSeason || state === 'upcoming'
        ? 'border-sky-400/28 bg-gradient-to-r from-sky-400/[0.11] via-[#12141a]/85 to-[#12141a]/85'
        : 'border-emerald-400/25 bg-gradient-to-r from-emerald-500/[0.10] via-[#12141a]/85 to-[#12141a]/85';

    const badgeClass = isToday
      ? 'border-amber-400/40 bg-amber-400/20 text-amber-200'
      : isNextSeason || state === 'upcoming'
        ? 'border-sky-400/35 bg-sky-400/18 text-sky-200'
        : 'border-emerald-400/30 bg-emerald-500/18 text-emerald-300';

    const prefixLabel = isToday
      ? '今日更新'
      : isNextSeason
        ? `第 ${nextEpisode.seasonNumber} 季首播`
        : state === 'upcoming'
          ? '即将开播'
          : '下集预告';

    const dateDesc = [
      nextEpisode.shortDate,
      nextEpisode.weekday ? `(${nextEpisode.weekday})` : null,
    ]
      .filter(Boolean)
      .join(' ');

    const sourceHint =
      isToday && todayEpisodePlayable
        ? '当前片源已同步'
        : isToday
          ? '片源可能稍晚同步'
          : typeof playableRegularCount === 'number' &&
              airedCount > 0 &&
              playableRegularCount < airedCount
            ? `当前片源 ${playableRegularCount}/${airedCount} 集`
            : null;

    return (
      <div
        className={`mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border px-3.5 py-2.5 text-xs backdrop-blur-sm md:mt-4 ${stripClass}`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {isToday ? (
            <Flame className="h-3.5 w-3.5 shrink-0 text-amber-300" />
          ) : isNextSeason || state === 'upcoming' ? (
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-300" />
          ) : (
            <Calendar className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
          )}

          <span className="font-semibold text-white tabular-nums">
            {prefixLabel}：{nextEpisode.code}
          </span>

          {nextEpisode.name && (
            <span className="max-w-[200px] truncate text-zinc-200 sm:max-w-[260px]">
              {nextEpisode.name}
            </span>
          )}

          {dateDesc && (
            <>
              <span className="text-white/20">·</span>
              <span className="text-zinc-200 tabular-nums">{dateDesc}</span>
            </>
          )}

          {cadenceText && !isNextSeason && (
            <>
              <span className="hidden text-white/20 sm:inline">·</span>
              <span className="hidden text-zinc-400 sm:inline">{cadenceText}</span>
            </>
          )}

          {sourceHint && (
            <>
              <span className="text-white/20">·</span>
              <span className={isToday && todayEpisodePlayable ? 'text-emerald-300' : 'text-zinc-400'}>
                {sourceHint}
              </span>
            </>
          )}
        </div>

        <span
          className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tabular-nums ${badgeClass}`}
        >
          {nextEpisode.countdownLong}
        </span>
      </div>
    );
  }

  // 2. 连载中但 TMDB 暂无下集具体排期
  if (state === 'airing' || state === 'upcoming') {
    const progressText =
      totalCount > 0 && airedCount > 0 && airedCount < totalCount
        ? `已更 ${airedCount} / ${totalCount} 集`
        : airedCount > 0
          ? `已更 ${airedCount} 集`
          : totalCount > 0
            ? `共 ${totalCount} 集`
            : '连载中';

    return (
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-emerald-400/20 bg-gradient-to-r from-emerald-500/[0.08] via-[#12141a]/85 to-[#12141a]/85 px-3.5 py-2.5 text-xs backdrop-blur-sm md:mt-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Calendar className="h-3.5 w-3.5 shrink-0 text-emerald-300/90" />
          <span className="font-medium text-zinc-100">
            {state === 'upcoming' ? '开播日期待定' : '下集排期待定'}
          </span>
          {cadenceText && (
            <>
              <span className="text-white/20">·</span>
              <span className="text-zinc-400">按历史推测：{cadenceText}</span>
            </>
          )}
          {typeof playableRegularCount === 'number' && playableRegularCount > 0 && (
            <>
              <span className="text-white/20">·</span>
              <span className="text-zinc-400 tabular-nums">当前片源 {playableRegularCount} 集</span>
            </>
          )}
        </div>

        <span className="inline-flex shrink-0 items-center rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-0.5 text-[11px] font-medium text-zinc-300 tabular-nums">
          {progressText}
        </span>
      </div>
    );
  }

  // 3. 已完结 / 已停播（或切换到往季）
  if (totalCount <= 0 && !airDateRange) return null;

  const subjectLabel = seasonCount > 1 ? `第 ${seasonNumber} 季` : '本剧';
  const endedLabel = state === 'canceled' ? '已停播' : '已完结';

  return (
    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2 text-xs md:mt-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        <span className="font-medium text-zinc-200 tabular-nums">
          {subjectLabel}
          {endedLabel}
          {totalCount > 0 ? ` · 共 ${totalCount} 集` : ''}
        </span>
        {airDateRange && (
          <>
            <span className="hidden text-white/20 sm:inline">·</span>
            <span className="hidden text-zinc-400 tabular-nums sm:inline">
              首播至收官：{airDateRange}
            </span>
          </>
        )}
      </div>
      <span className="inline-flex shrink-0 items-center rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-zinc-400">
        {state === 'canceled' ? '已停播' : '全集已播完'}
      </span>
    </div>
  );
}
