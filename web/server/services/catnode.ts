import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { store } from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RESTART_WINDOW_MS = 5 * 60 * 1000;
const MAX_RESTARTS_IN_WINDOW = 5;

function resolveBootstrapScript(): string {
  // 开发态: server/services/catnode.ts -> ../catnode-bootstrap.cjs
  // 构建态: dist-server/services/catnode.js -> ../../server/catnode-bootstrap.cjs
  const candidates = [
    path.resolve(__dirname, '../catnode-bootstrap.cjs'),
    path.resolve(__dirname, '../../server/catnode-bootstrap.cjs'),
    path.resolve(process.cwd(), 'server/catnode-bootstrap.cjs'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('找不到 catnode-bootstrap.cjs');
}

function configURLForScript(scriptUrl: string): string | null {
  if (!scriptUrl.toLowerCase().endsWith('.js')) return null;
  return `${scriptUrl.slice(0, -3)}.config.js`;
}

class CatNodeRuntimeService {
  private child: ChildProcess | null = null;
  private controlPort = 0;
  private serverPort = 0;
  private lastBundleDir: string | null = null;
  private shuttingDown = false;
  private recoverPromise: Promise<void> | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartTimestamps: number[] = [];
  private recoveredListeners: Array<() => void> = [];
  private readonly dataDir: string;

  constructor() {
    this.dataDir = path.join(store.dataDir, 'catnode');
    process.on('exit', () => this.shutdown());
  }

  get isRunning(): boolean {
    return this.serverPort > 0;
  }

  get baseURL(): string | null {
    return this.serverPort > 0 ? `http://127.0.0.1:${this.serverPort}` : null;
  }

  get port(): number {
    return this.serverPort;
  }

  onRecovered(listener: () => void): void {
    this.recoveredListeners.push(listener);
  }

  shutdown(): void {
    this.shuttingDown = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child && !this.child.killed) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.child = null;
    this.controlPort = 0;
    this.serverPort = 0;
  }

  async load(scriptContent: string, scriptUrl: string): Promise<string> {
    this.shuttingDown = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    await this.startEngineIfNeeded();
    const bundleDir = await this.prepareBundle(scriptContent, scriptUrl);
    this.lastBundleDir = bundleDir;
    this.serverPort = await this.runBundle(bundleDir);
    this.restartTimestamps = [];
    return this.requestText('/config');
  }

  private scheduleAutoRecovery(): void {
    if (this.shuttingDown || !this.lastBundleDir || this.restartTimer || this.recoverPromise) {
      return;
    }
    const now = Date.now();
    this.restartTimestamps = this.restartTimestamps.filter(ts => now - ts < RESTART_WINDOW_MS);
    if (this.restartTimestamps.length >= MAX_RESTARTS_IN_WINDOW) {
      console.error('[catnode] 短时间内崩溃次数过多，暂停自动重启，请在设置页重新加载配置');
      return;
    }
    const delayMs = Math.min(15_000, 1000 * 2 ** this.restartTimestamps.length);
    console.warn(`[catnode] 检测到子进程异常退出，将在 ${delayMs}ms 后自动拉起...`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.ensureRecovered().catch(err => {
        console.error('[catnode] 自动重启失败:', err);
      });
    }, delayMs);
    this.restartTimer.unref();
  }

  async ensureRecovered(): Promise<void> {
    if (this.serverPort > 0 && this.child && !this.child.killed) {
      return;
    }
    if (this.shuttingDown || !this.lastBundleDir) {
      throw new Error('CatNode 配置包服务未运行');
    }
    if (this.recoverPromise) {
      return this.recoverPromise;
    }

    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const bundleDir = this.lastBundleDir;
    this.recoverPromise = (async () => {
      const now = Date.now();
      this.restartTimestamps = this.restartTimestamps.filter(ts => now - ts < RESTART_WINDOW_MS);
      if (this.restartTimestamps.length >= MAX_RESTARTS_IN_WINDOW) {
        throw new Error('CatNode 子进程多次异常退出，请在设置页重新加载配置');
      }
      this.restartTimestamps.push(now);
      await this.startEngineIfNeeded();
      this.serverPort = await this.runBundle(bundleDir);
      console.log(`[catnode] 子进程已自动恢复，监听端口 ${this.serverPort}`);
      for (const cb of this.recoveredListeners) {
        try {
          cb();
        } catch {
          // ignore
        }
      }
    })().finally(() => {
      this.recoverPromise = null;
    });

    return this.recoverPromise;
  }

  async request(reqPath: string, json?: Record<string, unknown>): Promise<Buffer> {
    if (!this.baseURL && this.lastBundleDir && !this.shuttingDown) {
      await this.ensureRecovered();
    }
    const base = this.baseURL;
    if (!base) {
      throw new Error('CatNode 配置包服务未运行');
    }
    const url = new URL(reqPath, base);
    const res = await fetch(url, {
      method: json ? 'POST' : 'GET',
      headers: json ? { 'Content-Type': 'application/json' } : undefined,
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    if (!res.ok) {
      const msg = buf.toString('utf8').slice(0, 400);
      const err = new Error(`CatNode 请求失败 (${res.status}): ${msg}`) as Error & {
        statusCode?: number;
        responseBody?: string;
      };
      err.statusCode = res.status;
      err.responseBody = msg;
      throw err;
    }
    return buf;
  }

  async requestText(reqPath: string, json?: Record<string, unknown>): Promise<string> {
    const buf = await this.request(reqPath, json);
    return buf.toString('utf8');
  }

  private ensureCommonJsBoundary(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    // 防止 Node 向上读取到 web/package.json 的 "type": "module"，导致 Cat 配置包的 index.js / index.config.js 无法以 CommonJS 加载
    const pkgPath = path.join(this.dataDir, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      fs.writeFileSync(pkgPath, JSON.stringify({ type: 'commonjs' }, null, 2), 'utf8');
    }
  }

  private async startEngineIfNeeded(): Promise<void> {
    if (this.controlPort > 0 && this.child && !this.child.killed) {
      return;
    }
    this.ensureCommonJsBoundary();
    const portFile = path.join(this.dataDir, 'control.port');
    try {
      fs.unlinkSync(portFile);
    } catch {
      // ignore
    }

    const bootstrapPath = resolveBootstrapScript();
    const child = spawn(process.execPath, [bootstrapPath, this.dataDir, String(process.pid)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    this.child = child;

    child.stdout?.on('data', chunk => {
      process.stdout.write(String(chunk));
    });
    child.stderr?.on('data', chunk => {
      process.stderr.write(String(chunk));
    });
    child.on('exit', code => {
      console.warn(`[catnode] 子进程已退出 (code=${code})`);
      if (this.child === child) {
        this.child = null;
        this.controlPort = 0;
        this.serverPort = 0;
        if (!this.shuttingDown && this.lastBundleDir) {
          this.scheduleAutoRecovery();
        }
      }
    });

    for (let i = 0; i < 150; i++) {
      if (fs.existsSync(portFile)) {
        const text = fs.readFileSync(portFile, 'utf8').trim();
        const port = Number(text);
        if (Number.isInteger(port) && port > 0) {
          this.controlPort = port;
          return;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('CatNode 控制进程启动超时');
  }

  private async prepareBundle(scriptContent: string, scriptUrl: string): Promise<string> {
    this.ensureCommonJsBoundary();
    const md5 = crypto.createHash('md5').update(scriptUrl).digest('hex');
    const dir = path.join(this.dataDir, 'source', md5);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.js'), scriptContent, 'utf8');

    const configFile = path.join(dir, 'index.config.js');
    const cfgUrl = configURLForScript(scriptUrl);
    if (cfgUrl) {
      try {
        const timeoutMs = fs.existsSync(configFile) ? 5000 : 15000;
        const res = await fetch(cfgUrl, { signal: AbortSignal.timeout(timeoutMs) });
        if (res.ok) {
          const text = await res.text();
          if (text.trim().length > 0) {
            fs.writeFileSync(configFile, text, 'utf8');
            return dir;
          }
        }
      } catch (err) {
        console.warn('[catnode] 下载 index.config.js 失败，回退本地/空配置:', err);
      }
    }

    if (!fs.existsSync(configFile)) {
      fs.writeFileSync(configFile, 'module.exports = {};', 'utf8');
    }
    return dir;
  }

  private async runBundle(dir: string): Promise<number> {
    const res = await fetch(`http://127.0.0.1:${this.controlPort}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dir }),
      signal: AbortSignal.timeout(45_000),
    });
    const data = (await res.json()) as { port?: number; error?: string };
    if (!res.ok || !data.port) {
      throw new Error(data.error || `配置包启动失败 (${res.status})`);
    }
    return data.port;
  }
}

export const catNodeRuntime = new CatNodeRuntimeService();
