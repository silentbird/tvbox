import fs from 'node:fs';
import path from 'node:path';
import type {
  ExternalRatingItem,
  ExternalRatingsResponse,
  TMDBMediaType,
} from '../types.js';
import { store } from './store.js';
import { parseTitle, tmdbService } from './tmdb.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const POSITIVE_TTL_MS = 7 * 24 * 3600 * 1000;
const EMPTY_TTL_MS = 6 * 3600 * 1000;

interface CacheRecord {
  data: ExternalRatingsResponse;
  date: number;
}

export interface RatingsQueryInput {
  mediaType?: TMDBMediaType;
  tmdbId?: number;
  imdbId?: string;
  title: string;
  originalTitle?: string;
  year?: string;
  genres?: string[];
  genreIds?: number[];
  originalLanguage?: string;
  force?: boolean;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function normalizeTitle(text: string): string {
  return decodeHtmlEntities(text)
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function parseYearNum(year?: string | number | null): number | null {
  if (typeof year === 'number' && Number.isFinite(year) && year > 1880 && year < 2100) {
    return Math.trunc(year);
  }
  if (typeof year !== 'string') return null;
  const m = year.match(/(19\d{2}|20\d{2})/);
  return m ? Number.parseInt(m[1], 10) : null;
}

function yearsCompatible(a: number | null, b: number | null, tolerance = 1): boolean {
  if (a === null || b === null) return true;
  return Math.abs(a - b) <= tolerance;
}

function titleSimilarityScore(candidate: string, targets: string[]): number {
  const cNorm = normalizeTitle(candidate);
  if (!cNorm) return 0;
  let best = 0;
  for (const t of targets) {
    const tNorm = normalizeTitle(t);
    if (!tNorm) continue;
    if (cNorm === tNorm) return 100;
    if (cNorm.includes(tNorm) || tNorm.includes(cNorm)) {
      const ratio = Math.min(cNorm.length, tNorm.length) / Math.max(cNorm.length, tNorm.length);
      best = Math.max(best, Math.round(55 + ratio * 35));
    }
  }
  return best;
}

function isLikelyAsciiTitle(text?: string): boolean {
  if (!text?.trim()) return false;
  return /^[\x20-\x7E\u00C0-\u024F]+$/.test(text.trim());
}

function toMetacriticSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseNumberStr(raw?: string | number | null): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[,%\s]/g, '');
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function isAnimeWork(input: RatingsQueryInput): boolean {
  if (input.genreIds?.includes(16)) return true;
  if (input.genres?.some(g => /动画|動畫|anime|animation|番剧|动漫/i.test(g))) return true;
  return false;
}

interface ProviderHints {
  imdb?: ExternalRatingItem;
  rottenTomatoes?: ExternalRatingItem;
  metacritic?: ExternalRatingItem;
  letterboxd?: ExternalRatingItem;
  englishTitle?: string;
  rtSlug?: string;
}

async function fetchCinemeta(
  mediaType: TMDBMediaType,
  imdbId: string,
): Promise<{ imdb?: ExternalRatingItem; englishTitle?: string }> {
  const kind = mediaType === 'tv' ? 'series' : 'movie';
  const url = `https://v3-cinemeta.strem.io/meta/${kind}/${encodeURIComponent(imdbId)}.json`;
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) return {};
  const json = (await res.json()) as {
    meta?: { name?: string; imdbRating?: string | number };
  };
  const meta = json.meta;
  if (!meta) return {};
  const score = parseNumberStr(meta.imdbRating);
  return {
    englishTitle: meta.name?.trim() || undefined,
    imdb:
      score && score > 0
        ? {
            source: 'imdb',
            label: 'IMDb',
            displayScore: score.toFixed(1),
            score,
            scale: 10,
            url: `https://www.imdb.com/title/${encodeURIComponent(imdbId)}/`,
            isDirectUrl: true,
          }
        : undefined,
  };
}

