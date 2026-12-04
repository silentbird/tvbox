export type DesktopMpvEventType =
  | 'time'
  | 'duration'
  | 'buffered'
  | 'paused'
  | 'loading'
  | 'ready'
  | 'ended'
  | 'error'
  | 'mediaInfo'
  | 'tracks';

export interface DesktopMpvEvent {
  type: DesktopMpvEventType;
  payload: unknown;
}

export interface DesktopMpvLoadOptions {
  url: string;
  headers?: Record<string, string>;
  startSec?: number;
  title?: string;
  subs?: Array<{ name: string; url: string }>;
}

export interface DesktopMpvBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
  visible: boolean;
}

export interface DesktopMpvApi {
  load(opts: DesktopMpvLoadOptions): Promise<void>;
  stop(): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(sec: number): Promise<void>;
  setVolume(vol01: number): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  setRate(rate: number): Promise<void>;
  setFitMode(mode: 'contain' | 'cover' | 'fill'): Promise<void>;
  selectAudio(id: number): Promise<void>;
  selectSub(id: number): Promise<void>;
  setBounds(rect: DesktopMpvBounds): Promise<void>;
  onEvent(cb: (ev: DesktopMpvEvent) => void): () => void;
}

export interface CineBoxDesktopBridge {
  version: string;
  platform: 'windows';
  localProxyBaseUrl: string;
  registerRule(rule: {
    url: string;
    headers: Record<string, string>;
    slot?: number;
  }): Promise<{ ok: boolean; proxyUrl?: string }>;
  mpv: DesktopMpvApi;
  openServerSettings(): Promise<void>;
}

export interface AndroidStreamRulePayload {
  url: string;
  headers?: Record<string, string>;
}

export interface AndroidNativePlayPayload {
  url: string;
  headers?: Record<string, string>;
  title?: string;
  positionSec?: number;
  durationSec?: number;
  subs?: Array<{ name: string; url: string }>;
  hasNext?: boolean;
  hasPrev?: boolean;
}

export type AndroidPlayerEventType =
  | 'progress'
  | 'ended'
  | 'next'
  | 'prev'
  | 'closed'
  | 'error';

export interface AndroidPlayerEventDetail {
  type: AndroidPlayerEventType;
  currentTime?: number;
  duration?: number;
  message?: string;
}

export interface CineBoxAndroidBridge {
  version: string;
  platform: 'android';
  isTv: boolean;
  getLocalProxyBaseUrl(): string;
  registerStreamRule(payloadJson: string): string;
  playNative(payloadJson: string): void;
  openServerSettings(): void;
}

declare global {
  interface Window {
    __CINEBOX_DESKTOP__?: CineBoxDesktopBridge;
    __CINEBOX_ANDROID__?: CineBoxAndroidBridge;
  }
}

export interface NativeShellInfo {
  kind: 'windows' | 'android';
  version: string;
  label: string;
  isTv?: boolean;
}

export const ANDROID_PLAYER_EVENT_NAME = 'cinebox-android-player-event';
const ANDROID_AUTO_NATIVE_STORAGE_KEY = 'cinebox.android.autoNativePlayer';

export function getDesktopShell(): CineBoxDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.__CINEBOX_DESKTOP__;
  if (!bridge || bridge.platform !== 'windows') return null;
  return bridge;
}

export function getAndroidShell(): CineBoxAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.__CINEBOX_ANDROID__;
  if (!bridge || bridge.platform !== 'android') return null;
  return bridge;
}

export function isNativeShell(): boolean {
  return Boolean(getDesktopShell() || getAndroidShell());
}

export function getNativeShellInfo(): NativeShellInfo | null {
  const desktop = getDesktopShell();
  if (desktop) {
    return {
      kind: 'windows',
      version: desktop.version || '1.0.0',
      label: '桌面端内置直连',
    };
  }
  const android = getAndroidShell();
  if (android) {
    return {
      kind: 'android',
      version: android.version || '1.0.0',
      label: '安卓端内置直连',
      isTv: Boolean(android.isTv),
    };
  }
  return null;
}

