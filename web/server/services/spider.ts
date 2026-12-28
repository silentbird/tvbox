import type {
  CategoryContent,
  HomeContent,
  MovieCategory,
  MovieFilter,
  MovieItem,
  PlayerContent,
  SiteBean,
  SubtitleInfo,
  VodInfo,
  VodPlayItem,
  VodPlaySource,
} from '../types.js';
import { baiduPanService, parseBaiduSharePayload } from './baiduPan.js';
import { catNodeRuntime } from './catnode.js';
import { cmsXmlCategory, cmsXmlDetail, cmsXmlHome, cmsXmlSearch } from './cmsXml.js';
import { configService, isSiteExecutable } from './config.js';
import { jarBridgeService } from './jarBridge.js';
import { jsSpiderManager, runJsSpider } from './jsSpider.js';
import { runPythonSpider } from './pythonSpider.js';
import { parseQuarkSharePayload, quarkPanService } from './quarkPan.js';
import { BUILTIN_PANSOU_SITE_KEY, pansouService } from './pansou.js';
import { extractBaiduShareFolderTitle } from '../shared/panTitle.js';
import { siteHealthService } from './siteHealth.js';
import { store } from './store.js';
import { tryParseLooseJson } from './tvboxDecode.js';
import { xbpqCategory, xbpqDetail, xbpqHome, xbpqPlay, xbpqSearch } from './xbpq.js';

const DYNAMIC_HOST_PREFIX = 'js2p://_WEB_';

export function isCmsPlayback(site: SiteBean): boolean {
  return site.type === 1 || site.type === 0 || site.runtime === 'cms-xml';
}
const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function normalizeMovieItem(raw: Record<string, unknown>, site?: SiteBean): MovieItem {
  return {
    vod_id: String(raw.vod_id ?? ''),
    vod_name: String(raw.vod_name ?? '未知片名'),
    vod_pic: typeof raw.vod_pic === 'string' ? raw.vod_pic : undefined,
    vod_remarks: typeof raw.vod_remarks === 'string' ? raw.vod_remarks : undefined,
    vod_year: raw.vod_year != null ? String(raw.vod_year) : undefined,
    vod_area: typeof raw.vod_area === 'string' ? raw.vod_area : undefined,
    vod_actor: typeof raw.vod_actor === 'string' ? raw.vod_actor : undefined,
    vod_director: typeof raw.vod_director === 'string' ? raw.vod_director : undefined,
    vod_content: typeof raw.vod_content === 'string' ? raw.vod_content : undefined,
    vod_play_from: typeof raw.vod_play_from === 'string' ? raw.vod_play_from : undefined,
    vod_play_url: typeof raw.vod_play_url === 'string' ? raw.vod_play_url : undefined,
    vod_tag: typeof raw.vod_tag === 'string' ? raw.vod_tag : undefined,
    type_name: typeof raw.type_name === 'string' ? raw.type_name : undefined,
    sourceKey: site?.key,
    sourceName: site?.name,
  };
}

function parseSources(playFrom: string, playUrl: string): VodPlaySource[] {
  if (!playUrl.trim()) return [];
  const flags = playFrom ? playFrom.split('$$$') : [];
  const groups = playUrl.split('$$$');

  return groups
    .map((group, idx) => {
      const episodes: VodPlayItem[] = group
        .split('#')
        .map(item => item.trim())
        .filter(Boolean)
        .map(item => {
          const dollarIdx = item.indexOf('$');
          if (dollarIdx < 0) {
            return { name: item, url: item };
          }
          return {
            name: item.slice(0, dollarIdx).trim() || '正片',
            url: item.slice(dollarIdx + 1).trim(),
          };
        })
        .filter(ep => ep.url.length > 0);
      return {
        flag: (flags[idx] || `线路 ${idx + 1}`).trim(),
        episodes,
      };
    })
    .filter(s => s.episodes.length > 0);
}

