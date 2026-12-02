import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { SiteBean } from '../types.js';
import { store } from './store.js';
import { OKHTTP_UA } from './tvboxDecode.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const JS_CACHE_DIR = path.join(store.dataDir, 'js-spiders');
const WORKER_IDLE_TTL_MS = 10 * 60 * 1000;
const CALL_TIMEOUT_MS = 22_000;
const SHARED_DATA_BYTES = 256 * 1024; // 256KB chunked buffer per active worker
const MAX_ACTIVE_WORKERS = 16;

interface WorkerHttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  data?: unknown;
  postType?: string;
  redirect?: number;
  timeout?: number;
  buffer?: number;
}

interface WorkerHttpResponse {
  headers: Record<string, string | string[]>;
  content: string | number[];
}

function resolveAssetPath(relFromServerDir: string): string {
  const candidates = [
    path.resolve(__dirname, '..', relFromServerDir),
    path.resolve(__dirname, '../../server', relFromServerDir),
    path.resolve(process.cwd(), 'server', relFromServerDir),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`找不到 JS 运行时文件: ${relFromServerDir}`);
}

function detectCharset(
  reqHeaders: Record<string, string>,
  resContentType: string | null,
): string {
  for (const [k, v] of Object.entries(reqHeaders)) {
    if (k.toLowerCase() === 'content-type') {
      const m = String(v).match(/charset\s*=\s*([^\s;]+)/i);
      if (m?.[1]) return m[1].trim().toLowerCase();
    }
  }
  if (resContentType) {
    const m = resContentType.match(/charset\s*=\s*([^\s;]+)/i);
    if (m?.[1]) return m[1].trim().toLowerCase();
  }
  return 'utf-8';
}