async function fetchOmdb(imdbId: string, apiKey: string): Promise<ProviderHints> {
  const url = `https://www.omdbapi.com/?i=${encodeURIComponent(imdbId)}&apikey=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) return {};
  const json = (await res.json()) as {
    Response?: string;
    Title?: string;
    imdbRating?: string;
    imdbVotes?: string;
    Metascore?: string;
    Ratings?: Array<{ Source?: string; Value?: string }>;
  };
  if (json.Response === 'False') return {};

  const out: ProviderHints = {
    englishTitle: json.Title?.trim() || undefined,
  };

  const imdbScore = parseNumberStr(json.imdbRating);
  const imdbVotes = parseNumberStr(json.imdbVotes);
  if (imdbScore && imdbScore > 0) {
    out.imdb = {
      source: 'imdb',
      label: 'IMDb',
      displayScore: imdbScore.toFixed(1),
      score: imdbScore,
      scale: 10,
      votes: imdbVotes ? Math.round(imdbVotes) : undefined,
      url: `https://www.imdb.com/title/${encodeURIComponent(imdbId)}/`,
      isDirectUrl: true,
    };
  }

  const rtEntry = (json.Ratings ?? []).find(r => r.Source === 'Rotten Tomatoes');
  const rtScore = parseNumberStr(rtEntry?.Value);
  if (rtScore !== undefined && rtScore >= 0 && rtScore <= 100) {
    out.rottenTomatoes = {
      source: 'rotten_tomatoes',
      label: '烂番茄',
      displayScore: `${Math.round(rtScore)}%`,
      score: Math.round(rtScore),
      scale: 100,
      url: `https://www.rottentomatoes.com/search?search=${encodeURIComponent(json.Title || imdbId)}`,
      isDirectUrl: false,
    };
  }

  const mtcScore = parseNumberStr(json.Metascore);
  if (mtcScore !== undefined && mtcScore > 0 && mtcScore <= 100) {
    const slug = json.Title ? toMetacriticSlug(json.Title) : '';
    out.metacritic = {
      source: 'metacritic',
      label: 'Metacritic',
      displayScore: String(Math.round(mtcScore)),
      score: Math.round(mtcScore),
      scale: 100,
      url: slug
        ? `https://www.metacritic.com/movie/${slug}/`
        : `https://www.metacritic.com/search/${encodeURIComponent(json.Title || imdbId)}/`,
      isDirectUrl: Boolean(slug),
    };
  }

  return out;
}