function normalizeVodInfo(raw: Record<string, unknown>, siteKey: string): VodInfo {
  const playFrom = typeof raw.vod_play_from === 'string' ? raw.vod_play_from : '';
  const playUrl = typeof raw.vod_play_url === 'string' ? raw.vod_play_url : '';
  const rawScore = Number(raw.vod_douban_score ?? raw.vod_score ?? 0);
  const sources = parseSources(playFrom, playUrl);
  const baiduFolderTitle = extractBaiduShareFolderTitle(sources);
  return {
    vod_id: String(raw.vod_id ?? ''),
    vod_name: baiduFolderTitle || String(raw.vod_name ?? '未知片名'),
    vod_pic: typeof raw.vod_pic === 'string' ? raw.vod_pic : undefined,
    vod_year: raw.vod_year != null ? String(raw.vod_year) : undefined,
    vod_area: typeof raw.vod_area === 'string' ? raw.vod_area : undefined,
    vod_actor: typeof raw.vod_actor === 'string' ? raw.vod_actor : undefined,
    vod_director: typeof raw.vod_director === 'string' ? raw.vod_director : undefined,
    vod_content: typeof raw.vod_content === 'string' ? raw.vod_content : undefined,
    vod_remarks: typeof raw.vod_remarks === 'string' ? raw.vod_remarks : undefined,
    type_name: typeof raw.type_name === 'string' ? raw.type_name : undefined,
    vod_pic_slide:
      typeof raw.vod_pic_slide === 'string' && raw.vod_pic_slide ? raw.vod_pic_slide : undefined,
    vod_score: Number.isFinite(rawScore) && rawScore > 0 ? rawScore : undefined,
    sources,
    siteKey,
  };
}

function normalizeCategories(raw: unknown): MovieCategory[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map(item => ({
      type_id: String(item.type_id ?? ''),
      type_name: String(item.type_name ?? ''),
      type_flag: typeof item.type_flag === 'string' ? item.type_flag : undefined,
    }))
    .filter(c => c.type_id.length > 0 && c.type_name.length > 0);
}

function normalizeFilters(raw: unknown): Record<string, MovieFilter[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, MovieFilter[]> = {};
  for (const [tid, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const filters: MovieFilter[] = list
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
      .map(f => ({
        key: String(f.key ?? ''),
        name: String(f.name ?? ''),
        value: Array.isArray(f.value)
          ? f.value
              .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
              .map(v => ({ n: String(v.n ?? ''), v: String(v.v ?? '') }))
          : [],
      }))
      .filter(f => f.key.length > 0 && f.value.length > 0);
    if (filters.length > 0) {
      result[tid] = filters;
    }
  }
  return result;
}

function extractPlayUrl(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const strs = value.map(String);
    return strs.length >= 2 ? strs[1] : strs[0] ?? '';
  }
  return '';
}

function extractCatNodeErrorMessage(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const body = (err as Error & { responseBody?: string }).responseBody;
  if (!body) return null;
  try {
    const obj = JSON.parse(body) as { code?: unknown; message?: string };
    if (obj.code == null && typeof obj.message === 'string' && obj.message.trim()) {
      return obj.message.trim();
    }
  } catch {
    // ignore
  }
  return null;
}

const DETAIL_CACHE_TTL_MS = 3 * 60_000;
const DETAIL_CACHE_MAX_SIZE = 250;
const PLAY_CACHE_TTL_MS = 8 * 60_000;
const PLAY_CACHE_MAX_SIZE = 300;

class SpiderService {
  private initializedCatSites = new Set<string>();
  private detailCache = new Map<string, { info: VodInfo; expiresAt: number }>();
  private detailInFlight = new Map<string, Promise<VodInfo>>();
  private playCache = new Map<string, { content: PlayerContent; expiresAt: number }>();
  private playInFlight = new Map<string, Promise<PlayerContent>>();

  constructor() {
    catNodeRuntime.onRecovered(() => {
      this.initializedCatSites.clear();
      this.detailCache.clear();
      this.playCache.clear();
    });
  }

  private setDetailCache(key: string, info: VodInfo): void {
    if (this.detailCache.size >= DETAIL_CACHE_MAX_SIZE) {
      const oldestKey = this.detailCache.keys().next().value;
      if (oldestKey) this.detailCache.delete(oldestKey);
    }
    this.detailCache.set(key, { info, expiresAt: Date.now() + DETAIL_CACHE_TTL_MS });
  }

