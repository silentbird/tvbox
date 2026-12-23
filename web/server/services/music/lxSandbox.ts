import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { normKey, searchKuwoTracks } from './metadata.js';
import { musicStore } from './store.js';
import type {
  MusicAlternativeResult,
  MusicPlatform,
  MusicQuality,
  MusicResolvedAudio,
  MusicSourceConfig,
  MusicTrack,
} from './types.js';

const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BILI_REFERER = 'https://www.bilibili.com/';

type LxRequestHandler = (payload: {
  source: string;
  action: string;
  info: {
    type: string;
    musicInfo: Record<string, unknown>;
  };
}) => Promise<string>;

interface LoadedLxInstance {
  sourceId: string;
  url: string;
  loadedAt: number;
  platforms: Record<string, string[]>;
  handler: LxRequestHandler;
}

const lxInstanceCache = new Map<string, LoadedLxInstance>();
const LX_SCRIPT_TTL_MS = 6 * 60 * 60_000;

const resolvedUrlCache = new Map<string, { expiresAt: number; data: MusicResolvedAudio }>();
const RESOLVED_TTL_MS = 8 * 60_000;

const kuwoCrossCache = new Map<string, { expiresAt: number; track: MusicTrack | null }>();

/** 按 sourceId:platform 记录连续失败/超时冷却，避免已失效的组合反复拖慢切歌 */
const sourcePlatFailMap = new Map<string, { fails: number; coolUntil: number }>();
const COOLDOWN_MS = 10 * 60_000;

function isSourcePlatformCooledDown(sourceId: string, platform: string): boolean {
  const rec = sourcePlatFailMap.get(`${sourceId}:${platform}`);
  if (!rec) return false;
  if (rec.coolUntil > Date.now()) return true;
  sourcePlatFailMap.delete(`${sourceId}:${platform}`);
  return false;
}

function recordSourcePlatformResult(sourceId: string, platform: string, ok: boolean, isTimeout = false): void {
  const key = `${sourceId}:${platform}`;
  if (ok) {
    sourcePlatFailMap.delete(key);
    return;
  }
  const prev = sourcePlatFailMap.get(key) ?? { fails: 0, coolUntil: 0 };
  const fails = prev.fails + (isTimeout ? 2 : 1);
  sourcePlatFailMap.set(key, {
    fails,
    coolUntil: fails >= 2 ? Date.now() + COOLDOWN_MS : 0,
  });
}

/** 并发竞速：返回第一个非 null 的解析结果，全部失败或为空则返回 null */
function raceFirstValid<T>(tasks: Array<Promise<T | null>>): Promise<T | null> {
  if (tasks.length === 0) return Promise.resolve(null);
  return new Promise<T | null>(resolve => {
    let remaining = tasks.length;
    let settled = false;
    for (const p of tasks) {
      p.then(
        val => {
          if (!settled && val !== null) {
            settled = true;
            resolve(val);
            return;
          }
          remaining--;
          if (!settled && remaining === 0) resolve(null);
        },
        () => {
          remaining--;
          if (!settled && remaining === 0) resolve(null);
        },
      );
    }
  });
}

// B 站临时 buvid3 缓存
let cachedBuvid3: { value: string; expiresAt: number } | null = null;
const biliMatchCache = new Map<string, { expiresAt: number; bvid: string; cid: number }>();

const BILI_BAD_RE =
  /翻唱|cover|翻自|伴奏|纯音乐版|钢琴版|吉他|教学|教程|翻跳|舞蹈|reaction|片段|cut|串烧|鬼畜|改编|remix|dj版|女声版|男声版|练习|合集|试听|1小时|循环|instrumental|karaoke|sped ?up|slowed|nightcore/iu;
const BILI_HIRES_RE = /无损|Hi-?Res|FLAC|24 ?bit|母带|SQ|杜比全景声/iu;
const BILI_HQ_RE = /高音质|高品质|320 ?k|HQ|录音室|官方|CD音质/iu;
const BILI_LIVE_RE = /现场|live|演唱会/i;

function makeLxRequest() {
  return function lxRequest(
    url: string,
    optionsOrCb: Record<string, unknown> | ((err: unknown, resp: unknown, body: unknown) => void),
    maybeCb?: (err: unknown, resp: unknown, body: unknown) => void,
  ) {
    let options: Record<string, unknown>;
    let callback: (err: unknown, resp: unknown, body: unknown) => void;
    if (typeof optionsOrCb === 'function') {
      callback = optionsOrCb;
      options = {};
    } else {
      options = optionsOrCb || {};
      callback = maybeCb || (() => {});
    }

    const method = String(options.method || 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    if (options.headers && typeof options.headers === 'object') {
      for (const [k, v] of Object.entries(options.headers as Record<string, unknown>)) {
        if (v !== undefined && v !== null) headers[k] = String(v);
      }
    }
    const timeout = Math.min(Number(options.timeout) || 8500, 12_000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    let body: string | Uint8Array | undefined;
    if (options.body !== undefined && options.body !== null) {
      if (typeof options.body === 'object' && !(options.body instanceof Uint8Array)) {
        body = JSON.stringify(options.body);
        if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/json';
        }
      } else {
        body = options.body as string | Uint8Array;
      }
    } else if (options.form && typeof options.form === 'object') {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(options.form as Record<string, unknown>)) {
        sp.set(k, String(v ?? ''));
      }
      body = sp.toString();
      if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    }

    fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
      redirect: options.follow_max === 0 ? 'manual' : 'follow',
    })
      .then(async res => {
        clearTimeout(timer);
        const buf = Buffer.from(await res.arrayBuffer());
        const rawText = buf.toString('utf8');
        let parsedBody: unknown = rawText;
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          // 保留原文
        }
        const resHeaders: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          resHeaders[k] = v;
        });
        const resp = {
          statusCode: res.status,
          statusMessage: res.statusText,
          headers: resHeaders,
          body: parsedBody,
          raw: buf,
        };
        callback(null, resp, parsedBody);
      })
      .catch(err => {
        clearTimeout(timer);
        callback(err, null, null);
      });

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  };
}