async function fetchMdblist(
  mediaType: TMDBMediaType,
  tmdbId: number | undefined,
  imdbId: string | undefined,
  apiKey: string,
): Promise<ProviderHints> {
  const endpoint = tmdbId
    ? `https://api.mdblist.com/tmdb/${mediaType === 'tv' ? 'show' : 'movie'}/${tmdbId}?apikey=${encodeURIComponent(apiKey)}`
    : imdbId
      ? `https://api.mdblist.com/imdb/${encodeURIComponent(imdbId)}?apikey=${encodeURIComponent(apiKey)}`
      : null;
  if (!endpoint) return {};

  const res = await fetch(endpoint, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return {};
  const json = (await res.json()) as {
    title?: string;
    ids?: { imdb?: string; tmdb?: number };
    ratings?: Array<{
      source?: string;
      value?: number | null;
      score?: number | null;
      votes?: number | null;
      url?: string | null;
    }>;
  };

  const out: ProviderHints = {
    englishTitle: json.title?.trim() || undefined,
  };
  const resolvedImdbId = imdbId || json.ids?.imdb;
  const ratings = Array.isArray(json.ratings) ? json.ratings : [];

  let rtCritics: number | undefined;
  let rtAudience: number | undefined;
  let rtVotes: number | undefined;
  let rtUrl: string | undefined;

  for (const r of ratings) {
    const src = (r.source || '').toLowerCase();
    const val = typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : undefined;
    const score = typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : undefined;
    const votes = typeof r.votes === 'number' && r.votes > 0 ? Math.round(r.votes) : undefined;
    const rawUrl = typeof r.url === 'string' && r.url.trim() ? r.url.trim() : undefined;

    if (src === 'imdb' && val && val > 0 && resolvedImdbId) {
      out.imdb = {
        source: 'imdb',
        label: 'IMDb',
        displayScore: val.toFixed(1),
        score: val,
        scale: 10,
        votes,
        url: `https://www.imdb.com/title/${encodeURIComponent(resolvedImdbId)}/`,
        isDirectUrl: true,
      };
    } else if (src === 'tomatoes' && val !== undefined && val >= 0) {
      rtCritics = Math.round(val);
      rtVotes = votes;
      if (rawUrl) {
        rtUrl = rawUrl.startsWith('http') ? rawUrl : `https://www.rottentomatoes.com${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
      }
    } else if (src === 'tomatoesaudience' && val !== undefined && val >= 0) {
      rtAudience = Math.round(val);
    } else if (src === 'metacritic' && val && val > 0) {
      const slug = json.title ? toMetacriticSlug(json.title) : '';
      const mtcUrl = rawUrl
        ? rawUrl.startsWith('http')
          ? rawUrl
          : `https://www.metacritic.com${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`
        : slug
          ? `https://www.metacritic.com/${mediaType === 'tv' ? 'tv' : 'movie'}/${slug}/`
          : `https://www.metacritic.com/search/${encodeURIComponent(json.title || '')}/`;
      out.metacritic = {
        source: 'metacritic',
        label: 'Metacritic',
        displayScore: String(Math.round(val)),
        score: Math.round(val),
        scale: 100,
        votes,
        url: mtcUrl,
        isDirectUrl: Boolean(rawUrl || slug),
      };
    } else if (src === 'letterboxd' && mediaType === 'movie' && (val || score)) {
      const lbScore = val && val <= 5 ? val : score ? Number((score / 20).toFixed(1)) : undefined;
      if (lbScore && lbScore > 0) {
        const lbUrl = rawUrl
          ? rawUrl.startsWith('http')
            ? rawUrl
            : `https://letterboxd.com${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`
          : tmdbId
            ? `https://letterboxd.com/tmdb/${tmdbId}`
            : `https://letterboxd.com/search/${encodeURIComponent(json.title || '')}/`;
        out.letterboxd = {
          source: 'letterboxd',
          label: 'Letterboxd',
          displayScore: lbScore.toFixed(1),
          score: lbScore,
          scale: 5,
          votes,
          url: lbUrl,
          isDirectUrl: Boolean(rawUrl || tmdbId),
        };
      }
    }
  }

  if (rtCritics !== undefined) {
    out.rottenTomatoes = {
      source: 'rotten_tomatoes',
      label: '烂番茄',
      displayScore: `${rtCritics}%`,
      score: rtCritics,
      scale: 100,
      audienceScore: rtAudience,
      votes: rtVotes,
      url:
        rtUrl ||
        `https://www.rottentomatoes.com/search?search=${encodeURIComponent(json.title || resolvedImdbId || '')}`,
      isDirectUrl: Boolean(rtUrl),
    };
  }

  return out;
}

interface DoubanSearchTarget {
  id?: string;
  title?: string;
  year?: string;
  rating?: {
    value?: number;
    count?: number;
  };
}

interface DoubanSearchResponse {
  items?: Array<{
    layout?: string;
    target_type?: string;
    target?: DoubanSearchTarget;
  }>;
}

async function queryDoubanRexxar(q: string): Promise<Array<{ targetType: string; target: DoubanSearchTarget }>> {
  const url = `https://m.douban.com/rexxar/api/v2/search/weixin?q=${encodeURIComponent(q)}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': BROWSER_UA,
      Referer: 'https://m.douban.com/',
    },
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) return [];
  const json = (await res.json()) as DoubanSearchResponse;
  return (json.items ?? [])
    .filter(
      (item): item is { layout?: string; target_type: string; target: DoubanSearchTarget } =>
        (item.target_type === 'movie' || item.target_type === 'tv') && Boolean(item.target?.id),
    )
    .map(item => ({ targetType: item.target_type, target: item.target }));
}

async function fetchDoubanRating(
  input: RatingsQueryInput,
  imdbId?: string,
): Promise<ExternalRatingItem | undefined> {
  const targetYear = parseYearNum(input.year);
  const parsed = parseTitle(input.title);
  const titleCandidates = [parsed.query, input.title, input.originalTitle].filter((s): s is string =>
    Boolean(s && s.trim()),
  );

  // 1) 优先按 IMDb ID 精确检索（命中即 100% 同条目）
  if (imdbId) {
    try {
      const hits = await queryDoubanRexxar(imdbId);
      const best =
        hits.find(h => (input.mediaType ? h.targetType === input.mediaType : true)) ?? hits[0];
      if (best?.target.id) {
        const val = best.target.rating?.value;
        if (typeof val === 'number' && val > 0) {
          return {
            source: 'douban',
            label: '豆瓣',
            displayScore: val.toFixed(1),
            score: val,
            scale: 10,
            votes:
              typeof best.target.rating?.count === 'number' && best.target.rating.count > 0
                ? Math.round(best.target.rating.count)
                : undefined,
            url: `https://movie.douban.com/subject/${encodeURIComponent(best.target.id)}/`,
            isDirectUrl: true,
          };
        }
      }
    } catch {
      // fallback to title search
    }
  }

  // 2) 回退按中文片名 + 年份检索
  const searchQuery = parsed.query || input.title;
  if (!searchQuery.trim()) return undefined;

  const hits = await queryDoubanRexxar(searchQuery);
  let bestHit: { target: DoubanSearchTarget; score: number } | null = null;
  for (const h of hits) {
    const tTitle = h.target.title || '';
    const sim = titleSimilarityScore(tTitle, titleCandidates);
    if (sim < 65) continue;
    const hYear = parseYearNum(h.target.year);
    if (!yearsCompatible(targetYear, hYear, 1)) continue;
    let rank = sim;
    if (input.mediaType && h.targetType === input.mediaType) rank += 15;
    if (targetYear !== null && hYear !== null) {
      rank += hYear === targetYear ? 20 : 8;
    }
    if (h.target.rating?.value && h.target.rating.value > 0) rank += 5;
    if (!bestHit || rank > bestHit.score) {
      bestHit = { target: h.target, score: rank };
    }
  }

  if (!bestHit?.target.id) return undefined;
  const val = bestHit.target.rating?.value;
  if (typeof val !== 'number' || val <= 0) return undefined;
  return {
    source: 'douban',
    label: '豆瓣',
    displayScore: val.toFixed(1),
    score: val,
    scale: 10,
    votes:
      typeof bestHit.target.rating?.count === 'number' && bestHit.target.rating.count > 0
        ? Math.round(bestHit.target.rating.count)
        : undefined,
    url: `https://movie.douban.com/subject/${encodeURIComponent(bestHit.target.id)}/`,
    isDirectUrl: true,
  };
}

