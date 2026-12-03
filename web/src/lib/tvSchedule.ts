import type { TMDBEpisode, TMDBEpisodeBrief, VodMetadata } from './types';

export type TvScheduleState = 'today' | 'airing' | 'upcoming' | 'ended' | 'canceled';

export interface TvNextEpisodeInfo {
  seasonNumber: number;
  episodeNumber: number;
  code: string;
  name?: string;
  overview?: string;
  stillPath?: string;
  airDate?: string;
  shortDate?: string;
  weekday?: string;
  daysUntil: number | null;
  countdownLong: string;
  countdownShort: string;
  isToday: boolean;
  isNextSeasonPremiere: boolean;
  /** 对应当前季的 TMDB ref（如 "E19"），若为下一季首播则为 null */
  refInCurrentSeason: string | null;
}

export interface TvSeasonSchedule {
  seasonNumber: number;
  state: TvScheduleState;
  statusLabel: string;
  airedCount: number;
  totalCount: number;
  /** 顶部胶囊展示的集数文案，如 "更至 18/32 集" 或 "全 47 集" */
  episodeBadgeText: string | null;
  /** 季切换按钮上展示的集数文本，如 "18/32" 或 "47" */
  seasonCountText: string | null;
  nextEpisode: TvNextEpisodeInfo | null;
  /** 由历史播出日期推算出的周期规律，如 "每周六、日更新" */
  cadenceText: string | null;
  /** 已完结季的首播-收官日期跨度，如 "2025-10-18 ~ 2026-01-12" */
  airDateRange: string | null;
  todayStr: string;
}

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'] as const;
/** 按周一到周日排序权重 */
const WEEKDAY_ORDER: Record<number, number> = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 0: 7 };

