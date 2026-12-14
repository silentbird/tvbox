import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ConfigSnapshot,
  ConfigSummary,
  ParseBean,
  SiteBean,
  SiteRuntime,
  SubscriptionSource,
} from '../types.js';
import { catNodeRuntime } from './catnode.js';
import type { DiscoveredTvboxLive } from './live/iptvTypes.js';
import { store } from './store.js';
import {
  decodeTvboxConfig,
  fetchAuthSafe,
  fetchTvboxResource,
  isCatNodeBundle,
  isConfigCenterHTML,
  normalizeEndpointKey,
  OKHTTP_UA,
  parseTvboxLivesList,
  resolveRelativeUrl,
  tryParseLooseJson,
} from './tvboxDecode.js';

interface CachedSubscriptionPayload {
  id: string;
  url: string;
  name: string;
  sourceType: 'catnode' | 'json' | 'config-center' | 'multi-repo' | 'unknown';
  syncedAt: number;
  sites: SiteBean[];
  parses: ParseBean[];
  lives?: Array<{ name: string; url: string; epgUrl?: string; ua?: string }>;
  /** 若为多仓配置，记录仓内子链接列表 */
  repoUrls?: Array<{ name: string; url: string }>;
}

interface UnifiedPoolDiskFile {
  schemaVersion: number;
  updatedAt: number;
  bySubscription: Record<string, CachedSubscriptionPayload>;
  unifiedSites: SiteBean[];
  unifiedParses: ParseBean[];
  dedupRemovedCount: number;
}

const UNIFIED_FILE = path.join(store.dataDir, 'unified-sources.json');
const UNIFIED_SCHEMA_VERSION = 2;

const GITHUB_PROXY_PREFIX_RE =
  /^https?:\/\/(?:gh-?proxy\.(?:com|net|org)|mirror\.ghproxy\.com|ghfast\.top|ghp\.ci|git\.yylx\.win|gh\.con\.sh|gh\.ddlc\.top|cors\.isteed\.cc)\//i;

const GENERIC_DRPY_LOADER_RE = /(?:^|\/)drpy2?(?:\.min)?\.m?js(?:$|\?)/i;

const JAR_EXT_NOISE_KEYS = new Set([
  'token',
  'alitoken',
  'quarkcookie',
  'uccookie',
  'cookie',
  'cookies',
  'cloud-drive',
  'clouddrive',
  'filter',
  'danmu',
  'proxy',
  'from',
  'thread',
  'timeout',
  'ua',
  'headers',
  'searchable',
  'changeable',
  'box',
]);

/** 剥离 GitHub 加速镜像前缀，并将 jsdelivr/jsdmirror/raw.githubusercontent 归一化到同一 canonical 地址 */
function stripMirrorUrl(raw: string): string {
  let u = raw.trim();
  if (!u) return '';
  for (let i = 0; i < 3; i += 1) {
    const stripped = u.replace(GITHUB_PROXY_PREFIX_RE, '');
    if (stripped === u) break;
    u = stripped;
    if (!/^https?:\/\//i.test(u) && /^(?:raw\.|github\.|gist\.|gitlab\.|cdn\.)/i.test(u)) {
      u = `https://${u}`;
    }
  }
  const jsdMatch = u.match(
    /^https?:\/\/(?:(?:cdn|fastly|gcore)\.jsdelivr\.net|cdn\.jsdmirror\.com)\/gh\/([^/]+)\/([^/@]+)(?:@[^/]+)?\/(.+)$/i,
  );
  if (jsdMatch) {
    return `gh://${jsdMatch[1].toLowerCase()}/${jsdMatch[2].toLowerCase()}/${jsdMatch[3].replace(/\/+$/, '').toLowerCase()}`;
  }
  const rawGhMatch = u.match(
    /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/(?:refs\/heads\/)?[^/]+\/(.+)$/i,
  );
  if (rawGhMatch) {
    return `gh://${rawGhMatch[1].toLowerCase()}/${rawGhMatch[2].toLowerCase()}/${rawGhMatch[3].replace(/\/+$/, '').toLowerCase()}`;
  }
  try {
    const parsed = new URL(u);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const p = decodeURIComponent(parsed.pathname).replace(/\/+$/, '').toLowerCase();
    const qs = parsed.searchParams.toString();
    return `${host}${p}${qs ? `?${qs}` : ''}`;
  } catch {
    return u.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').toLowerCase();
  }
}

/** CMS JSON/XML 接口强归一化：忽略协议、www.、/from/xxx、/at/json、?ac=list 等纯过滤参数 */
function normalizeCmsEndpoint(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const port = u.port && u.port !== '80' && u.port !== '443' ? `:${u.port}` : '';
    const pathname = u.pathname
      .toLowerCase()
      .replace(/\/from\/[^/]+/g, '')
      .replace(/\/at\/[^/]+/g, '')
      .replace(/\/+$/, '');
    // 移除常见无语义参数 ac=list / ac=videolist
    const keepParams: string[] = [];
    for (const [k, v] of u.searchParams.entries()) {
      const kl = k.toLowerCase();
      if (kl === 'ac' && (v === 'list' || v === 'videolist' || v === 'detail')) continue;
      keepParams.push(`${kl}=${v}`);
    }
    keepParams.sort();
    return `${host}${port}${pathname}${keepParams.length > 0 ? `?${keepParams.join('&')}` : ''}`;
  } catch {
    return normalizeEndpointKey(trimmed);
  }
}

function tryDecodeBase64Json(raw: string): Record<string, unknown> | null {
  const s = raw.trim();
  if (!s || s.length > 16384 || !/^[A-Za-z0-9+/=_-]+$/.test(s)) return null;
  if (!s.startsWith('eyJ') && !s.startsWith('ew')) return null;
  try {
    const decoded = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return tryParseLooseJson(decoded);
  } catch {
    return null;
  }
}