  private setPlayCache(key: string, content: PlayerContent): void {
    if (this.playCache.size >= PLAY_CACHE_MAX_SIZE) {
      const oldestKey = this.playCache.keys().next().value;
      if (oldestKey) this.playCache.delete(oldestKey);
    }
    this.playCache.set(key, { content, expiresAt: Date.now() + PLAY_CACHE_TTL_MS });
  }

  private requireSite(siteKey: string): SiteBean {
    const site = configService.getSite(siteKey);
    if (!site) {
      throw new Error(`未找到站点: ${siteKey}`);
    }
    return site;
  }

  resetCache(): void {
    this.initializedCatSites.clear();
    this.detailCache.clear();
    this.playCache.clear();
    jsSpiderManager.resetCache();
  }

  private async callCatNode(
    site: SiteBean,
    method: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!site.catNodeApi) {
      throw new Error(`站点 ${site.name} 缺少 catNodeApi`);
    }
    if (!this.initializedCatSites.has(site.key) && method !== 'init') {
      try {
        await catNodeRuntime.request(`${site.catNodeApi}/init`, {});
      } catch {
        // 部分站点 init 可能为空或已初始化
      }
      this.initializedCatSites.add(site.key);
    }

    try {
      const text = await catNodeRuntime.requestText(`${site.catNodeApi}/${method}`, body);
      return JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      const friendly = extractCatNodeErrorMessage(err);
      if (friendly) {
        throw new Error(friendly);
      }
      throw err;
    }
  }

  private async fetchJsonApi(
    baseUrl: string,
    params?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const url = new URL(baseUrl);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }
    }
    const timeoutSig = AbortSignal.timeout(20_000);
    const res = await fetch(url, {
      headers: { 'User-Agent': DEFAULT_UA },
      signal: signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig,
    });
    if (!res.ok) {
      throw new Error(`站点接口请求失败 (HTTP ${res.status})`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      const loose = tryParseLooseJson(text);
      if (loose) return loose;
      throw err;
    }
  }

  private async fetchRemoteSpider(
    baseUrl: string,
    params?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const url = new URL(baseUrl);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== '') url.searchParams.set(k, v);
      }
    }
    const timeoutSig = AbortSignal.timeout(20_000);
    const res = await fetch(url, {
      headers: { 'User-Agent': DEFAULT_UA },
      signal: signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig,
    });
    if (!res.ok) {
      throw new Error(`远程爬虫接口请求失败 (HTTP ${res.status})`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      const loose = tryParseLooseJson(text);
      if (loose) return loose;
      throw err;
    }
  }

  private normalizePlayResult(
    data: Record<string, unknown>,
    flag: string,
    replaceHost?: (u: string) => string,
  ): PlayerContent {
    const mapUrl = replaceHost ?? ((u: string) => u);
    let header: Record<string, string> | undefined;
    let rawHeaderObj: Record<string, unknown> | null = null;
    if (data.header && typeof data.header === 'object' && !Array.isArray(data.header)) {
      rawHeaderObj = data.header as Record<string, unknown>;
    } else if (typeof data.header === 'string' && data.header.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(data.header) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          rawHeaderObj = parsed as Record<string, unknown>;
        }
      } catch {
        // ignore invalid json header string
      }
    }
    if (rawHeaderObj) {
      header = {};
      for (const [k, v] of Object.entries(rawHeaderObj)) {
        header[k] = String(v);
      }
    }

    const subs: SubtitleInfo[] = [];
    if (typeof data.subt === 'string' && data.subt.trim()) {
      subs.push({ name: '默认字幕', url: mapUrl(data.subt.trim()) });
    }
    if (Array.isArray(data.subs)) {
      for (const rawSub of data.subs as Array<Record<string, unknown>>) {
        if (typeof rawSub?.url === 'string' && rawSub.url.trim()) {
          subs.push({
            name: typeof rawSub.name === 'string' && rawSub.name ? rawSub.name : '外挂字幕',
            url: mapUrl(rawSub.url.trim()),
            lang: typeof rawSub.lang === 'string' ? rawSub.lang : undefined,
            format: typeof rawSub.format === 'string' ? rawSub.format : undefined,
          });
        }
      }
    }

    const rawUrl = extractPlayUrl(data.url);
    const mappedUrl = mapUrl(rawUrl);
    const jxFlag = Number(data.jx ?? 0);
    let parseFlag = Number(data.parse ?? 0);
    if (jxFlag === 1) {
      parseFlag = 1;
    } else if (
      parseFlag === 1 &&
      /\.(?:m3u8|mp4|flv|mkv|webm|mpd|ts)(?:[?#].*)?$/i.test(mappedUrl)
    ) {
      parseFlag = 0;
    }

    let danmaku = typeof data.danmaku === 'string' ? data.danmaku : undefined;
    if (danmaku && /^https?:\/\/(?:127\.0\.0\.1|localhost):9978\/proxy\?/i.test(danmaku)) {
      const m = danmaku.match(/[?&]url=(https?:\/\/.+)$/i);
      danmaku = m?.[1] ? decodeURIComponent(m[1]) : undefined;
    }

    const rawMessage = [data.errMsg, data.msg, data.message]
      .find(v => typeof v === 'string' && v.trim().length > 0);
    const message = typeof rawMessage === 'string' ? rawMessage.trim() : undefined;

    return {
      url: mappedUrl,
      header,
      parse: parseFlag,
      flag,
      danmaku,
      format: typeof data.format === 'string' ? data.format : undefined,
      message,
      subs,
    };
  }

  async home(siteKey: string, filter = true, signal?: AbortSignal): Promise<HomeContent> {
    const site = this.requireSite(siteKey);

    if (site.type === 8 && site.catNodeApi) {
      const data = await this.callCatNode(site, 'home', { filter });
      return {
        categories: normalizeCategories(data.class),
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        filters: normalizeFilters(data.filters),
      };
    }

    if (site.type === 1) {
      const data = await this.fetchJsonApi(site.api, undefined, signal);
      return {
        categories: normalizeCategories(data.class),
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        filters: normalizeFilters(data.filters),
      };
    }

    if (site.type === 0 || site.runtime === 'cms-xml') {
      return cmsXmlHome(site, signal);
    }

    if (site.type === 4 || site.runtime === 'remote-http') {
      const params: Record<string, string> = { filter: filter ? 'true' : 'false' };
      if (site.ext) params.ext = site.ext;
      const data = await this.fetchRemoteSpider(site.api, params, signal);
      return {
        categories: normalizeCategories(data.class),
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        filters: normalizeFilters(data.filters),
      };
    }

    if (site.runtime === 'xbpq') {
      return xbpqHome(site, signal);
    }

    if (site.runtime === 'python') {
      const data = await runPythonSpider(site, 'home', { filter });
      return {
        categories: normalizeCategories(data.class),
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        filters: normalizeFilters(data.filters),
      };
    }

    if (site.runtime === 'drpy-js') {
      const data = await runJsSpider(site, 'home', { filter });
      return {
        categories: normalizeCategories(data.class),
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        filters: normalizeFilters(data.filters),
      };
    }

    if (site.runtime === 'android-jar') {
      const { data } = await jarBridgeService.callSpider(site, 'home', { filter });
      return {
        categories: normalizeCategories(data.class),
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        filters: normalizeFilters(data.filters),
      };
    }

    throw new Error(
      site.unavailableReason ||
        `站点 "${site.name}" (type=${site.type}) 暂不支持，当前支持 CatNode / JSON / XML / XBPQ / Python / JS(DRPY) / 远程 HTTP`,
    );
  }

  async category(
    siteKey: string,
    tid: string,
    page = 1,
    filter = false,
    extend: Record<string, string> = {},
  ): Promise<CategoryContent> {
    const site = this.requireSite(siteKey);

    if (site.type === 8 && site.catNodeApi) {
      const data = await this.callCatNode(site, 'category', {
        id: tid,
        page,
        filter,
        filters: extend,
      });
      return {
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        page: Number(data.page ?? page),
        pageCount: Number(data.pagecount ?? 1),
        total: Number(data.total ?? 0),
      };
    }

    if (site.type === 1) {
      const params: Record<string, string> = {
        ac: 'videolist',
        t: tid,
        pg: String(page),
        ...extend,
      };
      const data = await this.fetchJsonApi(site.api, params);
      return {
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        page: Number(data.page ?? page),
        pageCount: Number(data.pagecount ?? 1),
        total: Number(data.total ?? 0),
      };
    }

    if (site.type === 0 || site.runtime === 'cms-xml') {
      return cmsXmlCategory(site, tid, page, extend);
    }

    if (site.type === 4 || site.runtime === 'remote-http') {
      const params: Record<string, string> = {
        ac: 'detail',
        t: tid,
        pg: String(page),
      };
      if (Object.keys(extend).length > 0) {
        params.ext = Buffer.from(JSON.stringify(extend), 'utf8').toString('base64');
      }
      const data = await this.fetchRemoteSpider(site.api, params);
      return {
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        page: Number(data.page ?? page),
        pageCount: Number(data.pagecount ?? 1),
        total: Number(data.total ?? 0),
      };
    }

    if (site.runtime === 'xbpq') {
      return xbpqCategory(site, tid, page, extend);
    }

    if (site.runtime === 'python') {
      const data = await runPythonSpider(site, 'category', { tid, page, filter, extend });
      return {
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        page: Number(data.page ?? page),
        pageCount: Number(data.pagecount ?? 1),
        total: Number(data.total ?? 0),
      };
    }

    if (site.runtime === 'drpy-js') {
      const data = await runJsSpider(site, 'category', { tid, page, filter, extend });
      return {
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        page: Number(data.page ?? page),
        pageCount: Number(data.pagecount ?? 1),
        total: Number(data.total ?? 0),
      };
    }

    if (site.runtime === 'android-jar') {
      const { data } = await jarBridgeService.callSpider(site, 'category', { tid, page, filter, extend });
      return {
        videos: Array.isArray(data.list)
          ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
          : [],
        page: Number(data.page ?? page),
        pageCount: Number(data.pagecount ?? 1),
        total: Number(data.total ?? 0),
      };
    }

    throw new Error(site.unavailableReason || `站点 "${site.name}" (type=${site.type}) 暂不支持分类查询`);
  }

  async detail(
    siteKey: string,
    id: string,
    options?: { forceRefresh?: boolean; signal?: AbortSignal },
  ): Promise<VodInfo> {
    const cacheKey = `${siteKey}\u0000${id}`;
    if (!options?.forceRefresh) {
      const hit = this.detailCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.info;
      }
      if (!options?.signal) {
        const inFlight = this.detailInFlight.get(cacheKey);
        if (inFlight) return inFlight;
      }
    } else {
      this.detailCache.delete(cacheKey);
    }

    const work = this.detailUncached(siteKey, id, options?.signal)
      .then(info => {
        if (info.sources && info.sources.length > 0) {
          this.setDetailCache(cacheKey, info);
        }
        return info;
      })
      .finally(() => {
        if (this.detailInFlight.get(cacheKey) === work) {
          this.detailInFlight.delete(cacheKey);
        }
      });

    if (!options?.signal) {
      this.detailInFlight.set(cacheKey, work);
    }
    return work;
  }

  private async detailUncached(siteKey: string, id: string, signal?: AbortSignal): Promise<VodInfo> {
    if (siteKey === BUILTIN_PANSOU_SITE_KEY) {
      return pansouService.detail(id);
    }
    const site = this.requireSite(siteKey);

    if (site.type === 0 || site.runtime === 'cms-xml') {
      return cmsXmlDetail(site, id, signal);
    }

    if (site.runtime === 'xbpq') {
      return xbpqDetail(site, id, signal);
    }

    let list: Array<Record<string, unknown>> = [];
    if (site.type === 8 && site.catNodeApi) {
      const data = await this.callCatNode(site, 'detail', { id });
      list = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
    } else if (site.type === 1) {
      const data = await this.fetchJsonApi(site.api, { ac: 'detail', ids: id }, signal);
      list = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
    } else if (site.type === 4 || site.runtime === 'remote-http') {
      const data = await this.fetchRemoteSpider(site.api, { ac: 'detail', ids: id }, signal);
      list = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
    } else if (site.runtime === 'python') {
      const data = await runPythonSpider(site, 'detail', { id });
      list = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
    } else if (site.runtime === 'drpy-js') {
      const data = await runJsSpider(site, 'detail', { id });
      list = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
    } else if (site.runtime === 'android-jar') {
      const { data } = await jarBridgeService.callSpider(site, 'detail', { id });
      list = Array.isArray(data.list) ? (data.list as Array<Record<string, unknown>>) : [];
    } else {
      throw new Error(site.unavailableReason || `站点 "${site.name}" (type=${site.type}) 暂不支持详情查询`);
    }

    if (list.length === 0) {
      throw new Error('未找到该影片详情');
    }
    return normalizeVodInfo(list[0], site.key);
  }

  async search(
    siteKey: string,
    keyword: string,
    quick = false,
    page = 1,
    signal?: AbortSignal,
  ): Promise<MovieItem[]> {
    const site = this.requireSite(siteKey);

    if (site.type === 8 && site.catNodeApi) {
      const data = await this.callCatNode(site, 'search', { wd: keyword, quick, page });
      return Array.isArray(data.list)
        ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
        : [];
    }

    if (site.type === 1) {
      const data = await this.fetchJsonApi(
        site.api,
        { ac: 'videolist', wd: keyword, pg: String(page) },
        signal,
      );
      return Array.isArray(data.list)
        ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
        : [];
    }

    if (site.type === 0 || site.runtime === 'cms-xml') {
      return cmsXmlSearch(site, keyword, page, signal);
    }

    if (site.type === 4 || site.runtime === 'remote-http') {
      const data = await this.fetchRemoteSpider(
        site.api,
        {
          wd: keyword,
          quick: quick ? 'true' : 'false',
          pg: String(page),
        },
        signal,
      );
      return Array.isArray(data.list)
        ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
        : [];
    }

    if (site.runtime === 'xbpq') {
      return xbpqSearch(site, keyword, page, signal);
    }

    if (site.runtime === 'python') {
      const data = await runPythonSpider(site, 'search', { keyword, quick, page });
      return Array.isArray(data.list)
        ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
        : [];
    }

    if (site.runtime === 'drpy-js') {
      const data = await runJsSpider(site, 'search', { keyword, quick, page });
      return Array.isArray(data.list)
        ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
        : [];
    }

    if (site.runtime === 'android-jar') {
      const { data } = await jarBridgeService.callSpider(site, 'search', { keyword, quick, page });
      return Array.isArray(data.list)
        ? (data.list as Array<Record<string, unknown>>).map(v => normalizeMovieItem(v, site))
        : [];
    }

    return [];
  }

  getSearchableSites(): SiteBean[] {
    const disabled = new Set(store.getSitePrefs().disabledKeys);
    const jarReady = jarBridgeService.isReadyForSearch();
    return configService
      .getSites()
      .filter(s => {
        if (disabled.has(s.key) || s.searchable !== 1) return false;
        if (s.runtime === 'android-jar') return jarReady;
        return isSiteExecutable(s);
      });
  }

  getJarSearchableSites(): SiteBean[] {
    const disabled = new Set(store.getSitePrefs().disabledKeys);
    return configService
      .getSites()
      .filter(s => !disabled.has(s.key) && s.searchable === 1 && s.runtime === 'android-jar');
  }

  /**
   * 全部可执行且支持搜索的站点（含被禁用的备选/网盘/慢速站），供详情页按需「深度扩搜」临时调用
   */
  getAllExecutableSearchableSites(): SiteBean[] {
    const jarReady = jarBridgeService.isReadyForSearch();
    return configService
      .getSites()
      .filter(s => {
        if (s.searchable !== 1) return false;
        if (s.runtime === 'android-jar') return jarReady;
        return isSiteExecutable(s);
      });
  }

  async aggregateSearch(keyword: string, limitPerSite = 12): Promise<Array<{ siteKey: string; siteName: string; items: MovieItem[]; error?: string }>> {
    const searchable = siteHealthService.selectSearchSites(this.getSearchableSites()).sites;
    if (searchable.length === 0) return [];

    const results: Array<{ siteKey: string; siteName: string; items: MovieItem[]; error?: string }> = [];
    let cursor = 0;
    const concurrency = Math.min(20, searchable.length);

    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= searchable.length) return;
        const site = searchable[idx];
        try {
          const items = await Promise.race([
            this.search(site.key, keyword, true, 1),
            new Promise<MovieItem[]>((_, reject) =>
              setTimeout(() => reject(new Error('搜索超时')), 6_000),
            ),
          ]);
          if (items.length > 0) {
            results.push({
              siteKey: site.key,
              siteName: site.name,
              items: items.slice(0, limitPerSite),
            });
          }
        } catch {
          // 日常聚合搜索不修改站点健康度
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return results;
  }

  async play(
    siteKey: string,
    flag: string,
    id: string,
    options?: { forceRefresh?: boolean },
  ): Promise<PlayerContent> {
    if (siteKey === BUILTIN_PANSOU_SITE_KEY) {
      return pansouService.play(flag, id, options);
    }
    const site = this.requireSite(siteKey);

    // 苹果 CMS 直链本身 0 网络耗时，直接返回
    if (isCmsPlayback(site)) {
      return {
        url: id,
        parse: site.playerUrl ? 1 : 0,
        playUrl: site.playerUrl,
        flag,
        subs: [],
      };
    }

    const cacheKey = `${siteKey}\u0000${flag}\u0000${id}`;
    if (!options?.forceRefresh) {
      const hit = this.playCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.content;
      }
      const inFlight = this.playInFlight.get(cacheKey);
      if (inFlight) return inFlight;
    } else {
      this.playCache.delete(cacheKey);
    }

    const work = this.playUncached(site, flag, id, Boolean(options?.forceRefresh))
      .then(content => {
        if (this.playInFlight.get(cacheKey) === work && content.url && /^https?:\/\//i.test(content.url)) {
          this.setPlayCache(cacheKey, content);
        }
        return content;
      })
      .finally(() => {
        if (this.playInFlight.get(cacheKey) === work) {
          this.playInFlight.delete(cacheKey);
        }
      });

    this.playInFlight.set(cacheKey, work);
    return work;
  }

  private async playUncached(
    site: SiteBean,
    flag: string,
    id: string,
    forceRefresh: boolean,
  ): Promise<PlayerContent> {
    if (site.type === 8 && site.catNodeApi) {
      const data = await this.callCatNode(site, 'play', { flag, id });
      const baseURL = catNodeRuntime.baseURL ?? '';
      return this.normalizePlayResult(data, flag, u => u.replaceAll(DYNAMIC_HOST_PREFIX, baseURL));
    }

    if (site.type === 4 || site.runtime === 'remote-http') {
      const data = await this.fetchRemoteSpider(site.api, { play: id, flag });
      return this.normalizePlayResult(data, flag);
    }

    if (site.runtime === 'xbpq') {
      return xbpqPlay(site, flag, id);
    }

    if (site.runtime === 'python') {
      const data = await runPythonSpider(site, 'play', { flag, id });
      return this.normalizePlayResult(data, flag);
    }

    if (site.runtime === 'drpy-js') {
      const vipFlags = [
        'qiyi',
        'iqiyi',
        'qq',
        'youku',
        'mgtv',
        'bilibili',
        'sohu',
        'letv',
        'pptv',
        'migu',
      ];
      const data = await runJsSpider(site, 'play', { flag, id, flags: vipFlags });
      return this.normalizePlayResult(data, flag);
    }

    if (site.runtime === 'android-jar') {
      // 王二小新版 Wex / 饭太硬等加密 JAR 爬虫的夸克线路在无头模拟器内常依赖本地 Go/Java 多线程代理或独立扫码，
      // 识别到夸克分享载荷时直接复用 CatNode 配置中心的夸克 Cookie 转存并取公网高速直链（0 VPS 流量直连播放）
      const quarkPayload = parseQuarkSharePayload(id, flag);
      if (quarkPayload) {
        if (!quarkPanService.hasCookie()) {
          return {
            url: '',
            parse: 0,
            flag,
            message: '夸克网盘未配置，请先在网盘配置中心扫码登录夸克网盘',
            subs: [],
          };
        }
        try {
          return await quarkPanService.resolveShareToPlay(quarkPayload, flag, { forceRefresh });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[spider] 夸克网盘直连解析失败 (${site.name}/${flag}): ${msg}`);
          if (/授权已失效|未配置|分享链接已失效|容量不足/.test(msg)) {
            return {
              url: '',
              parse: 0,
              flag,
              message: msg,
              subs: [],
            };
          }
          // 其他未知异常再回退到 JAR 桥接尝试
        }
      }

      // 饭太硬等加密 JAR 爬虫的百度网盘（嘟嘟）线路在无头模拟器内无法弹扫码窗口，
      // 识别到百度分享 JSON 载荷时直接复用 CatNode 配置中心的百度 Cookie 转存并取高速直链
      const baiduPayload = parseBaiduSharePayload(id, flag);
      if (baiduPayload) {
        if (!baiduPanService.hasCookie()) {
          return {
            url: '',
            parse: 0,
            flag,
            message: '百度网盘未配置，请先在网盘配置中心扫码登录百度网盘',
            subs: [],
          };
        }
        try {
          return await baiduPanService.resolveShareToPlay(baiduPayload, flag, { forceRefresh });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[spider] 百度网盘直连解析失败 (${site.name}/${flag}): ${msg}`);
          if (/授权已失效|未配置|分享链接已失效|容量不足/.test(msg)) {
            return {
              url: '',
              parse: 0,
              flag,
              message: msg,
              subs: [],
            };
          }
          // 其他未知异常再回退到 JAR 桥接尝试
        }
      }

      const callJarPlay = async () => {
        const { data, bridgeUrl, proxyPort } = await jarBridgeService.callSpider(site, 'play', { flag, id });
        const localOrigin = `http://127.0.0.1:${proxyPort}`;
        const localhostOrigin = `http://localhost:${proxyPort}`;
        return this.normalizePlayResult(data, flag, u =>
          u
            .replaceAll(localOrigin, bridgeUrl)
            .replaceAll(localhostOrigin, bridgeUrl)
            .replace(/^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)(\/.*)?$/i, (_m, p: string, rest?: string) =>
              Number(p) === proxyPort
                ? `${bridgeUrl}${rest ?? ''}`
                : `${bridgeUrl}/emu-proxy/${p}${rest ?? '/'}`,
            ),
        );
      };

      let result: PlayerContent;
      let firstPlayErr: unknown = null;
      try {
        result = await callJarPlay();
      } catch (err) {
        firstPlayErr = err;
        result = {
          url: '',
          parse: 0,
          flag,
          message: err instanceof Error ? err.message : String(err),
          subs: [],
        };
      }
      if (
        !result.url &&
        (!result.message || !/授权已失效|未配置|分享链接已失效|容量不足|需要登录/.test(result.message))
      ) {
        // JAR 爬虫冷启动时（GoProxy 预热、站点 CDN 校验 Cookie、首页直入并发 detail/play 等），
        // 并发的 detail 与 play 可能竞态导致首调返回空地址或瞬态连接异常，等同站 detail 完成后自动重试一次。
        const pendingSiteDetails: Array<Promise<unknown>> = [];
        const prefix = `${site.key}\u0000`;
        for (const [k, p] of this.detailInFlight.entries()) {
          if (k.startsWith(prefix)) pendingSiteDetails.push(p.catch(() => {}));
        }
        if (pendingSiteDetails.length > 0) {
          await Promise.race([
            Promise.allSettled(pendingSiteDetails),
            new Promise(r => setTimeout(r, 8_000)),
          ]);
        } else {
          await new Promise(r => setTimeout(r, 800));
        }
        console.warn(
          `[spider] JAR 播放解析首次失败 (${site.name}/${flag}: ${result.message || '空地址'})，自动重试一次`,
        );
        try {
          result = await callJarPlay();
          firstPlayErr = null;
        } catch (retryErr) {
          console.warn(
            `[spider] JAR 播放解析重试失败 (${site.name}/${flag}): ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
          );
          if (firstPlayErr) throw retryErr;
        }
      }
      return result;
    }

    throw new Error(site.unavailableReason || `站点 "${site.name}" (type=${site.type}) 暂不支持解析播放地址`);
  }
}

export const spiderService = new SpiderService();
