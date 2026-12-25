import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { JarBridgeSettings, JarBridgeStatus, SiteBean } from '../types.js';
import { store } from './store.js';

const execFileAsync = promisify(execFile);

const ANDROID_PACKAGE = 'com.github.tvbox.osc.jun';
const BRIDGE_SERVICE = `${ANDROID_PACKAGE}/com.github.tvbox.osc.server.SpiderBridgeService`;
const EMULATOR_CONSOLE_PORT = 5560;
const EMULATOR_SERIAL = `emulator-${EMULATOR_CONSOLE_PORT}`;
const LOCAL_FORWARD_PORT = Number(process.env.JAR_BRIDGE_PORT || 19978);
const DEVICE_SERVER_PORT = 9978;
const DEFAULT_RELEASE_APK_URL =
  'https://github.com/silentbird/tvbox/releases/download/bridge-apk-v1/TVBox_debug-java64.apk';

function resolveRemoteAdbTarget(): string {
  const raw = (process.env.JAR_BRIDGE_ADB || '').trim();
  if (!raw) return '';
  // macOS 本机非 Docker 环境下忽略默认的 Docker 内网 redroid:5555
  if (process.platform === 'darwin' && /^redroid(?::\d+)?$/i.test(raw)) {
    return '';
  }
  return raw;
}

const REMOTE_ADB_TARGET = resolveRemoteAdbTarget();
const APK_DOWNLOAD_URL = (process.env.JAR_BRIDGE_APK_URL || DEFAULT_RELEASE_APK_URL).trim();
const HOST_DAEMON_URL = (process.env.JAR_BRIDGE_DAEMON_URL || '').trim().replace(/\/+$/, '');

interface BridgeHealthPayload {
  ok?: boolean;
  port?: number;
  loadedJars?: number;
  loadedSpiders?: number;
  androidVersion?: string;
  sdkInt?: number;
  abi?: string;
}

