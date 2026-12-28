import { matchSource } from './tmdbMatcher';
import type { MovieItem, TMDBPersonSearchItem, TMDBSearchItem } from './types';

export type SearchSectionKind = 'tv' | 'movie' | 'person';

// 一个检索词下的站点分批返回。同名同年份只匹配一次，站点和播放候选仍按原顺序保留。
export function createSearchMatcher(items: TMDBSearchItem[]) {
  const targets = items.map(item => ({
    id: `${item.mediaType}_${item.tmdbID}`,
    mediaType: item.mediaType,
    titles: item.originalTitle ? [item.title, item.originalTitle] : [item.title],
    year: Number.parseInt(item.year ?? '', 10) || null,
    season: null,
    episodeCount: null,
  }));
  const cache = new Map<string, { id: string; sure: boolean }[]>();
  return (movies: MovieItem[]) => {
    const matchedByTmdb: Record<string, MovieItem[]> = {};
    const sureSitesByTmdb: Record<string, Set<string>> = {};
    const others: MovieItem[] = [];
    for (const movie of movies) {
      const key = `${movie.vod_name}\0${movie.vod_year ?? ''}`;
      let hits = cache.get(key);
      if (!hits) {
        hits = [];
        for (const target of targets) {
          const match = matchSource(movie.vod_name, movie.vod_year, target);
          if (match) hits.push({ id: target.id, sure: match.confidence === 'sure' });
        }
        cache.set(key, hits);
      }
      if (!hits.length) others.push(movie);
      for (const { id, sure } of hits) {
        (matchedByTmdb[id] ??= []).push(movie);
        if (sure && movie.sourceKey) (sureSitesByTmdb[id] ??= new Set()).add(movie.sourceKey);
      }
    }
    return { matchedByTmdb, sureSitesByTmdb, others };
  };
}

function normalizeCompact(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·•・.:：,，!！?？'"“”‘’\-—–_()（）[\]【】《》/\\]+/g, '');
}

function splitTokens(raw: string): string[] {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .split(/[\s·•・.:：,，!！?？'"“”‘’\-—–_()（）[\]【】《》/\\]+/)
    .filter(Boolean);
}

function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text);
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  if (!needle || needle.length > haystack.length) return false;
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i += 1) {
    if (haystack[i] === needle[j]) j += 1;
  }
  return j === needle.length;
}

/**
 * 计算单个候选标题/人名与搜索词的文本匹配度（0..100）
 */
function scoreSingleTextMatch(
  rawQuery: string,
  rawCandidate: string,
  isPerson: boolean,
): { score: number; exact: boolean } {
  const normQ = normalizeCompact(rawQuery);
  const normC = normalizeCompact(rawCandidate);
  if (!normQ || !normC) return { score: 0, exact: false };

  // 1. 精确全等
  if (normC === normQ) {
    return { score: 100, exact: true };
  }

  const tightness = Math.min(1, normQ.length / Math.max(normQ.length, normC.length));

  // 2. 前缀匹配（如「天赋」->「天赋异禀」、「周星」->「周星驰」）
  if (normC.startsWith(normQ)) {
    const base = isPerson ? 74 : 76;
    return { score: base + tightness * 12, exact: false };
  }

  // 3. 词边界 / 副标题起始命中（如「X战警：天赋异禀」命中「天赋」，或「Christopher Nolan」命中「Nolan」）
  const tokens = splitTokens(rawCandidate);
  if (tokens.some(t => t === normQ)) {
    return { score: (isPerson ? 72 : 70) + tightness * 10, exact: false };
  }
  if (tokens.some(t => t.startsWith(normQ))) {
    return { score: (isPerson ? 64 : 66) + tightness * 10, exact: false };
  }

  // 4. 普通子串包含
  if (normC.includes(normQ)) {
    // 中文人名极少仅搜名字后半段（如搜「天赋」命中「张天赋」「季天赋」），降低误抢首屏权重
    if (isPerson && hasCjk(normQ) && hasCjk(normC)) {
      return { score: 40 + tightness * 8, exact: false };
    }
    return { score: 54 + tightness * 10, exact: false };
  }

  // 5. 搜索词比候选名更长但包含候选名（如搜带副标题或多余词）
  if (normQ.includes(normC) && normC.length >= 2) {
    const reverseTightness = Math.min(1, normC.length / normQ.length);
    return { score: (isPerson ? 48 : 52) + reverseTightness * 10, exact: false };
  }

  // 6. 有序子序列 / 字符覆盖率
  if (normQ.length >= 2 && isOrderedSubsequence(normQ, normC)) {
    return { score: 34 + tightness * 8, exact: false };
  }

  const qChars = Array.from(new Set(normQ));
  if (qChars.length >= 2) {
    let hits = 0;
    for (const ch of qChars) {
      if (normC.includes(ch)) hits += 1;
    }
    const ratio = hits / qChars.length;
    if (ratio >= 0.5) {
      return { score: 18 + ratio * 16, exact: false };
    }
  }

  return { score: 8, exact: false };
}

