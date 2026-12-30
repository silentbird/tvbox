import type { MusicDspConfig, MusicPeqBand } from './musicTypes';

export interface NativeMusicLoadPayload {
  url: string;
  headers?: Record<string, string>;
  cacheKey?: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string | null;
  durationSec?: number;
  seekSec?: number;
  autoplay?: boolean;
  volume: number;
  muted: boolean;
  dsp: MusicDspConfig;
  effectiveBands: number[];
  peqFilters: MusicPeqBand[];
  effectivePreampDb: number;
}

export interface NativeMusicDspPayload {
  dsp: MusicDspConfig;
  effectiveBands: number[];
  peqFilters: MusicPeqBand[];
  effectivePreampDb: number;
}

export interface NativeMusicEvent {
  type: 'time' | 'state' | 'ended' | 'error' | 'remote' | 'route';
  positionSec?: number;
  durationSec?: number;
  status?: 'loading' | 'playing' | 'paused' | 'idle';
  action?: 'play' | 'pause' | 'next' | 'prev' | 'seek';
  seekSec?: number;
  message?: string;
  outputDevice?: string;
  sampleRate?: number;
  bitDepth?: number;
}

export interface NativeMusicEngineApi {
  load(payload: NativeMusicLoadPayload): Promise<boolean> | boolean | void;
  play(): Promise<boolean> | boolean | void;
  pause(): Promise<boolean> | boolean | void;
  stop(): Promise<boolean> | boolean | void;
  seek(sec: number): Promise<boolean> | boolean | void;
  setVolume(vol01: number, muted: boolean): Promise<boolean> | boolean | void;
  setDsp(payload: NativeMusicDspPayload): Promise<boolean> | boolean | void;
  onEvent(cb: (ev: NativeMusicEvent) => void): () => void;
}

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
  | 'tracks'
  | 'subtitle'
  | 'stats';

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
  isFixed?: boolean;
  rotationDeg?: number;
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
  addSub?(url: string, title?: string): Promise<void>;
  setBounds(rect: DesktopMpvBounds): Promise<void>;
  togglePiP?(): Promise<boolean>;
  onEvent(cb: (ev: DesktopMpvEvent) => void): () => void;
}

export type EmbeddedNativePlayerApi = DesktopMpvApi;
export type EmbeddedNativePlayerBounds = DesktopMpvBounds;

export type ShellUpdaterStatus =
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'permission_required'
  | 'cancelled'
  | 'error';

export interface ShellUpdaterEvent {
  status: ShellUpdaterStatus;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBps: number;
  filePath?: string;
  message?: string;
}

export interface ShellUpdaterApi {
  startDownload(opts: { url: string; fileName?: string }): Promise<boolean>;
  cancelDownload(): Promise<boolean>;
  installDownloaded(): Promise<boolean>;
  onEvent(cb: (ev: ShellUpdaterEvent) => void): () => void;
}

export type DesktopResizeDirection =
  | 'North'
  | 'South'
  | 'East'
  | 'West'
  | 'NorthEast'
  | 'NorthWest'
  | 'SouthEast'
  | 'SouthWest';

export interface DesktopMiniWindowApi {
  enter(opts?: { width?: number; height?: number }): Promise<boolean>;
  exit(): Promise<boolean>;
  setAlwaysOnTop(alwaysOnTop: boolean): Promise<boolean>;
  startDragging(): Promise<void>;
  startResizeDragging(direction: DesktopResizeDirection): Promise<void>;
}

export interface DesktopLiveCookieReadResult {
  windowOpen: boolean;
  authenticated: boolean;
  cookie: string;
  cookieCount: number;
}

export interface DesktopLiveAuthApi {
  openLogin(platform: 'bilibili' | 'douyin'): Promise<boolean>;
  readCookies(platform: 'bilibili' | 'douyin'): Promise<DesktopLiveCookieReadResult>;
  closeLogin(): Promise<boolean>;
}

export type NativeOfflineKind = 'music' | 'music_cache' | 'video';

export interface NativeOfflineDownloadRequest {
  id: string;
  kind: NativeOfflineKind;
  url: string;
  headers?: Record<string, string>;
  fileName?: string;
  mimeType?: string;
  meta?: Record<string, unknown>;
}

