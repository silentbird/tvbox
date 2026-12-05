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

export interface MobileNativePlayPayload {
  url: string;
  headers?: Record<string, string>;
  title?: string;
  positionSec?: number;
  durationSec?: number;
  subs?: Array<{ name: string; url: string }>;
  hasNext?: boolean;
  hasPrev?: boolean;
}

export type AndroidNativePlayPayload = MobileNativePlayPayload;

export type MobilePlayerEventType =
  | 'progress'
  | 'ended'
  | 'next'
  | 'prev'
  | 'closed'
  | 'error';

export type AndroidPlayerEventType = MobilePlayerEventType;

export interface MobilePlayerEventDetail {
  type: MobilePlayerEventType;
  currentTime?: number;
  duration?: number;
  message?: string;
}

export type AndroidPlayerEventDetail = MobilePlayerEventDetail;

export interface CineBoxAndroidBridge {
  version: string;
  platform: 'android';
  isTv: boolean;
  getLocalProxyBaseUrl(): string;
  registerStreamRule(payloadJson: string): string;
  playNative(payloadJson: string): void;
  openServerSettings(): void;
  setWebFullscreen?(enabled: boolean): void;
}

export interface CineBoxIosBridge {
  version: string;
  platform: 'ios';
  isPad?: boolean;
  hasKsPlayer?: boolean;
  localProxyBaseUrl: string;
  getLocalProxyBaseUrl(): string;
  registerStreamRule(payload: {
    url: string;
    headers?: Record<string, string>;
  }): Promise<{ ok: boolean; proxyUrl?: string; error?: string }>;
  playNative(payload: MobileNativePlayPayload): Promise<boolean> | void;
  openExternalPlayer?(payload: {
    app: 'infuse' | 'vidhub' | 'senplayer' | 'vlc' | 'nplayer';
    url: string;
    headers?: Record<string, string>;
    title?: string;
  }): Promise<boolean> | void;
  openServerSettings(): Promise<void> | void;
  setWebFullscreen?(enabled: boolean): Promise<boolean> | void;
}

declare global {
  interface Window {
    __CINEBOX_DESKTOP__?: CineBoxDesktopBridge;
    __CINEBOX_ANDROID__?: CineBoxAndroidBridge;
    __CINEBOX_IOS__?: CineBoxIosBridge;
  }
}

export interface NativeShellInfo {
  kind: 'windows' | 'android' | 'ios';
  version: string;
  label: string;
  isTv?: boolean;
  isPad?: boolean;
  hasKsPlayer?: boolean;
}

export const ANDROID_PLAYER_EVENT_NAME = 'cinebox-android-player-event';
export const IOS_PLAYER_EVENT_NAME = 'cinebox-ios-player-event';
const ANDROID_AUTO_NATIVE_STORAGE_KEY = 'cinebox.android.autoNativePlayer';
const IOS_AUTO_NATIVE_STORAGE_KEY = 'cinebox.ios.autoNativePlayer';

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

export function getIosShell(): CineBoxIosBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.__CINEBOX_IOS__;
  if (!bridge || bridge.platform !== 'ios') return null;
  return bridge;
}