async function fetchRottenTomatoes(
  mediaType: TMDBMediaType,
  queryTitle: string,
  targetYear: number | null,
  existing?: ExternalRatingItem,
): Promise<ExternalRatingItem | undefined> {
  if (!queryTitle.trim()) return existing;
  const searchUrl = `https://www.rottentomatoes.com/search?search=${encodeURIComponent(queryTitle)}`;
  const res = await fetch(searchUrl, {
    headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return existing;
  const html = await res.text();

  const expectedSegment = mediaType === 'tv' ? '/tv/' : '/m/';
  const rowRegex = /<search-page-media-row([^>]*)>([\s\S]*?)<\/search-page-media-row>/g;
  const targets = [queryTitle];

  let best: {
    href: string;
    score?: number;
    certified: boolean;
    rank: number;
  } | null = null;

  for (const match of html.matchAll(rowRegex)) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    const hrefMatch = body.match(/href="(https:\/\/www\.rottentomatoes\.com\/(?:m|tv)\/[^"]+)"/);
    if (!hrefMatch) continue;
    const href = hrefMatch[1];
    if (!href.includes(expectedSegment)) continue;

    const titleMatch = body.match(/data-qa="info-name"[^>]*>([\s\S]*?)<\/a>/);
    const rowTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).trim() : '';
    const sim = titleSimilarityScore(rowTitle, targets);
    if (sim < 72) continue;

    const yearStr =
      attrs.match(/release-year="(\d{4})"/)?.[1] || attrs.match(/start-year="(\d{4})"/)?.[1];
    const rowYear = parseYearNum(yearStr);
    if (!yearsCompatible(targetYear, rowYear, 1)) continue;

    const scoreStr = attrs.match(/tomatometer-score="(\d+)"/)?.[1];
    const score = scoreStr ? Number.parseInt(scoreStr, 10) : undefined;
    const certified = attrs.includes('tomatometer-is-certified="true"');

    let rank = sim;
    if (targetYear !== null && rowYear !== null) {
      rank += rowYear === targetYear ? 25 : 10;
    }
    if (score !== undefined) rank += 8;

    if (!best || rank > best.rank) {
      best = { href, score, certified, rank };
    }
  }

  if (!best) return existing;

  // 拉取精准详情页补充影评人认证与爆米花观众指数
  let criticsScore = best.score ?? existing?.score;
  let audienceScore = existing?.audienceScore;
  let certified = best.certified || existing?.certified;
  let votes = existing?.votes;

  try {
    const detailRes = await fetch(best.href, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(5500),
    });
    if (detailRes.ok) {
      const detailHtml = await detailRes.text();
      const scorecardMatch = detailHtml.match(
        /<script[^>]*id="media-scorecard-json"[^>]*>([\s\S]*?)<\/script>/,
      );
      if (scorecardMatch) {
        const sc = JSON.parse(scorecardMatch[1]) as {
          criticsScore?: {
            scorePercent?: string;
            certified?: boolean;
            ratingCount?: number;
          };
          audienceScore?: {
            scorePercent?: string;
          };
        };
        const cNum = parseNumberStr(sc.criticsScore?.scorePercent);
        if (cNum !== undefined && cNum >= 0 && cNum <= 100) {
          criticsScore = Math.round(cNum);
        }
        if (typeof sc.criticsScore?.certified === 'boolean') {
          certified = sc.criticsScore.certified;
        }
        if (typeof sc.criticsScore?.ratingCount === 'number' && sc.criticsScore.ratingCount > 0) {
          votes = sc.criticsScore.ratingCount;
        }
        const aNum = parseNumberStr(sc.audienceScore?.scorePercent);
        if (aNum !== undefined && aNum >= 0 && aNum <= 100) {
          audienceScore = Math.round(aNum);
        }
      }
    }
  } catch {
    // 保留搜索页拿到的影评人分与直达链接
  }

  if (criticsScore === undefined) return existing;
  return {
    source: 'rotten_tomatoes',
    label: '烂番茄',
    displayScore: `${criticsScore}%`,
    score: criticsScore,
    scale: 100,
    audienceScore,
    certified,
    votes,
    url: best.href,
    isDirectUrl: true,
  };
}

