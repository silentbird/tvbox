import { useCallback, useEffect, useState } from 'react';
import type { PlayResolveResponse } from './types';

const REQ_CHANNEL = 'cinebox-direct-ext-req';
const RES_CHANNEL = 'cinebox-direct-ext-res';

export const DIRECT_PLAY_EXT_DOWNLOAD_URL = '/api/extension/direct-play.zip';

interface ExtMessageResponse {
  ok: boolean;
  version?: string;
  ruleId?: number;
  domains?: string[];
  error?: string;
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
  if (typeof document === 'undefined') return null;
  const v = document.documentElement.dataset.cineboxDirectExt;
  return v && v.trim() ? v.trim() : null;
}

export async function pingDirectPlayExtension(): Promise<{
  installed: boolean;
  version: string | null;
}> {
  const res = await sendToExtension({ action: 'PING' }, 350);
  if (res?.ok) {
    return { installed: true, version: res.version || getInstalledExtensionVersionSync() || '1.0.0' };
  }
  const syncVer = getInstalledExtensionVersionSync();
  return { installed: Boolean(syncVer), version: syncVer };
}

export async function applyDirectPlayRule(
  url: string,
  headers: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  const res = await sendToExtension({ action: 'APPLY_RULE', url, headers }, 1200);
  if (!res) {
    return { ok: false, error: '未检测到直连扩展响应' };
  }
  return { ok: Boolean(res.ok), error: res.error };
}

export async function clearDirectPlayRule(): Promise<void> {
  if (!getInstalledExtensionVersionSync()) return;
  await sendToExtension({ action: 'CLEAR_RULE' }, 400);
}

function isPublicHttpUrlForBrowser(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    // HTTPS 页面下浏览器会拦截 HTTP 视频流（Mixed Content）
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && u.protocol === 'http:') {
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
  const [version, setVersion] = useState<string | null>(() => getInstalledExtensionVersionSync());

  const recheck = useCallback(async () => {
    const res = await pingDirectPlayExtension();
    setVersion(res.installed ? res.version : null);
    return res;
  }, []);

  useEffect(() => {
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

  return {
    installed: Boolean(version),
    version,
    recheck,
  };
}