function decodeBodyBytes(buf: Buffer, charset: string): string {
  const norm = charset.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const label =
    norm === 'gb2312' || norm === 'gbk' || norm === 'gb18030'
      ? 'gb18030'
      : norm === 'big5'
        ? 'big5'
        : 'utf-8';
  try {
    return new TextDecoder(label, { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

async function performWorkerHttp(
  url: string,
  options: WorkerHttpOptions = {},
): Promise<WorkerHttpResponse> {
  if (!url || !/^https?:\/\//i.test(url)) {
    return { headers: {}, content: '' };
  }

  const rawMethod = String(options.method || 'GET').toUpperCase();
  const method = rawMethod === 'HEADER' ? 'HEAD' : rawMethod;
  const headers: Record<string, string> = {};
  if (options.headers && typeof options.headers === 'object') {
    for (const [k, v] of Object.entries(options.headers)) {
      if (v != null) headers[k] = String(v);
    }
  }
  if (!Object.keys(headers).some(k => k.toLowerCase() === 'user-agent')) {
    headers['User-Agent'] = OKHTTP_UA;
  }

  const timeoutMs = Math.max(1_000, Math.min(Number(options.timeout) || 12_000, 25_000));
  const redirect: 'manual' | 'follow' = options.redirect === 0 ? 'manual' : 'follow';
  const init: RequestInit = {
    method,
    headers,
    redirect,
    signal: AbortSignal.timeout(timeoutMs),
  };

  if (method !== 'GET' && method !== 'HEAD') {
    const postType = String(options.postType || 'json').toLowerCase();
    if (options.data !== undefined && options.data !== null) {
      if (postType === 'form') {
        const params = new URLSearchParams();
        if (typeof options.data === 'object' && !Array.isArray(options.data)) {
          for (const [k, v] of Object.entries(options.data as Record<string, unknown>)) {
            params.append(k, String(v ?? ''));
          }
          init.body = params.toString();
        } else {
          init.body = String(options.data);
        }
        if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
      } else if (postType === 'form-data') {
        const form = new FormData();
        if (typeof options.data === 'object' && !Array.isArray(options.data)) {
          for (const [k, v] of Object.entries(options.data as Record<string, unknown>)) {
            form.append(k, String(v ?? ''));
          }
        }
        init.body = form;
      } else {
        init.body = typeof options.data === 'string' ? options.data : JSON.stringify(options.data);
        if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      }
    } else if (options.body !== undefined) {
      init.body = String(options.body);
    }
  }

  try {
    const res = await fetch(url, init);
    const outHeaders: Record<string, string | string[]> = {};
    res.headers.forEach((val, key) => {
      outHeaders[key] = val;
    });
    const setCookies =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    if (setCookies.length === 1) {
      outHeaders['set-cookie'] = setCookies[0];
    } else if (setCookies.length > 1) {
      outHeaders['set-cookie'] = setCookies;
    }

    const buf = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
    const bufferMode = Number(options.buffer ?? 0);

    if (bufferMode === 1) {
      const arr = new Array<number>(buf.length);
      for (let i = 0; i < buf.length; i++) {
        // Signed byte matching Android Connect.java
        arr[i] = buf[i] > 127 ? buf[i] - 256 : buf[i];
      }
      return { headers: outHeaders, content: arr };
    }
    if (bufferMode === 2) {
      return { headers: outHeaders, content: buf.toString('base64') };
    }

    const charset = detectCharset(headers, res.headers.get('content-type'));
    return {
      headers: outHeaders,
      content: decodeBodyBytes(buf, charset),
    };
  } catch {
    return { headers: {}, content: '' };
  }
}

interface PendingCall {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class JsSpiderWorkerHandle {
  readonly cacheKey: string;
  readonly siteName: string;
  private worker: Worker;
  private ctrl: Int32Array;
  private dataBytes: Uint8Array;
  private callSeq = 0;
  private pendingCalls = new Map<number, PendingCall>();
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  lastUsedAt = Date.now();

  constructor(cacheKey: string, site: SiteBean) {
    this.cacheKey = cacheKey;
    this.siteName = site.name;

    fs.mkdirSync(JS_CACHE_DIR, { recursive: true });
    const workerPath = resolveAssetPath('js-spider-worker.mjs');
    const loaderPath = resolveAssetPath('js-spider-loader.mjs');
    const libDir = resolveAssetPath('js-lib');

    const ctrlBuffer = new SharedArrayBuffer(16);
    const dataBuffer = new SharedArrayBuffer(SHARED_DATA_BYTES);
    this.ctrl = new Int32Array(ctrlBuffer);
    this.dataBytes = new Uint8Array(dataBuffer);

    this.worker = new Worker(workerPath, {
      execArgv: [],
      workerData: {
        loaderPath,
        libDir,
        cacheDir: JS_CACHE_DIR,
        ctrlBuffer,
        dataBuffer,
        siteKey: site.key,
        siteApi: site.api,
        siteExt: site.ext ?? '',
      },
    });

    this.worker.on('message', (msg: Record<string, unknown>) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'sync-http') {
        void this.handleSyncHttp(
          String(msg.url ?? ''),
          (msg.options ?? {}) as WorkerHttpOptions,
        );
        return;
      }
      if (msg.type === 'async-http') {
        const reqId = Number(msg.reqId ?? 0);
        void performWorkerHttp(
          String(msg.url ?? ''),
          (msg.options ?? {}) as WorkerHttpOptions,
        ).then(res => {
          if (!this.disposed) {
            this.worker.postMessage({ type: 'async-http-res', reqId, res });
          }
        });
        return;
      }
      if (msg.type === 'call-res') {
        const id = Number(msg.id ?? 0);
        const pending = this.pendingCalls.get(id);
        if (!pending) return;
        this.pendingCalls.delete(id);
        clearTimeout(pending.timer);
        if (msg.ok) {
          pending.resolve(
            msg.data && typeof msg.data === 'object'
              ? (msg.data as Record<string, unknown>)
              : {},
          );
        } else {
          pending.reject(new Error(String(msg.error || `JS 爬虫 "${this.siteName}" 执行失败`)));
        }
      }
    });

    this.worker.on('error', err => {
      this.failAll(new Error(`JS 爬虫 "${this.siteName}" 运行异常: ${err.message}`));
    });

    this.worker.on('exit', code => {
      if (!this.disposed) {
        this.disposed = true;
        this.failAll(new Error(`JS 爬虫 "${this.siteName}" 进程意外退出 (code=${code})`));
      }
    });
  }

  get isAlive(): boolean {
    return !this.disposed;
  }

  private async handleSyncHttp(url: string, options: WorkerHttpOptions): Promise<void> {
    const res = await performWorkerHttp(url, options);
    if (this.disposed) return;

    const payload = Buffer.from(JSON.stringify(res), 'utf8');
    const totalLen = payload.length;
    Atomics.store(this.ctrl, 1, totalLen);

    if (totalLen === 0) {
      Atomics.store(this.ctrl, 2, 0);
      Atomics.store(this.ctrl, 0, 3);
      Atomics.notify(this.ctrl, 0, 1);
      return;
    }

    let offset = 0;
    while (offset < totalLen && !this.disposed) {
      const chunkLen = Math.min(SHARED_DATA_BYTES, totalLen - offset);
      this.dataBytes.set(payload.subarray(offset, offset + chunkLen), 0);
      offset += chunkLen;
      const isLast = offset >= totalLen;

      Atomics.store(this.ctrl, 2, chunkLen);
      Atomics.store(this.ctrl, 0, isLast ? 3 : 1);
      Atomics.notify(this.ctrl, 0, 1);

      if (!isLast) {
        // Poll briefly on event loop until worker acks chunk (state === 2)
        const deadline = Date.now() + 10_000;
        while (!this.disposed && Atomics.load(this.ctrl, 0) !== 2) {
          if (Date.now() > deadline) return;
          await new Promise(r => setImmediate(r));
        }
      }
    }
  }

  call(
    method: 'home' | 'category' | 'detail' | 'search' | 'play',
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.lastUsedAt = Date.now();
    // Serialize calls per spider instance (drpy2 keeps module-level MY_URL / HOST state)
    const run = this.queue.then(() => this.invokeDirect(method, args));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private invokeDirect(
    method: 'home' | 'category' | 'detail' | 'search' | 'play',
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (this.disposed) {
      return Promise.reject(new Error(`JS 爬虫 "${this.siteName}" 已停止`));
    }
    const id = ++this.callSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(id);
        this.dispose();
        reject(new Error(`JS 爬虫 "${this.siteName}" 执行超时 (${method})`));
      }, CALL_TIMEOUT_MS);

      this.pendingCalls.set(id, { resolve, reject, timer });
      this.worker.postMessage({ type: 'call', id, method, args });
    });
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pendingCalls) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pendingCalls.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failAll(new Error(`JS 爬虫 "${this.siteName}" 已重置`));
    try {
      Atomics.store(this.ctrl, 0, 3);
      Atomics.notify(this.ctrl, 0, 1);
    } catch {
      // ignore
    }
    void this.worker.terminate();
  }
}

