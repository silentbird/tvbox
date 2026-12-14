import fs from 'node:fs';
import path from 'node:path';
import type {
  MovieItem,
  ShortDramaSection,
  ShortDramaTab,
  ShortsListResponse,
  ShortsOverviewResponse,
  SiteBean,
} from '../types.js';
import { configService } from './config.js';
import { siteHealthService } from './siteHealth.js';
import { spiderService } from './spider.js';
import { store } from './store.js';
import { tryParseLooseJson } from './tvboxDecode.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 过滤低质/擦边/AI 漫剧/解说等干扰分类与剧目 */
const BLOCKED_KEYWORDS = [
  '擦边',
  'AI',
  '漫剧',
  '伦理',
  '福利',
  '午夜',
  '写真',
  '里番',
  '解说',
  '预告',
  '花絮',
];
const BLOCKED_TITLE_RE = /[(（]\s*AI\b|AI\s*漫剧|AI\s*短剧/i;

/** 总榜优先站点偏好（更新快、直连稳） */
const LATEST_SITE_PREFERENCE = ['量子', '魔都', '非凡', '极速', '暴风', '旺旺', '红牛'];
/** 细分题材优先站点偏好 */
const GENRE_SITE_PREFERENCE = ['金鹰', '黑木耳', '红牛', '卧龙', '非凡', '量子'];

const MAX_CANDIDATE_SITES = 26;
const DISCOVERY_CONCURRENCY = 8;
const DISCOVERY_TIMEOUT_MS = 4_500;
const SECTION_FETCH_TIMEOUT_MS = 7_000;
const OVERVIEW_ITEMS_PER_SECTION = 12;
const MAX_GENRE_SECTIONS = 8;

const OVERVIEW_FRESH_TTL_MS = 15 * 60 * 1000;
const OVERVIEW_STALE_TTL_MS = 24 * 3600 * 1000;
const LIST_FRESH_TTL_MS = 10 * 60 * 1000;
const LIST_STALE_TTL_MS = 6 * 3600 * 1000;
const MAX_LIST_CACHE_ENTRIES = 200;

interface OverviewCacheEntry {
  data: ShortsOverviewResponse;
  expiresAt: number;
  staleUntil: number;
}

interface ListCacheEntry {
  data: ShortsListResponse;
  expiresAt: number;
  staleUntil: number;
}

interface RawCmsClass {
  type_id: string;
  type_pid: string;
  type_name: string;
}

interface DiscoveredShortSite {
  site: SiteBean;
  whole: RawCmsClass | null;
  genres: RawCmsClass[];
}

let overviewCache: OverviewCacheEntry | null = null;
let overviewInFlight: Promise<ShortsOverviewResponse> | null = null;
let diskLoaded = false;

const listCache = new Map<string, ListCacheEntry>();
const listInFlight = new Map<string, Promise<ShortsListResponse>>();

function getDiskCacheFile(): string {
  return path.join(store.dataDir, 'shorts-overview-cache.json');
}

function ensureDiskLoaded(): void {
  if (diskLoaded) return;
  diskLoaded = true;
  try {
    const file = getDiskCacheFile();
    if (!fs.existsSync(file)) return;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as OverviewCacheEntry;
    if (
      parsed &&
      parsed.data &&
      Array.isArray(parsed.data.sections) &&
      parsed.data.sections.length > 0 &&
      typeof parsed.staleUntil === 'number' &&
      parsed.staleUntil > Date.now()
    ) {
      overviewCache = parsed;
    }
  } catch {
    // 忽略损坏的磁盘缓存
  }
}

function persistOverviewCache(entry: OverviewCacheEntry): void {
  try {
    fs.mkdirSync(store.dataDir, { recursive: true });
    const file = getDiskCacheFile();
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entry), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // 忽略写入失败
  }
}

function hasBlockedKeyword(text: string | undefined): boolean {
  if (!text) return false;
  const upper = text.toUpperCase();
  return BLOCKED_KEYWORDS.some(k => upper.includes(k.toUpperCase()));
}

function isCleanShortClass(cls: RawCmsClass): boolean {
  return cls.type_name.includes('短剧') && !hasBlockedKeyword(cls.type_name);
}

function isCleanShortItem(item: MovieItem): boolean {
  if (!item.vod_id || !item.vod_name || item.vod_name === '未知片名') return false;
  if (hasBlockedKeyword(item.type_name)) return false;
  if (hasBlockedKeyword(item.vod_name) || BLOCKED_TITLE_RE.test(item.vod_name)) return false;
  return true;
}