async function fetchLxScriptCode(source: MusicSourceConfig): Promise<string> {
  if (source.customScript && source.customScript.trim()) {
    return source.customScript;
  }
  const cacheFile = path.join(musicStore.scriptsDir, `${source.id}.js`);
  try {
    if (fs.existsSync(cacheFile)) {
      const stat = fs.statSync(cacheFile);
      if (Date.now() - stat.mtimeMs < LX_SCRIPT_TTL_MS && stat.size > 100) {
        return fs.readFileSync(cacheFile, 'utf8');
      }
    }
  } catch {
    // 忽略本地缓存读失败
  }

  const res = await fetch(source.url, {
    headers: { 'User-Agent': BILI_UA },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`拉取音源脚本失败 HTTP ${res.status}`);
  const code = await res.text();
  if (!code || code.trimStart().startsWith('<!DOCTYPE') || code.trimStart().startsWith('<html')) {
    throw new Error('音源脚本链接返回了 HTML 页面，不是有效的 JS 脚本');
  }
  try {
    fs.mkdirSync(musicStore.scriptsDir, { recursive: true });
    fs.writeFileSync(cacheFile, code, 'utf8');
  } catch {
    // 写盘失败不影响运行
  }
  return code;
}

export function invalidateLxSourceCache(sourceId?: string): void {
  if (sourceId) {
    lxInstanceCache.delete(sourceId);
    for (const k of sourcePlatFailMap.keys()) {
      if (k.startsWith(`${sourceId}:`)) sourcePlatFailMap.delete(k);
    }
  } else {
    lxInstanceCache.clear();
    sourcePlatFailMap.clear();
  }
}

async function loadLxInstance(source: MusicSourceConfig): Promise<LoadedLxInstance> {
  const cached = lxInstanceCache.get(source.id);
  if (cached && cached.url === source.url && Date.now() - cached.loadedAt < LX_SCRIPT_TTL_MS) {
    return cached;
  }

  const code = await fetchLxScriptCode(source);
  let requestHandler: LxRequestHandler | null = null;
  let initedData: { sources?: Record<string, { qualitys?: string[] }> } | null = null;
  let resolveInit!: () => void;
  const initPromise = new Promise<void>(r => {
    resolveInit = r;
  });

  const EVENT_NAMES = {
    inited: 'inited',
    request: 'request',
    updateAlert: 'updateAlert',
  };

  const lx = {
    EVENT_NAMES,
    version: '2.0.0',
    env: 'desktop',
    currentScriptInfo: {
      name: source.name,
      description: '',
      version: '1.0.0',
      author: '',
      homepage: '',
      rawScript: code,
    },
    request: makeLxRequest(),
    on(eventName: string, handler: LxRequestHandler) {
      if (eventName === EVENT_NAMES.request) requestHandler = handler;
    },
    send(eventName: string, data: unknown) {
      if (eventName === EVENT_NAMES.inited) {
        initedData = data as { sources?: Record<string, { qualitys?: string[] }> };
        resolveInit();
      }
      return Promise.resolve();
    },
    utils: {
      crypto: {
        aesEncrypt(buffer: Buffer, mode: string, key: Buffer | string, iv: Buffer | string) {
          const cipher = crypto.createCipheriv(mode, key, iv);
          return Buffer.concat([cipher.update(buffer), cipher.final()]);
        },
        rsaEncrypt(buffer: Buffer, key: string) {
          return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, buffer);
        },
        randomBytes(size: number) {
          return crypto.randomBytes(size);
        },
        md5(str: string) {
          return crypto.createHash('md5').update(str).digest('hex');
        },
      },
      buffer: {
        from: (...args: Parameters<typeof Buffer.from>) => Buffer.from(...args),
        bufToString: (buf: Buffer | Uint8Array, format: BufferEncoding) =>
          Buffer.from(buf).toString(format),
      },
      zlib: {
        inflate: (buf: Buffer) =>
          new Promise<Buffer>((res, rej) => zlib.inflate(buf, (e, d) => (e ? rej(e) : res(d)))),
        deflate: (buf: Buffer) =>
          new Promise<Buffer>((res, rej) => zlib.deflate(buf, (e, d) => (e ? rej(e) : res(d)))),
      },
    },
  };

  // 安全隔离：绝不暴露 process / require / fs / child_process，且忽略脚本内部泄漏的长期定时器
  const noop = () => {};
  const sandbox: Record<string, unknown> = {
    lx,
    console: {
      log: noop,
      warn: noop,
      error: noop,
      info: noop,
      debug: noop,
      group: noop,
      groupEnd: noop,
      groupCollapsed: noop,
    },
    setTimeout: (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const t = setTimeout(() => {
        try {
          fn(...args);
        } catch {
          // 吞掉沙盒异步异常，避免影响主进程
        }
      }, Math.min(Number(ms) || 0, 15_000));
      t.unref?.();
      return t;
    },
    clearTimeout,
    setInterval: () => 0,
    clearInterval: noop,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Buffer,
    atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
    Promise,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Map,
    Set,
    Uint8Array,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(code, sandbox, { timeout: 3000 });
  await Promise.race([initPromise, new Promise<void>(r => setTimeout(r, 3000))]);

  if (!initedData || !requestHandler) {
    throw new Error('音源脚本初始化超时或未触发 inited 事件');
  }

  const platforms: Record<string, string[]> = {};
  for (const [k, v] of Object.entries((initedData as { sources?: Record<string, { qualitys?: string[] }> }).sources || {})) {
    if (Array.isArray(v?.qualitys) && v.qualitys.length > 0) {
      platforms[k] = v.qualitys;
    }
  }

  const inst: LoadedLxInstance = {
    sourceId: source.id,
    url: source.url,
    loadedAt: Date.now(),
    platforms,
    handler: requestHandler,
  };
  lxInstanceCache.set(source.id, inst);
  return inst;
}

export interface AudioProbeResult {
  ok: boolean;
  format: string;
  sizeBytes: number | null;
  status?: number;
  latencyMs: number;
  reason?: string;
}

/** 真实音频头 + 体积下限体检（自动剔除 0.18MB 酷我提示音 / 0.92MB QQ 30 秒试听切片） */
export async function probeAudioStream(
  url: string,
  durationSec = 0,
  extraHeaders: Record<string, string> = {},
): Promise<AudioProbeResult> {
  if (!url || !/^https?:\/\//i.test(url)) {
    return { ok: false, format: 'unknown', sizeBytes: null, latencyMs: 0, reason: '无效 URL' };
  }
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Range: 'bytes=0-2047',
        'User-Agent': BILI_UA,
        ...extraHeaders,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(3500),
    });
    const latencyMs = Date.now() - t0;
    if (res.status !== 200 && res.status !== 206) {
      return { ok: false, format: 'unknown', sizeBytes: null, status: res.status, latencyMs, reason: `HTTP ${res.status}` };
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const cr = res.headers.get('content-range') || '';
    const cl = res.headers.get('content-length') || '';
    let sizeBytes: number | null = null;
    const m = cr.match(/\/(\d+)$/);
    if (m) sizeBytes = Number(m[1]);
    else if (cl && res.status === 200) sizeBytes = Number(cl);

    const chunk = Buffer.from(await res.arrayBuffer());
    const ascii4 = chunk.slice(0, 4).toString('ascii');
    const ascii4_8 = chunk.slice(4, 8).toString('ascii');
    let format = 'unknown';
    if (ascii4 === 'fLaC') format = 'FLAC';
    else if (ascii4.startsWith('ID3') || (chunk.length >= 2 && chunk[0] === 0xff && (chunk[1] & 0xe0) === 0xe0)) format = 'MP3';
    else if (ascii4_8 === 'ftyp') format = 'M4A';
    else if (ascii4 === 'OggS') format = 'OGG';
    else if (ascii4 === 'RIFF') format = 'WAV';
    else if (/flac/i.test(ct)) format = 'FLAC';
    else if (/mpeg|mp3/i.test(ct)) format = 'MP3';
    else if (/mp4|aac|m4a/i.test(ct)) format = 'M4A';

    const isAudioCt = /audio|octet-stream|mpeg|flac|mp4|aac|ogg/i.test(ct);
    if (format === 'unknown' && !isAudioCt) {
      return { ok: false, format: 'html', sizeBytes, status: res.status, latencyMs, reason: '非音频内容' };
    }

    // 体积/时长校验：完整歌曲码率至少 >= 64kbps (8KB/s)，过滤 0.18MB 提示音或 0.92MB 试听切片
    if (sizeBytes !== null) {
      if (sizeBytes < 350_000) {
        return {
          ok: false,
          format,
          sizeBytes,
          status: res.status,
          latencyMs,
          reason: `文件过小 (${(sizeBytes / 1024 / 1024).toFixed(2)}MB)，疑似提示音`,
        };
      }
      if (durationSec >= 90) {
        const minExpected = durationSec * 8_000; // ~64kbps 下限
        if (sizeBytes < minExpected) {
          return {
            ok: false,
            format,
            sizeBytes,
            status: res.status,
            latencyMs,
            reason: `疑似试听切片 (${(sizeBytes / 1024 / 1024).toFixed(2)}MB)`,
          };
        }
      }
    }

    return { ok: true, format: format === 'unknown' ? 'AUDIO' : format, sizeBytes, status: res.status, latencyMs };
  } catch (err) {
    return {
      ok: false,
      format: 'unknown',
      sizeBytes: null,
      latencyMs: Date.now() - t0,
      reason: err instanceof Error && err.name === 'TimeoutError' ? '探活超时' : '网络不可达',
    };
  }
}