class JsSpiderManager {
  private workers = new Map<string, JsSpiderWorkerHandle>();
  private gcTimer: NodeJS.Timeout | null = null;

  private ensureGcTimer(): void {
    if (this.gcTimer) return;
    this.gcTimer = setInterval(() => {
      const now = Date.now();
      for (const [k, handle] of this.workers.entries()) {
        if (!handle.isAlive || now - handle.lastUsedAt > WORKER_IDLE_TTL_MS) {
          handle.dispose();
          this.workers.delete(k);
        }
      }
      if (this.workers.size === 0 && this.gcTimer) {
        clearInterval(this.gcTimer);
        this.gcTimer = null;
      }
    }, 60_000);
    this.gcTimer.unref?.();
  }

  private getOrCreateWorker(site: SiteBean): JsSpiderWorkerHandle {
    const extHash = crypto
      .createHash('md5')
      .update(`${site.api}\n${site.ext ?? ''}`)
      .digest('hex')
      .slice(0, 12);
    const cacheKey = `${site.key}::${extHash}`;
    const existing = this.workers.get(cacheKey);
    if (existing && existing.isAlive) {
      existing.lastUsedAt = Date.now();
      return existing;
    }

    // Evict LRU worker if pool exceeds limit
    if (this.workers.size >= MAX_ACTIVE_WORKERS) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, h] of this.workers.entries()) {
        if (h.lastUsedAt < oldestTime) {
          oldestTime = h.lastUsedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        this.workers.get(oldestKey)?.dispose();
        this.workers.delete(oldestKey);
      }
    }

    const handle = new JsSpiderWorkerHandle(cacheKey, site);
    this.workers.set(cacheKey, handle);
    this.ensureGcTimer();
    return handle;
  }

  async run(
    site: SiteBean,
    method: 'home' | 'category' | 'detail' | 'search' | 'play',
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const handle = this.getOrCreateWorker(site);
    try {
      return await handle.call(method, args);
    } catch (err) {
      if (!handle.isAlive) {
        this.workers.delete(handle.cacheKey);
      }
      throw err;
    }
  }

  resetCache(): void {
    for (const handle of this.workers.values()) {
      handle.dispose();
    }
    this.workers.clear();
    if (this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
  }
}

export const jsSpiderManager = new JsSpiderManager();

export async function runJsSpider(
  site: SiteBean,
  method: 'home' | 'category' | 'detail' | 'search' | 'play',
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return jsSpiderManager.run(site, method, args);
}