async function fetchMetacriticMovie(
  englishTitle: string,
  targetYear: number | null,
): Promise<ExternalRatingItem | undefined> {
  const baseSlug = toMetacriticSlug(englishTitle);
  if (!baseSlug) return undefined;

  const slugCandidates = targetYear ? [baseSlug, `${baseSlug}-${targetYear}`] : [baseSlug];
  for (const slug of slugCandidates) {
    const url = `https://www.metacritic.com/movie/${slug}/`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const html = await res.text();
      const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
      if (!ldMatch) continue;
      const ld = JSON.parse(ldMatch[1]) as {
        name?: string;
        datePublished?: string;
        aggregateRating?: {
          ratingValue?: number | string;
          reviewCount?: number | string;
        };
      };
      const ldYear = parseYearNum(ld.datePublished);
      if (!yearsCompatible(targetYear, ldYear, 1)) continue;
      const val = parseNumberStr(ld.aggregateRating?.ratingValue);
      if (!val || val <= 0 || val > 100) continue;
      const votes = parseNumberStr(ld.aggregateRating?.reviewCount);
      return {
        source: 'metacritic',
        label: 'Metacritic',
        displayScore: String(Math.round(val)),
        score: Math.round(val),
        scale: 100,
        votes: votes ? Math.round(votes) : undefined,
        url,
        isDirectUrl: true,
      };
    } catch {
      // try next slug candidate
    }
  }
  return undefined;
}

