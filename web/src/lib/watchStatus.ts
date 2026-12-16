import type { FavoriteItem, TMDBMediaType, WatchHistoryItem, WatchStatus } from './types';

export const WATCH_STATUS_ORDER: WatchStatus[] = ['watching', 'want', 'watched'];

export const WATCH_STATUS_META: Record<
  WatchStatus,
  {
    label: string;
    shortLabel: string;
    badgeClass: string;
    pillActiveClass: string;
    dotClass: string;
  }
> = {
  want: {
    label: '想看',
    shortLabel: '想看',
    badgeClass: 'bg-sky-500/85 text-white ring-1 ring-sky-300/40',
    pillActiveClass: 'border-sky-400/50 bg-sky-500/20 text-sky-200',
    dotClass: 'bg-sky-400',
  },
  watching: {
    label: '正在追',
    shortLabel: '在追',
    badgeClass: 'bg-emerald-500/85 text-white ring-1 ring-emerald-300/40',
    pillActiveClass: 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200',
    dotClass: 'bg-emerald-400',
  },
  watched: {
    label: '已看',
    shortLabel: '已看',
    badgeClass: 'bg-zinc-700/90 text-zinc-100 ring-1 ring-white/15',
    pillActiveClass: 'border-white/25 bg-white/14 text-zinc-100',
    dotClass: 'bg-zinc-400',
  },
};

export function normalizeWatchTitle(title: string): string {
  return title
    .replace(/[\[【(（][^\]】)）]*[\]】)）]/g, '')
    .replace(/\s*第\s*[0-9一二三四五六七八九十]+\s*季\s*/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export interface WatchStatusIndex {
  byTmdb: Map<string, FavoriteItem>;
  bySiteVod: Map<string, FavoriteItem>;
  byTitle: Map<string, FavoriteItem>;
}

export function buildWatchStatusIndex(items: FavoriteItem[]): WatchStatusIndex {
  const byTmdb = new Map<string, FavoriteItem>();
  const bySiteVod = new Map<string, FavoriteItem>();
  const byTitle = new Map<string, FavoriteItem>();

  for (const item of items) {
    if (item.tmdbType && item.tmdbId) {
      byTmdb.set(`${item.tmdbType}:${item.tmdbId}`, item);
    }
    if (item.siteKey && item.vodId) {
      bySiteVod.set(`${item.siteKey}_${item.vodId}`, item);
    }
    const normTitle = normalizeWatchTitle(item.vodName);
    if (normTitle && !byTitle.has(normTitle)) {
      byTitle.set(normTitle, item);
    }
  }

  return { byTmdb, bySiteVod, byTitle };
}

export function lookupWatchFavorite(
  index: WatchStatusIndex,
  target: {
    tmdbType?: TMDBMediaType;
    tmdbId?: number;
    siteKey?: string;
    vodId?: string;
    title?: string;
  },
): FavoriteItem | null {
  if (target.tmdbType && target.tmdbId) {
    const hit = index.byTmdb.get(`${target.tmdbType}:${target.tmdbId}`);
    if (hit) return hit;
  }
  if (target.siteKey && target.vodId) {
    const hit = index.bySiteVod.get(`${target.siteKey}_${target.vodId}`);
    if (hit) return hit;
  }
  if (target.title) {
    const norm = normalizeWatchTitle(target.title);
    if (norm) {
      const hit = index.byTitle.get(norm);
      if (hit) return hit;
    }
  }
  return null;
}

export function findMatchingWatchHistory(
  fav: FavoriteItem,
  historyItems: WatchHistoryItem[],
): WatchHistoryItem | null {
  const direct = historyItems.find(
    h =>
      h.id === fav.id ||
      Boolean(fav.tmdbType && fav.tmdbId && h.tmdbType === fav.tmdbType && h.tmdbId === fav.tmdbId),
  );
  if (direct) return direct;

  const favTitle = normalizeWatchTitle(fav.vodName);
  if (!favTitle) return null;
  return historyItems.find(h => normalizeWatchTitle(h.vodName) === favTitle) ?? null;
}

/** 从分集名称或索引估算当前观看到第几集（用于与最新已播集数比较） */
export function estimateWatchedEpisodeNumber(history: WatchHistoryItem | null): number {
  if (!history) return 0;
  const name = history.episodeName || '';
  const m =
    history.episodeTitle?.match(/^第\s*(\d{1,4})\s*[集话話期]/) ||
    history.episodeTitle?.match(/^E(\d{1,4})\b/i) ||
    name.match(/第?\s*(\d{1,4})\s*[集话話期]/) ||
    name.match(/(?:^|[^a-z])(?:s\d{1,2}\s*)?ep?\s*(\d{1,4})(?!\d)/i);
  if (m && m[1]) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return Math.max(1, history.episodeIndex + 1);
}
