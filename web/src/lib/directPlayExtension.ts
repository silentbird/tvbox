import { useCallback, useEffect, useState } from 'react';
import { canInstallDesktopExtension, copyTextToClipboard } from './mobile';
import {
  getIosShell,
  getNativeShellInfo,
  isNativeShell,
  registerNativeStreamRule,
  rewriteUrlForNativeShell,
} from './nativeShellBridge';
import type { ComicSourcePage, OnlineChapter } from '../../server/shared/reading';
import type { LiveStreamSource } from './liveTypes';
import type { PlayResolveResponse } from './types';

const REQ_CHANNEL = 'cinebox-direct-ext-req';
const RES_CHANNEL = 'cinebox-direct-ext-res';

export const DIRECT_PLAY_EXT_DOWNLOAD_URL = '/api/extension/direct-play.zip';
export const LATEST_DIRECT_PLAY_EXT_VERSION = '1.0.4';

interface ExtMessageResponse {
  ok: boolean;
  version?: string;
  ruleId?: number;
  domains?: string[];
  status?: number;
  url?: string;
  text?: string;
  error?: string;
}

export interface BrowserExtensionTarget {
  browserName: 'Edge' | 'Chrome';
  extensionsUrl: string;
}

export function detectBrowserExtensionTarget(): BrowserExtensionTarget {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/\bEdg\//i.test(ua)) {
    return { browserName: 'Edge', extensionsUrl: 'edge://extensions/' };
  }
  return { browserName: 'Chrome', extensionsUrl: 'chrome://extensions/' };
}

export function compareSemver(a: string | null | undefined, b: string): number {
  const pa = String(a || '0.0.0')
    .replace(/^v/i, '')
    .split('.')
    .map(n => Number.parseInt(n, 10) || 0);
  const pb = b
    .replace(/^v/i, '')
    .split('.')
    .map(n => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isExtensionOutdated(version: string | null | undefined): boolean {
  if (isNativeShell()) return false;
  if (!version) return false;
  return compareSemver(version, LATEST_DIRECT_PLAY_EXT_VERSION) < 0;
}

/** 触发下载扩展 ZIP 并自动复制对应浏览器（Edge / Chrome）的扩展管理页地址 */
export async function triggerExtensionDownloadAndCopy(): Promise<{
  target: BrowserExtensionTarget;
  copied: boolean;
}> {
  const target = detectBrowserExtensionTarget();
  if (typeof document !== 'undefined') {
    const a = document.createElement('a');
    a.href = DIRECT_PLAY_EXT_DOWNLOAD_URL;
    a.download = `cinebox-direct-play-extension-v${LATEST_DIRECT_PLAY_EXT_VERSION}.zip`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
  const copied = await copyTextToClipboard(target.extensionsUrl);
  return { target, copied };
}

let reqSeq = 0;

function sendToExtension(
  payload: Record<string, unknown>,
  timeoutMs = 1000,
): Promise<ExtMessageResponse | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const reqId = `cbext_${Date.now()}_${++reqSeq}`;

  return new Promise(resolve => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      resolve(null);
    }, timeoutMs);

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data as ({ channel?: string; reqId?: string } & ExtMessageResponse) | null;
      if (!data || data.channel !== RES_CHANNEL || data.reqId !== reqId) return;
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(data);
    };

    window.addEventListener('message', onMessage);
    window.postMessage({ channel: REQ_CHANNEL, reqId, ...payload }, window.location.origin);
  });
}

export function getInstalledExtensionVersionSync(): string | null {
  const shell = getNativeShellInfo();
  if (shell) return shell.version;
  if (typeof document === 'undefined') return null;
  const v = document.documentElement.dataset.cineboxDirectExt;
  return v && v.trim() ? v.trim() : null;
}

export async function pingDirectPlayExtension(): Promise<{
  installed: boolean;
  version: string | null;
  needsUpdate: boolean;
}> {
  const shell = getNativeShellInfo();
  if (shell) {
    return { installed: true, version: shell.version, needsUpdate: false };
  }
  const res = await sendToExtension({ action: 'PING' }, 350);
  if (res?.ok) {
    const version = res.version || getInstalledExtensionVersionSync() || '1.0.0';
    return { installed: true, version, needsUpdate: isExtensionOutdated(version) };
  }
  const syncVer = getInstalledExtensionVersionSync();
  return {
    installed: Boolean(syncVer),
    version: syncVer,
    needsUpdate: isExtensionOutdated(syncVer),
  };
}

export async function applyDirectPlayRule(
  url: string,
  headers: Record<string, string>,
  slot = 0,
): Promise<{ ok: boolean; proxyUrl?: string; error?: string }> {
  if (isNativeShell()) {
    return registerNativeStreamRule(url, headers, slot);
  }
  const res = await sendToExtension({ action: 'APPLY_RULE', url, headers, slot }, 1200);
  if (!res) {
    return { ok: false, error: '未检测到直连扩展响应' };
  }
  return { ok: Boolean(res.ok), error: res.error };
}