function buildQualityOrder(preferred: MusicQuality, supported: string[]): string[] {
  const prefList: MusicQuality[] =
    preferred === 'flac'
      ? ['flac', '320k', '128k']
      : preferred === '320k'
        ? ['320k', 'flac', '128k']
        : ['128k', '320k', 'flac'];
  const filtered = prefList.filter(q => supported.includes(q));
  return filtered.length > 0 ? filtered : supported.slice(0, 2);
}

function buildLxMusicInfo(track: MusicTrack): Record<string, unknown> {
  const min = Math.floor(track.durationSec / 60);
  const sec = track.durationSec % 60;
  const interval = track.durationSec > 0
    ? `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : '';
  return {
    songmid: track.songmid,
    id: track.songId ?? track.songmid,
    strMediaMid: track.mediaMid ?? track.songmid,
    name: track.title,
    singer: track.artist,
    albumName: track.album,
    interval,
    source: track.platform,
    meta: {
      songId: track.songId ?? track.songmid,
      albumName: track.album,
      strMediaMid: track.mediaMid ?? track.songmid,
    },
  };
}

/** 根据目标 URL 决定前端直连还是服务端流代理（HTTPS 站下 http:// 音频或 B 站防盗链才走代理，尽量省 VPS 流量） */
export function buildPlayableUrl(rawUrl: string, forceProxy = false, referer?: string): {
  playUrl: string;
  needsProxy: boolean;
} {
  if (!forceProxy && rawUrl.startsWith('https://')) {
    return { playUrl: rawUrl, needsProxy: false };
  }
  const params = new URLSearchParams({ url: rawUrl });
  if (referer) params.set('ref', referer);
  return { playUrl: `/api/music/stream?${params.toString()}`, needsProxy: true };
}

/** 对 http:// 音频并行探测 https:// 升级与原链，优先选 https:// 直连，不增加串行耗时 */
async function probeWithOptionalHttpsUpgrade(
  rawUrl: string,
  durationSec: number,
): Promise<{ url: string; probe: AudioProbeResult }> {
  if (rawUrl.startsWith('http://') && /kuwo\.cn|qqmusic\.qq\.com|126\.net/i.test(rawUrl)) {
    const httpsTry = rawUrl.replace(/^http:\/\//i, 'https://');
    const [httpsRes, httpRes] = await Promise.all([
      probeAudioStream(httpsTry, durationSec),
      probeAudioStream(rawUrl, durationSec),
    ]);
    if (httpsRes.ok) return { url: httpsTry, probe: httpsRes };
    return { url: rawUrl, probe: httpRes };
  }
  const probe = await probeAudioStream(rawUrl, durationSec);
  return { url: rawUrl, probe };
}

async function resolveLxAtQuality(
  source: MusicSourceConfig,
  track: MusicTrack,
  q: string,
  preferredQuality: MusicQuality,
  timeoutMs = 4500,
): Promise<MusicResolvedAudio | null> {
  const inst = await loadLxInstance(source);
  const supported = inst.platforms[track.platform];
  if (!supported || !supported.includes(q)) return null;

  const musicInfo = buildLxMusicInfo(track);
  const t0 = Date.now();
  try {
    const rawUrl = await Promise.race([
      inst.handler({
        source: track.platform,
        action: 'musicUrl',
        info: { type: q, musicInfo },
      }),
      new Promise<string>((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs)),
    ]);
    if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl)) {
      recordSourcePlatformResult(source.id, track.platform, false, false);
      return null;
    }

    const { url: candidateUrl, probe } = await probeWithOptionalHttpsUpgrade(rawUrl, track.durationSec);
    if (!probe.ok) {
      recordSourcePlatformResult(source.id, track.platform, false, false);
      return null;
    }

    recordSourcePlatformResult(source.id, track.platform, true);
    const { playUrl, needsProxy } = buildPlayableUrl(candidateUrl, false);
    return {
      url: candidateUrl,
      playUrl,
      sourceId: source.id,
      sourceName: source.name,
      requestedQuality: preferredQuality,
      actualQuality: probe.format === 'FLAC' ? 'FLAC' : q.toUpperCase(),
      format: probe.format,
      sizeBytes: probe.sizeBytes,
      latencyMs: Date.now() - t0,
      needsProxy,
      resolvedPlatform: track.platform,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.message === 'timeout';
    recordSourcePlatformResult(source.id, track.platform, false, isTimeout);
    return null;
  }
}

async function resolveViaLxSource(
  source: MusicSourceConfig,
  track: MusicTrack,
  preferredQuality: MusicQuality,
  maxQualities = 2,
  timeoutMs = 4500,
): Promise<MusicResolvedAudio | null> {
  const inst = await loadLxInstance(source);
  const supported = inst.platforms[track.platform];
  if (!supported || supported.length === 0) return null;

  const qualities = buildQualityOrder(preferredQuality, supported).slice(0, maxQualities);
  for (const q of qualities) {
    const hit = await resolveLxAtQuality(source, track, q, preferredQuality, timeoutMs);
    if (hit) return hit;
  }
  return null;
}

/** HTTP 聚合音源支持（Meting / GD Studio） */
async function resolveViaHttpSource(
  source: MusicSourceConfig,
  track: MusicTrack,
  preferredQuality: MusicQuality,
): Promise<MusicResolvedAudio | null> {
  const t0 = Date.now();
  const base = source.url.replace(/\/+$/, '');
  const platMap: Record<string, string> = { tx: 'tencent', wy: 'netease', kw: 'kuwo' };
  const serverName = platMap[track.platform] || 'tencent';
  let candidateUrl = '';

  try {
    if (source.kind === 'gd') {
      const br = preferredQuality === 'flac' ? '999' : preferredQuality === '320k' ? '320' : '128';
      const url = `${base}${base.includes('?') ? '&' : '?'}types=url&source=${serverName}&id=${encodeURIComponent(track.songmid)}&br=${br}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const json = (await res.json()) as { url?: string };
      candidateUrl = String(json?.url || '');
    } else if (source.kind === 'meting') {
      const url = `${base}${base.includes('?') ? '&' : '?'}type=url&server=${serverName}&id=${encodeURIComponent(track.songmid)}`;
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
      const ct = res.headers.get('content-type') || '';
      if (/json/i.test(ct)) {
        const json = (await res.json()) as { url?: string };
        candidateUrl = String(json?.url || '');
      } else {
        candidateUrl = res.url;
      }
    }
  } catch {
    return null;
  }

  if (!candidateUrl || !/^https?:\/\//i.test(candidateUrl)) return null;
  const probe = await probeAudioStream(candidateUrl, track.durationSec);
  if (!probe.ok) return null;
  const { playUrl, needsProxy } = buildPlayableUrl(candidateUrl, false);
  return {
    url: candidateUrl,
    playUrl,
    sourceId: source.id,
    sourceName: source.name,
    requestedQuality: preferredQuality,
    actualQuality: probe.format === 'FLAC' ? 'FLAC' : preferredQuality.toUpperCase(),
    format: probe.format,
    sizeBytes: probe.sizeBytes,
    latencyMs: Date.now() - t0,
    needsProxy,
    resolvedPlatform: track.platform,
  };
}

