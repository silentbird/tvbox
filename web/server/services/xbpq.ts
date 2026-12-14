import type {
  CategoryContent,
  HomeContent,
  MovieCategory,
  MovieItem,
  PlayerContent,
  SiteBean,
  VodInfo,
  VodPlayItem,
  VodPlaySource,
} from '../types.js';
import { BROWSER_UA, fetchAuthSafe, OKHTTP_UA, resolveRelativeUrl, tryParseLooseJson } from './tvboxDecode.js';

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const PC_UA = BROWSER_UA;
const UC_UA =
  'Mozilla/5.0 (Linux; U; Android 12; zh-cn; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 UCBrowser/15.5.0.1235 Mobile Safari/537.36';

type XbpqRule = Record<string, string | undefined>;

const parsedRuleCache = new Map<string, XbpqRule>();

function str(rule: XbpqRule, ...keys: string[]): string {
  for (const k of keys) {
    const v = rule[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return '';
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 将 XBPQ 分隔符（可能含 * 通配符）转为非贪婪正则
 */
function wildcardToRegexSource(pattern: string): string {
  return pattern.split('*').map(escapeRegExp).join('[\\s\\S]*?');
}

/**
 * 解析 XBPQ 后置修饰符，如: [替换:a>>b#c>>d][包含:foo][不包含:bar]
 */
function parseModifiers(expr: string): {
  core: string;
  replaces: Array<[string, string]>;
  includes: string[];
  excludes: string[];
} {
  let core = expr;
  const replaces: Array<[string, string]> = [];
  const includes: string[] = [];
  const excludes: string[] = [];

  const modRe = /\[(替换|包含|不包含|排序):([^\]]*)\]/g;
  core = core.replace(modRe, (_, kind: string, payload: string) => {
    if (kind === '替换') {
      for (const seg of payload.split('#')) {
        const idx = seg.indexOf('>>');
        if (idx >= 0) {
          const from = seg.slice(0, idx);
          const to = seg.slice(idx + 2);
          replaces.push([from, to === '空' ? '' : to]);
        }
      }
    } else if (kind === '包含') {
      includes.push(...payload.split('#').filter(Boolean));
    } else if (kind === '不包含') {
      excludes.push(...payload.split('#').filter(Boolean));
    }
    return '';
  });

  return { core, replaces, includes, excludes };
}

function applyReplaces(text: string, replaces: Array<[string, string]>): string {
  let out = text;
  for (const [from, to] of replaces) {
    if (!from) continue;
    out = out.split(from).join(to);
  }
  return out;
}

function passesFilter(text: string, includes: string[], excludes: string[]): boolean {
  if (includes.length > 0 && !includes.some(kw => text.includes(kw))) return false;
  if (excludes.length > 0 && excludes.some(kw => text.includes(kw))) return false;
  return true;
}

/**
 * 在 text 中按 `start&&end` 提取所有匹配片段（不含 start/end 本身）
 */
function extractBetweenAll(text: string, startPat: string, endPat: string): string[] {
  if (!startPat && !endPat) return [];
  if (!startPat) {
    const idx = text.indexOf(endPat);
    return idx >= 0 ? [text.slice(0, idx)] : [];
  }
  if (!endPat) {
    const idx = text.indexOf(startPat);
    return idx >= 0 ? [text.slice(idx + startPat.length)] : [];
  }

  // 无通配符时走快速扫描，性能好且不爆栈
  if (!startPat.includes('*') && !endPat.includes('*')) {
    const out: string[] = [];
    let pos = 0;
    while (pos < text.length) {
      const s = text.indexOf(startPat, pos);
      if (s < 0) break;
      const bodyStart = s + startPat.length;
      const e = text.indexOf(endPat, bodyStart);
      if (e < 0) break;
      out.push(text.slice(bodyStart, e));
      pos = e + endPat.length;
    }
    return out;
  }

  const re = new RegExp(
    `${wildcardToRegexSource(startPat)}([\\s\\S]*?)${wildcardToRegexSource(endPat)}`,
    'g',
  );
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push(m[1]);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

/**
 * 去掉 XBPQ 的场景前缀（如 `默认--...`、`主页--...`、`分类--...`、`搜索--...`）
 */
function resolveScopedAlternatives(rawRule: string, scopeKind: 'default' | 'search'): string[] {
  const alts = rawRule.split('||');
  const preferred: string[] = [];
  const fallback: string[] = [];
  for (const raw of alts) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const prefixMatch = trimmed.match(/^(默认|主页|分类|搜索)--([\s\S]+)$/);
    if (prefixMatch) {
      const tag = prefixMatch[1];
      const expr = prefixMatch[2];
      if (scopeKind === 'search' && tag === '搜索') {
        preferred.push(expr);
      } else if (scopeKind === 'default' && (tag === '默认' || tag === '主页' || tag === '分类')) {
        preferred.push(expr);
      } else {
        fallback.push(expr);
      }
    } else {
      preferred.push(trimmed);
    }
  }
  return [...preferred, ...fallback];
}

/**
 * 提取单个字符串值，支持：
 * - `||` 多候选回退（含 `默认--` / `搜索--` 场景前缀）
 * - `+` 多段拼接（既支持字面量前缀/后缀，如 `/voddetail/+&&"` 或 `✨+<span>&&</`）
 * - `[替换:a>>b]` 后置替换
 */
function evalSingleRule(text: string, rawRule: string, scopeKind: 'default' | 'search' = 'default'): string {
  if (!rawRule) return '';
  const alternatives = resolveScopedAlternatives(rawRule, scopeKind);
  for (const alt of alternatives) {
    const { core, replaces, includes, excludes } = parseModifiers(alt);
    if (!core) continue;

    let value = '';
    if (core.includes('&&')) {
      // 支持如 `prefix+start&&end+suffix` 或 `a&&b+c&&d`
      const parts = core.split('+');
      let anyMatched = false;
      const pieces: string[] = [];
      for (const part of parts) {
        if (part.includes('&&')) {
          const [s, e] = part.split('&&');
          const matches = extractBetweenAll(text, s, e);
          if (matches.length > 0) {
            anyMatched = true;
            pieces.push(matches[0]);
          }
        } else {
          pieces.push(part);
        }
      }
      if (!anyMatched) continue;
      value = pieces.join('');
    } else {
      // 纯字面量
      value = core;
    }

    value = applyReplaces(value, replaces);
    if (!passesFilter(value, includes, excludes)) continue;
    if (value.trim()) return value.trim();
  }
  return '';
}

const DEFAULT_XBPQ_ARRAY_FALLBACK =
  'lazyload"&&</a>||module-poster-item"&&</a>||module-item-pic&&module-item"||stui-vodlist__box&&</li>||myui-vodlist__box&&</li>';

/**
 * 按 XBPQ 数组规则提取列表片段（支持 `二次截取`、`&&`、`||`、`默认--`/`搜索--`、`[替换/包含/不包含]`）
 */
function evalArrayRule(
  text: string,
  arrayRule: string,
  subCutRule?: string,
  scopeKind: 'default' | 'search' = 'default',
): string[] {
  let scope = text;
  if (subCutRule) {
    const subCut = evalSingleRule(text, subCutRule, scopeKind);
    if (subCut) scope = subCut;
  }
  const effectiveRule = arrayRule || DEFAULT_XBPQ_ARRAY_FALLBACK;

  for (const alt of resolveScopedAlternatives(effectiveRule, scopeKind)) {
    const { core, replaces, includes, excludes } = parseModifiers(alt);
    if (!core.includes('&&')) continue;
    const [s, e] = core.split('&&');
    const targetScope = replaces.length > 0 ? applyReplaces(scope, replaces) : scope;
    const matches = extractBetweenAll(targetScope, s, e).filter(item =>
      passesFilter(item, includes, excludes),
    );
    if (matches.length > 0) return matches;
  }
  return [];
}

function parseRequestHeaders(raw: string | undefined, baseUrl?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': MOBILE_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };
  if (baseUrl) {
    try {
      headers.Referer = new URL(baseUrl).origin + '/';
    } catch {
      // ignore
    }
  }
  if (!raw) return headers;

  const trimmed = raw.trim();
  if (trimmed === '手机' || trimmed === 'MOBILE_UA') {
    headers['User-Agent'] = MOBILE_UA;
    return headers;
  }
  if (trimmed === '电脑' || trimmed === 'PC_UA') {
    headers['User-Agent'] = PC_UA;
    return headers;
  }

  for (const pair of trimmed.split('#')) {
    const sep = pair.indexOf('$');
    if (sep <= 0) continue;
    const k = pair.slice(0, sep).trim();
    let v = pair.slice(sep + 1).trim();
    if (v === 'MOBILE_UA') v = MOBILE_UA;
    else if (v === 'PC_UA') v = PC_UA;
    else if (v === 'UC_UA') v = UC_UA;
    else if (v === 'OKHTTP_UA') v = OKHTTP_UA;
    if (k && v) headers[k] = v;
  }
  return headers;
}

async function fetchHtml(
  url: string,
  rule: XbpqRule,
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
): Promise<string> {
  const headers = {
    ...parseRequestHeaders(str(rule, '请求头', 'ua'), url),
    ...(extraHeaders ?? {}),
  };
  const timeoutSig = AbortSignal.timeout(18_000);
  const res = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: signal ? AbortSignal.any([timeoutSig, signal]) : timeoutSig,
  });
  if (!res.ok) {
    throw new Error(`XBPQ 页面请求失败 (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const charset = str(rule, '编码').toLowerCase();
  if (charset && charset !== 'utf-8' && charset !== 'utf8') {
    try {
      return new TextDecoder(charset).decode(buf);
    } catch {
      // fallback utf8
    }
  }
  return buf.toString('utf8');
}

function resolveUrlMaybe(raw: string, prefix: string, suffix: string, baseUrl: string): string {
  const cleaned = decodeHtmlEntities(raw).trim();
  if (!cleaned) return '';
  let combined = cleaned;
  if (prefix && !combined.startsWith('http://') && !combined.startsWith('https://') && !combined.startsWith(prefix)) {
    combined = `${prefix}${combined}`;
  }
  if (suffix && !combined.endsWith(suffix)) {
    combined = `${combined}${suffix}`;
  }
  if (combined.startsWith('//')) return `https:${combined}`;
  if (/^https?:\/\//i.test(combined)) return combined;
  try {
    return new URL(combined, baseUrl).toString();
  } catch {
    return combined;
  }
}

async function loadRule(site: SiteBean): Promise<XbpqRule> {
  const cacheKey = `${site.key}:${site.ext?.slice(0, 80) ?? ''}`;
  const hit = parsedRuleCache.get(cacheKey);
  if (hit) return hit;

  const rawExt = (site.ext ?? '').trim();
  if (!rawExt) {
    throw new Error(`XBPQ 站点 "${site.name}" 缺少规则配置`);
  }

  let parsed = tryParseLooseJson(rawExt);
  if (!parsed && (/^https?:\/\//i.test(rawExt) || rawExt.startsWith('./') || rawExt.startsWith('/'))) {
    const targetUrl = site.sourceUrl ? resolveRelativeUrl(rawExt, site.sourceUrl) : rawExt;
    const { res, text } = await fetchAuthSafe(targetUrl, { ua: OKHTTP_UA, timeoutMs: 12_000 });
    if (!res.ok) {
      throw new Error(`拉取 XBPQ 规则失败 (HTTP ${res.status})`);
    }
    parsed = tryParseLooseJson(text);
  }

  if (!parsed) {
    throw new Error(`XBPQ 站点 "${site.name}" 规则不是有效 JSON`);
  }

  const rule: XbpqRule = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === 'string') rule[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') rule[k] = String(v);
  }
  parsedRuleCache.set(cacheKey, rule);
  return rule;
}

function parseCardsFromHtml(
  html: string,
  rule: XbpqRule,
  site: SiteBean,
  baseUrl: string,
  isSearch = false,
): MovieItem[] {
  const subCut = isSearch ? str(rule, '搜索二次截取', '二次截取') : str(rule, '二次截取');
  const arrRule = isSearch ? str(rule, '搜索数组', '数组') : str(rule, '数组');
  const titleRule = isSearch ? str(rule, '搜索标题', '标题') : str(rule, '标题');
  const picRule = isSearch ? str(rule, '搜索图片', '图片') : str(rule, '图片');
  const picPrefix = isSearch ? str(rule, '搜索图片前缀', '图片前缀') : str(rule, '图片前缀');
  const subRule = isSearch ? str(rule, '搜索副标题', '副标题') : str(rule, '副标题');
  const linkRule = isSearch ? str(rule, '搜索链接', '链接') : str(rule, '链接');
  const linkPrefix = isSearch ? str(rule, '搜索链接前缀', '链接前缀') : str(rule, '链接前缀');
  const linkSuffix = isSearch ? str(rule, '搜索链接后缀', '链接后缀') : str(rule, '链接后缀');

  const scopeKind = isSearch ? 'search' : 'default';
  const items = evalArrayRule(html, arrRule, subCut, scopeKind);
  const videos: MovieItem[] = [];
  const seen = new Set<string>();

  for (const block of items) {
    const rawLink = linkRule
      ? evalSingleRule(block, linkRule, scopeKind)
      : evalSingleRule(block, 'href="&&"', scopeKind);
    const link = resolveUrlMaybe(rawLink, linkPrefix, linkSuffix, baseUrl);
    const rawTitle = titleRule
      ? evalSingleRule(block, titleRule, scopeKind)
      : evalSingleRule(block, 'title="&&"||alt="&&"', scopeKind);
    const title = stripHtmlTags(rawTitle);
    if (!link || !title) continue;
    if (seen.has(link)) continue;
    seen.add(link);

    const rawPic = picRule
      ? evalSingleRule(block, picRule, scopeKind)
      : evalSingleRule(block, 'data-original="&&"||data-src="&&"||src="&&"', scopeKind);
    const pic = resolveUrlMaybe(rawPic, picPrefix, '', baseUrl);
    const remarks = subRule ? stripHtmlTags(evalSingleRule(block, subRule, scopeKind)) : undefined;

    videos.push({
      vod_id: link,
      vod_name: title,
      vod_pic: pic || undefined,
      vod_remarks: remarks || undefined,
      sourceKey: site.key,
      sourceName: site.name,
    });
  }

  return videos;
}

function parseCategories(html: string, rule: XbpqRule): MovieCategory[] {
  const staticCat = str(rule, '分类');
  if (staticCat) {
    const cats: MovieCategory[] = [];
    for (const seg of staticCat.split('#')) {
      const idx = seg.indexOf('$');
      if (idx > 0) {
        const name = seg.slice(0, idx).trim();
        const id = seg.slice(idx + 1).trim();
        if (name && id) cats.push({ type_id: id, type_name: name });
      }
    }
    if (cats.length > 0) return cats;
  }

  const catArrRule = str(rule, '分类数组');
  if (catArrRule) {
    const blocks = evalArrayRule(html, catArrRule, str(rule, '分类二次截取'));
    const catTitleRule = str(rule, '分类标题') || '>&&<';
    const catIdRule = str(rule, '分类ID') || 'href="&&"';
    const cats: MovieCategory[] = [];
    for (const b of blocks) {
      const name = stripHtmlTags(evalSingleRule(b, catTitleRule));
      const id = evalSingleRule(b, catIdRule).trim();
      if (name && id) cats.push({ type_id: id, type_name: name });
    }
    if (cats.length > 0) return cats;
  }

  return [{ type_id: 'home', type_name: '首页推荐' }];
}

function buildCategoryUrl(
  rule: XbpqRule,
  tid: string,
  page: number,
  extend: Record<string, string>,
): string {
  const homeUrl = str(rule, '主页url', '主页URL');
  let tpl = str(rule, '分类url', '分类URL');
  if (!tpl || tid === 'home') {
    return homeUrl;
  }

  // 支持 `[firstPage=...]` 第一页特殊模板
  const fpMatch = tpl.match(/\[firstPage=([^\]]+)\]/);
  if (fpMatch) {
    if (page <= 1) {
      tpl = fpMatch[1];
    } else {
      tpl = tpl.replace(fpMatch[0], '');
    }
  }

  // 去掉可选 `;;` 附带参数
  tpl = tpl.split(';;')[0];

  return tpl
    .replaceAll('{cateId}', encodeURIComponent(tid))
    .replaceAll('{catePg}', String(page))
    .replaceAll('{area}', encodeURIComponent(extend.area ?? ''))
    .replaceAll('{by}', encodeURIComponent(extend.by ?? ''))
    .replaceAll('{class}', encodeURIComponent(extend.class ?? ''))
    .replaceAll('{lang}', encodeURIComponent(extend.lang ?? ''))
    .replaceAll('{year}', encodeURIComponent(extend.year ?? ''))
    .replaceAll('{letter}', encodeURIComponent(extend.letter ?? ''));
}

function tryExtractMacCmsPlayerUrl(html: string): { url: string; parse: number } | null {
  // 匹配苹果 CMS 标准 var player_aaaa = {...} / player_data = {...}
  const m = html.match(/var\s+player_[a-zA-Z0-9_]+\s*=\s*(\{[\s\S]*?\})\s*(?:;|<\/script>)/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[1]) as { url?: string; encrypt?: number | string };
    let url = String(obj.url ?? '').trim();
    if (!url) return null;
    const encrypt = Number(obj.encrypt ?? 0);
    if (encrypt === 1) {
      url = decodeURIComponent(url);
    } else if (encrypt === 2) {
      url = decodeURIComponent(Buffer.from(url, 'base64').toString('utf8'));
    }
    url = url.replace(/\\\//g, '/');
    const isDirect = /\.(m3u8|mp4|flv|mkv|ts)(\?|$)/i.test(url);
    return { url, parse: isDirect ? 0 : 1 };
  } catch {
    return null;
  }
}

export async function xbpqHome(site: SiteBean, signal?: AbortSignal): Promise<HomeContent> {
  const rule = await loadRule(site);
  const homeUrl = str(rule, '主页url', '主页URL');
  if (!homeUrl) {
    throw new Error(`XBPQ 站点 "${site.name}" 缺少主页url`);
  }
  const html = await fetchHtml(homeUrl, rule, undefined, signal);
  const categories = parseCategories(html, rule);
  const videos = parseCardsFromHtml(html, rule, site, homeUrl, false);
  return { categories, videos, filters: {} };
}

export async function xbpqCategory(
  site: SiteBean,
  tid: string,
  page: number,
  extend: Record<string, string> = {},
): Promise<CategoryContent> {
  const rule = await loadRule(site);
  const url = buildCategoryUrl(rule, tid, page, extend);
  if (!url) {
    throw new Error(`XBPQ 站点 "${site.name}" 无法构建分类 URL`);
  }
  const html = await fetchHtml(url, rule);
  const videos = parseCardsFromHtml(html, rule, site, url, false);
  return {
    videos,
    page,
    pageCount: videos.length > 0 ? page + 1 : page,
    total: videos.length,
  };
}

export async function xbpqDetail(
  site: SiteBean,
  id: string,
  signal?: AbortSignal,
): Promise<VodInfo> {
  const rule = await loadRule(site);
  const homeUrl = str(rule, '主页url', '主页URL');
  const detailUrl = resolveUrlMaybe(id, '', '', homeUrl || id);
  const html = await fetchHtml(detailUrl, rule, undefined, signal);

  // 线路标题列表
  const lineArrRule = str(rule, '线路数组');
  const lineTitleRule = str(rule, '线路标题');
  const lineNames: string[] = [];
  if (lineArrRule) {
    const lineBlocks = evalArrayRule(html, lineArrRule, str(rule, '线路二次截取'));
    for (const lb of lineBlocks) {
      const name = stripHtmlTags(lineTitleRule ? evalSingleRule(lb, lineTitleRule) : lb);
      if (name) lineNames.push(name);
    }
  }

  // 播放列表数组
  const playArrRule = str(rule, '播放数组');
  const playItemRule = str(rule, '播放列表') || '<a&&/a>';
  const playTitleRule = str(rule, '播放标题') || '>&&<';
  const playLinkRule = str(rule, '播放链接') || 'href="&&"';
  const playLinkPrefix = str(rule, '播放链接前缀');
  const playLinkSuffix = str(rule, '播放链接后缀');

  const playGroups = playArrRule
    ? evalArrayRule(html, playArrRule, str(rule, '播放二次截取'))
    : [html];

  const sources: VodPlaySource[] = [];
  playGroups.forEach((groupHtml, idx) => {
    const rawItems = evalArrayRule(groupHtml, playItemRule);
    const episodes: VodPlayItem[] = [];
    for (const itemHtml of rawItems) {
      const epName = stripHtmlTags(evalSingleRule(itemHtml, playTitleRule)) || `第${episodes.length + 1}集`;
      const rawUrl = evalSingleRule(itemHtml, playLinkRule);
      const epUrl = resolveUrlMaybe(rawUrl, playLinkPrefix, playLinkSuffix, detailUrl);
      if (epUrl) {
        episodes.push({ name: epName, url: epUrl });
      }
    }
    if (episodes.length > 0) {
      sources.push({
        flag: lineNames[idx] || `线路 ${idx + 1}`,
        episodes,
      });
    }
  });

  const vodName =
    stripHtmlTags(
      evalSingleRule(html, str(rule, '影片名称') || '<h1*>&&</h1>||<title*>&&</title>'),
    ) || '未知片名';
  const vodPic = resolveUrlMaybe(
    evalSingleRule(html, str(rule, '影片图片', '图片')),
    str(rule, '图片前缀'),
    '',
    detailUrl,
  );
  const vodContent = stripHtmlTags(evalSingleRule(html, str(rule, '简介')));
  const vodDirector = stripHtmlTags(evalSingleRule(html, str(rule, '导演')));
  const vodActor = stripHtmlTags(evalSingleRule(html, str(rule, '主演')));
  const vodYear = stripHtmlTags(evalSingleRule(html, str(rule, '影片年代', '年代')));
  const vodArea = stripHtmlTags(evalSingleRule(html, str(rule, '影片地区', '地区')));
  const vodRemarks = stripHtmlTags(evalSingleRule(html, str(rule, '影片状态', '状态')));
  const typeName = stripHtmlTags(evalSingleRule(html, str(rule, '影片类型', '类型')));

  return {
    vod_id: id,
    vod_name: vodName,
    vod_pic: vodPic || undefined,
    vod_year: vodYear || undefined,
    vod_area: vodArea || undefined,
    vod_actor: vodActor || undefined,
    vod_director: vodDirector || undefined,
    vod_content: vodContent || undefined,
    vod_remarks: vodRemarks || undefined,
    type_name: typeName || undefined,
    sources,
    siteKey: site.key,
  };
}

export async function xbpqSearch(
  site: SiteBean,
  keyword: string,
  page = 1,
  signal?: AbortSignal,
): Promise<MovieItem[]> {
  const rule = await loadRule(site);
  const homeUrl = str(rule, '主页url', '主页URL');
  const searchMode = str(rule, '搜索模式');
  let searchUrl = str(rule, '搜索url', '搜索URL');

  // 搜索模式=0 默认走苹果 CMS suggest JSON 接口
  if (!searchUrl && homeUrl && searchMode === '0') {
    const origin = new URL(homeUrl).origin;
    searchUrl = `${origin}/index.php/ajax/suggest?mid=1&wd={wd}&limit=30`;
  }
  if (!searchUrl) return [];

  const targetUrl = searchUrl
    .split(';;')[0]
    .replaceAll('{wd}', encodeURIComponent(keyword))
    .replaceAll('{pg}', String(page));

  const html = await fetchHtml(targetUrl, rule, undefined, signal);

  // 自动识别 JSON suggest 响应
  const trimmed = html.trim();
  if (trimmed.startsWith('{') && trimmed.includes('"list"')) {
    try {
      const json = JSON.parse(trimmed) as {
        url?: string;
        list?: Array<{ id?: string | number; name?: string; pic?: string }>;
      };
      if (Array.isArray(json.list)) {
        const origin = new URL(targetUrl).origin;
        const linkPrefix = str(rule, '搜索链接前缀', '链接前缀') || `${origin}/voddetail/`;
        const linkSuffix = str(rule, '搜索链接后缀', '链接后缀') || '.html';
        return json.list
          .filter(it => it.id != null && it.name)
          .map(it => ({
            vod_id: resolveUrlMaybe(String(it.id), linkPrefix, linkSuffix, targetUrl),
            vod_name: String(it.name),
            vod_pic: it.pic ? resolveUrlMaybe(it.pic, str(rule, '图片前缀'), '', targetUrl) : undefined,
            sourceKey: site.key,
            sourceName: site.name,
          }));
      }
    } catch {
      // fall through to HTML parsing
    }
  }

  return parseCardsFromHtml(html, rule, site, targetUrl, true);
}

export async function xbpqPlay(site: SiteBean, flag: string, id: string): Promise<PlayerContent> {
  const rule = await loadRule(site);
  const homeUrl = str(rule, '主页url', '主页URL');
  const playUrl = resolveUrlMaybe(id, '', '', homeUrl || id);
  const headers = parseRequestHeaders(str(rule, '请求头', 'ua'), playUrl);

  // 1) 已是直链或声明直接播放
  if (str(rule, '直接播放') === '1' || /\.(m3u8|mp4|flv|mkv|ts)(\?|$)/i.test(playUrl)) {
    return {
      url: playUrl,
      header: headers,
      parse: 0,
      flag,
      subs: [],
    };
  }

  // 2) 拉取播放页并提取真实媒体地址
  const html = await fetchHtml(playUrl, rule);
  const jumpRule = str(rule, '跳转播放链接');
  if (jumpRule) {
    let extracted = evalSingleRule(html, jumpRule).replace(/\\\//g, '/').trim();
    if (extracted) {
      if (/^%[0-9a-f]{2}/i.test(extracted) || extracted.includes('%3A%2F%2F')) {
        try {
          extracted = decodeURIComponent(extracted);
        } catch {
          // ignore
        }
      }
      const resolved = resolveUrlMaybe(extracted, '', '', playUrl);
      const isDirect = /\.(m3u8|mp4|flv|mkv|ts)(\?|$)/i.test(resolved);
      return {
        url: resolved,
        header: headers,
        parse: isDirect || str(rule, '免嗅') === '1' ? 0 : 1,
        flag,
        subs: [],
      };
    }
  }

  // 3) 自动解析苹果 CMS var player_aaaa = {...}
  const macCms = tryExtractMacCmsPlayerUrl(html);
  if (macCms) {
    return {
      url: macCms.url,
      header: headers,
      parse: macCms.parse,
      flag,
      subs: [],
    };
  }

  // 4) 兜底正则嗅探页面中的直链 .m3u8 / .mp4
  const directMatch = html.match(/https?:\\?\/\\?\/[^"'\s<>\\]+\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/i);
  if (directMatch) {
    return {
      url: directMatch[0].replace(/\\\//g, '/'),
      header: headers,
      parse: 0,
      flag,
      subs: [],
    };
  }

  // 5) 返回原播放页，交由已配置的 parses 解析接口尝试解析
  return {
    url: playUrl,
    header: headers,
    parse: 1,
    flag,
    subs: [],
  };
}