export function getLocalTodayStr(now = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function parseDateUtc(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function diffCalendarDays(targetDateStr: string, baseDateStr: string): number | null {
  const target = parseDateUtc(targetDateStr);
  const base = parseDateUtc(baseDateStr);
  if (target === null || base === null) return null;
  return Math.round((target - base) / 86_400_000);
}

export function getWeekdayName(dateStr: string): string | undefined {
  const utc = parseDateUtc(dateStr);
  if (utc === null) return undefined;
  return WEEKDAY_NAMES[new Date(utc).getUTCDay()];
}

export function formatShortAirDate(dateStr: string, todayStr: string): string {
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateStr;
  const year = m[1];
  const month = Number(m[2]);
  const day = Number(m[3]);
  const todayYear = todayStr.slice(0, 4);
  return year === todayYear ? `${month}月${day}日` : `${year}年${month}月${day}日`;
}

export function formatEpisodeCode(seasonNumber: number, episodeNumber: number): string {
  const s = String(Math.max(0, seasonNumber)).padStart(2, '0');
  const e = String(Math.max(0, episodeNumber)).padStart(2, '0');
  return `S${s}E${e}`;
}

export function formatCountdown(daysUntil: number | null): { long: string; short: string } {
  if (daysUntil === null) {
    return { long: '排期待定', short: '待定' };
  }
  if (daysUntil <= 0) {
    return { long: '今日更新', short: '今日更新' };
  }
  if (daysUntil === 1) {
    return { long: '明天更新', short: '明天' };
  }
  if (daysUntil <= 60) {
    return { long: `${daysUntil} 天后更新`, short: `${daysUntil}天后` };
  }
  const months = Math.max(2, Math.round(daysUntil / 30));
  return { long: `约 ${months} 个月后`, short: `${months}个月后` };
}

/**
 * 从当前季最近已播剧集的 airDate 推算更新周期（如「每周六更新」「每周六、日更新」「每日更新」）。
 * 对于一次性全季上线（同日播完）或排期不规律的剧集返回 null。
 */
export function inferAiringCadence(episodes: TMDBEpisode[], todayStr: string): string | null {
  const uniqueDates = Array.from(
    new Set(
      episodes
        .map(ep => ep.airDate)
        .filter((d): d is string => Boolean(d && parseDateUtc(d) !== null && d <= todayStr)),
    ),
  ).sort();

  if (uniqueDates.length < 2) return null;

  const recent = uniqueDates.slice(-10);
  const gaps: number[] = [];
  for (let i = 1; i < recent.length; i += 1) {
    const gap = diffCalendarDays(recent[i], recent[i - 1]);
    if (gap !== null && gap > 0) gaps.push(gap);
  }
  if (gaps.length === 0) return null;

  // 日更（连续 3 天及以上间隔为 1 天）
  if (gaps.length >= 3) {
    const dailyRatio = gaps.filter(g => g === 1).length / gaps.length;
    if (dailyRatio >= 0.75) return '每日更新';
  }

  // 隔周更
  if (gaps.length >= 2) {
    const biweeklyRatio = gaps.filter(g => g === 14).length / gaps.length;
    if (biweeklyRatio >= 0.7) return '每两周更新';
  }

  // 周更（每周固定 1~3 天，比如每周六，或每周六、日）
  const lastUtc = parseDateUtc(recent[recent.length - 1]);
  if (lastUtc === null) return null;
  const windowDates = recent.filter(d => {
    const u = parseDateUtc(d);
    return u !== null && (lastUtc - u) / 86_400_000 <= 45;
  });
  if (windowDates.length < 2) return null;

  const weekdayCounts = new Map<number, number>();
  for (const d of windowDates) {
    const u = parseDateUtc(d);
    if (u === null) continue;
    const wd = new Date(u).getUTCDay();
    weekdayCounts.set(wd, (weekdayCounts.get(wd) ?? 0) + 1);
  }

  // 若仅有 2 天且间隔正好 7 天 -> 单周更
  if (windowDates.length === 2) {
    const gap = diffCalendarDays(windowDates[1], windowDates[0]);
    if (gap === 7) {
      const wd = new Date(parseDateUtc(windowDates[1])!).getUTCDay();
      return `每${WEEKDAY_NAMES[wd]}更新`;
    }
    return null;
  }

  // 统计反复出现的星期几（至少出现 2 次，且覆盖最近窗口 >= 70% 的播出日）
  const repeating = Array.from(weekdayCounts.entries()).filter(([, count]) => count >= 2);
  if (repeating.length >= 1 && repeating.length <= 3) {
    const covered = repeating.reduce((sum, [, c]) => sum + c, 0);
    if (covered / windowDates.length >= 0.7) {
      const sortedWds = repeating
        .map(([wd]) => wd)
        .sort((a, b) => WEEKDAY_ORDER[a] - WEEKDAY_ORDER[b]);
      if (sortedWds.length === 1) {
        return `每${WEEKDAY_NAMES[sortedWds[0]]}更新`;
      }
      return `每周${sortedWds.map(w => WEEKDAY_SHORT[w]).join('、')}更新`;
    }
  }

  return null;
}

function buildNextInfo(
  seasonNumber: number,
  episodeNumber: number,
  todayStr: string,
  opts: {
    name?: string;
    overview?: string;
    stillPath?: string;
    airDate?: string;
    isNextSeasonPremiere: boolean;
  },
): TvNextEpisodeInfo {
  const daysUntil = opts.airDate ? diffCalendarDays(opts.airDate, todayStr) : null;
  const countdown = formatCountdown(daysUntil);
  return {
    seasonNumber,
    episodeNumber,
    code: formatEpisodeCode(seasonNumber, episodeNumber),
    name: opts.name,
    overview: opts.overview,
    stillPath: opts.stillPath,
    airDate: opts.airDate,
    shortDate: opts.airDate ? formatShortAirDate(opts.airDate, todayStr) : undefined,
    weekday: opts.airDate ? getWeekdayName(opts.airDate) : undefined,
    daysUntil,
    countdownLong: countdown.long,
    countdownShort: countdown.short,
    isToday: daysUntil === 0,
    isNextSeasonPremiere: opts.isNextSeasonPremiere,
    refInCurrentSeason: opts.isNextSeasonPremiere ? null : `E${episodeNumber}`,
  };
}

export interface EpisodeUpcomingMeta {
  daysUntil: number | null;
  isToday: boolean;
  isNext: boolean;
  isTbd: boolean;
  countdownShort: string;
  badgeLabel: string;
  dateDesc: string;
  shortDate: string;
  weekday?: string;
}

export function getEpisodeUpcomingMeta(
  ep: { number: number; airDate?: string } | null | undefined,
  ref: string | null,
  schedule: TvSeasonSchedule | null | undefined,
  isSpecial = false,
): EpisodeUpcomingMeta | null {
  if (!schedule || !ep) return null;

  if (ep.airDate && ep.airDate >= schedule.todayStr) {
    const daysUntil = diffCalendarDays(ep.airDate, schedule.todayStr);
    if (daysUntil === null || daysUntil < 0) return null;
    const countdown = formatCountdown(daysUntil);
    const shortDate = formatShortAirDate(ep.airDate, schedule.todayStr);
    const weekday = getWeekdayName(ep.airDate);
    const isToday = daysUntil === 0;
    const isNext =
      isToday || (Boolean(ref) && schedule.nextEpisode?.refInCurrentSeason === ref);
    return {
      daysUntil,
      isToday,
      isNext,
      isTbd: false,
      countdownShort: countdown.short,
      badgeLabel: isToday ? '今日更新' : isNext ? '即将播出' : '待播',
      dateDesc: [shortDate, weekday ? `(${weekday})` : null].filter(Boolean).join(' ') + ' 更新',
      shortDate,
      weekday,
    };
  }

  // 连载中/即将开播的剧集，对尚未填入具体播出日期的后续正片集数标注「排期待定」
  if (
    !isSpecial &&
    !ep.airDate &&
    (schedule.state === 'airing' || schedule.state === 'today' || schedule.state === 'upcoming') &&
    (schedule.state === 'upcoming' || (schedule.airedCount > 0 && ep.number > schedule.airedCount))
  ) {
    return {
      daysUntil: null,
      isToday: false,
      isNext: false,
      isTbd: true,
      countdownShort: '待定',
      badgeLabel: '待播',
      dateDesc: schedule.cadenceText ? `排期待定 · 预计${schedule.cadenceText}` : '排期待定',
      shortDate: '待定',
      weekday: undefined,
    };
  }

  return null;
}

/** 计算当前剧集详情页（当前所选季）的连载状态、集数进度与下次更新时间 */
export function computeTvSeasonSchedule(
  meta: VodMetadata | null | undefined,
  now = new Date(),
): TvSeasonSchedule | null {
  if (!meta || meta.mediaType !== 'tv') return null;

  const todayStr = getLocalTodayStr(now);
  const seasonNumber = meta.season ?? 1;
  const positiveSeasons = meta.seasons.filter(s => s.number > 0);
  const latestSeasonNumber =
    positiveSeasons.length > 0
      ? Math.max(...positiveSeasons.map(s => s.number))
      : seasonNumber;
  const isOlderSeason = positiveSeasons.length > 1 && seasonNumber < latestSeasonNumber;

  const seasonMeta = positiveSeasons.find(s => s.number === seasonNumber);
  const sortedEps = [...meta.episodes].sort((a, b) => a.number - b.number);
  const totalCount = Math.max(
    sortedEps.length,
    seasonMeta?.episodeCount ?? 0,
    meta.episodeCount ?? 0,
  );

  // 当前季里 airDate >= today 的第一集（若今天播出则优先命今天这集）
  const upcomingEpInSeason = sortedEps.find(
    ep => Boolean(ep.airDate && parseDateUtc(ep.airDate) !== null && ep.airDate >= todayStr),
  );

  const hasDatedEps = sortedEps.some(ep => Boolean(ep.airDate && parseDateUtc(ep.airDate) !== null));
  const datedAiredEps = sortedEps.filter(
    ep => Boolean(ep.airDate && parseDateUtc(ep.airDate) !== null && ep.airDate <= todayStr),
  );
  const datedFutureEps = sortedEps.filter(
    ep => Boolean(ep.airDate && parseDateUtc(ep.airDate) !== null && ep.airDate > todayStr),
  );

  // 解析 TMDB nextEpisodeToAir
  const rawNext: TMDBEpisodeBrief | undefined = meta.nextEpisodeToAir;
  const validRawNext =
    rawNext && rawNext.airDate && parseDateUtc(rawNext.airDate) !== null && rawNext.airDate >= todayStr
      ? rawNext
      : undefined;

  // 构造本季/下季的 nextEpisode
  let nextEpisode: TvNextEpisodeInfo | null = null;
  if (upcomingEpInSeason) {
    const matchedNext =
      validRawNext &&
      validRawNext.seasonNumber === seasonNumber &&
      validRawNext.episodeNumber === upcomingEpInSeason.number
        ? validRawNext
        : undefined;
    nextEpisode = buildNextInfo(seasonNumber, upcomingEpInSeason.number, todayStr, {
      name: upcomingEpInSeason.name || matchedNext?.name,
      overview: upcomingEpInSeason.overview || matchedNext?.overview,
      stillPath: upcomingEpInSeason.stillPath || matchedNext?.stillPath,
      airDate: upcomingEpInSeason.airDate,
      isNextSeasonPremiere: false,
    });
  } else if (validRawNext && validRawNext.seasonNumber === seasonNumber) {
    nextEpisode = buildNextInfo(seasonNumber, validRawNext.episodeNumber, todayStr, {
      name: validRawNext.name,
      overview: validRawNext.overview,
      stillPath: validRawNext.stillPath,
      airDate: validRawNext.airDate,
      isNextSeasonPremiere: false,
    });
  } else if (!isOlderSeason && validRawNext && validRawNext.seasonNumber > seasonNumber) {
    nextEpisode = buildNextInfo(validRawNext.seasonNumber, validRawNext.episodeNumber, todayStr, {
      name: validRawNext.name,
      overview: validRawNext.overview,
      stillPath: validRawNext.stillPath,
      airDate: validRawNext.airDate,
      isNextSeasonPremiere: true,
    });
  }

  const seriesEnded = meta.status === 'Ended';
  const seriesCanceled = meta.status === 'Canceled';
  const seriesOngoing =
    meta.inProduction === true ||
    meta.status === 'Returning Series' ||
    meta.status === 'In Production' ||
    meta.status === 'Planned';

  // 计算本季已播集数
  let airedCount = datedAiredEps.length;
  if (
    meta.lastEpisodeToAir &&
    meta.lastEpisodeToAir.seasonNumber === seasonNumber &&
    (!meta.lastEpisodeToAir.airDate || meta.lastEpisodeToAir.airDate <= todayStr)
  ) {
    airedCount = Math.max(airedCount, meta.lastEpisodeToAir.episodeNumber);
  }
  if (!hasDatedEps) {
    if (isOlderSeason || seriesEnded || seriesCanceled) {
      airedCount = totalCount;
    }
  } else if (datedFutureEps.length === 0 && (isOlderSeason || seriesEnded || seriesCanceled)) {
    airedCount = Math.max(airedCount, totalCount);
  }
  if (totalCount > 0) {
    airedCount = Math.min(airedCount, totalCount);
  }

  // 判断当前季状态
  let state: TvScheduleState;
  if (nextEpisode && !nextEpisode.isNextSeasonPremiere && nextEpisode.isToday) {
    state = 'today';
  } else if (isOlderSeason && datedFutureEps.length === 0) {
    state = 'ended';
  } else if (
    airedCount === 0 &&
    ((nextEpisode && !nextEpisode.isNextSeasonPremiere) ||
      (seasonMeta?.airDate && seasonMeta.airDate > todayStr) ||
      meta.status === 'Planned')
  ) {
    state = 'upcoming';
  } else if (nextEpisode && !nextEpisode.isNextSeasonPremiere) {
    state = 'airing';
  } else if (seriesCanceled) {
    state = 'canceled';
  } else if (seriesEnded) {
    state = 'ended';
  } else if (
    !isOlderSeason &&
    (seriesOngoing || (hasDatedEps && totalCount > 0 && airedCount > 0 && airedCount < totalCount))
  ) {
    // 若当前季所有已登记剧集已播完且有下一季首播预告，则本季视为已完结但附带下季预告
    if (
      nextEpisode?.isNextSeasonPremiere &&
      totalCount > 0 &&
      airedCount >= totalCount
    ) {
      state = 'ended';
    } else if (
      hasDatedEps &&
      totalCount > 0 &&
      airedCount >= totalCount &&
      datedFutureEps.length === 0 &&
      meta.lastEpisodeToAir &&
      meta.lastEpisodeToAir.seasonNumber === seasonNumber &&
      meta.lastEpisodeToAir.episodeType === 'finale'
    ) {
      state = 'ended';
    } else {
      state = 'airing';
    }
  } else {
    state = 'ended';
  }

  const statusLabel =
    state === 'today'
      ? '今日更新'
      : state === 'airing'
        ? '连载中'
        : state === 'upcoming'
          ? '即将开播'
          : state === 'canceled'
            ? '已停播'
            : '已完结';

  // 集数徽标文案
  let episodeBadgeText: string | null = null;
  let seasonCountText: string | null = totalCount > 0 ? String(totalCount) : null;

  if (totalCount > 0) {
    if (state === 'ended' || state === 'canceled') {
      episodeBadgeText = `全 ${totalCount} 集`;
      seasonCountText = String(totalCount);
    } else if (state === 'upcoming') {
      episodeBadgeText = `共 ${totalCount} 集`;
      seasonCountText = String(totalCount);
    } else if (airedCount > 0 && airedCount < totalCount) {
      episodeBadgeText = `更至 ${airedCount}/${totalCount} 集`;
      seasonCountText = `${airedCount}/${totalCount}`;
    } else if (airedCount > 0) {
      episodeBadgeText = `已更 ${airedCount} 集`;
      seasonCountText = String(airedCount);
    } else {
      episodeBadgeText = `共 ${totalCount} 集`;
      seasonCountText = String(totalCount);
    }
  } else if (airedCount > 0) {
    episodeBadgeText = state === 'ended' ? `全 ${airedCount} 集` : `更至 ${airedCount} 集`;
    seasonCountText = String(airedCount);
  }

  const cadenceText =
    state === 'airing' || state === 'today' ? inferAiringCadence(sortedEps, todayStr) : null;

  // 已完结季的首播-收官日期跨度
  let airDateRange: string | null = null;
  if (state === 'ended' || state === 'canceled') {
    const validDates = sortedEps
      .map(e => e.airDate)
      .filter((d): d is string => Boolean(d && parseDateUtc(d) !== null))
      .sort();
    if (validDates.length >= 2 && validDates[0] !== validDates[validDates.length - 1]) {
      airDateRange = `${validDates[0]} ~ ${validDates[validDates.length - 1]}`;
    } else if (validDates.length === 1) {
      airDateRange = validDates[0];
    }
  }

  return {
    seasonNumber,
    state,
    statusLabel,
    airedCount,
    totalCount,
    episodeBadgeText,
    seasonCountText,
    nextEpisode,
    cadenceText,
    airDateRange,
    todayStr,
  };
}