export function isNativeShell(): boolean {
  return Boolean(getDesktopShell() || getAndroidShell() || getIosShell());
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
  const ios = getIosShell();
  if (ios) {
    return {
      kind: 'ios',
      version: ios.version || '1.0.0',
      label: 'iOS 端内置直连',
      isPad: Boolean(ios.isPad),
      hasKsPlayer: Boolean(ios.hasKsPlayer),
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

  const ios = getIosShell();
  if (ios) {
    try {
      const res = await ios.registerStreamRule({
        url,
        headers: headers ?? {},
      });
      if (res?.ok && res.proxyUrl) {
        return { ok: true, proxyUrl: res.proxyUrl };
      }
      return { ok: false, error: res?.error || 'iOS 端本地直连桥接未返回代理地址' };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'iOS 端本地直连桥接异常',
      };
    }
  }

  return { ok: false, error: '当前不在原生客户端壳环境中' };
}

/**
 * 在 Windows 桌面壳、Android APK 壳或 iOS 客户端壳中将需要自定义请求头/补 CORS 的媒体地址重写为本机 127.0.0.1 代理地址（0 VPS 流量）。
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

export function launchMobileNativePlayer(payload: MobileNativePlayPayload): boolean {
  const android = getAndroidShell();
  if (android) {
    try {
      android.playNative(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }
  const ios = getIosShell();
  if (ios) {
    try {
      void Promise.resolve(ios.playNative(payload)).catch(() => {});
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function launchAndroidNativePlayer(payload: AndroidNativePlayPayload): boolean {
  return launchMobileNativePlayer(payload);
}

export function subscribeMobilePlayerEvents(
  handler: (detail: MobilePlayerEventDetail) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const detail = (ev as CustomEvent<MobilePlayerEventDetail | null>).detail;
    if (!detail || typeof detail !== 'object' || !detail.type) return;
    handler(detail);
  };
  window.addEventListener(ANDROID_PLAYER_EVENT_NAME, listener);
  window.addEventListener(IOS_PLAYER_EVENT_NAME, listener);
  return () => {
    window.removeEventListener(ANDROID_PLAYER_EVENT_NAME, listener);
    window.removeEventListener(IOS_PLAYER_EVENT_NAME, listener);
  };
}

export function subscribeAndroidPlayerEvents(
  handler: (detail: AndroidPlayerEventDetail) => void,
): () => void {
  return subscribeMobilePlayerEvents(handler);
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
  const ios = getIosShell();
  if (ios) {
    try {
      await Promise.resolve(ios.openServerSettings());
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * 通知移动原生壳（iOS / Android）切换网页模拟全屏状态：
 * 进入时隐藏系统状态栏、底部指示条与悬浮按钮并允许水平重力感应横屏；退出时恢复。
 * 若运行在旧版壳或普通移动浏览器中则静默跳过，由 Web 侧 CSS 模拟旋转兜底。
 */
export async function setNativeWebFullscreen(enabled: boolean): Promise<boolean> {
  const ios = getIosShell();
  if (ios && typeof ios.setWebFullscreen === 'function') {
    try {
      await Promise.resolve(ios.setWebFullscreen(enabled));
      return true;
    } catch {
      return false;
    }
  }
  const android = getAndroidShell();
  if (android && typeof android.setWebFullscreen === 'function') {
    try {
      android.setWebFullscreen(enabled);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function getMobileAutoNativePlayer(): boolean {
  const android = getAndroidShell();
  if (android) {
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
  const ios = getIosShell();
  if (ios) {
    try {
      const saved = window.localStorage.getItem(IOS_AUTO_NATIVE_STORAGE_KEY);
      if (saved === '1' || saved === 'true') return true;
      if (saved === '0' || saved === 'false') return false;
    } catch {
      // ignore storage errors
    }
    // iOS 壳内置 KSPlayer/AVPlayer 时默认保持开启或由用户一键切换：
    // 若内置 KSPlayer（支持 MKV/HDR 全格式），默认不强行打断选集页，用户可开启「自动原生」或一键拉起
    return false;
  }
  return false;
}

export function setMobileAutoNativePlayer(enabled: boolean): void {
  try {
    if (getIosShell()) {
      window.localStorage.setItem(IOS_AUTO_NATIVE_STORAGE_KEY, enabled ? '1' : '0');
    } else {
      window.localStorage.setItem(ANDROID_AUTO_NATIVE_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    // ignore storage errors
  }
}

export function getAndroidAutoNativePlayer(): boolean {
  return getMobileAutoNativePlayer();
}

export function setAndroidAutoNativePlayer(enabled: boolean): void {
  setMobileAutoNativePlayer(enabled);
}