function dedupeAndCleanItems(items: MovieItem[], limit?: number): MovieItem[] {
  const seen = new Set<string>();
  const out: MovieItem[] = [];
  for (const item of items) {
    if (!isCleanShortItem(item)) continue;
    const norm = item.vod_name.trim().toLowerCase().replace(/[\s·\-_:：,，。!！?？()（）【】[\]]+/g, '');
    const key = norm || item.vod_id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (limit && out.length >= limit) break;
  }
  return out;
}

function preferenceRank(site: SiteBean, prefs: string[]): number {
  const hay = `${site.name} ${site.key}`;
  const idx = prefs.findIndex(p => hay.includes(p));
  return idx < 0 ? prefs.length : idx;
}

function buildSectionId(siteKey: string, typeId: string): string {
  return `${siteKey}\t${typeId}`;
}

async function fetchJsonCms(
  baseUrl: string,
  params: Record<string, string>,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const url = new URL(baseUrl);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  const res = await fetch(url, {
    headers: { 'User-Agent': DEFAULT_UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const loose = tryParseLooseJson(text);
    if (loose) return loose;
    throw new Error('JSON 解析失败');
  }
}

function parseRawClasses(raw: unknown): RawCmsClass[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map(c => ({
      type_id: String(c.type_id ?? '').trim(),
      type_pid: String(c.type_pid ?? '0').trim(),
      type_name: String(c.type_name ?? '').trim(),
    }))
    .filter(c => c.type_id.length > 0 && c.type_name.length > 0);
}

function normalizeRawMovieItem(raw: Record<string, unknown>, site: SiteBean): MovieItem {
  return {
    vod_id: String(raw.vod_id ?? ''),
    vod_name: String(raw.vod_name ?? '未知片名'),
    vod_pic: typeof raw.vod_pic === 'string' && raw.vod_pic.trim() ? raw.vod_pic.trim() : undefined,
    vod_remarks: typeof raw.vod_remarks === 'string' ? raw.vod_remarks.trim() || undefined : undefined,
    vod_year: raw.vod_year != null ? String(raw.vod_year).trim() || undefined : undefined,
    vod_area: typeof raw.vod_area === 'string' ? raw.vod_area.trim() || undefined : undefined,
    vod_actor: typeof raw.vod_actor === 'string' ? raw.vod_actor.trim() || undefined : undefined,
    vod_director: typeof raw.vod_director === 'string' ? raw.vod_director.trim() || undefined : undefined,
    type_name: typeof raw.type_name === 'string' ? raw.type_name.trim() || undefined : undefined,
    sourceKey: site.key,
    sourceName: site.name,
  };
}

async function fetchSiteCategoryItems(
  site: SiteBean,
  typeId: string,
  page = 1,
  timeoutMs = SECTION_FETCH_TIMEOUT_MS,
): Promise<{ items: MovieItem[]; page: number; pageCount: number; total: number }> {
  const data = await fetchJsonCms(
    site.api,
    { ac: 'videolist', t: typeId, pg: String(page) },
    timeoutMs,
  );
  const rawList = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
  const items = rawList.map(r => normalizeRawMovieItem(r, site));
  return {
    items,
    page: Number(data.page ?? page) || page,
    pageCount: Number(data.pagecount ?? 1) || 1,
    total: Number(data.total ?? items.length) || items.length,
  };
}

function selectCandidateJsonSites(): SiteBean[] {
  const { disabledKeys } = store.getSitePrefs();
  const disabled = new Set(disabledKeys);
  const allJson = configService
    .getSites()
    .filter(
      s =>
        !disabled.has(s.key) &&
        s.type === 1 &&
        typeof s.api === 'string' &&
        /^https?:\/\//i.test(s.api),
    );

  // 按健康度排序，同时优先保留主流稳定采集站
  const byHealth = siteHealthService.sortSitesByHealth(allJson);
  const preferred: SiteBean[] = [];
  const others: SiteBean[] = [];
  const seenApi = new Set<string>();

  for (const s of byHealth) {
    const apiNorm = s.api.replace(/\?.*$/, '').replace(/\/+$/, '').toLowerCase();
    if (seenApi.has(apiNorm)) continue;
    seenApi.add(apiNorm);
    const isPref =
      preferenceRank(s, LATEST_SITE_PREFERENCE) < LATEST_SITE_PREFERENCE.length ||
      preferenceRank(s, GENRE_SITE_PREFERENCE) < GENRE_SITE_PREFERENCE.length ||
      s.name.includes('短剧');
    if (isPref) preferred.push(s);
    else others.push(s);
  }

  return [...preferred, ...others].slice(0, MAX_CANDIDATE_SITES);
}

async function discoverShortSites(): Promise<DiscoveredShortSite[]> {
  const candidates = selectCandidateJsonSites();
  if (candidates.length === 0) return [];

  const results: DiscoveredShortSite[] = [];
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const idx = cursor++;
      const site = candidates[idx];
      if (!site) break;
      try {
        const data = await fetchJsonCms(site.api, { ac: 'list' }, DISCOVERY_TIMEOUT_MS);
        const classes = parseRawClasses(data.class);
        if (classes.length === 0) continue;

        const shortMatches = classes.filter(isCleanShortClass);
        if (shortMatches.length === 0) continue;

        const shortIds = new Set(shortMatches.map(c => c.type_id));
        const genres = classes.filter(
          c =>
            shortIds.has(c.type_pid) &&
            !shortIds.has(c.type_id) &&
            !hasBlockedKeyword(c.type_name),
        );

        // 独立无子分类的“短剧”类作为总榜（或退而取第一个短剧分类）
        const standaloneWhole =
          shortMatches.find(
            c => !classes.some(child => child.type_pid === c.type_id && child.type_id !== c.type_id),
          ) ?? null;

        results.push({
          site,
          whole: standaloneWhole ?? (genres.length === 0 ? shortMatches[0] : null),
          genres,
        });
      } catch {
        // 跳过不可达或超时的站点
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(DISCOVERY_CONCURRENCY, candidates.length) }, () => worker()),
  );
  return results;
}