function resolveSdkRoot(): string {
  if (process.env.ANDROID_HOME) return process.env.ANDROID_HOME;
  if (process.env.ANDROID_SDK_ROOT) return process.env.ANDROID_SDK_ROOT;
  const candidates = [
    path.join(os.homedir(), 'Library/Android/sdk'),
    path.join(os.homedir(), 'Android/Sdk'),
    '/opt/android-sdk',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function resolveEmulatorBin(): string | null {
  const candidate = path.join(resolveSdkRoot(), 'emulator', 'emulator');
  return fs.existsSync(candidate) ? candidate : null;
}

function resolveAdbBin(): string | null {
  const candidates = [
    path.join(resolveSdkRoot(), 'platform-tools', 'adb'),
    '/usr/bin/adb',
    '/usr/local/bin/adb',
    '/opt/homebrew/bin/adb',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function resolveBridgeApkPath(): string | null {
  const candidates = [
    process.env.JAR_BRIDGE_APK,
    path.resolve(process.cwd(), '../android/app/build/outputs/apk/java64/debug/TVBox_debug-java64.apk'),
    path.resolve(process.cwd(), 'android/app/build/outputs/apk/java64/debug/TVBox_debug-java64.apk'),
    path.resolve(store.dataDir, 'TVBox_debug-java64.apk'),
  ].filter((p): p is string => Boolean(p));

  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).size > 1024 * 1024) return p;
  }
  return null;
}

async function ensureBridgeApkPath(): Promise<string> {
  const existing = resolveBridgeApkPath();
  if (existing) return existing;

  if (!APK_DOWNLOAD_URL || !/^https?:\/\//i.test(APK_DOWNLOAD_URL)) {
    throw new Error('找不到本地 TVBox_debug-java64.apk，且未配置 JAR_BRIDGE_APK_URL');
  }

  fs.mkdirSync(store.dataDir, { recursive: true });
  const targetPath = path.resolve(store.dataDir, 'TVBox_debug-java64.apk');
  const candidates = [APK_DOWNLOAD_URL];
  if (APK_DOWNLOAD_URL.startsWith('https://github.com/')) {
    candidates.push(`https://gh-proxy.com/${APK_DOWNLOAD_URL}`);
  }

  let lastErr = '';
  for (const url of candidates) {
    const tmpPath = `${targetPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      console.log(`[jar-bridge] 本地未找到 APK，正在自动下载: ${url}`);
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) {
        lastErr = `HTTP ${res.status} (${url})`;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      // 校验 ZIP/APK 文件头 (PK\x03\x04) 与体积 (> 1 MB)
      if (buf.length < 1024 * 1024 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
        lastErr = `下载的文件不是有效 APK (${buf.length} bytes)`;
        continue;
      }
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, targetPath);
      console.log(
        `[jar-bridge] SpiderBridge APK 自动下载完成 (${(buf.length / (1024 * 1024)).toFixed(1)} MB) -> ${targetPath}`,
      );
      return targetPath;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  }

  throw new Error(`自动下载 SpiderBridge APK 失败: ${lastErr}`);
}

function resolveAvdDir(avdName: string): string {
  const avdRoot = path.join(os.homedir(), '.android', 'avd');
  const iniPath = path.join(avdRoot, `${avdName}.ini`);
  if (fs.existsSync(iniPath)) {
    try {
      const text = fs.readFileSync(iniPath, 'utf8');
      const m = text.match(/^\s*path\s*=\s*(.+)\s*$/m);
      if (m?.[1]) return m[1].trim();
    } catch {
      // ignore
    }
  }
  return path.join(avdRoot, `${avdName}.avd`);
}

function checkAvdExists(avdName: string): boolean {
  const iniPath = path.join(os.homedir(), '.android', 'avd', `${avdName}.ini`);
  return fs.existsSync(iniPath);
}

async function isAvdEmulatorRunning(avdName: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('ps', ['-ax', '-o', 'pid=,command='], { timeout: 5_000 });
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.includes(avdName)) continue;
      if (line.includes('qemu-system') || line.includes('/emulator/')) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

async function cleanupStaleAvdLocks(avdName: string): Promise<void> {
  const avdDir = resolveAvdDir(avdName);
  if (!fs.existsSync(avdDir)) return;
  if (await isAvdEmulatorRunning(avdName)) return;

  let entries: string[] = [];
  try {
    entries = fs.readdirSync(avdDir);
  } catch {
    return;
  }

  const removed: string[] = [];
  for (const name of entries) {
    if (!name.endsWith('.lock')) continue;
    try {
      fs.rmSync(path.join(avdDir, name), { recursive: true, force: true });
      removed.push(name);
    } catch {
      // ignore
    }
  }
  if (removed.length > 0) {
    console.log(`[jar-bridge] 已清理残留 AVD 锁文件 (${avdName}): ${removed.join(', ')}`);
  }
}

async function waitForChildExit(proc: ChildProcess | null, timeoutMs: number): Promise<boolean> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return true;
  return new Promise(resolve => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.removeListener('exit', onExit);
      resolve(ok);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    proc.once('exit', onExit);
  });
}

class JarBridgeService {
  private state: JarBridgeStatus['state'] = 'stopped';
  private child: ChildProcess | null = null;
  private startedAt: number | null = null;
  private lastUsedAt: number | null = null;
  private lastError: string | null = null;
  private lastHealth: BridgeHealthPayload | null = null;
  private startPromise: Promise<JarBridgeStatus> | null = null;
  /** 单站爬虫实例被半初始化污染（如 AppV7 init incomplete）时递增代数以绕过 Android JarLoader 坏缓存 */
  private spiderKeyEpoch = new Map<string, number>();
  private spiderRecoverLocks = new Map<string, Promise<void>>();
  private lastGlobalClearAt = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private activeSerial: string | null = null;

  constructor() {
    this.startIdleMonitor();
    process.on('exit', () => {
      if (this.child && !this.child.killed) {
        try {
          this.child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    });
  }

  private startIdleMonitor(): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      const cfg = store.getJarBridgeSettings();
      if (cfg.mode !== 'emulator' || this.state !== 'running') return;
      if (cfg.idleShutdownMinutes <= 0) return;
      const last = this.lastUsedAt ?? this.startedAt;
      if (!last) return;
      if (Date.now() - last >= cfg.idleShutdownMinutes * 60_000) {
        console.log(
          `[jar-bridge] 无头安卓模拟器已空闲 ${cfg.idleShutdownMinutes} 分钟，自动关机释放内存`,
        );
        void this.stop().catch(err => {
          console.warn('[jar-bridge] 空闲自动关机失败:', err);
        });
      }
    }, 30_000);
    this.idleTimer.unref();
  }

  private shouldDelegateToHostDaemon(cfg: JarBridgeSettings): boolean {
    return cfg.mode === 'emulator' && !resolveEmulatorBin() && Boolean(HOST_DAEMON_URL);
  }

  private async fetchHostDaemon<T>(
    reqPath: string,
    options: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const res = await fetch(`${HOST_DAEMON_URL}${reqPath}`, {
      method: options.method ?? 'GET',
      headers: options.body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    const text = await res.text();
    let data: unknown = {};
    try {
      data = JSON.parse(text);
    } catch {
      // ignore
    }
    if (!res.ok) {
      const msg =
        data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `宿主机守护进程请求失败 (HTTP ${res.status})`;
      throw new Error(msg);
    }
    return data as T;
  }

  getSettings(): JarBridgeSettings {
    return store.getJarBridgeSettings();
  }

  updateSettings(patch: Partial<JarBridgeSettings>): JarBridgeSettings {
    const updated = store.updateJarBridgeSettings(patch);
    if (this.shouldDelegateToHostDaemon(updated)) {
      void this.fetchHostDaemon('/settings', {
        method: 'POST',
        body: {
          avdName: updated.avdName,
          memoryMb: updated.memoryMb,
          idleShutdownMinutes: updated.idleShutdownMinutes,
          autoStart: updated.autoStart,
        },
        timeoutMs: 3_000,
      }).catch(() => {});
      if (!updated.enabled && this.state === 'running') {
        void this.stop().catch(() => {});
      }
      return updated;
    }
    if (!updated.enabled && this.state === 'running' && updated.mode === 'emulator') {
      void this.stop().catch(() => {});
    }
    return updated;
  }

  private getEffectiveBridgeUrl(cfg: JarBridgeSettings): string | null {
    if (cfg.mode === 'external') {
      return cfg.externalUrl ? cfg.externalUrl.replace(/\/+$/, '') : null;
    }
    if (this.shouldDelegateToHostDaemon(cfg)) {
      return HOST_DAEMON_URL;
    }
    return `http://127.0.0.1:${LOCAL_FORWARD_PORT}`;
  }

  /**
   * 供 proxyService 放行可信的 Android JAR Bridge 本地/宿主机流媒体转发地址
   */
  getTrustedBridgeOrigin(): string | null {
    const cfg = store.getJarBridgeSettings();
    if (!cfg.enabled) return null;
    const raw = this.getEffectiveBridgeUrl(cfg);
    if (!raw) return null;
    try {
      return new URL(raw).origin;
    } catch {
      return null;
    }
  }

  /**
   * 聚合搜索时仅在桥接已就绪（外部模式或模拟器已运行）时纳入 JAR 站点，
   * 避免日常搜片意外冷启动模拟器拖慢搜索。
   */
  isReadyForSearch(): boolean {
    const cfg = store.getJarBridgeSettings();
    if (!cfg.enabled) return false;
    if (cfg.mode === 'external') return Boolean(cfg.externalUrl);
    return this.state === 'running';
  }

  private async probeHealth(baseUrl: string, timeoutMs = 2500): Promise<BridgeHealthPayload | null> {
    try {
      const res = await fetch(`${baseUrl}/bridge/health`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as BridgeHealthPayload;
      return data?.ok ? data : null;
    } catch {
      return null;
    }
  }

  async getStatus(refreshHealth = true): Promise<JarBridgeStatus> {
    const cfg = store.getJarBridgeSettings();
    const bridgeUrl = this.getEffectiveBridgeUrl(cfg);

    if (this.shouldDelegateToHostDaemon(cfg)) {
      try {
        const remote = await this.fetchHostDaemon<Partial<JarBridgeStatus>>('/status', {
          timeoutMs: 2_000,
        });
        this.state = remote.state ?? 'stopped';
        this.startedAt = remote.startedAt ?? null;
        this.lastUsedAt = remote.lastUsedAt ?? null;
        this.lastError = remote.lastError ?? null;
        return {
          enabled: cfg.enabled,
          mode: cfg.mode,
          state: this.state,
          bridgeUrl: HOST_DAEMON_URL,
          avdName: remote.avdName ?? cfg.avdName,
          avdExists: Boolean(remote.avdExists),
          emulatorAvailable: Boolean(remote.emulatorAvailable),
          apkBuilt: Boolean(remote.apkBuilt),
          pid: remote.pid ?? null,
          memoryMb: remote.memoryMb ?? cfg.memoryMb,
          idleShutdownMinutes: remote.idleShutdownMinutes ?? cfg.idleShutdownMinutes,
          autoStart: remote.autoStart ?? cfg.autoStart,
          startedAt: remote.startedAt ?? null,
          lastUsedAt: remote.lastUsedAt ?? null,
          idleRemainingSec: remote.idleRemainingSec ?? null,
          loadedJars: remote.loadedJars ?? 0,
          loadedSpiders: remote.loadedSpiders ?? 0,
          androidVersion: remote.androidVersion,
          abi: remote.abi,
          lastError: remote.lastError ?? null,
        };
      } catch {
        this.state = 'stopped';
        return {
          enabled: cfg.enabled,
          mode: cfg.mode,
          state: 'stopped',
          bridgeUrl: HOST_DAEMON_URL,
          avdName: cfg.avdName,
          avdExists: false,
          emulatorAvailable: false,
          apkBuilt: false,
          pid: null,
          memoryMb: cfg.memoryMb,
          idleShutdownMinutes: cfg.idleShutdownMinutes,
          autoStart: cfg.autoStart,
          startedAt: null,
          lastUsedAt: null,
          idleRemainingSec: null,
          loadedJars: 0,
          loadedSpiders: 0,
          lastError: `无法连接宿主机模拟器守护进程 (${HOST_DAEMON_URL})`,
        };
      }
    }

    const emulatorBin = resolveEmulatorBin();
    const adbBin = resolveAdbBin();
    const apkPath = resolveBridgeApkPath();
    const avdExists = checkAvdExists(cfg.avdName);

    if (refreshHealth && bridgeUrl && (this.state === 'running' || cfg.mode === 'external' || this.state === 'stopped')) {
      const health = await this.probeHealth(bridgeUrl, 1800);
      if (health) {
        this.lastHealth = health;
        if (this.state !== 'starting') {
          this.state = 'running';
          if (!this.startedAt) this.startedAt = Date.now();
          this.lastError = null;
        }
      } else if (this.state === 'running' && cfg.mode === 'external') {
        this.state = 'stopped';
        this.lastHealth = null;
      } else if (this.state === 'running' && cfg.mode === 'emulator' && (!this.child || this.child.killed)) {
        this.state = 'stopped';
        this.lastHealth = null;
        this.startedAt = null;
      }
    }

    let idleRemainingSec: number | null = null;
    if (cfg.mode === 'emulator' && this.state === 'running' && cfg.idleShutdownMinutes > 0) {
      const last = this.lastUsedAt ?? this.startedAt ?? Date.now();
      const remainMs = Math.max(0, cfg.idleShutdownMinutes * 60_000 - (Date.now() - last));
      idleRemainingSec = Math.ceil(remainMs / 1000);
    }

    return {
      enabled: cfg.enabled,
      mode: cfg.mode,
      state: this.state,
      bridgeUrl,
      avdName: cfg.avdName,
      avdExists,
      emulatorAvailable: Boolean(emulatorBin && adbBin),
      apkBuilt: Boolean(apkPath),
      pid: this.child?.pid ?? null,
      memoryMb: cfg.memoryMb,
      idleShutdownMinutes: cfg.idleShutdownMinutes,
      autoStart: cfg.autoStart,
      startedAt: this.startedAt,
      lastUsedAt: this.lastUsedAt,
      idleRemainingSec,
      loadedJars: this.lastHealth?.loadedJars ?? 0,
      loadedSpiders: this.lastHealth?.loadedSpiders ?? 0,
      androidVersion: this.lastHealth?.androidVersion,
      abi: this.lastHealth?.abi,
      lastError: this.lastError,
    };
  }

  private async runAdb(adbBin: string, args: string[], timeoutMs = 20_000): Promise<string> {
    const { stdout } = await execFileAsync(adbBin, args, { timeout: timeoutMs });
    return stdout.trim();
  }

  private async findBootedEmulatorSerial(adbBin: string): Promise<string | null> {
    try {
      const out = await this.runAdb(adbBin, ['devices'], 8_000);
      const lines = out.split(/\r?\n/).slice(1);
      for (const line of lines) {
        const [serial, status] = line.trim().split(/\s+/);
        if (serial === EMULATOR_SERIAL && status === 'device') {
          return serial;
        }
      }
      for (const line of lines) {
        const [serial, status] = line.trim().split(/\s+/);
        if (serial?.startsWith('emulator-') && status === 'device') {
          return serial;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  /**
   * Docker / Linux Redroid 模式：服务端启动时自动通过 ADB 等待 Redroid 就绪、安装 APK 并拉起 SpiderBridgeService，
   * 无需手工运行外部脚本，且 VPS / Redroid 重启后会自动自愈。
   */
  initAutoBootstrap(): void {
    const cfg = store.getJarBridgeSettings();
    if (!cfg.enabled || cfg.mode !== 'external' || !REMOTE_ADB_TARGET) return;
    void (async () => {
      // 若 redroid 容器未启用（DNS 无法解析），静默保持 stopped，不报错不刷屏
      const host = REMOTE_ADB_TARGET.split(':')[0];
      if (host && !/^\d+\.\d+\.\d+\.\d+$/.test(host) && host !== 'localhost') {
        try {
          await dns.lookup(host);
        } catch {
          console.log(`[jar-bridge] 未检测到 ${host} 容器，跳过 Redroid 自动初始化`);
          return;
        }
      }
      console.log(
        `[jar-bridge] 检测到 JAR_BRIDGE_ADB=${REMOTE_ADB_TARGET}，后台自动初始化 Redroid SpiderBridge...`,
      );
      await this.start();
    })().catch(err => {
      console.warn('[jar-bridge] 自动初始化 Redroid SpiderBridge 失败（后续访问时仍会自动重试）:', err);
    });
  }

  private async doBootstrapRemoteAdb(bridgeUrl: string): Promise<JarBridgeStatus> {
    // 1. 若桥接已健康，直接复用
    const existing = await this.probeHealth(bridgeUrl, 2000);
    if (existing) {
      this.state = 'running';
      this.lastHealth = existing;
      this.startedAt = this.startedAt ?? Date.now();
      this.lastUsedAt = Date.now();
      this.lastError = null;
      return this.getStatus(false);
    }

    const adbBin = resolveAdbBin();
    if (!adbBin) {
      throw new Error('容器内未安装 adb，无法自动初始化 Redroid SpiderBridge');
    }

    this.state = 'starting';
    this.lastError = null;

    try {
      // 等待 Redroid 完成 Android 系统启动
      const deadline = Date.now() + 120_000;
      let booted = false;
      while (Date.now() < deadline) {
        try {
          await this.runAdb(adbBin, ['connect', REMOTE_ADB_TARGET], 6_000);
          const prop = await this.runAdb(
            adbBin,
            ['-s', REMOTE_ADB_TARGET, 'shell', 'getprop', 'sys.boot_completed'],
            5_000,
          );
          if (prop.trim() === '1') {
            booted = true;
            break;
          }
        } catch {
          // 仍在启动中
        }
        await new Promise(r => setTimeout(r, 2000));
      }
      if (!booted) {
        throw new Error(`等待远程 Android (${REMOTE_ADB_TARGET}) 启动超时`);
      }

      // 未安装 APK 时自动安装
      let installed = false;
      try {
        const pmOut = await this.runAdb(
          adbBin,
          ['-s', REMOTE_ADB_TARGET, 'shell', 'pm', 'path', ANDROID_PACKAGE],
          8_000,
        );
        installed = pmOut.includes('package:');
      } catch {
        installed = false;
      }

      if (!installed) {
        const apkPath = await ensureBridgeApkPath();
        console.log(`[jar-bridge] 正在通过 ADB (${REMOTE_ADB_TARGET}) 自动安装 ${apkPath}...`);
        await this.runAdb(adbBin, ['-s', REMOTE_ADB_TARGET, 'install', '-r', '-g', apkPath], 90_000);
      }

      // 拉起无界面前台 SpiderBridgeService
      try {
        await this.runAdb(
          adbBin,
          ['-s', REMOTE_ADB_TARGET, 'shell', 'am', 'start-foreground-service', '-n', BRIDGE_SERVICE],
          10_000,
        );
      } catch {
        await this.runAdb(
          adbBin,
          ['-s', REMOTE_ADB_TARGET, 'shell', 'am', 'startservice', '-n', BRIDGE_SERVICE],
          10_000,
        );
      }

      let health: BridgeHealthPayload | null = null;
      for (let i = 0; i < 20; i++) {
        health = await this.probeHealth(bridgeUrl, 2000);
        if (health) break;
        await new Promise(r => setTimeout(r, 1000));
      }
      if (!health) {
        throw new Error(`已拉起 SpiderBridgeService，但 ${bridgeUrl}/bridge/health 暂未响应`);
      }

      this.state = 'running';
      this.lastHealth = health;
      this.startedAt = Date.now();
      this.lastUsedAt = Date.now();
      this.lastError = null;
      console.log(
        `[jar-bridge] Redroid SpiderBridge 自动就绪 (${bridgeUrl}, Android ${health.androidVersion}, ${health.abi})`,
      );
      return this.getStatus(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = 'error';
      this.lastError = msg;
      throw err;
    }
  }

  async start(): Promise<JarBridgeStatus> {
    if (this.startPromise) {
      return this.startPromise;
    }

    const cfg = store.getJarBridgeSettings();
    if (cfg.mode === 'external') {
      const url = this.getEffectiveBridgeUrl(cfg);
      if (!url) {
        this.state = 'error';
        this.lastError = '请先填写外部安卓设备的桥接地址（如 http://192.168.1.50:9978）';
        throw new Error(this.lastError);
      }
      if (REMOTE_ADB_TARGET) {
        this.startPromise = this.doBootstrapRemoteAdb(url).finally(() => {
          this.startPromise = null;
        });
        return this.startPromise;
      }
      const health = await this.probeHealth(url, 4000);
      if (!health) {
        this.state = 'error';
        this.lastError = `无法连接到外部 Android Spider Bridge (${url}/bridge/health)`;
        throw new Error(this.lastError);
      }
      this.state = 'running';
      this.lastHealth = health;
      this.startedAt = Date.now();
      this.lastUsedAt = Date.now();
      this.lastError = null;
      return this.getStatus(false);
    }

    if (this.shouldDelegateToHostDaemon(cfg)) {
      this.startPromise = (async () => {
        this.state = 'starting';
        this.lastError = null;
        await this.fetchHostDaemon('/settings', {
          method: 'POST',
          body: {
            avdName: cfg.avdName,
            memoryMb: cfg.memoryMb,
            idleShutdownMinutes: cfg.idleShutdownMinutes,
            autoStart: cfg.autoStart,
          },
          timeoutMs: 3_000,
        }).catch(() => {});
        await this.fetchHostDaemon('/start', { method: 'POST', timeoutMs: 165_000 });
        return this.getStatus(true);
      })().finally(() => {
        this.startPromise = null;
      });
      return this.startPromise;
    }

    this.startPromise = this.doStartEmulator(cfg).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async doStartEmulator(cfg: JarBridgeSettings): Promise<JarBridgeStatus> {
    const bridgeUrl = `http://127.0.0.1:${LOCAL_FORWARD_PORT}`;

    // 1. 已运行则直接复用
    const existingHealth = await this.probeHealth(bridgeUrl, 1500);
    if (existingHealth) {
      this.state = 'running';
      this.lastHealth = existingHealth;
      this.startedAt = this.startedAt ?? Date.now();
      this.lastUsedAt = Date.now();
      this.lastError = null;
      return this.getStatus(false);
    }

    const emulatorBin = resolveEmulatorBin();
    const adbBin = resolveAdbBin();
    if (!emulatorBin || !adbBin) {
      this.state = 'error';
      this.lastError = '未找到 Android SDK emulator 或 adb，请检查 ANDROID_HOME';
      throw new Error(this.lastError);
    }
    if (!checkAvdExists(cfg.avdName)) {
      this.state = 'error';
      this.lastError = `未找到 AVD "${cfg.avdName}"，请先创建对应 ARM64 AVD`;
      throw new Error(this.lastError);
    }

    this.state = 'starting';
    this.lastError = null;

    try {
      let serial = await this.findBootedEmulatorSerial(adbBin);
      let procExited = false;
      let exitedDetail = '';
      const emuLogs: string[] = [];
      const appendEmuLog = (chunk: Buffer | string) => {
        const lines = String(chunk)
          .split(/\r?\n/)
          .map(s => s.trim())
          .filter(Boolean);
        for (const line of lines) {
          emuLogs.push(line);
          if (emuLogs.length > 30) emuLogs.shift();
          if (/\b(ERROR|FATAL)\b/i.test(line)) {
            console.warn(`[jar-bridge][emu] ${line}`);
          }
        }
      };

      if (!serial) {
        await cleanupStaleAvdLocks(cfg.avdName);
        const sdkRoot = resolveSdkRoot();
        const emuArgs = [
          '-avd',
          cfg.avdName,
          '-port',
          String(EMULATOR_CONSOLE_PORT),
          '-no-window',
          '-no-audio',
          '-no-boot-anim',
          '-no-metrics',
          '-gpu',
          'swiftshader_indirect',
          '-memory',
          String(cfg.memoryMb),
        ];

        const child = spawn(emulatorBin, emuArgs, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            ANDROID_HOME: sdkRoot,
            ANDROID_SDK_ROOT: sdkRoot,
          },
        });
        child.stdout?.on('data', appendEmuLog);
        child.stderr?.on('data', appendEmuLog);
        this.child = child;
        child.on('error', err => {
          procExited = true;
          exitedDetail = err instanceof Error ? err.message : String(err);
        });
        child.on('exit', (code, signal) => {
          console.log(`[jar-bridge] 无头安卓模拟器已退出 (code=${code}${signal ? `, signal=${signal}` : ''})`);
          procExited = true;
          exitedDetail = `code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}`;
          if (this.child === child) {
            this.child = null;
            this.activeSerial = null;
            if (this.state !== 'starting') {
              this.state = 'stopped';
              this.startedAt = null;
              this.lastHealth = null;
            }
          }
        });
        serial = EMULATOR_SERIAL;
      }

      this.activeSerial = serial;

      // 等待设备上线并完成系统启动
      const deadline = Date.now() + 150_000;
      let booted = false;
      while (Date.now() < deadline) {
        if (procExited) {
          const tail = emuLogs.slice(-3).join(' | ');
          throw new Error(`无头安卓模拟器启动后异常退出 (${exitedDetail})${tail ? `: ${tail}` : ''}`);
        }
        try {
          const prop = await this.runAdb(adbBin, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], 5_000);
          if (prop.trim() === '1') {
            booted = true;
            break;
          }
        } catch {
          // 仍在启动中
        }
        await new Promise(r => setTimeout(r, 2000));
      }
      if (!booted) {
        throw new Error('无头安卓模拟器启动超时 (>150s)');
      }

      // 确保 SpiderBridge APK 已安装
      let installed = false;
      try {
        const pmOut = await this.runAdb(adbBin, ['-s', serial, 'shell', 'pm', 'path', ANDROID_PACKAGE], 8_000);
        installed = pmOut.includes('package:');
      } catch {
        installed = false;
      }

      if (!installed) {
        const apkPath = await ensureBridgeApkPath();
        console.log(`[jar-bridge] 正在安装 SpiderBridge APK (${apkPath})...`);
        await this.runAdb(adbBin, ['-s', serial, 'install', '-r', '-g', apkPath], 90_000);
      }

      // 启动无界面前台 Service 并转发端口
      try {
        await this.runAdb(
          adbBin,
          ['-s', serial, 'shell', 'am', 'start-foreground-service', '-n', BRIDGE_SERVICE],
          10_000,
        );
      } catch {
        await this.runAdb(adbBin, ['-s', serial, 'shell', 'am', 'startservice', '-n', BRIDGE_SERVICE], 10_000);
      }

      await this.runAdb(
        adbBin,
        ['-s', serial, 'forward', `tcp:${LOCAL_FORWARD_PORT}`, `tcp:${DEVICE_SERVER_PORT}`],
        10_000,
      );

      // 轮询 /bridge/health 确认 NanoHTTPD 就绪
      let health: BridgeHealthPayload | null = null;
      for (let i = 0; i < 20; i++) {
        health = await this.probeHealth(bridgeUrl, 2000);
        if (health) break;
        await new Promise(r => setTimeout(r, 1000));
      }
      if (!health) {
        throw new Error('SpiderBridgeService 已启动但 /bridge/health 无响应');
      }

      this.state = 'running';
      this.lastHealth = health;
      this.startedAt = Date.now();
      this.lastUsedAt = Date.now();
      this.lastError = null;
      console.log(
        `[jar-bridge] 无头安卓模拟器已就绪 (${bridgeUrl}, Android ${health.androidVersion}, ${health.abi})`,
      );
      return this.getStatus(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = 'error';
      this.lastError = msg;
      throw err;
    }
  }

  async stop(): Promise<JarBridgeStatus> {
    const cfg = store.getJarBridgeSettings();
    if (this.shouldDelegateToHostDaemon(cfg)) {
      try {
        await this.fetchHostDaemon('/stop', { method: 'POST', timeoutMs: 15_000 });
      } catch {
        // ignore
      }
      this.state = 'stopped';
      this.startedAt = null;
      this.lastUsedAt = null;
      this.lastError = null;
      return this.getStatus(true);
    }

    const adbBin = resolveAdbBin();
    const proc = this.child;
    const serial = this.activeSerial || (adbBin ? await this.findBootedEmulatorSerial(adbBin) : null);

    if (adbBin && serial) {
      try {
        await this.runAdb(adbBin, ['-s', serial, 'forward', '--remove', `tcp:${LOCAL_FORWARD_PORT}`], 5_000);
      } catch {
        // ignore
      }
      try {
        await this.runAdb(adbBin, ['-s', serial, 'emu', 'kill'], 8_000);
      } catch {
        // ignore
      }
    }

    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const exitedCleanly = await waitForChildExit(proc, 12_000);
      if (!exitedCleanly && !proc.killed) {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
        await waitForChildExit(proc, 4_000);
      }
    }

    this.child = null;
    this.activeSerial = null;
    this.state = 'stopped';
    this.startedAt = null;
    this.lastUsedAt = null;
    this.lastHealth = null;
    this.lastError = null;
    return this.getStatus(false);
  }

  async ensureReady(): Promise<string> {
    const cfg = store.getJarBridgeSettings();
    if (!cfg.enabled) {
      throw new Error('Android JAR 桥接未启用，请在设置页开启');
    }
    const bridgeUrl = this.getEffectiveBridgeUrl(cfg);
    if (!bridgeUrl) {
      throw new Error('Android JAR 桥接地址未配置');
    }

    if (cfg.mode === 'external') {
      if (this.state !== 'running' && REMOTE_ADB_TARGET) {
        await this.start();
      }
      this.lastUsedAt = Date.now();
      return bridgeUrl;
    }

    if (this.shouldDelegateToHostDaemon(cfg)) {
      if (this.state !== 'running') {
        if (!cfg.autoStart) {
          throw new Error('无头安卓模拟器未运行，请在设置页点击「启动无头模拟器」或开启自动唤醒');
        }
        await this.start();
      }
      this.lastUsedAt = Date.now();
      return HOST_DAEMON_URL;
    }

    if (this.state === 'running') {
      this.lastUsedAt = Date.now();
      return bridgeUrl;
    }

    if (!cfg.autoStart) {
      throw new Error('无头安卓模拟器未运行，请在设置页点击「启动模拟器」或开启自动唤醒');
    }

    await this.start();
    this.lastUsedAt = Date.now();
    return bridgeUrl;
  }

  private normalizeJarExt(rawExt?: string): string {
    const ext = rawExt ?? '';
    if (!ext || !ext.includes('Cloud-drive')) return ext;
    // 将相对路径（如 {"Cloud-drive":"tvfan/Cloud-drive.txt"}）补全为模拟器内置文件服务 URL，
    // 以便冷启动时直接读取自动同步进去的 /sdcard/tvfan/Cloud-drive.txt
    return ext.replace(
      /"Cloud-drive"\s*:\s*"(?!https?:\/\/|file:\/\/)([^"]+)"/g,
      (_m, relPath: string) =>
        `"Cloud-drive":"http://127.0.0.1:${DEVICE_SERVER_PORT}/file/${relPath.replace(/^\/+/, '')}"`,
    );
  }

  private isTransientBridgeFetchError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    const text = `${err.name} ${err.message} ${cause?.code ?? ''} ${cause?.message ?? ''}`.toLowerCase();
    return (
      text.includes('fetch failed') ||
      text.includes('econnreset') ||
      text.includes('econnrefused') ||
      text.includes('epipe') ||
      text.includes('und_err_socket') ||
      text.includes('other side closed') ||
      text.includes('socket hang up')
    );
  }

  private isSpiderInitIncompleteError(msg?: string): boolean {
    if (!msg) return false;
    return /init incomplete|远程配置未初始化|config not found|not initialized|配置未初始化/i.test(msg);
  }

  private getEffectiveSpiderKey(siteKey: string): string {
    const epoch = this.spiderKeyEpoch.get(siteKey) ?? 0;
    return epoch > 0 ? `${siteKey}#r${epoch}` : siteKey;
  }

  private async recoverPoisonedSpider(
    bridgeUrl: string,
    siteKey: string,
    needFullClear: boolean,
  ): Promise<void> {
    const lockKey = `${siteKey}|${needFullClear ? 'clear' : 'bump'}`;
    const existing = this.spiderRecoverLocks.get(lockKey);
    if (existing) {
      await existing;
      return;
    }
    const work = (async () => {
      if (needFullClear) {
        const now = Date.now();
        if (now - this.lastGlobalClearAt > 30_000) {
          this.lastGlobalClearAt = now;
          try {
            await fetch(`${bridgeUrl}/bridge/spider`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                Connection: 'close',
              },
              body: JSON.stringify({ method: 'clear' }),
              signal: AbortSignal.timeout(8_000),
            });
            this.spiderKeyEpoch.clear();
          } catch {
            // ignore clear failure
          }
          await new Promise(r => setTimeout(r, 1500));
        } else {
          await new Promise(r => setTimeout(r, 1000));
        }
      } else {
        const prev = this.spiderKeyEpoch.get(siteKey) ?? 0;
        this.spiderKeyEpoch.set(siteKey, prev + 1);
        await new Promise(r => setTimeout(r, 800));
      }
    })().finally(() => {
      this.spiderRecoverLocks.delete(lockKey);
    });
    this.spiderRecoverLocks.set(lockKey, work);
    await work;
  }

  async callSpider(
    site: SiteBean,
    method: 'home' | 'category' | 'detail' | 'search' | 'play',
    args: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown>; bridgeUrl: string; proxyPort: number }> {
    let bridgeUrl = await this.ensureReady();
    this.lastUsedAt = Date.now();

    const buildBody = () =>
      JSON.stringify({
        method,
        site: {
          key: this.getEffectiveSpiderKey(site.key),
          api: site.api,
          ext: this.normalizeJarExt(site.ext),
          jar: site.jar ?? '',
        },
        args,
      });

    const doRequest = async (url: string) =>
      fetch(`${url}/bridge/spider`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          // Android NanoHTTPD 闲置后会主动关闭 keep-alive 连接，显式短连接可避免 Node undici 复用死 socket 报 fetch failed
          Connection: 'close',
        },
        body: buildBody(),
        signal: AbortSignal.timeout(45_000),
      });

    const executeWithSocketRetry = async (): Promise<{
      res: Response;
      payload: {
        ok?: boolean;
        data?: Record<string, unknown>;
        raw?: string;
        proxyPort?: number;
        error?: string;
      };
    }> => {
      let res: Response;
      try {
        res = await doRequest(bridgeUrl);
      } catch (firstErr) {
        if (!this.isTransientBridgeFetchError(firstErr)) {
          throw firstErr;
        }
        const errDetail = firstErr instanceof Error ? firstErr.message : String(firstErr);
        console.warn(
          `[jar-bridge] callSpider(${site.name}/${method}) 连接异常 (${errDetail})，自检桥接并自动重试`,
        );
        const healthy = await this.probeHealth(bridgeUrl, 2500);
        if (!healthy) {
          this.state = 'stopped';
          this.lastHealth = null;
          this.spiderKeyEpoch.clear();
          try {
            await this.start();
            bridgeUrl = await this.ensureReady();
          } catch (reviveErr) {
            console.warn(
              `[jar-bridge] 桥接自动拉起失败: ${reviveErr instanceof Error ? reviveErr.message : String(reviveErr)}`,
            );
            throw new Error('Android JAR 桥接连接中断且自动恢复失败，请稍后重试');
          }
          await new Promise(r => setTimeout(r, 400));
        } else {
          await new Promise(r => setTimeout(r, 300));
        }
        try {
          res = await doRequest(bridgeUrl);
        } catch (retryErr) {
          if (this.isTransientBridgeFetchError(retryErr)) {
            throw new Error('Android JAR 桥接连接中断，请点击「重试」或稍后再试');
          }
          throw retryErr;
        }
      }
      const payload = (await res.json()) as {
        ok?: boolean;
        data?: Record<string, unknown>;
        raw?: string;
        proxyPort?: number;
        error?: string;
      };
      return { res, payload };
    };

    let { res, payload } = await executeWithSocketRetry();

    // Wex AppV7 等 JAR 爬虫在冷启动时可能因远程配置尚未加载完而缓存了半初始化坏实例（报 AppV7 init incomplete），
    // 自动递增单站实例 key 绕过坏缓存重建；若仍未就绪再执行一次全局 JarLoader clear 重载 JAR 兜底。
    if ((!res.ok || !payload.ok) && this.isSpiderInitIncompleteError(payload.error)) {
      console.warn(
        `[jar-bridge] 检测到半初始化坏缓存 (${site.name}/${method}: ${payload.error})，重建爬虫实例并重试`,
      );
      await this.recoverPoisonedSpider(bridgeUrl, site.key, false);
      ({ res, payload } = await executeWithSocketRetry());

      if ((!res.ok || !payload.ok) && this.isSpiderInitIncompleteError(payload.error)) {
        console.warn(
          `[jar-bridge] 单实例重建仍未就绪 (${site.name}/${method})，清理 JarLoader 重新加载远程配置`,
        );
        await this.recoverPoisonedSpider(bridgeUrl, site.key, true);
        ({ res, payload } = await executeWithSocketRetry());
      }
    }

    if (!res.ok || !payload.ok) {
      throw new Error(payload.error || `Android JAR Bridge 请求失败 (HTTP ${res.status})`);
    }

    let data: Record<string, unknown> = {};
    if (payload.data && typeof payload.data === 'object') {
      data = payload.data;
    } else if (typeof payload.raw === 'string') {
      try {
        data = JSON.parse(payload.raw) as Record<string, unknown>;
      } catch {
        data = {};
      }
    }

    return {
      data,
      bridgeUrl,
      proxyPort: payload.proxyPort || DEVICE_SERVER_PORT,
    };
  }

  /**
   * 将 CatNode 配置中心保存的网盘 Cookie（夸克 / 百度 / UC 等）同步到正在运行的 Android JAR 桥接环境
   */
  async syncPanCookies(): Promise<{ synced: boolean; providers: string[] }> {
    const cfg = store.getJarBridgeSettings();
    if (!cfg.enabled) {
      return { synced: false, providers: [] };
    }

    if (this.shouldDelegateToHostDaemon(cfg)) {
      try {
        const res = await this.fetchHostDaemon<{ synced?: boolean; providers?: string[] }>(
          '/sync-pan-cookies',
          { method: 'POST', timeoutMs: 15_000 },
        );
        return {
          synced: Boolean(res.synced),
          providers: Array.isArray(res.providers) ? res.providers : [],
        };
      } catch {
        return { synced: false, providers: [] };
      }
    }

    const adbBin = resolveAdbBin();
    if (!adbBin) return { synced: false, providers: [] };
    const serial =
      cfg.mode === 'external'
        ? REMOTE_ADB_TARGET || null
        : this.activeSerial || (await this.findBootedEmulatorSerial(adbBin));
    if (!serial) return { synced: false, providers: [] };

    const cfgPath = path.join(store.dataDir, 'catnode', 'wexfnwconfig.json');
    if (!fs.existsSync(cfgPath)) return { synced: false, providers: [] };

    let quark = '';
    let baidu = '';
    let ucCookie = '';
    let ucToken = '';
    let pan115 = '';
    let pan189 = '';
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        pan?: {
          quark?: { cookie?: string };
          baidu?: { cookie?: string };
          uc?: { cookie?: string; token?: string };
          pan115?: { cookie?: string };
          pan189?: { cookie?: string };
        };
      };
      quark = typeof raw.pan?.quark?.cookie === 'string' ? raw.pan.quark.cookie.trim() : '';
      baidu = typeof raw.pan?.baidu?.cookie === 'string' ? raw.pan.baidu.cookie.trim() : '';
      ucCookie = typeof raw.pan?.uc?.cookie === 'string' ? raw.pan.uc.cookie.trim() : '';
      ucToken = typeof raw.pan?.uc?.token === 'string' ? raw.pan.uc.token.trim() : '';
      pan115 = typeof raw.pan?.pan115?.cookie === 'string' ? raw.pan.pan115.cookie.trim() : '';
      pan189 = typeof raw.pan?.pan189?.cookie === 'string' ? raw.pan.pan189.cookie.trim() : '';
    } catch {
      return { synced: false, providers: [] };
    }
    if (!quark && !baidu && !ucCookie && !ucToken && !pan115 && !pan189) {
      return { synced: false, providers: [] };
    }

    const providers: string[] = [];
    if (quark) providers.push('quark');
    if (baidu) providers.push('baidu');
    if (ucCookie || ucToken) providers.push('uc');
    if (pan115) providers.push('pan115');
    if (pan189) providers.push('pan189');

    // Android 11+ 授予外置存储管理权限，确保 JAR 爬虫可读取 /sdcard/TVBox 与 /sdcard/tvfan
    await this.runAdb(
      adbBin,
      ['-s', serial, 'shell', 'appops', 'set', ANDROID_PACKAGE, 'MANAGE_EXTERNAL_STORAGE', 'allow'],
      5_000,
    ).catch(() => {});

    const xmlEscape = (text: string) =>
      text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-pan-sync-'));
    try {
      const pushText = async (remotePath: string, content: string) => {
        if (!content) return;
        const localFile = path.join(tmpDir, `${crypto.randomBytes(4).toString('hex')}.txt`);
        fs.writeFileSync(localFile, content, 'utf8');
        const remoteDir = path.posix.dirname(remotePath);
        await this.runAdb(adbBin, ['-s', serial, 'shell', `mkdir -p "${remoteDir}"`], 5_000).catch(
          () => {},
        );
        await this.runAdb(adbBin, ['-s', serial, 'push', localFile, remotePath], 10_000).catch(
          () => {},
        );
      };

      const kvLines: string[] = [];
      if (quark) kvLines.push(`quark=${quark}`);
      if (ucCookie) kvLines.push(`uc=${ucCookie}`);
      if (baidu) kvLines.push(`baidu=${baidu}`);
      if (kvLines.length > 0) {
        const cloudDriveText = `${kvLines.join('\n')}\n`;
        await pushText('/sdcard/tvfan/Cloud-drive.txt', cloudDriveText);
        await pushText('/sdcard/TV/tvfan/Cloud-drive.txt', cloudDriveText);
        await pushText('/sdcard/TVBox/tvfan/Cloud-drive.txt', cloudDriveText);
      }

      await pushText('/sdcard/TVBox/quark_cookie.txt', quark);
      await pushText('/sdcard/TV/quark_cookie.txt', quark);
      await pushText('/sdcard/TVBox/baidu.txt', baidu);
      await pushText('/sdcard/TV/baidu_cookie.txt', baidu);
      await pushText('/sdcard/TVBox/uc_cookie.txt', ucCookie);
      await pushText('/sdcard/TV/uc_cookie.txt', ucCookie);
      await pushText('/sdcard/TVBox/uc_token.txt', ucToken);
      await pushText('/sdcard/TV/uc_token.txt', ucToken);

      try {
        let xml = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n</map>\n";
        try {
          const existing = await this.runAdb(
            adbBin,
            ['-s', serial, 'shell', `run-as ${ANDROID_PACKAGE} cat shared_prefs/spUtils.xml`],
            5_000,
          );
          if (existing.includes('<map')) xml = existing;
        } catch {
          await this.runAdb(
            adbBin,
            ['-s', serial, 'shell', `run-as ${ANDROID_PACKAGE} mkdir -p shared_prefs`],
            5_000,
          ).catch(() => {});
        }
        const updates: Record<string, string> = {
          quark_ck: quark,
          quark_cookie: quark,
          uc_ck: ucCookie,
          uc_cookie: ucCookie,
          baidu_ck: baidu,
          baidu_cookie: baidu,
          bd_ck: baidu,
          bd_cookie: baidu,
          dudu_ck: baidu,
        };
        for (const [k, v] of Object.entries(updates)) {
          if (!v) continue;
          const escaped = xmlEscape(v);
          const re = new RegExp(`<string name="${k}">[\\s\\S]*?</string>`);
          if (re.test(xml)) {
            xml = xml.replace(re, `<string name="${k}">${escaped}</string>`);
          } else {
            xml = xml.replace('</map>', `    <string name="${k}">${escaped}</string>\n</map>`);
          }
        }
        const b64 = Buffer.from(xml, 'utf8').toString('base64');
        await this.runAdb(
          adbBin,
          [
            '-s',
            serial,
            'shell',
            `run-as ${ANDROID_PACKAGE} sh -c "echo ${b64} | base64 -d > shared_prefs/spUtils.xml"`,
          ],
          8_000,
        );
      } catch {
        // ignore if app data dir not yet created
      }

      // 热推送到模拟器内置 Wex 配置中心 HTTP 接口（立即刷新运行中 Wex 系 JAR 的内存 Cookie）
      const bridgeUrl = this.getEffectiveBridgeUrl(cfg);
      if (bridgeUrl) {
        const wexActions: Array<[string, string]> = [
          ['setQuarkCookie', quark],
          ['setBaiduCookie', baidu],
          ['setUcCookie', ucCookie],
          ['setUcToken', ucToken],
          ['setPan115Cookie', pan115],
          ['setPan189Cookie', pan189],
        ];
        for (const [action, val] of wexActions) {
          if (!val) continue;
          try {
            await fetch(
              `${bridgeUrl}/proxy?do=pan&action=${action}&value=${encodeURIComponent(val)}`,
              { signal: AbortSignal.timeout(6_000) },
            );
          } catch {
            // 若当前未加载 Wex 配置中心则忽略
          }
        }
      }

      return { synced: true, providers };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}

export const jarBridgeService = new JarBridgeService();