export function isLocalShellProxyUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    );
  } catch {
    return false;
  }
}

export async function registerNativeStreamRule(
  url: string,
  headers?: Record<string, string>,
  slot?: number,
): Promise<{ ok: boolean; proxyUrl?: string; error?: string }> {
  if (!url) return { ok: false, error: '无效的媒体流地址' };

  const desktop = getDesktopShell();
  if (desktop) {
    try {
      const res = await desktop.registerRule({
        url,
        headers: headers ?? {},
        ...(slot !== undefined ? { slot } : {}),
      });
      return {
        ok: Boolean(res?.ok),
        proxyUrl: res?.proxyUrl,
        ...(res?.ok ? {} : { error: '桌面端本地直连桥接注册失败' }),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '桌面端本地直连桥接异常',
      };
    }
  }

  const android = getAndroidShell();
  if (android) {
    try {
      const payload: AndroidStreamRulePayload = {
        url,
        headers: headers ?? {},
      };
      const proxyUrl = android.registerStreamRule(JSON.stringify(payload));
      if (proxyUrl && typeof proxyUrl === 'string') {
        return { ok: true, proxyUrl };
      }
      return { ok: false, error: '安卓端本地直连桥接未返回代理地址' };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '安卓端本地直连桥接异常',
      };
    }
  }

  return { ok: false, error: '当前不在原生客户端壳环境中' };
}

/**
 * 在 Windows 桌面壳或 Android APK 壳中将需要自定义请求头/补 CORS 的媒体地址重写为本机 127.0.0.1 代理地址（0 VPS 流量）。
 * 在普通浏览器中直接原样返回。
 */
export async function rewriteUrlForNativeShell(
  url: string,
  headers?: Record<string, string>,
  slot?: number,
): Promise<string> {
  if (!url || !isNativeShell()) return url;
  if (isLocalShellProxyUrl(url)) return url;
  const res = await registerNativeStreamRule(url, headers ?? {}, slot);
  return res.ok && res.proxyUrl ? res.proxyUrl : url;
}

export function launchAndroidNativePlayer(payload: AndroidNativePlayPayload): boolean {
  const android = getAndroidShell();
  if (!android) return false;
  try {
    android.playNative(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function subscribeAndroidPlayerEvents(
  handler: (detail: AndroidPlayerEventDetail) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const detail = (ev as CustomEvent<AndroidPlayerEventDetail | null>).detail;
    if (!detail || typeof detail !== 'object' || !detail.type) return;
    handler(detail);
  };
  window.addEventListener(ANDROID_PLAYER_EVENT_NAME, listener);
  return () => {
    window.removeEventListener(ANDROID_PLAYER_EVENT_NAME, listener);
  };
}

export async function openNativeServerSettings(): Promise<boolean> {
  const desktop = getDesktopShell();
  if (desktop) {
    try {
      await desktop.openServerSettings();
      return true;
    } catch {
      return false;
    }
  }
  const android = getAndroidShell();
  if (android) {
    try {
      android.openServerSettings();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function getAndroidAutoNativePlayer(): boolean {
  const android = getAndroidShell();
  if (!android) return false;
  try {
    const saved = window.localStorage.getItem(ANDROID_AUTO_NATIVE_STORAGE_KEY);
    if (saved === '1' || saved === 'true') return true;
    if (saved === '0' || saved === 'false') return false;
  } catch {
    // ignore storage errors
  }
  // Android TV 默认自动唤起原生 Media3 播放器以获得完整遥控器与 4K 硬解体验
  return Boolean(android.isTv);
}

export function setAndroidAutoNativePlayer(enabled: boolean): void {
  try {
    window.localStorage.setItem(ANDROID_AUTO_NATIVE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}