async function buildShortsOverviewFresh(): Promise<ShortsOverviewResponse> {
  const discovered = await discoverShortSites();
  if (discovered.length === 0) {
    throw new Error('当前已启用的 JSON 片源中暂未发现短剧分类，请先在设置中启用量子/金鹰等采集站');
  }

  const sections: ShortDramaSection[] = [];
  const tabs: ShortDramaTab[] = [];

  // 1. 选出「最新短剧」总榜站（优先量子/魔都/非凡等独立总榜）
  const wholeCandidates = discovered
    .filter(d => d.whole !== null)
    .sort((a, b) => preferenceRank(a.site, LATEST_SITE_PREFERENCE) - preferenceRank(b.site, LATEST_SITE_PREFERENCE));

  let latestSection: ShortDramaSection | null = null;
  for (const cand of wholeCandidates) {
    if (!cand.whole) continue;
    try {
      const res = await fetchSiteCategoryItems(cand.site, cand.whole.type_id, 1);
      const clean = dedupeAndCleanItems(res.items, OVERVIEW_ITEMS_PER_SECTION);
      if (clean.length >= 4) {
        const tab: ShortDramaTab = {
          id: buildSectionId(cand.site.key, cand.whole.type_id),
          title: '最新短剧',
          siteKey: cand.site.key,
          siteName: cand.site.name,
          typeId: cand.whole.type_id,
          isLatest: true,
        };
        latestSection = { ...tab, items: clean };
        break;
      }
    } catch {
      // 尝试下一候选站
    }
  }

  // 2. 选出「细分题材」最全的站（优先金鹰等带完整短剧子分类树的站）
  const genreCandidates = discovered
    .filter(d => d.genres.length > 0)
    .sort((a, b) => {
      // 子分类 >= 4 的优先按偏好排，否则按子分类数量排
      const aRich = a.genres.length >= 4 ? 1 : 0;
      const bRich = b.genres.length >= 4 ? 1 : 0;
      if (aRich !== bRich) return bRich - aRich;
      const prefDiff =
        preferenceRank(a.site, GENRE_SITE_PREFERENCE) - preferenceRank(b.site, GENRE_SITE_PREFERENCE);
      if (prefDiff !== 0) return prefDiff;
      return b.genres.length - a.genres.length;
    });

  const genreSections: ShortDramaSection[] = [];
  for (const cand of genreCandidates) {
    const pickedGenres = cand.genres.slice(0, MAX_GENRE_SECTIONS);
    const fetched = await Promise.all(
      pickedGenres.map(async g => {
        try {
          const res = await fetchSiteCategoryItems(cand.site, g.type_id, 1);
          const clean = dedupeAndCleanItems(res.items, OVERVIEW_ITEMS_PER_SECTION);
          if (clean.length === 0) return null;
          return {
            id: buildSectionId(cand.site.key, g.type_id),
            title: g.type_name,
            siteKey: cand.site.key,
            siteName: cand.site.name,
            typeId: g.type_id,
            items: clean,
          } satisfies ShortDramaSection;
        } catch {
          return null;
        }
      }),
    );
    const valid = fetched.filter((x): x is ShortDramaSection => x !== null);
    if (valid.length > 0) {
      genreSections.push(...valid);
      break;
    }
  }

  // 3. 组装总榜 + 题材栏（若无独立总榜，则把第一个题材作为保底；若无题材站，多取 1~2 个短剧站作补充）
  if (latestSection) {
    sections.push(latestSection);
    tabs.push({
      id: latestSection.id,
      title: latestSection.title,
      siteKey: latestSection.siteKey,
      siteName: latestSection.siteName,
      typeId: latestSection.typeId,
      isLatest: true,
    });
  }

  for (const gs of genreSections) {
    sections.push(gs);
    tabs.push({
      id: gs.id,
      title: gs.title,
      siteKey: gs.siteKey,
      siteName: gs.siteName,
      typeId: gs.typeId,
    });
  }

  if (sections.length === 0) {
    throw new Error('短剧片源暂时无可用内容，请稍后重试');
  }

  return {
    updatedAt: Date.now(),
    tabs,
    sections,
  };
}