export function getIosLiveFallback(source?: LiveStreamSource) {
  const ios = getIosShell();
  if (!ios?.player || !source) return undefined;
  // AVPlayer 可直接播放 HLS，FLV 需要双内核版的 KSPlayer。
  if (source.type === 'hls' || (source.type === 'flv' && ios.hasKsPlayer)) return ios.player;
  return undefined;
}

export async function resolveLivePlaybackUrl(
  { url, type, headers = {} }: LiveStreamSource,
  slot: number,
): Promise<string> {
  if (isNativeShell()) {
    const httpsPage = window.location.protocol === 'https:';
    // WKWebView 会拦截 HTTPS 页面中指向 HTTP 回环代理的直播 fetch / XHR。
    if (httpsPage && getIosShell() && /^https:\/\//i.test(url)) return url;
    const mixedContent = httpsPage && /^http:\/\//i.test(url);
    if (type === 'hls' && !Object.keys(headers).length && !mixedContent) return url;
    return rewriteUrlForNativeShell(url, headers, slot);
  }
  if (getInstalledExtensionVersionSync()) {
    await applyDirectPlayRule(url, headers, slot).catch(() => {});
  }
  return url;
}

export async function clearDirectPlayRule(slot?: number): Promise<void> {
  if (isNativeShell()) return;
  if (!getInstalledExtensionVersionSync()) return;
  await sendToExtension(
    slot === undefined ? { action: 'CLEAR_RULE' } : { action: 'CLEAR_RULE', slot },
    400,
  );
}

/** 通过已安装的 CineBox 直连扩展（>=1.0.3）使用本地浏览器网络拉取公开页面 HTML（兜底服务端 403） */
export async function fetchHtmlViaExtension(
  url: string,
  referer?: string,
  timeoutMs = 12_000,
): Promise<{ ok: boolean; status?: number; text?: string; url?: string; error?: string }> {
  const ver = getInstalledExtensionVersionSync();
  if (!ver) {
    return { ok: false, error: '未检测到 CineBox 直连扩展' };
  }
  if (compareSemver(ver, '1.0.3') < 0) {
    return { ok: false, error: `当前直连扩展版本 v${ver} 过旧，请更新至 v1.0.3` };
  }
  const res = await sendToExtension({ action: 'FETCH_HTML', url, referer }, timeoutMs);
  if (!res) {
    return { ok: false, error: '直连扩展请求超时或未响应' };
  }
  return {
    ok: Boolean(res.ok),
    status: res.status,
    text: res.text,
    url: res.url,
    error: res.error,
  };
}

export function isPublicHttpUrlForBrowser(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    // HTTPS 页面下普通浏览器会拦截 HTTP 视频流（Mixed Content），原生客户端壳不受此限制
    if (
      !isNativeShell() &&
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      u.protocol === 'http:'
    ) {
      return false;
    }
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '::1' ||
      host === 'host.docker.internal' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** 判断是否可用 Chrome/Edge 直连扩展（>=1.0.4）接管强校验漫画图床（注入 Referer + CORS，0 VPS 流量） */
export function canUseExtensionForComics(): boolean {
  if (isNativeShell()) return false;
  const ver = getInstalledExtensionVersionSync();
  return Boolean(ver && compareSemver(ver, '1.0.4') >= 0);
}

/** 判断是否可用原生壳本地回环代理接管强校验漫画图床（iOS WKWebView 在 HTTPS 页面拦截 HTTP 回环 fetch，跳过） */
export function canUseNativeShellForComics(): boolean {
  return isNativeShell() && !getIosShell();
}

export function shouldRequestComicSourcePages(): boolean {
  return canUseExtensionForComics() || canUseNativeShellForComics();
}

const COMIC_SLOT_BASE = 16;
const COMIC_SLOT_COUNT = 12;
const activeComicSlotRules = new Map<number, string>();
const nativeComicUrlCache = new Map<string, string>();

function comicRuleSlot(hostname: string): number {
  let hash = 0;
  for (let i = 0; i < hostname.length; i += 1) {
    hash = (hash * 31 + hostname.charCodeAt(i)) | 0;
  }
  return COMIC_SLOT_BASE + (Math.abs(hash) % COMIC_SLOT_COUNT);
}

/**
 * 若安装了直连扩展 >=1.0.4，则按域名/Referer 激活 MV3 declarativeNetRequest 规则（含 image + CORS），
 * 使强校验 Referer 的图床（如 Komiic、动漫屋）也能直接从浏览器拉取（0 VPS 流量，Komiic 额度按本机 IP 计算）。
 */
export async function prepareChapterDirectPages(chapter: OnlineChapter): Promise<OnlineChapter> {
  const sourcePages = chapter.sourcePages;
  if (!sourcePages?.length || !canUseExtensionForComics()) return chapter;

  const alreadyFullDirectCors = Boolean(
    chapter.directCors &&
      chapter.directPages?.length === sourcePages.length &&
      sourcePages.every((p, i) => !p || Boolean(chapter.directPages?.[i])),
  );
  if (alreadyFullDirectCors) return chapter;

  const uniqueHosts = new Map<string, { url: string; referer: string; slot: number }>();
  for (const page of sourcePages) {
    if (!page?.url) continue;
    try {
      const host = new URL(page.url).hostname.toLowerCase();
      if (!host) continue;
      if (!uniqueHosts.has(host)) {
        uniqueHosts.set(host, {
          url: page.url,
          referer: page.referer || '',
          slot: comicRuleSlot(host),
        });
      }
    } catch {
      // ignore invalid URL
    }
  }

  const readyHosts = new Set<string>();
  await Promise.all(Array.from(uniqueHosts.entries()).map(async ([host, entry]) => {
    const signature = `${host}\0${entry.referer}`;
    if (activeComicSlotRules.get(entry.slot) === signature) {
      readyHosts.add(host);
      return;
    }
    const headers: Record<string, string> = entry.referer ? { Referer: entry.referer } : {};
    const res = await applyDirectPlayRule(entry.url, headers, entry.slot);
    if (res.ok) {
      activeComicSlotRules.set(entry.slot, signature);
      readyHosts.add(host);
    }
  }));

  if (!readyHosts.size) return chapter;
  let allCovered = true;
  const upgraded = sourcePages.map((page, idx) => {
    const existing = chapter.directPages?.[idx] ?? null;
    if (!page?.url) return existing;
    try {
      const host = new URL(page.url).hostname.toLowerCase();
      if (readyHosts.has(host)) return page.url;
    } catch {
      // ignore
    }
    allCovered = false;
    return existing;
  });

  if (!upgraded.some(Boolean)) return chapter;
  return {
    ...chapter,
    directPages: upgraded,
    directCors: allCovered || Boolean(chapter.directCors),
  };
}

/** 为 Android / 桌面壳懒注册单张漫画图片的本机代理地址（带 Referer + CORS，0 VPS 流量） */
export async function resolveComicNativePageUrl(page: ComicSourcePage): Promise<string | undefined> {
  if (!canUseNativeShellForComics() || !page?.url) return undefined;
  const cacheKey = `${page.url}\0${page.referer || ''}`;
  const cached = nativeComicUrlCache.get(cacheKey);
  if (cached) return cached;
  const headers: Record<string, string> = page.referer ? { Referer: page.referer } : {};
  const res = await registerNativeStreamRule(page.url, headers);
  if (!res.ok || !res.proxyUrl) return undefined;
  if (nativeComicUrlCache.size >= 200) {
    const oldest = nativeComicUrlCache.keys().next().value;
    if (oldest) nativeComicUrlCache.delete(oldest);
  }
  nativeComicUrlCache.set(cacheKey, res.proxyUrl);
  return res.proxyUrl;
}

/** 判断该播放流是否可以通过「浏览器直连扩展」绕过服务端代理（0 服务器流量） */
export function canUseExtensionDirect(res: PlayResolveResponse | null): boolean {
  if (!res?.rawUrl || !res.hasCustomHeaders || !res.rawHeaders) return false;
  if (!isPublicHttpUrlForBrowser(res.rawUrl)) return false;
  // 百度 P2SP 节点拒绝浏览器开放式 Range: bytes=0-，只有 DLNA 直链或普通网盘直链适合浏览器直连
  const ua =
    Object.entries(res.rawHeaders).find(([k]) => k.toLowerCase() === 'user-agent')?.[1] ?? '';
  if (/baidupcs\.com/i.test(res.rawUrl) && /P2SP/i.test(ua)) {
    return false;
  }
  return Object.keys(res.rawHeaders).length > 0;
}

export function useDirectPlayExtension() {
  const nativeShell = getNativeShellInfo();
  const [version, setVersion] = useState<string | null>(() => getInstalledExtensionVersionSync());

  const recheck = useCallback(async () => {
    const res = await pingDirectPlayExtension();
    setVersion(res.installed ? res.version : null);
    return res;
  }, []);

  useEffect(() => {
    if (isNativeShell()) return;
    void recheck();
    const onReady = (ev: Event) => {
      const detail = (ev as CustomEvent<{ version?: string }>).detail;
      setVersion(detail?.version || getInstalledExtensionVersionSync() || '1.0.0');
    };
    window.addEventListener('cinebox-direct-ext-ready', onReady);
    return () => {
      window.removeEventListener('cinebox-direct-ext-ready', onReady);
    };
  }, [recheck]);

  const installed = Boolean(nativeShell) || Boolean(version);
  const needsUpdate = !nativeShell && installed && isExtensionOutdated(version);
  const extensionSupported = canInstallDesktopExtension();

  return {
    installed,
    version: nativeShell?.version ?? version,
    needsUpdate,
    latestVersion: LATEST_DIRECT_PLAY_EXT_VERSION,
    nativeShell,
    extensionSupported,
    recheck,
  };
}