async function fetchBangumiAnime(
  input: RatingsQueryInput,
  targetYear: number | null,
): Promise<ExternalRatingItem | undefined> {
  const parsed = parseTitle(input.title);
  const keyword = parsed.query || input.title;
  if (!keyword.trim()) return undefined;

  const res = await fetch('https://api.bgm.tv/v0/search/subjects?limit=5', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'CineBox/1.0 (https://github.com/tvbox)',
    },
    body: JSON.stringify({
      keyword,
      filter: { type: [2] },
    }),
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) return undefined;
  const json = (await res.json()) as {
    data?: Array<{
      id?: number;
      name?: string;
      name_cn?: string;
      date?: string;
      rating?: { score?: number; total?: number };
    }>;
  };
  const targets = [parsed.query, input.title, input.originalTitle].filter((s): s is string =>
    Boolean(s && s.trim()),
  );

  let best: { item: NonNullable<typeof json.data>[number]; rank: number } | null = null;
  for (const item of json.data ?? []) {
    if (!item.id || !item.rating?.score || item.rating.score <= 0) continue;
    const sim = Math.max(
      titleSimilarityScore(item.name_cn || '', targets),
      titleSimilarityScore(item.name || '', targets),
    );
    if (sim < 65) continue;
    const itemYear = parseYearNum(item.date);
    if (!yearsCompatible(targetYear, itemYear, 1)) continue;
    let rank = sim;
    if (targetYear !== null && itemYear !== null) {
      rank += itemYear === targetYear ? 20 : 8;
    }
    if (!best || rank > best.rank) {
      best = { item, rank };
    }
  }

  if (!best?.item.id || !best.item.rating?.score) return undefined;
  return {
    source: 'bangumi',
    label: 'Bangumi',
    displayScore: best.item.rating.score.toFixed(1),
    score: best.item.rating.score,
    scale: 10,
    votes:
      typeof best.item.rating.total === 'number' && best.item.rating.total > 0
        ? Math.round(best.item.rating.total)
        : undefined,
    url: `https://bgm.tv/subject/${best.item.id}`,
    isDirectUrl: true,
  };
}

async function fetchAnilistAnime(
  searchQuery: string,
  targets: string[],
  targetYear: number | null,
): Promise<ExternalRatingItem | undefined> {
  if (!searchQuery.trim()) return undefined;
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      query: `
        query ($search: String) {
          Page(perPage: 5) {
            media(search: $search, type: ANIME) {
              id
              siteUrl
              title { romaji english native }
              startDate { year }
              averageScore
              meanScore
              popularity
            }
          }
        }
      `,
      variables: { search: searchQuery },
    }),
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) return undefined;
  const json = (await res.json()) as {
    data?: {
      Page?: {
        media?: Array<{
          id?: number;
          siteUrl?: string;
          title?: { romaji?: string | null; english?: string | null; native?: string | null };
          startDate?: { year?: number | null };
          averageScore?: number | null;
          meanScore?: number | null;
          popularity?: number | null;
        }>;
      };
    };
  };

  let best: {
    id: number;
    siteUrl: string;
    score: number;
    votes?: number;
    rank: number;
  } | null = null;

  for (const m of json.data?.Page?.media ?? []) {
    const score = m.averageScore ?? m.meanScore;
    if (!m.id || !score || score <= 0) continue;
    const names = [m.title?.english, m.title?.romaji, m.title?.native].filter((s): s is string =>
      Boolean(s && s.trim()),
    );
    const sim = Math.max(0, ...names.map(n => titleSimilarityScore(n, targets)));
    if (sim < 65) continue;
    const mYear = parseYearNum(m.startDate?.year);
    if (!yearsCompatible(targetYear, mYear, 1)) continue;
    let rank = sim;
    if (targetYear !== null && mYear !== null) {
      rank += mYear === targetYear ? 20 : 8;
    }
    if (!best || rank > best.rank) {
      best = {
        id: m.id,
        siteUrl: m.siteUrl || `https://anilist.co/anime/${m.id}`,
        score: Math.round(score),
        votes: m.popularity && m.popularity > 0 ? Math.round(m.popularity) : undefined,
        rank,
      };
    }
  }

  if (!best) return undefined;
  return {
    source: 'anilist',
    label: 'AniList',
    displayScore: `${best.score}%`,
    score: best.score,
    scale: 100,
    votes: best.votes,
    url: best.siteUrl,
    isDirectUrl: true,
  };
}

class RatingsService {
  private memoryCache = new Map<string, CacheRecord>();
  private inFlight = new Map<string, Promise<ExternalRatingsResponse>>();
  private readonly cacheDir: string;