function triggerOverviewRefresh(): Promise<ShortsOverviewResponse> {
  if (overviewInFlight) return overviewInFlight;
  const p = buildShortsOverviewFresh()
    .then(data => {
      const now = Date.now();
      const entry: OverviewCacheEntry = {
        data,
        expiresAt: now + OVERVIEW_FRESH_TTL_MS,
        staleUntil: now + OVERVIEW_STALE_TTL_MS,
      };
      overviewCache = entry;
      persistOverviewCache(entry);
      return data;
    })
    .finally(() => {
      overviewInFlight = null;
    });
  overviewInFlight = p;
  return p;
}

/** 获取短剧预聚合总览（磁盘 SWR 缓存，秒开） */
export async function getShortsOverview(forceRefresh = false): Promise<ShortsOverviewResponse> {
  ensureDiskLoaded();
  const now = Date.now();

  if (!forceRefresh && overviewCache) {
    // 校验缓存中的站点仍在当前配置里（防止用户重置/更换订阅后出现失效 siteKey）
    const stillValid = overviewCache.data.tabs.some(t => Boolean(configService.getSite(t.siteKey)));
    if (stillValid) {
      if (overviewCache.expiresAt > now) {
        return overviewCache.data;
      }
      if (overviewCache.staleUntil > now) {
        // 命中陈旧缓存：立即返回，后台静默刷新
        void triggerOverviewRefresh().catch(() => {});
        return overviewCache.data;
      }
    }
  }

  return triggerOverviewRefresh();
}

/** 分页获取指定短剧栏目列表（带净化过滤与内存 SWR 缓存） */
export async function getShortsList(
  siteKey: string,
  typeId: string,
  page = 1,
): Promise<ShortsListResponse> {
  const safePage = Math.max(1, Math.floor(page) || 1);
  const cacheKey = `${siteKey}|${typeId}|${safePage}`;
  const now = Date.now();
  const cached = listCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const runFetch = async (): Promise<ShortsListResponse> => {
    const site = configService.getSite(siteKey);
    if (!site) {
      throw new Error(`未找到短剧片源站点: ${siteKey}`);
    }
    let rawItems: MovieItem[] = [];
    let currentPage = safePage;
    let pageCount = 1;
    let total = 0;

    if (site.type === 1 && /^https?:\/\//i.test(site.api)) {
      const res = await fetchSiteCategoryItems(site, typeId, safePage, 12_000);
      rawItems = res.items;
      currentPage = res.page;
      pageCount = res.pageCount;
      total = res.total;
    } else {
      const res = await spiderService.category(siteKey, typeId, safePage, false, {});
      rawItems = res.videos;
      currentPage = res.page;
      pageCount = res.pageCount;
      total = res.total;
    }

    const items = dedupeAndCleanItems(rawItems);
    const result: ShortsListResponse = {
      items,
      page: currentPage,
      pageCount: Math.max(pageCount, currentPage),
      total,
      hasMore: currentPage < pageCount || (pageCount <= 1 && rawItems.length >= 16),
      siteKey: site.key,
      siteName: site.name,
      typeId,
    };

    if (listCache.size >= MAX_LIST_CACHE_ENTRIES) {
      const oldest = listCache.keys().next().value;
      if (oldest) listCache.delete(oldest);
    }
    const ts = Date.now();
    listCache.set(cacheKey, {
      data: result,
      expiresAt: ts + LIST_FRESH_TTL_MS,
      staleUntil: ts + LIST_STALE_TTL_MS,
    });
    return result;
  };

  if (cached && cached.staleUntil > now) {
    if (!listInFlight.has(cacheKey)) {
      const bg = runFetch()
        .catch(() => cached.data)
        .finally(() => {
          listInFlight.delete(cacheKey);
        });
      listInFlight.set(cacheKey, bg);
    }
    return cached.data;
  }

  const inflight = listInFlight.get(cacheKey);
  if (inflight) return inflight;

  const p = runFetch().finally(() => {
    listInFlight.delete(cacheKey);
  });
  listInFlight.set(cacheKey, p);
  return p;
}

export function clearShortsCache(): void {
  overviewCache = null;
  listCache.clear();
}
