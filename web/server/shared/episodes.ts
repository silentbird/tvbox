import type { TMDBEpisode, VodMetadata } from '../types.js';

export type EpisodeRefString = string; // "E5" | "S0E12" | "none"

export function resolveEpisodeByRef(
  metadata: VodMetadata | null,
  ref: EpisodeRefString | null | undefined,
): TMDBEpisode | null {
  if (!metadata || !ref) return null;
  const upper = ref.toUpperCase();
  if (upper === 'NONE') return null;
  if (upper.startsWith('S0E')) {
    const n = Number.parseInt(upper.slice(3), 10);
    return Number.isFinite(n) ? metadata.specials.find(e => e.number === n) ?? null : null;
  }
  if (upper.startsWith('E')) {
    const n = Number.parseInt(upper.slice(1), 10);
    return Number.isFinite(n) ? metadata.episodes.find(e => e.number === n) ?? null : null;
  }
  return null;
}

const VARIETY_GENRE_IDS = new Set([10764, 10767]); // Reality / Talk Show

function isBareSequentialNumbers(names: string[]): boolean {
  return (
    names.length > 0 &&
    names.every((name, idx) => {
      const trimmed = name.trim();
      return /^\d+$/.test(trimmed) && Number(trimmed) === idx + 1;
    })
  );
}

// 部分真人秀线路把同日加码、次日花絮穿插在正片中，纯数字只是播出顺序。
export function mixedVarietyRefs(names: string[], metadata: VodMetadata): EpisodeRefString[] | null {
  const { episodes, specials } = metadata;
  if (
    !metadata.genreIds?.includes(10764) ||
    !specials.length ||
    names.length <= episodes.length ||
    names.length > episodes.length + specials.length ||
    !isBareSequentialNumbers(names)
  ) return null;

  const regular = episodes.map(ep => ({ ref: `E${ep.number}`, date: Date.parse(ep.airDate ?? '') }));
  const extras = specials.map(ep => ({ ref: `S0E${ep.number}`, date: Date.parse(ep.airDate ?? '') }));
  if (regular.some(ep => !Number.isFinite(ep.date))) return null;
  const dates = new Set(regular.map(ep => ep.date));
  if (!extras.every(ep => dates.has(ep.date) || dates.has(ep.date - 86_400_000))) return null;

  // 稳定排序保证同日正片在前，特别篇沿用 TMDB 顺序。
  const ordered = [...regular, ...extras].sort((a, b) => a.date - b.date);
  // 详情缓存可能尚未收录最后一期的次日花絮，只有正片已全部覆盖才按前缀匹配。
  const next = ordered[names.length];
  if (next && next.date <= Math.max(...dates)) return null;
  return ordered.slice(0, names.length).map(ep => ep.ref);
}

/**
 * 判断纯数字顺序编号（"1", "2", ..., N）在综艺/真人秀中是否明显混入了先导/回顾/花絮等特别篇，
 * 且无法通过 mixedVarietyRefs 精确反推对应关系。
 * 一旦判定为混排未对齐，禁止把 "1".."N" 盲目当成 TMDB 正片 E1..EN（避免把花絮/直播回放当正片，
 * 或把未播出的未来集数和溢出集号误标为可播）。
 */
export function isAmbiguousMixedVariety(
  names: string[],
  metadata: VodMetadata | null,
  nowMs: number = Date.now(),
): boolean {
  if (!metadata || metadata.mediaType !== 'tv') return false;
  if (!metadata.genreIds?.some(id => VARIETY_GENRE_IDS.has(id))) return false;
  if (!metadata.specials.length || !metadata.episodes.length) return false;
  if (!isBareSequentialNumbers(names)) return false;
  if (mixedVarietyRefs(names, metadata) !== null) return false;

  // 以东八区当天为准，避免 +24h 把“明天更新”的未播集误算为已播
  const today = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10);
  let hasAnyRegularDate = false;
  let airedRegularCount = 0;
  let earliestRegularDate: string | null = null;
  for (const ep of metadata.episodes) {
    if (ep.airDate && /^\d{4}-\d{2}-\d{2}/.test(ep.airDate)) {
      const d = ep.airDate.slice(0, 10);
      hasAnyRegularDate = true;
      if (d <= today) airedRegularCount += 1;
      if (!earliestRegularDate || d < earliestRegularDate) earliestRegularDate = d;
    }
  }

  // 1) 当季尚有未播出的未来正片集，但纯数字条数已超过已播正片数（如仅播2期正片，站点却有3条或22条纯数字）
  if (
    hasAnyRegularDate &&
    airedRegularCount > 0 &&
    airedRegularCount < metadata.episodes.length &&
    names.length > airedRegularCount
  ) {
    return true;
  }

  // 2) 当季存在早于第1期正片开播的先导片/回顾特辑/开放日等特别篇，且纯数字条数超过正片集数（即便整季播完也依然错位）
  if (earliestRegularDate) {
    const hasPrePremiereSpecial = metadata.specials.some(
      sp =>
        sp.airDate &&
        /^\d{4}-\d{2}-\d{2}/.test(sp.airDate) &&
        sp.airDate.slice(0, 10) < earliestRegularDate,
    );
    const regularCap =
      hasAnyRegularDate && airedRegularCount > 0 ? airedRegularCount : metadata.episodes.length;
    if (hasPrePremiereSpecial && names.length > regularCap) {
      return true;
    }
  }

  return false;
}

/** 仅基于 TMDB 分集元数据格式化标题（不依赖原站集名，无源占位卡片也能一致展示） */
export function formatTmdbEpisodeTitle(
  tmdbEp: TMDBEpisode,
  isSpecial: boolean,
): string {
  const raw = (tmdbEp.name ?? '').replace(/^第\s*\d+\s*季\s*/, '').trim();
  if (isSpecial) {
    return raw || `特别篇 ${tmdbEp.number}`;
  }
  if (!raw) {
    return `第 ${tmdbEp.number} 集`;
  }
  // 综艺/自带「第X期/集/话」或「E01」前缀的标题直接展示
  if (/^(?:第\s*\d+\s*[期集话話]|E\d{1,3}\b)/i.test(raw)) {
    return raw;
  }
  return `E${String(tmdbEp.number).padStart(2, '0')} · ${raw}`;
}
