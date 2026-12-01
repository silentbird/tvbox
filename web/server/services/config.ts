import type { ConfigSnapshot, ParseBean, SiteBean } from '../types.js';
import { catNodeRuntime } from './catnode.js';
import { store } from './store.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function normalizeConfigUrl(raw: string): string {
  let url = raw.trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    url = `https://${url}`;
  }
  if (url.toLowerCase().endsWith('.js.md5')) {
    url = url.slice(0, -4);
  }
  return url;
}

function stripJsonComments(input: string): string {
  // 去掉 TVBox 配置文件里常见的整行 // 注释与块注释，同时保留 URL 里的 https://
  return input
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('#')) {
        return '';
      }
      return line;
    })
    .join('\n');
}

function parseSpiderMetaFromApi(api: string): { key: string; type: number } | null {
  const match = api.match(/\/spider\/([^/]+)\/(\d+)/);
  if (!match) return null;
  return { key: match[1], type: Number(match[2]) };
}

function isCatNodeBundle(content: string): boolean {
  const trimmed = content.trim();
  return trimmed.startsWith('globalThis.websiteBundle') || content.includes('catServerFactory');
}

function isConfigCenterHTML(content: string): boolean {
  const trimmed = content.trim();
  return (
    (trimmed.startsWith('<!DOCTYPE html>') || trimmed.startsWith('<html')) &&
    trimmed.includes('/full-config') &&
    trimmed.includes('/website')
  );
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

class ConfigService {
  private sites: SiteBean[] = [];
  private parses: ParseBean[] = [];
  private loadedAt: number | null = null;
  private sourceType: ConfigSnapshot['sourceType'] = 'none';
  private loadingPromise: Promise<ConfigSnapshot> | null = null;

  getSites(): SiteBean[] {
    const { pinnedKeys } = store.getSitePrefs();
    if (pinnedKeys.length === 0) return this.sites;
    const pinOrder = new Map(pinnedKeys.map((k, idx) => [k, idx]));
    return [...this.sites].sort((a, b) => {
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

  getSnapshot(): ConfigSnapshot {
    const state = store.getState();
    const prefs = store.getSitePrefs();
    return {
      apiUrl: state.apiUrl,
      currentSiteKey: state.currentSiteKey,
      sites: this.getSites(),
      parses: this.parses,
      disabledSiteKeys: prefs.disabledKeys,
      pinnedSiteKeys: prefs.pinnedKeys,
      catNodeRunning: catNodeRuntime.isRunning,
      catNodeConfigCenterPath: catNodeRuntime.isRunning ? '/website' : null,
      loadedAt: this.loadedAt,
      sourceType: this.sourceType,
    };
  }

  setCurrentSiteKey(key: string | null): ConfigSnapshot {
    store.setCurrentSiteKey(key);
    return this.getSnapshot();
  }

  async initFromSaved(): Promise<void> {
    const saved = store.getState().apiUrl;
    if (!saved) return;
    try {
      await this.loadConfig(saved);
    } catch (err) {
      console.warn('[config] 启动自动加载上次配置失败:', err);
    }
  }

  async loadConfig(rawUrl: string): Promise<ConfigSnapshot> {
    const normalized = normalizeConfigUrl(rawUrl);
    if (!normalized) {
      throw new Error('请输入有效的配置源 URL');
    }

    if (this.loadingPromise) {
      return this.loadingPromise;
    }

    this.loadingPromise = this.doLoad(rawUrl.trim(), normalized).finally(() => {
      this.loadingPromise = null;
    });
    return this.loadingPromise;
  }

  private async doLoad(originalUrl: string, normalizedUrl: string): Promise<ConfigSnapshot> {
    const res = await fetch(normalizedUrl, {
      headers: { 'User-Agent': DEFAULT_UA },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`下载配置失败 (HTTP ${res.status})`);
    }
    let content = await res.text();

    // 如果是配置中心 HTML 页面，自动转拉 /full-config
    if (isConfigCenterHTML(content)) {
      const fullConfigUrl = new URL('/full-config', normalizedUrl).toString();
      const fullRes = await fetch(fullConfigUrl, {
        headers: { 'User-Agent': DEFAULT_UA },
        signal: AbortSignal.timeout(30_000),
      });
      if (!fullRes.ok) {
        throw new Error(`读取 /full-config 失败 (HTTP ${fullRes.status})`);
      }
      content = await fullRes.text();
    }

    if (isCatNodeBundle(content)) {
      const siteConfigJson = await catNodeRuntime.load(content, normalizedUrl);
      this.parseCatNodeSites(siteConfigJson, normalizedUrl);
      this.sourceType = 'catnode';
    } else {
      this.parseJsonSites(content, normalizedUrl);
    }

    store.setApiUrl(originalUrl);
    this.loadedAt = Date.now();

    // 确保 currentSiteKey 有效（如果未设置或者已不在列表中，保持 null 即豆瓣热门，或保留已选站点）
    const savedKey = store.getState().currentSiteKey;
    if (savedKey && !this.sites.some(s => s.key === savedKey)) {
      store.setCurrentSiteKey(null);
    }

    return this.getSnapshot();
  }

  private parseCatNodeSites(configText: string, scriptUrl: string): void {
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
      mapped.push({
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
      });
    }

    if (mapped.length === 0) {
      throw new Error('CatNode 配置包未返回有效站点');
    }
    this.sites = mapped;
    this.parses = parseParsesList(parsed.parses ?? parsed.video?.parses);
  }

  private parseJsonSites(content: string, sourceUrl: string): void {
    const cleaned = stripJsonComments(content).trim();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(cleaned) as Record<string, unknown>;
    } catch {
      throw new Error('配置内容不是受支持的 CatNode 包或标准 JSON 格式');
    }

    // ConfigCenter full-config 格式: { video: { sites: [...] } }
    const videoObj = parsed.video as { sites?: Array<Record<string, unknown>> } | undefined;
    if (videoObj && Array.isArray(videoObj.sites)) {
      const baseOrigin = new URL(sourceUrl).origin;
      const mapped: SiteBean[] = videoObj.sites.map(raw => {
        const api = String(raw.api ?? '');
        const resolvedApi = api.startsWith('/') ? `${baseOrigin}${api}` : api;
        return {
          key: String(raw.key ?? resolvedApi),
          name: String(raw.name ?? raw.key ?? '未命名站点'),
          type: Number(raw.type ?? 1),
          api: resolvedApi,
          searchable: Number(raw.searchable ?? 1),
          quickSearch: Number(raw.quickSearch ?? 1),
          filterable: Number(raw.filterable ?? 1),
          playerUrl: typeof raw.playUrl === 'string' ? raw.playUrl : undefined,
          ext: toStringExt(raw.ext),
          categories: Array.isArray(raw.categories) ? raw.categories.map(String) : undefined,
        };
      });
      if (mapped.length === 0) {
        throw new Error('配置中未找到有效站点');
      }
      this.sites = mapped;
      this.parses = parseParsesList(parsed.parses ?? (videoObj as Record<string, unknown>).parses);
      this.sourceType = 'config-center';
      return;
    }

    // 标准 TVBox JSON 格式: { sites: [...] }
    if (Array.isArray(parsed.sites)) {
      const rawSites = parsed.sites as Array<Record<string, unknown>>;
      const mapped: SiteBean[] = rawSites
        .filter(raw => typeof raw.api === 'string' && raw.api.length > 0)
        .map(raw => ({
          key: String(raw.key ?? raw.name ?? raw.api),
          name: String(raw.name ?? raw.key ?? '未命名站点'),
          type: Number(raw.type ?? 1),
          api: String(raw.api),
          searchable: Number(raw.searchable ?? 1),
          quickSearch: Number(raw.quickSearch ?? 1),
          filterable: Number(raw.filterable ?? 1),
          playerUrl: typeof raw.playUrl === 'string' ? raw.playUrl : undefined,
          ext: toStringExt(raw.ext),
          jar: typeof raw.jar === 'string' ? raw.jar : undefined,
          categories: Array.isArray(raw.categories) ? raw.categories.map(String) : undefined,
        }));
      if (mapped.length === 0) {
        throw new Error('JSON 配置中未找到可用站点');
      }
      this.sites = mapped;
      this.parses = parseParsesList(parsed.parses);
      this.sourceType = 'json';
      return;
    }

    throw new Error('未识别的配置结构（需要 CatNode JS 包或含 sites 字段的 JSON）');
  }
}

export const configService = new ConfigService();