export interface NativeOfflineItem {
  id: string;
  kind: NativeOfflineKind;
  bytes: number;
  mimeType?: string;
  localUrl: string;
  createdAt: number;
  accessedAt: number;
  meta?: Record<string, unknown>;
}

export interface NativeOfflineEvent {
  id: string;
  kind: NativeOfflineKind;
  status: 'downloading' | 'completed' | 'cancelled' | 'error';
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  localUrl?: string;
  message?: string;
}

export interface NativeOfflineUsage {
  totalBytes: number;
  byKind: Record<string, { count: number; bytes: number }>;
}

export interface NativeOfflineApi {
  download(req: NativeOfflineDownloadRequest): Promise<{
    ok: boolean;
    localUrl?: string;
    bytes?: number;
    error?: string;
  }>;
  cancel(id: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  get(id: string): Promise<NativeOfflineItem | null>;
  list(kind?: NativeOfflineKind): Promise<NativeOfflineItem[]>;
  clearKind(kind: NativeOfflineKind): Promise<boolean>;
  getUsage(): Promise<NativeOfflineUsage>;
  setCacheLimit?(kind: NativeOfflineKind, maxBytes: number): Promise<boolean>;
  onEvent(cb: (ev: NativeOfflineEvent) => void): () => void;
}

export interface CineBoxDesktopBridge {
  version: string;
  platform: 'windows' | 'macos';
  arch?: 'arm64' | 'x64';
  localProxyBaseUrl: string;
  registerRule(rule: {
    url: string;
    headers: Record<string, string>;
    slot?: number;
  }): Promise<{ ok: boolean; proxyUrl?: string }>;
  mpv: DesktopMpvApi;
  miniWindow?: DesktopMiniWindowApi;
  updater?: ShellUpdaterApi;
  liveAuth?: DesktopLiveAuthApi;
  offline?: NativeOfflineApi;
  openExternalUrl?(url: string): Promise<boolean> | void;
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
  episodes?: Array<{ title: string; index: number }>;
  episodeIndex?: number;
}

export type AndroidNativePlayPayload = MobileNativePlayPayload;

export type MobilePlayerEventType =
  | 'progress'
  | 'ended'
  | 'next'
  | 'prev'
  | 'episode'
  | 'closed'
  | 'error';

export type AndroidPlayerEventType = MobilePlayerEventType;

export interface MobilePlayerEventDetail {
  type: MobilePlayerEventType;
  episodeIndex?: number;
  currentTime?: number;
  duration?: number;
  message?: string;
}

export type AndroidPlayerEventDetail = MobilePlayerEventDetail;

export interface DlnaDevice {
  id: string;
  name: string;
  ip: string;
  manufacturer?: string;
  modelName?: string;
  controlUrl: string;
  renderingControlUrl?: string;
  serviceType?: string;
}

export interface DlnaCastPayload {
  deviceId: string;
  url: string;
  headers?: Record<string, string>;
  title?: string;
  positionSec?: number;
  forceProxy?: boolean;
}

export interface DlnaCastResult {
  ok: boolean;
  proxyMode?: 'direct' | 'lan_proxy';
  castUrl?: string;
  error?: string;
}

export type DlnaTransportState =
  | 'PLAYING'
  | 'PAUSED_PLAYBACK'
  | 'TRANSITIONING'
  | 'STOPPED'
  | 'NO_MEDIA_PRESENT'
  | 'UNKNOWN';

export interface DlnaPlaybackState {
  connected: boolean;
  deviceId?: string;
  deviceName?: string;
  transportState: DlnaTransportState;
  positionSec: number;
  durationSec: number;
  volume?: number;
  proxyMode?: 'direct' | 'lan_proxy';
}

export interface NativeDlnaApi {
  discover(timeoutMs?: number): Promise<{ ok: boolean; devices: DlnaDevice[]; error?: string }>;
  cast(payload: DlnaCastPayload): Promise<DlnaCastResult>;
  play(deviceId: string): Promise<boolean>;
  pause(deviceId: string): Promise<boolean>;
  stop(deviceId: string): Promise<boolean>;
  seek(deviceId: string, positionSec: number): Promise<boolean>;
  setVolume(deviceId: string, volume: number): Promise<boolean>;
  getState(deviceId: string): Promise<DlnaPlaybackState | null>;
}

export interface CineBoxAndroidBridge {
  version: string;
  platform: 'android';
  isTv: boolean;
  getLocalProxyBaseUrl(): string;
  registerStreamRule(payloadJson: string): string;
  playNative(payloadJson: string): void;
  openServerSettings(): void;
  notifyWebReady?(): void;
  openExternalUrl?(url: string): Promise<boolean> | boolean | void;
  setWebFullscreen?(enabled: boolean): void;
  getSystemBrightness?(): Promise<number> | number;
  setSystemBrightness?(val01: number): Promise<number> | void;
  getSystemVolume?(): Promise<number> | number;
  setSystemVolume?(val01: number): Promise<number> | void;
  updater?: ShellUpdaterApi;
  dlna?: NativeDlnaApi;
  music?: NativeMusicEngineApi;
  offline?: NativeOfflineApi;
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
  openExternalUrl?(url: string): Promise<boolean> | void;
  openServerSettings(): Promise<void> | void;
  notifyWebReady?(): Promise<boolean> | void;
  setWebFullscreen?(enabled: boolean): Promise<boolean> | void;
  setSwipeBackEnabled?(enabled: boolean): Promise<boolean> | void;
  getSystemBrightness?(): Promise<number>;
  setSystemBrightness?(val01: number): Promise<number>;
  getSystemVolume?(): Promise<number>;
  setSystemVolume?(val01: number): Promise<number>;
  player?: EmbeddedNativePlayerApi;
  dlna?: NativeDlnaApi;
  music?: NativeMusicEngineApi;
  offline?: NativeOfflineApi;
}

declare global {
  interface Window {
    __CINEBOX_DESKTOP__?: CineBoxDesktopBridge;
    __CINEBOX_ANDROID__?: CineBoxAndroidBridge;
    __CINEBOX_IOS__?: CineBoxIosBridge;
    __CINEBOX_WEB_READY__?: boolean;
  }
}

export interface NativeShellInfo {
  kind: 'windows' | 'macos' | 'android' | 'ios';
  arch?: 'arm64' | 'x64';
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
  if (!bridge || (bridge.platform !== 'windows' && bridge.platform !== 'macos')) return null;
  return bridge;
}

export function getDesktopMiniWindow(): DesktopMiniWindowApi | null {
  const desktop = getDesktopShell();
  if (!desktop?.miniWindow || typeof desktop.miniWindow.enter !== 'function') {
    return null;
  }
  return desktop.miniWindow;
}

export function getDesktopLiveAuth(): DesktopLiveAuthApi | null {
  const desktop = getDesktopShell();
  if (!desktop?.liveAuth || typeof desktop.liveAuth.openLogin !== 'function') {
    return null;
  }
  return desktop.liveAuth;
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

export function hasNativeSystemBrightness(): boolean {
  const ios = getIosShell();
  if (ios && typeof ios.setSystemBrightness === 'function') return true;
  const android = getAndroidShell();
  return Boolean(android && typeof android.setSystemBrightness === 'function');
}

export async function getNativeSystemBrightness(): Promise<number | null> {
  const ios = getIosShell();
  if (ios && typeof ios.getSystemBrightness === 'function') {
    try {
      const v = Number(await ios.getSystemBrightness());
      return Number.isFinite(v) ? Math.max(0.01, Math.min(1, v)) : null;
    } catch {
      return null;
    }
  }
  const android = getAndroidShell();
  if (android && typeof android.getSystemBrightness === 'function') {
    try {
      const v = Number(await android.getSystemBrightness());
      return Number.isFinite(v) ? Math.max(0.02, Math.min(1, v)) : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function setNativeSystemBrightness(val01: number): boolean {
  const clamped = Math.max(0.02, Math.min(1, val01));
  const ios = getIosShell();
  if (ios && typeof ios.setSystemBrightness === 'function') {
    void Promise.resolve(ios.setSystemBrightness(clamped)).catch(() => {});
    return true;
  }
  const android = getAndroidShell();
  if (android && typeof android.setSystemBrightness === 'function') {
    void Promise.resolve(android.setSystemBrightness(clamped)).catch(() => {});
    return true;
  }
  return false;
}

export function hasNativeSystemVolume(): boolean {
  const ios = getIosShell();
  if (ios && typeof ios.setSystemVolume === 'function') return true;
  const android = getAndroidShell();
  return Boolean(android && typeof android.setSystemVolume === 'function');
}

export async function getNativeSystemVolume(): Promise<number | null> {
  const ios = getIosShell();
  if (ios && typeof ios.getSystemVolume === 'function') {
    try {
      const v = Number(await ios.getSystemVolume());
      return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null;
    } catch {
      return null;
    }
  }
  const android = getAndroidShell();
  if (android && typeof android.getSystemVolume === 'function') {
    try {
      const v = Number(await android.getSystemVolume());
      return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function setNativeSystemVolume(val01: number): boolean {
  const clamped = Math.max(0, Math.min(1, val01));
  const ios = getIosShell();
  if (ios && typeof ios.setSystemVolume === 'function') {
    void Promise.resolve(ios.setSystemVolume(clamped)).catch(() => {});
    return true;
  }
  const android = getAndroidShell();
  if (android && typeof android.setSystemVolume === 'function') {
    void Promise.resolve(android.setSystemVolume(clamped)).catch(() => {});
    return true;
  }
  return false;
}

export function getEmbeddedNativePlayer(): {
  platform: 'windows' | 'macos' | 'ios';
  api: EmbeddedNativePlayerApi;
} | null {
  const desktop = getDesktopShell();
  if (desktop?.mpv) {
    return { platform: desktop.platform, api: desktop.mpv };
  }
  const ios = getIosShell();
  if (ios?.player && typeof ios.player.load === 'function') {
    return { platform: 'ios', api: ios.player };
  }
  return null;
}

/**
 * 是否需要独立的移动端全屏原生播放器入口（Android 壳或不支持内嵌引擎的旧版 iOS 壳）。
 * 新版 iOS 壳已通过透明 WKWebView 内嵌双内核硬解，不再区分网页/原生播放器。
 */
export function hasSeparateMobileNativePlayer(): boolean {
  if (getAndroidShell()) return true;
  const ios = getIosShell();
  if (ios && !(ios.player && typeof ios.player.load === 'function')) return true;
  return false;
}

export function isNativeShell(): boolean {
  return Boolean(getDesktopShell() || getAndroidShell() || getIosShell());
}

export function getNativeShellInfo(): NativeShellInfo | null {
  const desktop = getDesktopShell();
  if (desktop) {
    return {
      kind: desktop.platform,
      arch: desktop.arch,
      version: desktop.version || '1.0.0',
      label: desktop.platform === 'macos' ? 'macOS 桌面端内置直连' : 'Windows 桌面端内置直连',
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
 * 通知原生壳（iOS / Android）CineBox Web 前端已正常挂载：
 * 新版原生壳收到信号后保持隐藏右上角兜底「线路」浮标，避免常驻遮挡画面。
 */
export function notifyNativeWebReady(): void {
  if (typeof window === 'undefined') return;
  window.__CINEBOX_WEB_READY__ = true;
  const ios = getIosShell();
  if (ios && typeof ios.notifyWebReady === 'function') {
    try {
      void Promise.resolve(ios.notifyWebReady()).catch(() => {});
    } catch {
      // ignore
    }
  }
  const android = getAndroidShell();
  if (android && typeof android.notifyWebReady === 'function') {
    try {
      android.notifyWebReady();
    } catch {
      // ignore
    }
  }
}

/**
 * 旧版 iOS 壳（无 notifyWebReady 桥接）仍在右上角常驻悬浮「线路」按钮，
 * 仅对旧版壳保留右侧避让样式；新版壳不再挤压顶栏与直播间安全区。
 */
export function hasLegacyIosFloatingButton(): boolean {
  const ios = getIosShell();
  return Boolean(ios && typeof ios.notifyWebReady !== 'function');
}

/**
 * 通知移动原生壳（iOS / Android）切换网页模拟全屏状态：
 * 进入时隐藏系统状态栏、底部指示条与悬浮按钮并允许水平重力感应横屏；退出时恢复。
 * 若运行在旧版壳或普通移动浏览器中则静默跳过，由 Web 侧 CSS 模拟旋转兜底。
 */
/**
 * 控制 iOS 原生壳是否允许左滑返回上一页手势（小说与漫画阅读器内禁用，防止翻页误触退出）。
 */
export function setNativeSwipeBackEnabled(enabled: boolean): void {
  const ios = getIosShell();
  if (!ios || typeof ios.setSwipeBackEnabled !== 'function') return;
  try {
    void Promise.resolve(ios.setSwipeBackEnabled(enabled)).catch(() => {});
  } catch {
    // ignore
  }
}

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

// MARK: - Native Shell DLNA Casting Bridge (iOS / Android)

function getActiveDlnaApi(): NativeDlnaApi | null {
  const ios = getIosShell();
  if (ios?.dlna && typeof ios.dlna.discover === 'function') {
    return ios.dlna;
  }
  const android = getAndroidShell();
  if (android?.dlna && typeof android.dlna.discover === 'function') {
    return android.dlna;
  }
  return null;
}

export function isDlnaSupported(): boolean {
  return getActiveDlnaApi() !== null;
}

export async function discoverDlnaDevices(
  timeoutMs = 3000,
): Promise<{ ok: boolean; devices: DlnaDevice[]; error?: string }> {
  const api = getActiveDlnaApi();
  if (!api) {
    return { ok: false, devices: [], error: '当前环境不支持原生 DLNA 投屏' };
  }
  try {
    const res = await api.discover(timeoutMs);
    const devices = Array.isArray(res?.devices) ? res.devices : [];
    return {
      ok: Boolean(res?.ok ?? true),
      devices,
      error: res?.error,
    };
  } catch (err) {
    return {
      ok: false,
      devices: [],
      error: err instanceof Error ? err.message : '扫描局域网电视设备失败',
    };
  }
}

export async function castToDlnaDevice(payload: DlnaCastPayload): Promise<DlnaCastResult> {
  const api = getActiveDlnaApi();
  if (!api) {
    return { ok: false, error: '当前环境不支持原生 DLNA 投屏' };
  }
  try {
    const res = await api.cast(payload);
    return {
      ok: Boolean(res?.ok),
      proxyMode: res?.proxyMode,
      castUrl: res?.castUrl,
      error: res?.error,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '投屏指令发送失败',
    };
  }
}

export async function dlnaPlay(deviceId: string): Promise<boolean> {
  const api = getActiveDlnaApi();
  if (!api) return false;
  try {
    return Boolean(await api.play(deviceId));
  } catch {
    return false;
  }
}

export async function dlnaPause(deviceId: string): Promise<boolean> {
  const api = getActiveDlnaApi();
  if (!api) return false;
  try {
    return Boolean(await api.pause(deviceId));
  } catch {
    return false;
  }
}

export async function dlnaStop(deviceId: string): Promise<boolean> {
  const api = getActiveDlnaApi();
  if (!api) return false;
  try {
    return Boolean(await api.stop(deviceId));
  } catch {
    return false;
  }
}

export async function dlnaSeek(deviceId: string, positionSec: number): Promise<boolean> {
  const api = getActiveDlnaApi();
  if (!api) return false;
  try {
    return Boolean(await api.seek(deviceId, Math.max(0, Math.floor(positionSec))));
  } catch {
    return false;
  }
}

export async function dlnaSetVolume(deviceId: string, volume: number): Promise<boolean> {
  const api = getActiveDlnaApi();
  if (!api) return false;
  const clamped = Math.max(0, Math.min(100, Math.round(volume)));
  try {
    return Boolean(await api.setVolume(deviceId, clamped));
  } catch {
    return false;
  }
}

export async function dlnaGetState(deviceId: string): Promise<DlnaPlaybackState | null> {
  const api = getActiveDlnaApi();
  if (!api) return null;
  try {
    const state = await api.getState(deviceId);
    if (!state || typeof state !== 'object') return null;
    return state;
  } catch {
    return null;
  }
}

// =========================================================================
// Client Shell App Updater & GitHub Mirror Prefix Helpers
// =========================================================================

export const CHECK_APP_UPDATE_EVENT_NAME = 'cinebox-check-app-update';
const UPDATE_MIRROR_STORAGE_KEY = 'cinebox.updater.githubMirrorPrefix';
const UPDATE_IGNORED_VERSION_KEY = 'cinebox.updater.ignoredVersion';

export const GITHUB_MIRROR_PRESETS: Array<{ label: string; prefix: string }> = [
  { label: '直连 GitHub', prefix: '' },
  { label: 'ghfast.top', prefix: 'https://ghfast.top/' },
  { label: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { label: 'ghproxy.net', prefix: 'https://ghproxy.net/' },
];

export function getNativeMusicEngine(): NativeMusicEngineApi | null {
  const ios = getIosShell();
  if (ios?.music && typeof ios.music.load === 'function') {
    return ios.music;
  }
  const android = getAndroidShell();
  if (android?.music && typeof android.music.load === 'function') {
    return android.music;
  }
  return null;
}

export function hasNativeMusicEngine(): boolean {
  return getNativeMusicEngine() !== null;
}

export function getNativeOfflineApi(): NativeOfflineApi | null {
  const ios = getIosShell();
  if (ios?.offline && typeof ios.offline.download === 'function') {
    return ios.offline;
  }
  const android = getAndroidShell();
  if (android?.offline && typeof android.offline.download === 'function') {
    return android.offline;
  }
  const desktop = getDesktopShell();
  if (desktop?.offline && typeof desktop.offline.download === 'function') {
    return desktop.offline;
  }
  return null;
}

export function hasNativeOfflineApi(): boolean {
  return getNativeOfflineApi() !== null;
}

export function getShellUpdater(): ShellUpdaterApi | null {
  const desktop = getDesktopShell();
  if (desktop?.updater && typeof desktop.updater.startDownload === 'function') {
    return desktop.updater;
  }
  const android = getAndroidShell();
  if (android?.updater && typeof android.updater.startDownload === 'function') {
    return android.updater;
  }
  return null;
}

export async function openShellExternalUrl(url: string): Promise<boolean> {
  const clean = url.trim();
  if (!clean) return false;
  const desktop = getDesktopShell();
  if (desktop?.openExternalUrl) {
    try {
      await Promise.resolve(desktop.openExternalUrl(clean));
      return true;
    } catch {
      // fall through
    }
  }
  const android = getAndroidShell();
  if (android?.openExternalUrl) {
    try {
      const ok = await Promise.resolve(android.openExternalUrl(clean));
      if (ok !== false) return true;
    } catch {
      // fall through
    }
  }
  const ios = getIosShell();
  if (ios?.openExternalUrl) {
    try {
      const ok = await Promise.resolve(ios.openExternalUrl(clean));
      if (ok !== false) return true;
    } catch {
      // fall through
    }
  }
  try {
    window.open(clean, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
  }
}

export function compareShellVersions(a: string, b: string): number {
  const parse = (raw: string) =>
    (raw || '')
      .trim()
      .replace(/^v/i, '')
      .split(/[-+]/)[0]
      .split('.')
      .map(part => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

export function normalizeGithubMirrorPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function applyGithubMirrorPrefix(rawUrl: string, mirrorPrefix: string): string {
  const cleanUrl = rawUrl.trim();
  if (!cleanUrl) return '';
  const prefix = normalizeGithubMirrorPrefix(mirrorPrefix);
  if (!prefix) return cleanUrl;
  if (cleanUrl.startsWith(prefix)) return cleanUrl;
  return `${prefix}${cleanUrl}`;
}

export function getSavedGithubMirrorPrefix(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(UPDATE_MIRROR_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setSavedGithubMirrorPrefix(prefix: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(UPDATE_MIRROR_STORAGE_KEY, normalizeGithubMirrorPrefix(prefix));
  } catch {
    // ignore
  }
}

export function getIgnoredUpdateVersion(platform: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(`${UPDATE_IGNORED_VERSION_KEY}.${platform}`) || '';
  } catch {
    return '';
  }
}

export function setIgnoredUpdateVersion(platform: string, version: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (version) {
      window.localStorage.setItem(`${UPDATE_IGNORED_VERSION_KEY}.${platform}`, version);
    } else {
      window.localStorage.removeItem(`${UPDATE_IGNORED_VERSION_KEY}.${platform}`);
    }
  } catch {
    // ignore
  }
}

export function triggerCheckAppUpdate(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CHECK_APP_UPDATE_EVENT_NAME));
}