function scoreMediaBase(
  query: string,
  item: TMDBSearchItem,
  seasonHint: number | null,
): number {
  const candidates = [item.title, item.originalTitle].filter((s): s is string => Boolean(s));
  let bestText = 0;
  let hasExact = false;
  for (const cand of candidates) {
    const res = scoreSingleTextMatch(query, cand, false);
    if (res.score > bestText) {
      bestText = res.score;
      hasExact = res.exact;
    }
  }

  // 热度与大众认知度加分（区分主流热门作品与冷门同名短片）
  const voteBonus =
    item.voteCount && item.voteCount > 0
      ? Math.min(13, Math.log10(item.voteCount + 1) * 3.6)
      : 0;
  const popBonus =
    item.popularity && item.popularity > 0
      ? Math.min(8, Math.log10(item.popularity + 1) * 3.5)
      : 0;
  const metaBonus = (item.posterPath ? 3 : 0) + (item.year ? 1 : 0);
  const seasonBonus = seasonHint != null && item.mediaType === 'tv' ? 18 : 0;
  const exactBonus = hasExact ? 6 : 0;

  return bestText + exactBonus + voteBonus + popBonus + metaBonus + seasonBonus;
}

export function scorePersonRelevance(query: string, person: TMDBPersonSearchItem): number {
  const candidates = [person.name, person.originalName, person.matchedAlias].filter(
    (s): s is string => Boolean(s),
  );
  let bestText = 0;
  let hasExact = false;
  for (const cand of candidates) {
    const res = scoreSingleTextMatch(query, cand, true);
    if (res.score > bestText) {
      bestText = res.score;
      hasExact = res.exact;
    }
  }

  // 若用户完整输入了某位演员/导演的精确姓名或别名（如「张译」「周星驰」「寡姐」），明确偏向展示影人
  const exactPersonIntentBonus = hasExact ? 16 : 0;
  const popBonus =
    person.popularity && person.popularity > 0
      ? Math.min(10, Math.log10(person.popularity + 1) * 4.5)
      : 0;
  const metaBonus = (person.profilePath ? 4 : 0) + (person.knownFor.length > 0 ? 3 : 0);

  return bestText + exactPersonIntentBonus + popBonus + metaBonus;
}

export function scoreMediaRelevance(
  query: string,
  item: TMDBSearchItem,
  options?: { seasonHint?: number | null; sureSiteCount?: number },
): number {
  const base = scoreMediaBase(query, item, options?.seasonHint ?? null);
  const sites = options?.sureSiteCount ?? 0;
  const sourceBonus = sites > 0 ? Math.min(18, 8 + Math.log2(sites + 1) * 3) : 0;
  return base + sourceBonus;
}

/**
 * 根据各板块（剧集 / 电影 / 影人）与搜索词的综合匹配程度，动态决定展示顺序。
 * 仅使用 TMDB 返回的稳定信号（文本匹配度 + 季数意图 + 热度/评分），避免流式扫站期间板块上下跳动。
 */
export function rankSearchSections(params: {
  query: string;
  seasonHint?: number | null;
  tvItems: TMDBSearchItem[];
  movieItems: TMDBSearchItem[];
  people: TMDBPersonSearchItem[];
}): SearchSectionKind[] {
  const { query, seasonHint = null, tvItems, movieItems, people } = params;

  const computeGroupScore = (scores: number[]): number => {
    if (scores.length === 0) return -1;
    const sorted = [...scores].sort((a, b) => b - a);
    const top1 = sorted[0];
    const top2 = sorted[1] ?? 0;
    // 主看最佳匹配条目，次高条目和结果丰富度做小幅辅助（防止冷门单条压过大量高相关结果）
    const depthBonus = Math.min(4, Math.log2(sorted.length) * 1.2);
    return top1 + top2 * 0.08 + depthBonus;
  };

  const candidates: Array<{ kind: SearchSectionKind; score: number; tieOrder: number }> = [];

  if (tvItems.length > 0) {
    candidates.push({
      kind: 'tv',
      score: computeGroupScore(tvItems.map(item => scoreMediaBase(query, item, seasonHint))),
      tieOrder: 0,
    });
  }
  if (movieItems.length > 0) {
    candidates.push({
      kind: 'movie',
      score: computeGroupScore(movieItems.map(item => scoreMediaBase(query, item, seasonHint))),
      tieOrder: 1,
    });
  }
  if (people.length > 0) {
    candidates.push({
      kind: 'person',
      score: computeGroupScore(people.map(person => scorePersonRelevance(query, person))),
      tieOrder: 2,
    });
  }

  candidates.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.01) return b.score - a.score;
    return a.tieOrder - b.tieOrder;
  });

  return candidates.map(c => c.kind);
}

/**
 * 板块内部影片/剧集排序：兼顾匹配程度、是否有可用片源、以及热度
 */
export function sortMediaByRelevance(
  items: TMDBSearchItem[],
  query: string,
  sureSitesById: Record<string, Set<string>>,
  seasonHint?: number | null,
): TMDBSearchItem[] {
  return [...items]
    .map((item, idx) => {
      const id = `${item.mediaType}_${item.tmdbID}`;
      const sites = sureSitesById[id]?.size ?? 0;
      return {
        item,
        idx,
        score: scoreMediaRelevance(query, item, { seasonHint, sureSiteCount: sites }),
      };
    })
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.01) return b.score - a.score;
      return a.idx - b.idx;
    })
    .map(entry => entry.item);
}

/**
 * 影人列表按相关性排序
 */
export function sortPeopleByRelevance(
  people: TMDBPersonSearchItem[],
  query: string,
): TMDBPersonSearchItem[] {
  return [...people]
    .map((person, idx) => ({
      person,
      idx,
      score: scorePersonRelevance(query, person),
    }))
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.01) return b.score - a.score;
      return a.idx - b.idx;
    })
    .map(entry => entry.person);
}