/** 跨平台同名匹配到酷我（用于 QQ/网易上游收紧时，利用酷我高可用无损 CDN 自动接管） */
async function findKuwoCounterpart(track: MusicTrack): Promise<MusicTrack | null> {
  if (track.platform === 'kw') return track;
  const key = `${normKey(track.title)}|${normKey(track.artist.split(' / ')[0] || '')}`;
  const cached = kuwoCrossCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.track;

  try {
    const primaryArtist = track.artist.split(' / ')[0] || '';
    const hits = await searchKuwoTracks(`${track.title} ${primaryArtist}`.trim(), 1, 8);
    const wantedTitle = normKey(track.title);
    const wantedArtist = normKey(primaryArtist);
    const best =
      hits.find(h => {
        const titleOk = normKey(h.title) === wantedTitle;
        const artistOk = !wantedArtist || normKey(h.artist).includes(wantedArtist);
        const durOk = !track.durationSec || !h.durationSec || Math.abs(h.durationSec - track.durationSec) <= 10;
        return titleOk && artistOk && durOk;
      }) ||
      hits.find(h => {
        const titleOk = normKey(h.title).includes(wantedTitle) || wantedTitle.includes(normKey(h.title));
        const artistOk = !wantedArtist || normKey(h.artist).includes(wantedArtist);
        return titleOk && artistOk;
      }) ||
      null;
    kuwoCrossCache.set(key, { expiresAt: Date.now() + 60 * 60_000, track: best });
    return best;
  } catch {
    return null;
  }
}