  constructor() {
    this.cacheDir = path.join(store.dataDir, 'ratings-cache');
  }

  private buildCacheKey(input: RatingsQueryInput): string {
    if (input.mediaType && input.tmdbId) {
      return `tmdb_${input.mediaType}_${input.tmdbId}`;
    }
    if (input.imdbId) {
      return `imdb_${input.imdbId}`;
    }
    const clean = normalizeTitle(input.title) || input.title.trim();
    const year = parseYearNum(input.year) ?? '';
    return `title_${input.mediaType || 'any'}_${clean}_${year}`;
  }

  private cacheFile(key: string): string {
    const encoded = Buffer.from(key, 'utf8')
      .toString('base64')
      .replaceAll('/', '_')
      .replaceAll('+', '-')
      .replaceAll('=', '');
    return path.join(this.cacheDir, `${encoded}.json`);
  }

  private readCache(key: string): CacheRecord | null {
    const mem = this.memoryCache.get(key);
    if (mem) return mem;
    const file = this.cacheFile(key);
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as CacheRecord;
      if (parsed && parsed.data && typeof parsed.date === 'number') {
        this.memoryCache.set(key, parsed);
        return parsed;
      }
    } catch {
      // ignore corrupted cache
    }
    return null;
  }

  private writeCache(key: string, record: CacheRecord): void {
    this.memoryCache.set(key, record);
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.cacheFile(key), JSON.stringify(record), 'utf8');
    } catch {
      // ignore write error
    }
  }

  cachedCount(): number {
    try {
      if (!fs.existsSync(this.cacheDir)) return 0;
      return fs.readdirSync(this.cacheDir).filter(f => f.endsWith('.json')).length;
    } catch {
      return 0;
    }
  }

  clearCache(): void {
    this.memoryCache.clear();
    try {
      if (fs.existsSync(this.cacheDir)) {
        fs.rmSync(this.cacheDir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup error
    }
  }

  async getRatings(input: RatingsQueryInput): Promise<ExternalRatingsResponse> {
    const settings = store.getRatingsSettings();
    if (!settings.enabled) {
      return { items: [], imdbId: input.imdbId, fetchedAt: Date.now() };
    }

    const key = this.buildCacheKey(input);
    if (!input.force) {
      const hit = this.readCache(key);
      if (hit) {
        const ttl = hit.data.items.length > 0 ? POSITIVE_TTL_MS : EMPTY_TTL_MS;
        if (Date.now() - hit.date < ttl) {
          return { ...hit.data, cached: true };
        }
      }
    }

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const job = this.fetchFresh(input, settings)
      .then(result => {
        this.writeCache(key, { data: result, date: Date.now() });
        return result;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, job);
    return job;
  }

  private async fetchFresh(
    input: RatingsQueryInput,
    settings: { omdbApiKey: string; mdblistApiKey: string },
  ): Promise<ExternalRatingsResponse> {
    const mediaType: TMDBMediaType = input.mediaType === 'tv' ? 'tv' : 'movie';
    const targetYear = parseYearNum(input.year);
    const anime = isAnimeWork(input);

    // 兼容历史 TMDB 缓存：若缺少 imdbId 则轻量补查一次 /external_ids
    let imdbId = input.imdbId?.trim() || undefined;
    if (!imdbId && input.mediaType && input.tmdbId) {
      imdbId = await tmdbService.getExternalImdbId(input.mediaType, input.tmdbId);
    }

    let imdbItem: ExternalRatingItem | undefined;
    let doubanItem: ExternalRatingItem | undefined;
    let rtItem: ExternalRatingItem | undefined;
    let metacriticItem: ExternalRatingItem | undefined;
    let letterboxdItem: ExternalRatingItem | undefined;
    let bangumiItem: ExternalRatingItem | undefined;
    let anilistItem: ExternalRatingItem | undefined;
    let englishTitle: string | undefined = isLikelyAsciiTitle(input.originalTitle)
      ? input.originalTitle?.trim()
      : isLikelyAsciiTitle(input.title)
        ? input.title.trim()
        : undefined;

    // 阶段 1：并发拉取 MDBList / OMDb / Cinemeta（IMDb + 官方英文名）+ 豆瓣
    const stage1: Array<Promise<void>> = [];

    if (settings.mdblistApiKey && (input.tmdbId || imdbId)) {
      stage1.push(
        fetchMdblist(mediaType, input.tmdbId, imdbId, settings.mdblistApiKey)
          .then(res => {
            if (res.imdb) imdbItem = res.imdb;
            if (res.rottenTomatoes) rtItem = res.rottenTomatoes;
            if (res.metacritic) metacriticItem = res.metacritic;
            if (res.letterboxd) letterboxdItem = res.letterboxd;
            if (res.englishTitle) englishTitle = res.englishTitle;
          })
          .catch(() => {}),
      );
    }

    if (settings.omdbApiKey && imdbId) {
      stage1.push(
        fetchOmdb(imdbId, settings.omdbApiKey)
          .then(res => {
            if (!imdbItem && res.imdb) imdbItem = res.imdb;
            if (!rtItem && res.rottenTomatoes) rtItem = res.rottenTomatoes;
            if (!metacriticItem && res.metacritic) metacriticItem = res.metacritic;
            if (!englishTitle && res.englishTitle) englishTitle = res.englishTitle;
          })
          .catch(() => {}),
      );
    }

    if (imdbId && (!settings.mdblistApiKey || !englishTitle)) {
      stage1.push(
        fetchCinemeta(mediaType, imdbId)
          .then(res => {
            if (!imdbItem && res.imdb) imdbItem = res.imdb;
            if (!englishTitle && res.englishTitle) englishTitle = res.englishTitle;
          })
          .catch(() => {}),
      );
    }

    stage1.push(
      fetchDoubanRating(input, imdbId)
        .then(res => {
          if (res) doubanItem = res;
        })
        .catch(() => {}),
    );

    await Promise.allSettled(stage1);

    // 阶段 2：用已解析出的英文名 / 原名并发补充 烂番茄 + 题材专属（电影 Metacritic / 动画 Bangumi+AniList）
    const stage2: Array<Promise<void>> = [];
    const rtQuery = englishTitle || (isLikelyAsciiTitle(input.originalTitle) ? input.originalTitle! : '');

    // 烂番茄：若没有数据，或缺少精准详情页直达 URL / 观众分，则通过公开页补齐
    if (rtQuery && (!rtItem || !rtItem.isDirectUrl || rtItem.audienceScore === undefined)) {
      stage2.push(
        fetchRottenTomatoes(mediaType, rtQuery, targetYear, rtItem)
          .then(res => {
            if (res) rtItem = res;
          })
          .catch(() => {}),
      );
    }

    // 按题材自动出现（电影）：Metacritic
    if (mediaType === 'movie' && !metacriticItem && rtQuery) {
      stage2.push(
        fetchMetacriticMovie(rtQuery, targetYear)
          .then(res => {
            if (res) metacriticItem = res;
          })
          .catch(() => {}),
      );
    }

    // 按题材自动出现（动画 / 番剧）：Bangumi 番组计划 + AniList
    if (anime) {
      stage2.push(
        fetchBangumiAnime(input, targetYear)
          .then(res => {
            if (res) bangumiItem = res;
          })
          .catch(() => {}),
      );
      const animeQuery = englishTitle || input.originalTitle || input.title;
      const animeTargets = [englishTitle, input.originalTitle, input.title].filter((s): s is string =>
        Boolean(s && s.trim()),
      );
      stage2.push(
        fetchAnilistAnime(animeQuery, animeTargets, targetYear)
          .then(res => {
            if (res) anilistItem = res;
          })
          .catch(() => {}),
      );
    }

    await Promise.allSettled(stage2);

    const items: ExternalRatingItem[] = [];
    if (imdbItem) items.push(imdbItem);
    if (doubanItem) items.push(doubanItem);
    if (rtItem) items.push(rtItem);
    if (mediaType === 'movie' && metacriticItem) items.push(metacriticItem);
    if (mediaType === 'movie' && letterboxdItem) items.push(letterboxdItem);
    if (anime && bangumiItem) items.push(bangumiItem);
    if (anime && anilistItem) items.push(anilistItem);

    return {
      items,
      imdbId,
      cached: false,
      fetchedAt: Date.now(),
    };
  }
}

export const ratingsService = new RatingsService();