function canonicalizeSemanticJson(obj: Record<string, unknown>): string {
  const entries: Array<[string, unknown]> = [];
  for (const [k, v] of Object.entries(obj)) {
    if (JAR_EXT_NOISE_KEYS.has(k.toLowerCase())) continue;
    if (v == null || v === '') continue;
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (!trimmed) continue;
      entries.push([k.toLowerCase(), /^https?:\/\//i.test(trimmed) ? stripMirrorUrl(trimmed) : trimmed.toLowerCase()]);
    } else if (Array.isArray(v)) {
      const normArr = v
        .map(item =>
          typeof item === 'string' && /^https?:\/\//i.test(item.trim())
            ? stripMirrorUrl(item)
            : String(item ?? '').trim().toLowerCase(),
        )
        .filter(Boolean)
        .sort();
      if (normArr.length > 0) entries.push([k.toLowerCase(), normArr]);
    } else if (typeof v === 'object') {
      const nested = canonicalizeSemanticJson(v as Record<string, unknown>);
      if (nested) entries.push([k.toLowerCase(), nested]);
    } else {
      entries.push([k.toLowerCase(), v]);
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return entries.length > 0 ? JSON.stringify(entries) : '';
}

function normalizeJarExt(ext: string | undefined): string {
  const raw = (ext ?? '').trim();
  if (!raw) return '';

  // 1) Base64 编码的 JSON 或明文 JSON：剥离 token/filter/proxy/danmu 等噪音字段
  const jsonObj = tryDecodeBase64Json(raw) ?? (raw.startsWith('{') ? tryParseLooseJson(raw) : null);
  if (jsonObj) {
    return canonicalizeSemanticJson(jsonObj);
  }

  // 2) $$$ 分隔的多段参数（常见于玩偶/网盘类：token$$$siteUrl$$$proxy$$$1$$$filter.json）
  if (raw.includes('$$$')) {
    const meaningful = raw
      .split('$$$')
      .map(seg => seg.trim())
      .filter(seg => {
        if (!seg) return false;
        const low = seg.toLowerCase();
        if (low === 'null' || low === '0' || low === '1' || low === 'proxy' || low === 'noproxy' || low === '弹') {
          return false;
        }
        if (/token\.(?:txt|json)/i.test(low) || /127\.0\.0\.1:9978/i.test(low)) return false;
        if (/^\.?\/[^/]*\.json$/i.test(low) || /\/(?:lib|conf|dm)\/[^/]+\.json$/i.test(low)) return false;
        return true;
      })
      .map(seg => (/^https?:\/\//i.test(seg) ? stripMirrorUrl(seg) : seg.toLowerCase()));
    return meaningful.join('|');
  }

  // 3) 单一 URL 或本机 token 路径
  if (/127\.0\.0\.1:9978|token\.(?:txt|json)/i.test(raw)) return '';
  if (/^https?:\/\//i.test(raw)) return stripMirrorUrl(raw);
  return raw.toLowerCase();
}

function normalizeJarIdentity(jar: string | undefined): string {
  if (!jar) return '';
  const clean = jar.split(';')[0]?.trim() ?? '';
  if (!clean) return '';
  return stripMirrorUrl(clean);
}

function normalizeHostOnly(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const port = u.port && u.port !== '80' && u.port !== '443' ? `:${u.port}` : '';
    return `${host}${port}`;
  } catch {
    return normalizeEndpointKey(rawUrl);
  }
}

export function normalizeConfigUrl(raw: string): string {
  let url = raw.trim();
  if (!url) return '';
  const pkIdx = url.indexOf(';pk;');
  const pkSuffix = pkIdx >= 0 ? url.slice(pkIdx) : '';
  if (pkIdx >= 0) {
    url = url.slice(0, pkIdx).trim();
  }
  if (!/^https?:\/\//i.test(url)) {
    url = `https://${url}`;
  }
  if (url.toLowerCase().endsWith('.js.md5')) {
    url = url.slice(0, -4);
  }
  return `${url}${pkSuffix}`;
}

export function isSiteExecutable(site: SiteBean): boolean {
  if (site.runtime === 'android-jar') {
    return store.getJarBridgeSettings().enabled;
  }
  if (typeof site.executable === 'boolean') return site.executable;
  if (site.type === 8) return Boolean(site.catNodeApi) && site.websiteBundleType !== 4;
  if (site.type === 1 || site.type === 0 || site.type === 4) return true;
  if (site.runtime === 'xbpq' || site.runtime === 'python' || site.runtime === 'drpy-js') return true;
  return false;
}

function parseSpiderMetaFromApi(api: string): { key: string; type: number } | null {
  const match = api.match(/\/spider\/([^/]+)\/(\d+)/);
  if (!match) return null;
  return { key: match[1], type: Number(match[2]) };
}

function toStringExt(ext: unknown): string | undefined {
  if (ext == null) return undefined;
  if (typeof ext === 'string') return ext;
  try {
    return JSON.stringify(ext);
  } catch {
    return undefined;
  }
}

function parseParsesList(raw: unknown): ParseBean[] {
  if (!Array.isArray(raw)) return [];
  const out: ParseBean[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    if (!url) continue;
    const name = String(obj.name ?? url).trim();
    const type = Number(obj.type ?? 0);
    const ext =
      obj.ext && typeof obj.ext === 'object' && !Array.isArray(obj.ext)
        ? (obj.ext as Record<string, unknown>)
        : undefined;
    out.push({ name, type: Number.isFinite(type) ? type : 0, url, ext });
  }
  return out;
}

function classifyNonCatNodeSite(
  type: number,
  api: string,
  ext: string | undefined,
): { runtime: SiteRuntime; executable: boolean; unavailableReason?: string } {
  const apiLower = api.trim().toLowerCase();

  if (type === 1 && /^https?:\/\//i.test(api)) {
    return { runtime: 'cms-json', executable: true };
  }
  if (type === 0 && /^https?:\/\//i.test(api)) {
    return { runtime: 'cms-xml', executable: true };
  }
  if (type === 4 && /^https?:\/\//i.test(api)) {
    return { runtime: 'remote-http', executable: true };
  }
  if (apiLower === 'csp_xbpq' || apiLower === 'csp_xyqhiker' || apiLower.endsWith('_xbpq')) {
    if (!ext || !ext.trim()) {
      return { runtime: 'xbpq', executable: false, unavailableReason: 'XBPQ 站点缺少 ext 规则' };
    }
    return { runtime: 'xbpq', executable: true };
  }
  if (type === 3 && (/\.py(\?.*)?$/i.test(api) || apiLower.startsWith('py_'))) {
    if (/^https?:\/\//i.test(api)) {
      return { runtime: 'python', executable: true };
    }
    return { runtime: 'python', executable: false, unavailableReason: 'Python 爬虫缺少有效脚本地址' };
  }
  if (
    type === 3 &&
    (/\.(?:m?js)(\?.*)?$/i.test(api) || apiLower.includes('drpy') || apiLower.startsWith('js_'))
  ) {
    if (/^https?:\/\//i.test(api)) {
      return { runtime: 'drpy-js', executable: true };
    }
    return { runtime: 'drpy-js', executable: false, unavailableReason: 'JS/DRPY 爬虫缺少有效脚本地址' };
  }
  if (type === 3 && apiLower.startsWith('csp_')) {
    return {
      runtime: 'android-jar',
      executable: false,
      unavailableReason: '安卓 DEX/JAR 爬虫（需 Android 环境运行）',
    };
  }
  return {
    runtime: 'unsupported',
    executable: false,
    unavailableReason: `暂不支持的站点协议 (type=${type}, api=${api.slice(0, 32)})`,
  };
}

function extractXbpqHomeUrl(ext: string | undefined): string | null {
  if (!ext) return null;
  const parsed = tryParseLooseJson(ext);
  if (!parsed) return null;
  const home = parsed['主页url'] ?? parsed['主页URL'] ?? parsed.homeUrl ?? parsed['分类url'];
  return typeof home === 'string' && home.trim() ? home.trim() : null;
}

function computeSiteFingerprint(site: SiteBean): string {
  const runtime = site.runtime ?? (site.type === 8 ? 'catnode' : site.type === 1 ? 'cms-json' : 'unsupported');

  if (runtime === 'catnode' && site.catNodeApi) {
    return `catnode:${site.catNodeApi.toLowerCase()}`;
  }
  if (runtime === 'cms-json' || runtime === 'cms-xml') {
    return `${runtime}:${normalizeCmsEndpoint(site.api)}`;
  }
  if (runtime === 'remote-http') {
    return `remote-http:${stripMirrorUrl(site.api)}`;
  }
  if (runtime === 'xbpq') {
    const extRaw = (site.ext ?? '').trim();
    const home = extractXbpqHomeUrl(extRaw);
    if (home) {
      return `xbpq:host:${normalizeHostOnly(home)}`;
    }
    if (/^https?:\/\//i.test(extRaw)) {
      return `xbpq:url:${stripMirrorUrl(extRaw)}`;
    }
    const extHash = crypto.createHash('md5').update(extRaw || site.key).digest('hex').slice(0, 12);
    return `xbpq:${extHash}`;
  }
  if (runtime === 'python') {
    const extNorm = normalizeJarExt(site.ext);
    return `python:${stripMirrorUrl(site.api)}${extNorm ? `:${extNorm}` : ''}`;
  }
  if (runtime === 'drpy-js') {
    const apiNorm = stripMirrorUrl(site.api);
    const extRaw = (site.ext ?? '').trim();
    if (/^https?:\/\//i.test(extRaw)) {
      const extNorm = stripMirrorUrl(extRaw);
      // 通用 drpy2.min.js 壳子跨镜像加载同一份规则脚本时，忽略壳子地址差异直接去重
      if (GENERIC_DRPY_LOADER_RE.test(site.api)) {
        return `drpy-js:ext:${extNorm}`;
      }
      return `drpy-js:${apiNorm}:${extNorm}`;
    }
    const extClean = normalizeJarExt(extRaw);
    const extKey = extClean
      ? crypto.createHash('md5').update(extClean).digest('hex').slice(0, 12)
      : '';
    return `drpy-js:${apiNorm}:${extKey}`;
  }
  if (runtime === 'android-jar') {
    const apiNorm = site.api.trim().toLowerCase();
    const extNorm = normalizeJarExt(site.ext);
    const jarNorm = normalizeJarIdentity(site.jar);
    // 保留 jar 标识避免盲删不同 jar 包里唯一能用的实现；同 jar 包内不同 token/filter/代理变体直接硬去重
    const extDigest =
      extNorm.length > 160
        ? crypto.createHash('md5').update(extNorm).digest('hex').slice(0, 16)
        : extNorm;
    return `jar:${apiNorm}:${jarNorm}:${extDigest}`;
  }
  return `other:${site.type}:${site.api.trim().toLowerCase()}:${site.key.toLowerCase()}`;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
}

async function resolveXbpqRules(sites: SiteBean[], sourceUrl: string): Promise<SiteBean[]> {
  const xbpqUrlSites = sites.filter(
    s =>
      s.runtime === 'xbpq' &&
      s.executable &&
      typeof s.ext === 'string' &&
      !s.ext.trim().startsWith('{') &&
      (/^https?:\/\//i.test(s.ext.trim()) || s.ext.trim().startsWith('./') || s.ext.trim().startsWith('/')),
  );
  if (xbpqUrlSites.length === 0) return sites;

  const resolvedMap = new Map<SiteBean, SiteBean>();
  await mapWithConcurrency(xbpqUrlSites, 6, async site => {
    const targetUrl = resolveRelativeUrl(site.ext!.trim(), sourceUrl);
    try {
      const { res, text } = await fetchAuthSafe(targetUrl, { ua: OKHTTP_UA, timeoutMs: 8_000 });
      if (!res.ok) {
        resolvedMap.set(site, {
          ...site,
          ext: targetUrl,
          executable: false,
          unavailableReason: `XBPQ 规则拉取失败 (HTTP ${res.status})`,
        });
        return;
      }
      const parsed = tryParseLooseJson(text);
      if (!parsed) {
        resolvedMap.set(site, {
          ...site,
          ext: targetUrl,
          executable: false,
          unavailableReason: 'XBPQ 规则文件不是有效 JSON',
        });
        return;
      }
      const inlined = JSON.stringify(parsed);
      resolvedMap.set(site, {
        ...site,
        ext: inlined,
        executable: true,
        unavailableReason: undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      resolvedMap.set(site, {
        ...site,
        ext: targetUrl,
        executable: false,
        unavailableReason: `XBPQ 规则不可达 (${msg.slice(0, 60)})`,
      });
    }
  });

  return sites.map(s => {
    const updated = resolvedMap.get(s) ?? s;
    return {
      ...updated,
      fingerprint: computeSiteFingerprint(updated),
    };
  });
}

function deduplicateAndMergeSites(
  payloads: CachedSubscriptionPayload[],
): { sites: SiteBean[]; parses: ParseBean[]; removedCount: number } {
  const byFingerprint = new Map<string, SiteBean>();
  const usedKeys = new Set<string>();
  let totalRaw = 0;

  // 优先级：可执行 > 不可执行；在同类下先加入的订阅优先保留（用户顺序）
  for (const payload of payloads) {
    for (const rawSite of payload.sites) {
      totalRaw++;
      const fp = rawSite.fingerprint || computeSiteFingerprint(rawSite);
      const subLabel = payload.name || payload.url;
      const existing = byFingerprint.get(fp);

      if (!existing) {
        let finalKey = rawSite.key;
        if (usedKeys.has(finalKey)) {
          const suffix = crypto.createHash('md5').update(`${payload.id}:${fp}`).digest('hex').slice(0, 6);
          finalKey = `${rawSite.key}_${suffix}`;
        }
        usedKeys.add(finalKey);
        byFingerprint.set(fp, {
          ...rawSite,
          key: finalKey,
          fingerprint: fp,
          fromSubscriptions: [subLabel],
        });
      } else {
        const mergedSubs = Array.from(new Set([...(existing.fromSubscriptions ?? []), subLabel]));
        const existingExec = isSiteExecutable(existing);
        const incomingExec = isSiteExecutable(rawSite);

        if (!existingExec && incomingExec) {
          // 新来的可执行，替换旧的不可执行条目，但保留旧 key 以免历史失效
          byFingerprint.set(fp, {
            ...rawSite,
            key: existing.key,
            fingerprint: fp,
            fromSubscriptions: mergedSubs,
          });
        } else if (
          existing.runtime === 'cms-json' &&
          rawSite.runtime === 'cms-json' &&
          /\/from\/[^/]+/i.test(existing.api) &&
          !/\/from\/[^/]+/i.test(rawSite.api)
        ) {
          // 同一个 JSON 采集站优先保留不带 /from/ 单线路限制的全线路地址
          byFingerprint.set(fp, {
            ...rawSite,
            key: existing.key,
            fingerprint: fp,
            fromSubscriptions: mergedSubs,
          });
        } else {
          existing.fromSubscriptions = mergedSubs;
        }
      }
    }
  }

  // 解析接口按 URL 去重
  const parseMap = new Map<string, ParseBean>();
  for (const payload of payloads) {
    for (const p of payload.parses) {
      const k = p.url.trim().toLowerCase();
      if (!parseMap.has(k)) {
        parseMap.set(k, p);
      }
    }
  }

  const sites = [...byFingerprint.values()];
  return {
    sites,
    parses: [...parseMap.values()],
    removedCount: Math.max(0, totalRaw - sites.length),
  };
}

class ConfigService {
  private sites: SiteBean[] = [];
  private parses: ParseBean[] = [];
  private bySubscription = new Map<string, CachedSubscriptionPayload>();
  private dedupRemovedCount = 0;
  private loadedAt: number | null = null;
  private sourceType: ConfigSnapshot['sourceType'] = 'none';
  private loadingPromise: Promise<ConfigSnapshot> | null = null;

  constructor() {
    this.loadUnifiedCacheFromDisk();
  }

  private migrateCachedSite(site: SiteBean): SiteBean {
    if (site.runtime !== 'unsupported' || site.type !== 3) return site;
    const cls = classifyNonCatNodeSite(site.type, site.api, site.ext);
    if (cls.runtime === 'unsupported') return site;
    const updated: SiteBean = {
      ...site,
      runtime: cls.runtime,
      executable: cls.executable,
      unavailableReason: cls.unavailableReason,
    };
    updated.fingerprint = computeSiteFingerprint(updated);
    return updated;
  }

  private loadUnifiedCacheFromDisk(): void {
    try {
      if (!fs.existsSync(UNIFIED_FILE)) return;
      const raw = fs.readFileSync(UNIFIED_FILE, 'utf8');
      const data = JSON.parse(raw) as Partial<UnifiedPoolDiskFile>;
      const schemaVer = Number(data.schemaVersion ?? 1) || 1;
      const needsFingerprintUpgrade = schemaVer < UNIFIED_SCHEMA_VERSION;
      let migrated = needsFingerprintUpgrade;
      if (data.bySubscription && typeof data.bySubscription === 'object') {
        for (const [id, payload] of Object.entries(data.bySubscription)) {
          if (payload && Array.isArray(payload.sites)) {
            const sites = payload.sites.map(s => {
              const next = this.migrateCachedSite(s);
              if (next !== s) migrated = true;
              if (needsFingerprintUpgrade) {
                const nextFp = computeSiteFingerprint(next);
                if (nextFp !== next.fingerprint) {
                  migrated = true;
                  return { ...next, fingerprint: nextFp };
                }
              }
              return next;
            });
            this.bySubscription.set(id, { ...payload, sites });
          }
        }
      }
      if (Array.isArray(data.unifiedSites) && data.unifiedSites.length > 0) {
        if (needsFingerprintUpgrade) {
          // Schema v2 升级：按新指纹无损重算去重，保留既有站点 key 避免历史与偏好失效
          const beforeCount = data.unifiedSites.length;
          const baseRemoved = Number(data.dedupRemovedCount ?? 0) || 0;
          const byFp = new Map<string, SiteBean>();
          for (const rawS of data.unifiedSites) {
            const s = this.migrateCachedSite(rawS);
            const fp = computeSiteFingerprint(s);
            const prev = byFp.get(fp);
            if (!prev) {
              byFp.set(fp, { ...s, fingerprint: fp });
            } else {
              const mergedSubs = Array.from(
                new Set([...(prev.fromSubscriptions ?? []), ...(s.fromSubscriptions ?? [])]),
              );
              const preferNew =
                (!isSiteExecutable(prev) && isSiteExecutable(s)) ||
                (prev.runtime === 'cms-json' &&
                  s.runtime === 'cms-json' &&
                  /\/from\/[^/]+/i.test(prev.api) &&
                  !/\/from\/[^/]+/i.test(s.api));
              byFp.set(
                fp,
                preferNew
                  ? { ...s, key: prev.key, fingerprint: fp, fromSubscriptions: mergedSubs }
                  : { ...prev, fromSubscriptions: mergedSubs },
              );
            }
          }
          this.sites = [...byFp.values()];
          const extraRemoved = Math.max(0, beforeCount - this.sites.length);
          this.dedupRemovedCount = baseRemoved + extraRemoved;
          if (extraRemoved > 0) {
            console.log(
              `[config] 指纹 v2 升级去重：${beforeCount} -> ${this.sites.length} 站（新增合并 ${extraRemoved} 条重复）`,
            );
          }
        } else {
          this.sites = data.unifiedSites.map(s => {
            const next = this.migrateCachedSite(s);
            if (next !== s) migrated = true;
            return next;
          });
          this.dedupRemovedCount = Number(data.dedupRemovedCount ?? 0) || 0;
        }
        this.parses = Array.isArray(data.unifiedParses) ? data.unifiedParses : [];
        this.loadedAt = typeof data.updatedAt === 'number' ? data.updatedAt : null;
        this.recomputeSourceType();
        if (migrated) {
          this.saveUnifiedCacheToDisk();
        }
      }
    } catch (err) {
      console.warn('[config] 读取 unified-sources.json 缓存失败:', err);
    }
  }

  private saveUnifiedCacheToDisk(): void {
    try {
      fs.mkdirSync(store.dataDir, { recursive: true });
      const payload: UnifiedPoolDiskFile = {
        schemaVersion: UNIFIED_SCHEMA_VERSION,
        updatedAt: this.loadedAt ?? Date.now(),
        bySubscription: Object.fromEntries(this.bySubscription.entries()),
        unifiedSites: this.sites,
        unifiedParses: this.parses,
        dedupRemovedCount: this.dedupRemovedCount,
      };
      const tmp = `${UNIFIED_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, UNIFIED_FILE);
    } catch (err) {
      console.warn('[config] 写入 unified-sources.json 失败:', err);
    }
  }

  private recomputeSourceType(): void {
    const subs = store.getSubscriptions().filter(s => s.enabled);
    if (subs.length > 1) {
      this.sourceType = 'unified';
      return;
    }
    if (subs.length === 1) {
      const cached = this.bySubscription.get(subs[0].id);
      if (cached?.sourceType === 'catnode') {
        this.sourceType = 'catnode';
        return;
      }
      if (cached?.sourceType === 'config-center') {
        this.sourceType = 'config-center';
        return;
      }
      if (cached?.sourceType === 'json') {
        this.sourceType = 'json';
        return;
      }
    }
    if (this.sites.length === 0) {
      this.sourceType = 'none';
    } else if (this.sites.some(s => s.type === 8)) {
      this.sourceType = this.sites.some(s => s.type !== 8) ? 'unified' : 'catnode';
    } else {
      this.sourceType = 'json';
    }
  }

  getDiscoveredLives(): DiscoveredTvboxLive[] {
    const enabledIds = new Set(
      store
        .getSubscriptions()
        .filter(s => s.enabled)
        .map(s => s.id),
    );
    const out: DiscoveredTvboxLive[] = [];
    const seen = new Set<string>();
    for (const [subId, payload] of this.bySubscription.entries()) {
      if (enabledIds.size > 0 && !enabledIds.has(subId)) continue;
      if (!Array.isArray(payload.lives) || payload.lives.length === 0) continue;
      for (const live of payload.lives) {
        const key = live.url.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({
          name: live.name,
          url: live.url,
          epgUrl: live.epgUrl,
          ua: live.ua,
          subscriptionName: payload.name || payload.url,
        });
      }
    }
    return out;
  }

  getSites(): SiteBean[] {
    const jarBridgeEnabled = store.getJarBridgeSettings().enabled;
    const decorated = this.sites.map(s =>
      s.runtime === 'android-jar'
        ? {
            ...s,
            executable: jarBridgeEnabled,
            unavailableReason: jarBridgeEnabled
              ? undefined
              : '安卓 DEX/JAR 爬虫（可在设置页开启 Android JAR 桥接运行）',
          }
        : s,
    );
    const { pinnedKeys } = store.getSitePrefs();
    if (pinnedKeys.length === 0) return decorated;
    const pinOrder = new Map(pinnedKeys.map((k, idx) => [k, idx]));
    return [...decorated].sort((a, b) => {
      const ia = pinOrder.get(a.key);
      const ib = pinOrder.get(b.key);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return 0;
    });
  }

  getParses(): ParseBean[] {
    return this.parses;
  }

  getSite(key: string): SiteBean | undefined {
    return this.sites.find(s => s.key === key);
  }

  /** 轻量配置摘要（<1KB，不含数千站明细），供首页 / 导航栏 / 详情页秒级加载 */
  getSummary(): ConfigSummary {
    const state = store.getState();
    const prefs = store.getSitePrefs();
    const disabled = new Set(prefs.disabledKeys);
    let executableSiteCount = 0;
    let enabledSiteCount = 0;
    for (const s of this.sites) {
      if (isSiteExecutable(s)) {
        executableSiteCount += 1;
        if (!disabled.has(s.key)) {
          enabledSiteCount += 1;
        }
      }
    }
    return {
      apiUrl: state.apiUrl,
      currentSiteKey: state.currentSiteKey,
      totalSiteCount: this.sites.length,
      executableSiteCount,
      enabledSiteCount,
      pinnedSiteKeys: prefs.pinnedKeys,
      catNodeRunning: catNodeRuntime.isRunning,
      catNodeConfigCenterPath: catNodeRuntime.isRunning ? '/website' : null,
      loadedAt: this.loadedAt,
      sourceType: this.sourceType,
    };
  }

  getSnapshot(): ConfigSnapshot {
    const state = store.getState();
    const prefs = store.getSitePrefs();
    // 剔除前端永不使用的爬虫原始 ext 字段（3000+ 站约 1.6MB），大幅压缩 /api/config 传输与解析体积
    const clientSites = this.getSites().map(({ ext: _ext, ...rest }) => rest);
    return {
      apiUrl: state.apiUrl,
      currentSiteKey: state.currentSiteKey,
      sites: clientSites,
      parses: this.parses,
      disabledSiteKeys: prefs.disabledKeys,
      pinnedSiteKeys: prefs.pinnedKeys,
      siteSearchPolicy: store.getSiteSearchPolicy(),
      subscriptions: store.getSubscriptions(),
      dedupRemovedCount: this.dedupRemovedCount,
      catNodeRunning: catNodeRuntime.isRunning,
      catNodeConfigCenterPath: catNodeRuntime.isRunning ? '/website' : null,
      loadedAt: this.loadedAt,
      sourceType: this.sourceType,
    };
  }

  exportUnifiedFormat(): {
    schemaVersion: number;
    exportedAt: number;
    subscriptions: SubscriptionSource[];
    stats: {
      totalSites: number;
      executableSites: number;
      dedupRemovedCount: number;
      byRuntime: Record<string, number>;
    };
    sites: SiteBean[];
    parses: ParseBean[];
  } {
    const byRuntime: Record<string, number> = {};
    let executableSites = 0;
    for (const s of this.sites) {
      const rt = s.runtime ?? (s.type === 8 ? 'catnode' : s.type === 1 ? 'cms-json' : 'unsupported');
      byRuntime[rt] = (byRuntime[rt] || 0) + 1;
      if (isSiteExecutable(s)) executableSites++;
    }
    return {
      schemaVersion: 1,
      exportedAt: Date.now(),
      subscriptions: store.getSubscriptions(),
      stats: {
        totalSites: this.sites.length,
        executableSites,
        dedupRemovedCount: this.dedupRemovedCount,
        byRuntime,
      },
      sites: this.getSites(),
      parses: this.parses,
    };
  }

  setCurrentSiteKey(key: string | null): ConfigSnapshot {
    store.setCurrentSiteKey(key);
    return this.getSnapshot();
  }

  async initFromSaved(): Promise<void> {
    const subs = store.getSubscriptions();
    const savedApiUrl = store.getState().apiUrl;

    // 兼容旧版单 apiUrl：首次升级自动迁入 subscriptions
    if (subs.length === 0 && savedApiUrl) {
      store.upsertSubscription({ url: savedApiUrl, enabled: true });
    }

    const activeSubs = store.getSubscriptions().filter(s => s.enabled);
    if (activeSubs.length === 0) return;

    // 若已有磁盘缓存的非 CatNode 站点，先立即可用，再后台拉起 CatNode / 同步缺失订阅
    this.rebuildPoolFromCache();

    // 若包含 CatNode 订阅，需要重新拉起 CatNode 子进程；其余无缓存的订阅也一并拉取
    const needSync = activeSubs.filter(s => {
      const cached = this.bySubscription.get(s.id);
      if (!cached) return true;
      if (cached.sourceType === 'catnode' || s.sourceType === 'catnode' || /\.js(\.md5)?$/i.test(s.url)) {
        return true;
      }
      return false;
    });

    if (needSync.length > 0) {
      for (const sub of needSync) {
        try {
          await this.syncSingleSubscription(sub.id);
        } catch (err) {
          console.warn(`[config] 启动自动同步订阅 "${sub.name}" 失败:`, err);
        }
      }
      this.rebuildPoolFromCache();
    }
  }

  /**
   * 兼容原有单链接加载接口：
   * - mode='replace'（默认）：保留历史记录，将当前唯一启用订阅切为该链接（或单源加载）
   * - mode='merge'：追加进多源订阅池并去重合并
   */
  async loadConfig(rawUrl: string, mode: 'replace' | 'merge' = 'replace'): Promise<ConfigSnapshot> {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      throw new Error('请输入有效的配置源 URL');
    }

    if (this.loadingPromise) {
      return this.loadingPromise;
    }

    this.loadingPromise = (async () => {
      if (mode === 'replace') {
        const existing = store.getSubscriptions();
        const target = store.upsertSubscription({ url: trimmed, enabled: true });
        for (const s of existing) {
          if (s.id !== target.id && s.enabled) {
            store.upsertSubscription({ id: s.id, url: s.url, enabled: false });
          }
        }
        await this.syncSingleSubscription(target.id);
        store.setApiUrl(trimmed);
        this.rebuildPoolFromCache();
        return this.getSnapshot();
      } else {
        const target = store.upsertSubscription({ url: trimmed, enabled: true });
        await this.syncSingleSubscription(target.id);
        if (!store.getState().apiUrl) {
          store.setApiUrl(trimmed);
        }
        this.rebuildPoolFromCache();
        return this.getSnapshot();
      }
    })().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  /**
   * 批量导入多条订阅链接，自动拉取、解码、去重并并入统一源池
   */
  async addSubscriptions(
    entries: Array<{ url: string; name?: string }>,
  ): Promise<{
    results: Array<{
      id: string;
      url: string;
      name: string;
      ok: boolean;
      siteCount: number;
      executableCount: number;
      sourceType?: string;
      error?: string;
    }>;
    snapshot: ConfigSnapshot;
  }> {
    const cleaned = entries
      .map(e => ({ url: e.url.trim(), name: e.name?.trim() }))
      .filter(e => e.url.length > 0 && !e.url.startsWith('#'));

    if (cleaned.length === 0) {
      throw new Error('请至少提供一条有效的配置源 URL');
    }

    const results: Array<{
      id: string;
      url: string;
      name: string;
      ok: boolean;
      siteCount: number;
      executableCount: number;
      sourceType?: string;
      error?: string;
    }> = [];

    for (const item of cleaned) {
      const sub = store.upsertSubscription({
        url: item.url,
        name: item.name,
        enabled: true,
      });
      try {
        const payload = await this.syncSingleSubscription(sub.id);
        const execCount = payload.sites.filter(isSiteExecutable).length;
        results.push({
          id: sub.id,
          url: sub.url,
          name: sub.name,
          ok: true,
          siteCount: payload.sites.length,
          executableCount: execCount,
          sourceType: payload.sourceType,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          id: sub.id,
          url: sub.url,
          name: sub.name,
          ok: false,
          siteCount: 0,
          executableCount: 0,
          error: msg,
        });
      }
    }

    if (!store.getState().apiUrl && cleaned[0]?.url) {
      store.setApiUrl(cleaned[0].url);
    }

    this.rebuildPoolFromCache();
    return { results, snapshot: this.getSnapshot() };
  }

  async syncSubscription(id: string): Promise<ConfigSnapshot> {
    await this.syncSingleSubscription(id);
    this.rebuildPoolFromCache();
    return this.getSnapshot();
  }

  async syncAllSubscriptions(): Promise<{
    results: Array<{ id: string; name: string; ok: boolean; error?: string }>;
    snapshot: ConfigSnapshot;
  }> {
    const enabled = store.getSubscriptions().filter(s => s.enabled);
    const results: Array<{ id: string; name: string; ok: boolean; error?: string }> = [];
    for (const sub of enabled) {
      try {
        await this.syncSingleSubscription(sub.id);
        results.push({ id: sub.id, name: sub.name, ok: true });
      } catch (err) {
        results.push({
          id: sub.id,
          name: sub.name,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.rebuildPoolFromCache();
    return { results, snapshot: this.getSnapshot() };
  }

  async toggleSubscription(id: string, enabled: boolean): Promise<ConfigSnapshot> {
    const sub = store.getSubscriptions().find(s => s.id === id);
    if (!sub) {
      throw new Error('未找到该订阅源');
    }
    store.upsertSubscription({ id: sub.id, url: sub.url, enabled });
    if (enabled && !this.bySubscription.has(sub.id)) {
      await this.syncSingleSubscription(sub.id);
    } else if (enabled && this.bySubscription.get(sub.id)?.sourceType === 'catnode' && !catNodeRuntime.isRunning) {
      await this.syncSingleSubscription(sub.id);
    }
    this.rebuildPoolFromCache();
    return this.getSnapshot();
  }

  removeSubscription(id: string): ConfigSnapshot {
    store.removeSubscription(id);
    this.bySubscription.delete(id);
    this.rebuildPoolFromCache();
    return this.getSnapshot();
  }

  private rebuildPoolFromCache(): void {
    const enabledSubs = store.getSubscriptions().filter(s => s.enabled);
    const payloads: CachedSubscriptionPayload[] = [];
    for (const sub of enabledSubs) {
      const cached = this.bySubscription.get(sub.id);
      if (cached) {
        payloads.push({ ...cached, name: sub.name });
      }
    }

    const merged = deduplicateAndMergeSites(payloads);
    this.sites = merged.sites;
    this.parses = merged.parses;
    this.dedupRemovedCount = merged.removedCount;
    this.loadedAt = Date.now();
    this.recomputeSourceType();

    // 确保 currentSiteKey 有效
    const savedKey = store.getState().currentSiteKey;
    if (savedKey && !this.sites.some(s => s.key === savedKey)) {
      store.setCurrentSiteKey(null);
    }

    this.saveUnifiedCacheToDisk();
  }

  private async syncSingleSubscription(id: string): Promise<CachedSubscriptionPayload> {
    const sub = store.getSubscriptions().find(s => s.id === id);
    if (!sub) {
      throw new Error('订阅源不存在');
    }

    const normalizedUrl = normalizeConfigUrl(sub.url);
    if (!normalizedUrl) {
      throw new Error('无效的配置源 URL');
    }

    try {
      const fetched = await fetchTvboxResource(normalizedUrl, 30_000);
      let buf = fetched.buf;
      let content = fetched.text;
      let effectiveUrl = fetched.finalUrl || normalizedUrl;

      // ConfigCenter HTML 页面，自动转拉 /full-config
      if (isConfigCenterHTML(content)) {
        const fullConfigUrl = new URL('/full-config', effectiveUrl).toString();
        const fullRes = await fetchAuthSafe(fullConfigUrl, { timeoutMs: 30_000 });
        if (!fullRes.res.ok) {
          throw new Error(`读取 /full-config 失败 (HTTP ${fullRes.res.status})`);
        }
        buf = fullRes.buf;
        content = fullRes.text;
        effectiveUrl = fullRes.finalUrl || fullConfigUrl;
      }

      let payload: CachedSubscriptionPayload;

      if (isCatNodeBundle(content)) {
        const siteConfigJson = await catNodeRuntime.load(content, normalizedUrl);
        const { sites, parses } = this.parseCatNodeSites(siteConfigJson, normalizedUrl);
        payload = {
          id: sub.id,
          url: sub.url,
          name: sub.name,
          sourceType: 'catnode',
          syncedAt: Date.now(),
          sites,
          parses,
        };
      } else {
        const decoded = decodeTvboxConfig(buf, fetched.pk);
        payload = await this.parseJsonConfig(decoded.text, effectiveUrl, sub);
      }

      this.bySubscription.set(sub.id, payload);
      const executableCount = payload.sites.filter(isSiteExecutable).length;
      store.upsertSubscription({
        id: sub.id,
        url: sub.url,
        name: sub.name,
        enabled: sub.enabled,
        sourceType: payload.sourceType,
        siteCount: payload.sites.length,
        executableCount,
        lastSyncAt: payload.syncedAt,
        lastError: null,
      });

      return payload;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.upsertSubscription({
        id: sub.id,
        url: sub.url,
        name: sub.name,
        enabled: sub.enabled,
        lastError: msg,
      });
      throw err;
    }
  }

  private parseCatNodeSites(
    configText: string,
    scriptUrl: string,
  ): { sites: SiteBean[]; parses: ParseBean[] } {
    const parsed = JSON.parse(configText) as {
      parses?: unknown;
      video?: { sites?: Array<Record<string, unknown>>; parses?: unknown };
    };
    const rawSites = parsed.video?.sites ?? [];
    const mapped: SiteBean[] = [];

    for (const raw of rawSites) {
      const api = String(raw.api ?? '');
      const meta = parseSpiderMetaFromApi(api);
      if (!meta) continue;
      const site: SiteBean = {
        key: String(raw.key ?? meta.key),
        name: String(raw.name ?? raw.key ?? meta.key),
        type: 8,
        api: `${scriptUrl}#${api}`,
        searchable: Number(raw.searchable ?? 1),
        quickSearch: Number(raw.quickSearch ?? 1),
        filterable: Number(raw.filterable ?? 1),
        jar: scriptUrl,
        categories: Array.isArray(raw.categories) ? raw.categories.map(String) : undefined,
        catNodeApi: api,
        websiteBundleType: meta.type,
        runtime: 'catnode',
        executable: meta.type !== 4,
        unavailableReason: meta.type === 4 ? 'CatNode 配置/推送辅助站点' : undefined,
        sourceUrl: scriptUrl,
      };
      site.fingerprint = computeSiteFingerprint(site);
      mapped.push(site);
    }

    if (mapped.length === 0) {
      throw new Error('CatNode 配置包未返回有效站点');
    }
    return {
      sites: mapped,
      parses: parseParsesList(parsed.parses ?? parsed.video?.parses),
    };
  }

  private async parseJsonConfig(
    content: string,
    sourceUrl: string,
    sub: SubscriptionSource,
    depth = 0,
  ): Promise<CachedSubscriptionPayload> {
    const parsed = tryParseLooseJson(content);
    if (!parsed) {
      throw new Error('配置内容不是受支持的 CatNode 包或 TVBox/JSON 格式（已尝试 Base64 隐写与 AES 解密）');
    }

    // 1) 多仓格式: { urls: [{ name, url }] }
    if (Array.isArray(parsed.urls) && parsed.urls.length > 0 && !Array.isArray(parsed.sites)) {
      if (depth >= 2) {
        throw new Error('多仓嵌套层级过深');
      }
      const repoUrls = (parsed.urls as Array<Record<string, unknown>>)
        .map(u => ({
          name: String(u.name ?? u.url ?? '').trim(),
          url: String(u.url ?? '').trim(),
        }))
        .filter(u => /^https?:\/\//i.test(u.url));
      if (repoUrls.length === 0) {
        throw new Error('多仓配置中未找到有效子源链接');
      }
      // 自动顺延尝试仓内子源，取首个可用子源作为内容，同时保留全部子链接
      const maxAttempts = Math.min(repoUrls.length, 10);
      let lastErr: unknown = null;
      for (let i = 0; i < maxAttempts; i++) {
        const candidate = repoUrls[i];
        try {
          const childFetched = await fetchTvboxResource(normalizeConfigUrl(candidate.url), 15_000);
          const childDecoded = decodeTvboxConfig(childFetched.buf, childFetched.pk);
          const childPayload = await this.parseJsonConfig(
            childDecoded.text,
            childFetched.finalUrl || candidate.url,
            sub,
            depth + 1,
          );
          return {
            ...childPayload,
            sourceType: 'multi-repo',
            repoUrls,
          };
        } catch (err) {
          lastErr = err;
        }
      }
      const reason = lastErr instanceof Error ? lastErr.message : String(lastErr ?? '未知错误');
      throw new Error(`多仓前 ${maxAttempts} 条子源均加载失败（最后错误: ${reason}）`);
    }

    // 2) ConfigCenter full-config 格式: { video: { sites: [...] } }
    const videoObj = parsed.video as { sites?: Array<Record<string, unknown>> } | undefined;
    if (videoObj && Array.isArray(videoObj.sites)) {
      const baseOrigin = new URL(sourceUrl).origin;
      const mapped: SiteBean[] = videoObj.sites.map(raw => {
        const api = String(raw.api ?? '');
        const resolvedApi = api.startsWith('/') ? `${baseOrigin}${api}` : api;
        const type = Number(raw.type ?? 1);
        const ext = toStringExt(raw.ext);
        const cls = classifyNonCatNodeSite(type, resolvedApi, ext);
        const site: SiteBean = {
          key: String(raw.key ?? resolvedApi),
          name: String(raw.name ?? raw.key ?? '未命名站点'),
          type,
          api: resolvedApi,
          searchable: Number(raw.searchable ?? 1),
          quickSearch: Number(raw.quickSearch ?? 1),
          filterable: Number(raw.filterable ?? 1),
          playerUrl: typeof raw.playUrl === 'string' ? raw.playUrl : undefined,
          ext,
          categories: Array.isArray(raw.categories) ? raw.categories.map(String) : undefined,
          runtime: cls.runtime,
          executable: cls.executable,
          unavailableReason: cls.unavailableReason,
          sourceUrl,
        };
        site.fingerprint = computeSiteFingerprint(site);
        return site;
      });
      if (mapped.length === 0) {
        throw new Error('配置中未找到有效站点');
      }
      const resolvedSites = await resolveXbpqRules(mapped, sourceUrl);
      return {
        id: sub.id,
        url: sub.url,
        name: sub.name,
        sourceType: 'config-center',
        syncedAt: Date.now(),
        sites: resolvedSites,
        parses: parseParsesList(parsed.parses ?? (videoObj as Record<string, unknown>).parses),
        lives: parseTvboxLivesList(parsed.lives ?? (videoObj as Record<string, unknown>).lives, sourceUrl),
      };
    }

    // 3) 标准 TVBox JSON 格式: { sites: [...] }
    if (Array.isArray(parsed.sites)) {
      const rawSites = parsed.sites as Array<Record<string, unknown>>;
      const topSpider = typeof parsed.spider === 'string' ? resolveRelativeUrl(parsed.spider, sourceUrl) : undefined;
      const mapped: SiteBean[] = rawSites
        .filter(raw => typeof raw.api === 'string' && raw.api.trim().length > 0)
        .map(raw => {
          const type = Number(raw.type ?? 1);
          const rawApi = String(raw.api).trim();
          const api =
            rawApi.startsWith('./') || rawApi.startsWith('../') || rawApi.startsWith('/')
              ? resolveRelativeUrl(rawApi, sourceUrl)
              : rawApi;
          const rawExt = toStringExt(raw.ext);
          const ext =
            rawExt && (rawExt.trim().startsWith('./') || rawExt.trim().startsWith('../') || rawExt.trim().startsWith('/'))
              ? resolveRelativeUrl(rawExt, sourceUrl)
              : rawExt;
          const cls = classifyNonCatNodeSite(type, api, ext);
          const site: SiteBean = {
            key: String(raw.key ?? raw.name ?? api),
            name: String(raw.name ?? raw.key ?? '未命名站点'),
            type,
            api,
            searchable: Number(raw.searchable ?? 1),
            quickSearch: Number(raw.quickSearch ?? 1),
            filterable: Number(raw.filterable ?? 1),
            playerUrl: typeof raw.playUrl === 'string' ? raw.playUrl : undefined,
            ext,
            jar: typeof raw.jar === 'string' ? resolveRelativeUrl(raw.jar, sourceUrl) : topSpider,
            categories: Array.isArray(raw.categories) ? raw.categories.map(String) : undefined,
            runtime: cls.runtime,
            executable: cls.executable,
            unavailableReason: cls.unavailableReason,
            sourceUrl,
          };
          site.fingerprint = computeSiteFingerprint(site);
          return site;
        });

      if (mapped.length === 0) {
        throw new Error('JSON 配置中未找到可用站点');
      }

      const resolvedSites = await resolveXbpqRules(mapped, sourceUrl);
      return {
        id: sub.id,
        url: sub.url,
        name: sub.name,
        sourceType: 'json',
        syncedAt: Date.now(),
        sites: resolvedSites,
        parses: parseParsesList(parsed.parses),
        lives: parseTvboxLivesList(parsed.lives, sourceUrl),
      };
    }

    throw new Error('未识别的配置结构（需要 CatNode JS 包或含 sites/urls 字段的 JSON）');
  }
}

export const configService = new ConfigService();