/** 内置兜底：B 站 DASH 纯音频流匹配与解析 */
async function getBiliBuvid3(): Promise<string> {
  if (cachedBuvid3 && cachedBuvid3.expiresAt > Date.now()) return cachedBuvid3.value;
  const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
    headers: { 'User-Agent': BILI_UA },
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json()) as { data?: { b_3?: string } };
  const val = json?.data?.b_3;
  if (!val) throw new Error('无法获取 B 站 buvid3');
  cachedBuvid3 = { value: val, expiresAt: Date.now() + 6 * 60 * 60_000 };
  return val;
}

async function biliFetchJson(url: string): Promise<Record<string, unknown>> {
  const buvid = await getBiliBuvid3();
  const res = await fetch(url, {
    headers: {
      Referer: BILI_REFERER,
      'User-Agent': BILI_UA,
      Cookie: `buvid3=${buvid}`,
    },
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (Number(json.code) !== 0) throw new Error(`B 站接口错误 ${json.code}`);
  return json;
}

function parseBiliDuration(dur: string): number {
  return String(dur || '')
    .split(':')
    .reduce((acc, part) => acc * 60 + (Number.parseInt(part, 10) || 0), 0);
}

function scoreBiliCandidate(
  track: MusicTrack,
  item: { title: string; author: string; durationSec: number; plays: number; typeName: string },
): number {
  const candTitle = normKey(item.title);
  const trackTitle = normKey(track.title);
  const artists = track.artist.split(' / ').map(normKey).filter(Boolean);
  let score = 0;

  if (trackTitle && candTitle.includes(trackTitle)) score += 3;
  else score -= 3;
  if (artists.some(a => candTitle.includes(a) || normKey(item.author).includes(a))) score += 2;

  const s = track.durationSec;
  const c = item.durationSec;
  if (s > 0 && c > 0) {
    const diff = Math.abs(s - c);
    if (c > s * 2) score -= 6;
    else if (diff <= 5) score += 3;
    else if (diff <= 15) score += 1.5;
    else if (diff > 60) score -= 5;
  }

  const rawTitle = item.title.toLowerCase();
  const origTitle = track.title.toLowerCase();
  if (BILI_BAD_RE.test(rawTitle) && !BILI_BAD_RE.test(origTitle)) score -= 4;
  if (BILI_LIVE_RE.test(rawTitle) && !BILI_LIVE_RE.test(origTitle)) score -= 5;
  if (BILI_HIRES_RE.test(item.title)) score += 2.5;
  else if (BILI_HQ_RE.test(item.title)) score += 1;
  if (['音乐综合', 'MV', '原创音乐', 'VOCALOID·UTAU'].includes(item.typeName)) score += 0.5;
  score += Math.log10(1 + Math.max(0, item.plays)) / 3;
  return score;
}

async function resolveViaBilibiliDash(
  source: MusicSourceConfig,
  track: MusicTrack,
  preferredQuality: MusicQuality,
): Promise<MusicResolvedAudio | null> {
  const t0 = Date.now();
  try {
    let matched = biliMatchCache.get(track.id);
    if (!matched || matched.expiresAt <= Date.now()) {
      const q = `${track.title} ${track.artist.split(' / ')[0] || ''}`.trim();
      const searchJson = await biliFetchJson(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=video&page=1&keyword=${encodeURIComponent(q)}`,
      );
      const data = (searchJson.data || {}) as Record<string, unknown>;
      const list = Array.isArray(data.result) ? data.result : [];
      let best: { bvid: string; score: number } | null = null;
      for (const raw of list.slice(0, 15)) {
        const r = raw as Record<string, unknown>;
        const bvid = String(r.bvid || '').trim();
        if (!bvid) continue;
        const cleanTitle = String(r.title || '').replace(/<[^>]+>/g, '');
        const score = scoreBiliCandidate(track, {
          title: cleanTitle,
          author: String(r.author || ''),
          durationSec: parseBiliDuration(String(r.duration || '')),
          plays: Number(r.play) || 0,
          typeName: String(r.typename || ''),
        });
        if (score >= 3 && (!best || score > best.score)) {
          best = { bvid, score };
        }
      }
      if (!best) return null;
      const viewJson = await biliFetchJson(
        `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(best.bvid)}`,
      );
      const viewData = (viewJson.data || {}) as Record<string, unknown>;
      const pages = Array.isArray(viewData.pages) ? viewData.pages : [];
      const firstPage = pages[0] as Record<string, unknown> | undefined;
      const cid = Number(firstPage?.cid);
      if (!cid) return null;
      matched = { bvid: best.bvid, cid, expiresAt: Date.now() + 24 * 60 * 60_000 };
      biliMatchCache.set(track.id, matched);
    }

    const playJson = await biliFetchJson(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(matched.bvid)}&cid=${matched.cid}&qn=80&fnval=4048&fourk=0`,
    );
    const playData = (playJson.data || {}) as Record<string, unknown>;
    const dash = (playData.dash || {}) as Record<string, unknown>;
    const audios = Array.isArray(dash.audio) ? (dash.audio as Array<Record<string, unknown>>) : [];
    const order = [30280, 30232, 30216];
    const sorted = audios
      .filter(a => order.includes(Number(a.id)))
      .sort((a, b) => order.indexOf(Number(a.id)) - order.indexOf(Number(b.id)));
    const picked = sorted[0] || audios[0];
    const audioUrl = String(picked?.baseUrl || picked?.base_url || '');
    if (!audioUrl) return null;

    const qualityLabel = Number(picked?.id) === 30280 ? 'AAC 192k' : 'AAC 128k';
    const { playUrl } = buildPlayableUrl(audioUrl, true, BILI_REFERER);
    return {
      url: audioUrl,
      playUrl,
      sourceId: source.id,
      sourceName: source.name,
      requestedQuality: preferredQuality,
      actualQuality: qualityLabel,
      format: 'M4A',
      sizeBytes: null,
      latencyMs: Date.now() - t0,
      needsProxy: true,
      resolvedPlatform: 'bili',
    };
  } catch {
    return null;
  }
}

async function resolveWithSingleSource(
  source: MusicSourceConfig,
  track: MusicTrack,
  preferredQuality: MusicQuality,
): Promise<MusicResolvedAudio | null> {
  if (source.kind === 'bilibili') {
    return resolveViaBilibiliDash(source, track, preferredQuality);
  }
  if (source.kind === 'lx') {
    return resolveViaLxSource(source, track, preferredQuality);
  }
  return resolveViaHttpSource(source, track, preferredQuality);
}

/** 音乐总调度器：多源并发竞速（原平台 + 酷我跨源无损同时起跑，谁先通过真实音频校验用谁）→ 降级音质/B站兜底 */
export async function resolveTrackAudio(
  track: MusicTrack,
  opts: { sourceId?: string; quality?: MusicQuality; bypassCache?: boolean } = {},
): Promise<MusicResolvedAudio> {
  const quality = opts.quality ?? musicStore.getPreferredQuality();
  const cacheKey = `${track.id}:${opts.sourceId || 'auto'}:${quality}`;
  if (!opts.bypassCache) {
    const hit = resolvedUrlCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.data;
  }

  // 指定单一音源模式（手动切换音源）
  if (opts.sourceId) {
    const src = musicStore.getSourceRaw(opts.sourceId);
    if (!src) throw new Error('指定音源不存在');
    let res = await resolveWithSingleSource(src, track, quality);
    if (!res && src.kind !== 'bilibili' && track.platform !== 'kw') {
      const kwTrack = await findKuwoCounterpart(track);
      if (kwTrack) res = await resolveWithSingleSource(src, kwTrack, quality);
    }
    if (!res) throw new Error(`${src.name} 暂时无法解析该曲目`);
    resolvedUrlCache.set(cacheKey, { expiresAt: Date.now() + RESOLVED_TTL_MS, data: res });
    return res;
  }

  const enabled = musicStore.getEnabledSourcesOrdered();
  const primarySources = enabled.filter(s => s.kind !== 'bilibili');
  const biliSource = enabled.find(s => s.kind === 'bilibili');

  // 第一轮：全音源在目标音质并发竞速 + 同步跨源匹配酷我无损，谁先通过音频头与体积体检即刻返回（通常 0.2~0.8s）
  const activeOriginal = primarySources.filter(s => !isSourcePlatformCooledDown(s.id, track.platform));
  const round1OriginalSources = activeOriginal.length > 0 ? activeOriginal : primarySources;

  const round1Tasks: Array<Promise<MusicResolvedAudio | null>> = round1OriginalSources.map(src =>
    src.kind === 'lx'
      ? resolveLxAtQuality(src, track, quality, quality, 4500).catch(() => null)
      : resolveViaHttpSource(src, track, quality).catch(() => null),
  );

  // 非酷我曲目：并行查找酷我同名曲并参与首轮无损竞速（解决网易云/QQ 源超时卡顿）
  let kwTrackPromise: Promise<MusicTrack | null> | null = null;
  if (track.platform !== 'kw' && primarySources.length > 0) {
    kwTrackPromise = findKuwoCounterpart(track);
    const activeKwSources = primarySources.filter(s => !isSourcePlatformCooledDown(s.id, 'kw'));
    const kwCandidates = (activeKwSources.length > 0 ? activeKwSources : primarySources).slice(0, 3);
    round1Tasks.push(
      kwTrackPromise.then(kwTrack => {
        if (!kwTrack) return null;
        return raceFirstValid(
          kwCandidates.map(src =>
            src.kind === 'lx'
              ? resolveLxAtQuality(src, kwTrack, quality, quality, 4000).catch(() => null)
              : resolveViaHttpSource(src, kwTrack, quality).catch(() => null),
          ),
        );
      }),
    );
  }

  const round1Hit = await raceFirstValid(round1Tasks);
  if (round1Hit) {
    resolvedUrlCache.set(cacheKey, { expiresAt: Date.now() + RESOLVED_TTL_MS, data: round1Hit });
    return round1Hit;
  }

  // 第二轮：降级音质（如 flac → 320k）+ B 站 DASH 纯音频并发竞速兜底
  const fallbackQual: MusicQuality = quality === 'flac' ? '320k' : quality === '320k' ? '128k' : '320k';
  const kwTrack = kwTrackPromise ? await kwTrackPromise : null;
  const round2Tasks: Array<Promise<MusicResolvedAudio | null>> = [];

  for (const src of primarySources) {
    if (src.kind === 'lx') {
      round2Tasks.push(resolveLxAtQuality(src, track, fallbackQual, quality, 4200).catch(() => null));
      if (kwTrack) {
        round2Tasks.push(resolveLxAtQuality(src, kwTrack, fallbackQual, quality, 4200).catch(() => null));
      }
    }
  }
  if (biliSource) {
    round2Tasks.push(resolveViaBilibiliDash(biliSource, track, quality).catch(() => null));
  }

  const round2Hit = await raceFirstValid(round2Tasks);
  if (round2Hit) {
    resolvedUrlCache.set(cacheKey, { expiresAt: Date.now() + RESOLVED_TTL_MS, data: round2Hit });
    return round2Hit;
  }

  throw new Error(`全部音源均未能解析「${track.title}」，请在音源管理中检查或添加新音源`);
}

/** 并发探测当前曲目的全部候选音源，供播放页「音源切换」实时展示 */
export async function resolveTrackAlternatives(
  track: MusicTrack,
  preferredQuality?: MusicQuality,
): Promise<MusicAlternativeResult[]> {
  const quality = preferredQuality ?? musicStore.getPreferredQuality();
  const enabled = musicStore.getEnabledSourcesOrdered();
  const kwTrack = track.platform !== 'kw' ? await findKuwoCounterpart(track) : null;

  return Promise.all(
    enabled.map(async src => {
      const t0 = Date.now();
      try {
        let res: MusicResolvedAudio | null = null;
        let note = '';
        if (src.kind === 'bilibili') {
          res = await resolveViaBilibiliDash(src, track, quality);
        } else if (src.kind === 'lx') {
          const tryOrig = resolveLxAtQuality(src, track, quality, quality, 4000).catch(() => null);
          const tryKw = kwTrack
            ? resolveLxAtQuality(src, kwTrack, quality, quality, 4000).catch(() => null)
            : Promise.resolve(null);
          const [origRes, kwRes] = await Promise.all([tryOrig, tryKw]);
          if (origRes) {
            res = origRes;
          } else if (kwRes) {
            res = kwRes;
            note = '跨源无损匹配';
          } else if (quality === 'flac') {
            res = await resolveLxAtQuality(src, kwTrack ?? track, '320k', quality, 3500).catch(() => null);
          }
        } else {
          res = await resolveViaHttpSource(src, track, quality);
        }

        if (!res) {
          return {
            sourceId: src.id,
            sourceName: src.name,
            ok: false,
            latencyMs: Date.now() - t0,
            note: '无可用完整音频',
          } satisfies MusicAlternativeResult;
        }
        let host = '';
        try {
          host = new URL(res.url).host;
        } catch {
          host = '';
        }
        return {
          sourceId: src.id,
          sourceName: src.name,
          ok: true,
          quality: res.actualQuality,
          format: res.format,
          sizeBytes: res.sizeBytes,
          latencyMs: res.latencyMs,
          host,
          note: note || (res.needsProxy ? '服务端代理' : '浏览器直连'),
          playUrl: res.playUrl,
          rawUrl: res.url,
          needsProxy: res.needsProxy,
        } satisfies MusicAlternativeResult;
      } catch (err) {
        return {
          sourceId: src.id,
          sourceName: src.name,
          ok: false,
          latencyMs: Date.now() - t0,
          note: err instanceof Error ? err.message.slice(0, 40) : '解析异常',
        } satisfies MusicAlternativeResult;
      }
    }),
  );
}

/** 一键体检全部音源：用固定 VIP 测试曲目验证初始化与真实音频体积 */
const PROBE_TRACK_TX: MusicTrack = {
  id: 'tx:0039MnYb0qxYhV',
  platform: 'tx',
  songmid: '0039MnYb0qxYhV',
  mediaMid: '0039MnYb0qxYhV',
  songId: 97773,
  title: '晴天',
  artist: '周杰伦',
  album: '叶惠美',
  cover: null,
  durationSec: 269,
};

const PROBE_TRACK_KW: MusicTrack = {
  id: 'kw:228908',
  platform: 'kw',
  songmid: '228908',
  songId: '228908',
  title: '晴天',
  artist: '周杰伦',
  album: '叶惠美',
  cover: null,
  durationSec: 269,
};

export async function probeAllMusicSources(): Promise<MusicSourceConfig[]> {
  const sources = musicStore.getSources().map(s => musicStore.getSourceRaw(s.id)!).filter(Boolean);
  await Promise.all(
    sources.map(async src => {
      const t0 = Date.now();
      try {
        let platforms = src.platforms;
        if (src.kind === 'lx') {
          invalidateLxSourceCache(src.id);
          const inst = await loadLxInstance(src);
          platforms = Object.keys(inst.platforms);
        }
        const txRes = await resolveWithSingleSource(src, PROBE_TRACK_TX, 'flac');
        if (txRes) {
          musicStore.updateSource(src.id, {
            platforms,
            lastStatus: 'ok',
            lastLatencyMs: txRes.latencyMs,
            lastNote: `${txRes.actualQuality}${txRes.sizeBytes ? ` · ${(txRes.sizeBytes / 1024 / 1024).toFixed(1)}MB` : ''}`,
            lastCheckedAt: Date.now(),
          });
          return;
        }
        const kwRes = src.kind !== 'bilibili' ? await resolveWithSingleSource(src, PROBE_TRACK_KW, 'flac') : null;
        if (kwRes) {
          musicStore.updateSource(src.id, {
            platforms,
            lastStatus: 'ok',
            lastLatencyMs: kwRes.latencyMs,
            lastNote: `酷我 ${kwRes.actualQuality}${kwRes.sizeBytes ? ` · ${(kwRes.sizeBytes / 1024 / 1024).toFixed(1)}MB` : ''}`,
            lastCheckedAt: Date.now(),
          });
          return;
        }
        musicStore.updateSource(src.id, {
          platforms,
          lastStatus: 'dead',
          lastLatencyMs: Date.now() - t0,
          lastNote: '未通过音频头/体积校验',
          lastCheckedAt: Date.now(),
        });
      } catch (err) {
        musicStore.updateSource(src.id, {
          lastStatus: 'dead',
          lastLatencyMs: Date.now() - t0,
          lastNote: err instanceof Error ? err.message.slice(0, 32) : '初始化失败',
          lastCheckedAt: Date.now(),
        });
      }
    }),
  );
  return musicStore.getSources();
}
