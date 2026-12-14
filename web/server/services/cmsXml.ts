import type {
  CategoryContent,
  HomeContent,
  MovieCategory,
  MovieItem,
  SiteBean,
  VodInfo,
  VodPlayItem,
  VodPlaySource,
} from '../types.js';
import { BROWSER_UA } from './tvboxDecode.js';

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? decodeXmlEntities(m[1]) : '';
}

function parseXmlAttr(tagHead: string, attr: string): string {
  const re = new RegExp(`${attr}\\s*=\\s*["']([^"']*)["']`, 'i');
  const m = tagHead.match(re);
  return m ? decodeXmlEntities(m[1]) : '';
}

function parseXmlCategories(xml: string): MovieCategory[] {
  const out: MovieCategory[] = [];
  const re = /<ty\b([^>]*)>([\s\S]*?)<\/ty>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const id = parseXmlAttr(m[1], 'id');
    const name = decodeXmlEntities(m[2]);
    if (id && name) {
      out.push({ type_id: id, type_name: name });
    }
  }
  return out;
}

function parseXmlVideos(xml: string, site: SiteBean): MovieItem[] {
  const out: MovieItem[] = [];
  const re = /<video\b[^>]*>([\s\S]*?)<\/video>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const block = m[1];
    const vodId = extractTag(block, 'id');
    const vodName = extractTag(block, 'name');
    if (!vodId || !vodName) continue;
    out.push({
      vod_id: vodId,
      vod_name: vodName,
      vod_pic: extractTag(block, 'pic') || undefined,
      vod_remarks: extractTag(block, 'note') || undefined,
      vod_year: extractTag(block, 'year') || undefined,
      vod_area: extractTag(block, 'area') || undefined,
      vod_actor: extractTag(block, 'actor') || undefined,
      vod_director: extractTag(block, 'director') || undefined,
      vod_content: extractTag(block, 'des') || undefined,
      type_name: extractTag(block, 'type') || undefined,
      sourceKey: site.key,
      sourceName: site.name,
    });
  }
  return out;
}

function parseXmlPlaySources(block: string): VodPlaySource[] {
  const sources: VodPlaySource[] = [];
  const ddRe = /<dd\b([^>]*)>([\s\S]*?)<\/dd>/gi;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = ddRe.exec(block)) !== null) {
    idx++;
    const flag = parseXmlAttr(m[1], 'flag') || `线路 ${idx}`;
    const raw = decodeXmlEntities(m[2]);
    if (!raw) continue;
    const episodes: VodPlayItem[] = raw
      .split('#')
      .map(item => item.trim())
      .filter(Boolean)
      .map(item => {
        const dollarIdx = item.indexOf('$');
        if (dollarIdx < 0) return { name: '正片', url: item };
        return {
          name: item.slice(0, dollarIdx).trim() || '正片',
          url: item.slice(dollarIdx + 1).trim(),
        };
      })
      .filter(ep => ep.url.length > 0);
    if (episodes.length > 0) {
      sources.push({ flag, episodes });
    }
  }
  return sources;
}

async function fetchXmlText(
  baseUrl: string,
  params?: Record<string, string>,
  signal?: AbortSignal,
): Promise<string> {
  const url = new URL(baseUrl);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }
  }
  const timeoutSig = AbortSignal.timeout(20_000);
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA },
    signal: signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig,
  });
  if (!res.ok) {
    throw new Error(`XML 站点请求失败 (HTTP ${res.status})`);
  }
  return res.text();
}

export async function cmsXmlHome(site: SiteBean, signal?: AbortSignal): Promise<HomeContent> {
  const xml = await fetchXmlText(site.api, undefined, signal);
  const categories = parseXmlCategories(xml);
  const videos = parseXmlVideos(xml, site);
  return { categories, videos, filters: {} };
}

export async function cmsXmlCategory(
  site: SiteBean,
  tid: string,
  page: number,
  extend: Record<string, string> = {},
): Promise<CategoryContent> {
  const xml = await fetchXmlText(site.api, {
    ac: 'videolist',
    t: tid,
    pg: String(page),
    ...extend,
  });
  const listHead = xml.match(/<list\b([^>]*)>/i)?.[1] ?? '';
  const pageCount = Number(parseXmlAttr(listHead, 'pagecount')) || 1;
  const total = Number(parseXmlAttr(listHead, 'recordcount')) || 0;
  return {
    videos: parseXmlVideos(xml, site),
    page,
    pageCount,
    total,
  };
}

export async function cmsXmlDetail(
  site: SiteBean,
  id: string,
  signal?: AbortSignal,
): Promise<VodInfo> {
  const xml = await fetchXmlText(site.api, { ac: 'videolist', ids: id }, signal);
  const m = xml.match(/<video\b[^>]*>([\s\S]*?)<\/video>/i);
  if (!m) {
    throw new Error('XML 站点未找到该影片详情');
  }
  const block = m[1];
  return {
    vod_id: extractTag(block, 'id') || id,
    vod_name: extractTag(block, 'name') || '未知片名',
    vod_pic: extractTag(block, 'pic') || undefined,
    vod_year: extractTag(block, 'year') || undefined,
    vod_area: extractTag(block, 'area') || undefined,
    vod_actor: extractTag(block, 'actor') || undefined,
    vod_director: extractTag(block, 'director') || undefined,
    vod_content: extractTag(block, 'des') || undefined,
    vod_remarks: extractTag(block, 'note') || undefined,
    type_name: extractTag(block, 'type') || undefined,
    sources: parseXmlPlaySources(block),
    siteKey: site.key,
  };
}

export async function cmsXmlSearch(
  site: SiteBean,
  keyword: string,
  page = 1,
  signal?: AbortSignal,
): Promise<MovieItem[]> {
  const xml = await fetchXmlText(site.api, { wd: keyword, pg: String(page) }, signal);
  return parseXmlVideos(xml, site);
}
