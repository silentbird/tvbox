import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { parseAudioProbeSpec } from './audioSpec.js';
import { normKey, searchKuwoTracks } from './metadata.js';
import { musicStore } from './store.js';
import type {
  MusicAlternativeResult,
  MusicAudioSpec,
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
const lxLoadingPromises = new Map<string, Promise<LoadedLxInstance>>();
const lxLoadFailCache = new Map<string, number>();
const LX_SCRIPT_TTL_MS = 6 * 60 * 60_000;
const LX_LOAD_FAIL_TTL_MS = 2 * 60_000;

const resolvedUrlCache = new Map<string, { expiresAt: number; data: MusicResolvedAudio }>();
const RESOLVED_TTL_MS = 8 * 60_000;

const alternativesCache = new Map<string, { expiresAt: number; items: MusicAlternativeResult[] }>();
const ALTERNATIVES_TTL_MS = 2 * 60_000;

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
  /翻唱|cover|翻自|伴奏|纯音乐版|钢琴版|吉他|教学|教程|翻跳|舞蹈|reaction|片段|cut|串烧|鬼畜|改编|remix|\bdj\b|dj[\s·._-]*[\u4e00-\u9fa5a-z0-9]{0,10}版?|女声版|男声版|练习|合集|试听|1小时|循环|instrumental|karaoke|sped ?up|slowed|nightcore/iu;

const CROSS_VARIANT_CHECKS: RegExp[] = [
  /(?:\bdj\b|dj[\s·._-]*[\u4e00-\u9fa5a-z0-9]{0,10}版?|dj舞曲|热播版|电音版|慢摇|蹦迪)/iu,
  /(?:remix|bootleg|mashup|rework|\bmix\b|混音)/iu,
  /(?:翻唱|cover|翻自|翻弹|吉他弹唱|弹唱|女声版|男声版|烟嗓版|戏腔版|童声版|唢呐版|合唱版|钢琴版|吉他版|古筝版|二胡版|萨克斯|纯音乐|纯伴奏|伴奏|消音|instrumental|karaoke|acoustic|unplugged)/iu,
  /(?:live|现场|演唱会|音乐节|巡演|巡回|音乐会)/iu,
  /(?:片段|\bcut\b|试听|铃声|串烧|降调|升调|加速|变速|sped\s*up|slowed|nightcore|0\.8x|1\.2x|节目|朗诵|有声|合集|1小时|循环)/iu,
];

function stripTitleParens(title: string): string {
  return title.replace(/\s*[([（【《][^)\]）】》]*[)\]）】》]/g, '').trim();
}

function hasUnwantedKuwoVariant(
  candTitle: string,
  candAlbum: string,
  origTitle: string,
  origAlbum: string,
): boolean {
  const origText = `${origTitle} ${origAlbum}`;
  for (const re of CROSS_VARIANT_CHECKS) {
    if ((re.test(candTitle) || re.test(candAlbum)) && !re.test(origText)) {
      return true;
    }
  }
  const baseCand = normKey(stripTitleParens(candTitle));
  const baseOrig = normKey(stripTitleParens(origTitle));
  if (!baseCand || !baseOrig || baseCand !== baseOrig) {
    return true;
  }
  const extra = candTitle.slice(stripTitleParens(candTitle).length);
  if (
    /版/.test(extra) &&
    !/版/.test(origTitle) &&
    !/(?:原版|正式版|完整版|专辑版|国语版|粤语版|日语版|英文版|录音室版|重制版|hd版|母带版)/iu.test(extra)
  ) {
    return true;
  }
  return false;
}

/** 优先采用原平台解析结果（保证为所选原曲），若原平台超时或失败则平滑回落到跨源结果 */
function racePreferPrimary<T>(
  primary: Promise<T | null>,
  fallback: Promise<T | null>,
  graceMs: number,
): Promise<T | null> {
  return new Promise<T | null>(resolve => {
    let settled = false;
    let primaryDone = false;
    let fallbackDone = false;
    let fallbackVal: T | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (val: T | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
    };

    primary.then(
      val => {
        primaryDone = true;
        if (val !== null) finish(val);
        else if (fallbackVal !== null) finish(fallbackVal);
        else if (fallbackDone) finish(null);
      },
      () => {
        primaryDone = true;
        if (fallbackVal !== null) finish(fallbackVal);
        else if (fallbackDone) finish(null);
      },
    );

    fallback.then(
      val => {
        fallbackDone = true;
        fallbackVal = val;
        if (val !== null) {
          if (primaryDone) finish(val);
          else timer = setTimeout(() => finish(val), graceMs);
        } else if (primaryDone) {
          finish(null);
        }
      },
      () => {
        fallbackDone = true;
        if (primaryDone) finish(null);
      },
    );
  });
}

function inferActualQuality(
  requestedQ: string,
  format: string,
  sizeBytes: number | null,
  durationSec: number,
  spec?: MusicAudioSpec,
): string {
  if (format === 'FLAC' || format === 'WAV') {
    if (spec?.isHiRes) return 'Hi-Res';
    return format;
  }
  const kbps =
    spec?.bitrateKbps ??
    (sizeBytes !== null && durationSec >= 30 ? (sizeBytes * 8) / durationSec / 1000 : null);
  if (kbps !== null) {
    if (kbps >= 240) return '320K';
    if (kbps >= 160) return '192K';
    return '128K';
  }
  const qLower = requestedQ.toLowerCase();
  if (qLower === 'hires' || qLower === 'flac24bit' || qLower === 'master' || qLower === 'flac') {
    return format !== 'AUDIO' && format !== 'unknown' ? format : '320K';
  }
  return requestedQ.toUpperCase();
}

/** 校验上游返回的音频链接是否存在明显错歌特征（如网易云外链返回了另一首曲目的 ID） */
function isMismatchedAudioUrl(rawUrl: string, track: MusicTrack): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    // 网易云外链 /song/media/outer/url?id=xxx.mp3 常被第三方聚合接口在无版权时兜底成另一首歌（如 id=186064 刀马旦）
    if (host === 'music.163.com' && u.pathname.includes('/song/media/outer/url')) {
      const idParam = (u.searchParams.get('id') || '').replace(/\.mp3$/i, '').trim();
      if (track.platform !== 'wy') return true;
      const expectedMid = String(track.songmid || '').trim();
      const expectedId = track.songId !== undefined ? String(track.songId).trim() : '';
      if (!idParam || (idParam !== expectedMid && idParam !== expectedId)) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function qualityRank(audio: MusicResolvedAudio): number {
  const srTie = audio.spec?.sampleRate ? Math.min(0.4, audio.spec.sampleRate / 1_000_000) : 0;
  if (audio.spec?.isHiRes || audio.actualQuality === 'Hi-Res') return 4 + srTie;
  if (audio.format === 'FLAC' || audio.format === 'WAV' || audio.actualQuality === 'FLAC') return 3 + srTie;
  if (audio.actualQuality === '320K') return 2;
  if (audio.actualQuality === '192K' || audio.actualQuality === 'AAC 192k') return 1.5;
  return 1;
}

function meetsPreferredQuality(audio: MusicResolvedAudio, preferred: MusicQuality): boolean {
  if (preferred === 'hires') return qualityRank(audio) >= 4;
  if (preferred === 'flac') return qualityRank(audio) >= 3;
  if (preferred === '320k') return qualityRank(audio) >= 2;
  return true;
}

/** 并发竞速并优先满足目标音质：命中真无损立即返回；若先拿到被降级的有损流，最多等待 graceMs 优先等真无损 */
function racePreferQuality(
  tasks: Array<Promise<MusicResolvedAudio | null>>,
  preferred: MusicQuality,
  graceMs = 900,
): Promise<MusicResolvedAudio | null> {
  if (tasks.length === 0) return Promise.resolve(null);
  return new Promise<MusicResolvedAudio | null>(resolve => {
    let remaining = tasks.length;
    let settled = false;
    let bestFallback: MusicResolvedAudio | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (val: MusicResolvedAudio | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
    };

    const onTaskDone = (val: MusicResolvedAudio | null) => {
      remaining--;
      if (!settled && val !== null) {
        if (meetsPreferredQuality(val, preferred)) {
          finish(val);
          return;
        }
        if (!bestFallback || qualityRank(val) > qualityRank(bestFallback)) {
          bestFallback = val;
        }
        if (!timer && remaining > 0) {
          timer = setTimeout(() => finish(bestFallback), graceMs);
        }
      }
      if (!settled && remaining === 0) {
        finish(bestFallback);
      }
    };

    for (const p of tasks) {
      p.then(onTaskDone, () => onTaskDone(null));
    }
  });
}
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
    signal: AbortSignal.timeout(6_500),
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
  alternativesCache.clear();
  if (sourceId) {
    lxInstanceCache.delete(sourceId);
    lxLoadingPromises.delete(sourceId);
    lxLoadFailCache.delete(sourceId);
    for (const k of sourcePlatFailMap.keys()) {
      if (k.startsWith(`${sourceId}:`)) sourcePlatFailMap.delete(k);
    }
  } else {
    lxInstanceCache.clear();
    lxLoadingPromises.clear();
    lxLoadFailCache.clear();
    sourcePlatFailMap.clear();
  }
}

async function loadLxInstance(source: MusicSourceConfig): Promise<LoadedLxInstance> {
  const cached = lxInstanceCache.get(source.id);
  if (cached && cached.url === source.url && Date.now() - cached.loadedAt < LX_SCRIPT_TTL_MS) {
    return cached;
  }

  const failUntil = lxLoadFailCache.get(source.id);
  if (failUntil && failUntil > Date.now()) {
    throw new Error('音源脚本加载冷却中');
  }

  const inflight = lxLoadingPromises.get(source.id);
  if (inflight) return inflight;

  const loadPromise = (async () => {
    try {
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
      lxLoadFailCache.delete(source.id);
      lxInstanceCache.set(source.id, inst);
      return inst;
    } catch (err) {
      lxLoadFailCache.set(source.id, Date.now() + LX_LOAD_FAIL_TTL_MS);
      throw err;
    } finally {
      lxLoadingPromises.delete(source.id);
    }
  })();

  lxLoadingPromises.set(source.id, loadPromise);
  return loadPromise;
}

export interface AudioProbeResult {
  ok: boolean;
  format: string;
  sizeBytes: number | null;
  status?: number;
  latencyMs: number;
  reason?: string;
  spec?: MusicAudioSpec;
  corsOk?: boolean;
}

/** 真实音频头 + 规格（采样率/位深/码率）+ 体积下限体检（自动剔除 0.18MB 酷我提示音 / 0.92MB QQ 30 秒试听切片） */
export async function probeAudioStream(
  url: string,
  durationSec = 0,
  extraHeaders: Record<string, string> = {},
  timeoutMs = 3500,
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
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - t0;
    if (res.status !== 200 && res.status !== 206) {
      return { ok: false, format: 'unknown', sizeBytes: null, status: res.status, latencyMs, reason: `HTTP ${res.status}` };
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const acao = (res.headers.get('access-control-allow-origin') || '').trim();
    const corsOk = acao === '*';
    const cr = res.headers.get('content-range') || '';
    const cl = res.headers.get('content-length') || '';
    let sizeBytes: number | null = null;
    const m = cr.match(/\/(\d+)$/);
    if (m) sizeBytes = Number(m[1]);
    else if (cl && res.status === 200) sizeBytes = Number(cl);

    const chunk = Buffer.from(await res.arrayBuffer());
    const { format, spec } = parseAudioProbeSpec({
      chunk,
      contentType: ct,
      sizeBytes,
      durationSec,
    });

    const isAudioCt = /audio|octet-stream|mpeg|flac|mp4|aac|ogg|wav/i.test(ct);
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

    return {
      ok: true,
      format: format === 'unknown' ? 'AUDIO' : format,
      sizeBytes,
      status: res.status,
      latencyMs,
      spec: Object.keys(spec).length > 0 ? spec : undefined,
      corsOk,
    };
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

const LX_HIRES_QUALITIES = ['flac24bit', 'hires', 'master', 'atmos'] as const;

function buildQualityOrder(preferred: MusicQuality, supported: string[]): string[] {
  const prefList: string[] =
    preferred === 'hires'
      ? [...LX_HIRES_QUALITIES, 'flac', '320k', '128k']
      : preferred === 'flac'
        ? ['flac', 'flac24bit', 'hires', '320k', '128k']
        : preferred === '320k'
          ? ['320k', 'flac', '128k']
          : ['128k', '320k', 'flac'];
  const filtered = prefList.filter(q => supported.includes(q));
  return filtered.length > 0 ? filtered : supported.slice(0, 2);
}

/** 针对目标档位（尤其是 hires）为单个洛雪脚本挑选 1~2 个最匹配的实际脚本 quality key */
function pickLxTargetKeys(target: MusicQuality, supported: string[]): string[] {
  if (target === 'hires') {
    const out: string[] = [];
    const hiKey = LX_HIRES_QUALITIES.find(k => supported.includes(k));
    if (hiKey) out.push(hiKey);
    if (supported.includes('flac')) out.push('flac');
    return out;
  }
  return supported.includes(target) ? [target] : [];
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
  probeTimeoutMs = 3500,
): Promise<{ url: string; probe: AudioProbeResult }> {
  if (rawUrl.startsWith('http://') && /kuwo\.cn|qqmusic\.qq\.com|126\.net/i.test(rawUrl)) {
    const httpsTry = rawUrl.replace(/^http:\/\//i, 'https://');
    const [httpsRes, httpRes] = await Promise.all([
      probeAudioStream(httpsTry, durationSec, {}, probeTimeoutMs),
      probeAudioStream(rawUrl, durationSec, {}, probeTimeoutMs),
    ]);
    if (httpsRes.ok) return { url: httpsTry, probe: httpsRes };
    return { url: rawUrl, probe: httpRes };
  }
  const probe = await probeAudioStream(rawUrl, durationSec, {}, probeTimeoutMs);
  return { url: rawUrl, probe };
}

async function resolveLxAtQuality(
  source: MusicSourceConfig,
  track: MusicTrack,
  q: string,
  preferredQuality: MusicQuality,
  timeoutMs = 4500,
  probeTimeoutMs = 3500,
  expectedDurationSec?: number,
): Promise<MusicResolvedAudio | null> {
  const inst = await loadLxInstance(source);
  const supported = inst.platforms[track.platform];
  if (!supported || !supported.includes(q)) return null;

  const musicInfo = buildLxMusicInfo(track);
  const t0 = Date.now();
  const checkDuration = expectedDurationSec && expectedDurationSec > 0 ? expectedDurationSec : track.durationSec;
  try {
    const rawUrl = await Promise.race([
      inst.handler({
        source: track.platform,
        action: 'musicUrl',
        info: { type: q, musicInfo },
      }),
      new Promise<string>((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs)),
    ]);
    if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl) || isMismatchedAudioUrl(rawUrl, track)) {
      recordSourcePlatformResult(source.id, track.platform, false, false);
      return null;
    }

    const { url: candidateUrl, probe } = await probeWithOptionalHttpsUpgrade(
      rawUrl,
      checkDuration,
      probeTimeoutMs,
    );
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
      actualQuality: inferActualQuality(q, probe.format, probe.sizeBytes, checkDuration, probe.spec),
      format: probe.format,
      sizeBytes: probe.sizeBytes,
      latencyMs: Date.now() - t0,
      needsProxy,
      corsOk: probe.corsOk,
      spec: probe.spec,
      resolvedPlatform: track.platform,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.message === 'timeout';
    recordSourcePlatformResult(source.id, track.platform, false, isTimeout);
    return null;
  }
}

/** 面向逻辑音质档位解析单个洛雪源：请求 hires 时自动优先尝试 flac24bit/hires/master，未命中再平滑退回 flac */
async function resolveLxForTargetQuality(
  source: MusicSourceConfig,
  track: MusicTrack,
  targetQuality: MusicQuality,
  preferredQuality: MusicQuality,
  timeoutMs = 4500,
  probeTimeoutMs = 3500,
  expectedDurationSec?: number,
): Promise<MusicResolvedAudio | null> {
  const inst = await loadLxInstance(source);
  const supported = inst.platforms[track.platform];
  if (!supported || supported.length === 0) return null;
  const keys = pickLxTargetKeys(targetQuality, supported);
  for (const key of keys) {
    const hit = await resolveLxAtQuality(
      source,
      track,
      key,
      preferredQuality,
      timeoutMs,
      probeTimeoutMs,
      expectedDurationSec,
    );
    if (hit) return hit;
  }
  return null;
}

async function resolveViaLxSource(
  source: MusicSourceConfig,
  track: MusicTrack,
  preferredQuality: MusicQuality,
  maxQualities = 3,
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
  timeoutMs = 8000,
  probeTimeoutMs = 3500,
): Promise<MusicResolvedAudio | null> {
  const t0 = Date.now();
  const base = source.url.replace(/\/+$/, '');
  const platMap: Record<string, string> = { tx: 'tencent', wy: 'netease', kw: 'kuwo' };
  const serverName = platMap[track.platform] || 'tencent';
  let candidateUrl = '';

  try {
    if (source.kind === 'gd') {
      const br =
        preferredQuality === 'hires' || preferredQuality === 'flac'
          ? '999'
          : preferredQuality === '320k'
            ? '320'
            : '128';
      const url = `${base}${base.includes('?') ? '&' : '?'}types=url&source=${serverName}&id=${encodeURIComponent(track.songmid)}&br=${br}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      const json = (await res.json()) as { url?: string };
      candidateUrl = String(json?.url || '');
    } else if (source.kind === 'meting') {
      const url = `${base}${base.includes('?') ? '&' : '?'}type=url&server=${serverName}&id=${encodeURIComponent(track.songmid)}`;
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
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

  if (!candidateUrl || !/^https?:\/\//i.test(candidateUrl) || isMismatchedAudioUrl(candidateUrl, track)) {
    return null;
  }
  const probe = await probeAudioStream(candidateUrl, track.durationSec, {}, probeTimeoutMs);
  if (!probe.ok) return null;
  const { playUrl, needsProxy } = buildPlayableUrl(candidateUrl, false);
  return {
    url: candidateUrl,
    playUrl,
    sourceId: source.id,
    sourceName: source.name,
    requestedQuality: preferredQuality,
    actualQuality: inferActualQuality(
      preferredQuality,
      probe.format,
      probe.sizeBytes,
      track.durationSec,
      probe.spec,
    ),
    format: probe.format,
    sizeBytes: probe.sizeBytes,
    latencyMs: Date.now() - t0,
    needsProxy,
    corsOk: probe.corsOk,
    spec: probe.spec,
    resolvedPlatform: track.platform,
  };
}

/** 跨平台同名匹配到酷我（严格过滤 DJ / 翻唱 / Remix / 现场 / 时长偏差，宁缺毋滥，避免误放魔改版） */
async function findKuwoCounterpart(track: MusicTrack): Promise<MusicTrack | null> {
  if (track.platform === 'kw') return track;
  const primaryArtist = track.artist.split(/\s*[/、,&，]\s*/)[0]?.trim() || '';
  const key = `${normKey(track.title)}|${normKey(primaryArtist)}|${track.durationSec}`;
  const cached = kuwoCrossCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.track;

  try {
    const hits = await searchKuwoTracks(`${track.title} ${primaryArtist}`.trim(), 1, 15);
    const wantedTitle = normKey(track.title);
    const wantedArtist = normKey(primaryArtist);
    const wantedAlbum = normKey(track.album || '');

    let best: MusicTrack | null = null;
    let bestScore = -Infinity;

    for (const h of hits) {
      if (hasUnwantedKuwoVariant(h.title, h.album || '', track.title, track.album || '')) {
        continue;
      }
      const candArtist = normKey(h.artist);
      if (wantedArtist && !candArtist.includes(wantedArtist)) {
        continue;
      }
      if (track.durationSec > 0 && h.durationSec > 0) {
        const maxDiff = Math.max(12, Math.round(track.durationSec * 0.08));
        if (Math.abs(h.durationSec - track.durationSec) > maxDiff) {
          continue;
        }
      }

      let score = 0;
      if (normKey(h.title) === wantedTitle) score += 10;
      else score += 6;
      if (wantedAlbum && h.album && normKey(h.album).includes(wantedAlbum)) score += 5;
      if (h.album && h.album.trim()) score += 1;
      if (track.durationSec > 0 && h.durationSec > 0) {
        const diff = Math.abs(h.durationSec - track.durationSec);
        if (diff <= 3) score += 3;
        else if (diff <= 8) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = h;
      }
    }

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
    const flacBlock = dash.flac as { audio?: Record<string, unknown> | null } | undefined;
    const flacAudio =
      flacBlock?.audio && typeof flacBlock.audio === 'object' ? flacBlock.audio : null;
    const audios = Array.isArray(dash.audio) ? (dash.audio as Array<Record<string, unknown>>) : [];

    // 优先尝试 B 站 Hi-Res FLAC（30251），再回落至 AAC 192k/128k
    const preferFlac = preferredQuality === 'hires' || preferredQuality === 'flac';
    let picked: Record<string, unknown> | undefined;
    let isFlacPick = false;
    if (preferFlac && flacAudio) {
      const flacUrl = String(flacAudio.baseUrl || flacAudio.base_url || '');
      if (flacUrl) {
        picked = flacAudio;
        isFlacPick = true;
      }
    }
    if (!picked) {
      const order = preferFlac ? [30251, 30280, 30232, 30216] : [30280, 30232, 30216];
      const sorted = audios
        .filter(a => order.includes(Number(a.id)))
        .sort((a, b) => order.indexOf(Number(a.id)) - order.indexOf(Number(b.id)));
      picked = sorted[0] || audios[0];
      isFlacPick = Number(picked?.id) === 30251;
    }

    const audioUrl = String(picked?.baseUrl || picked?.base_url || '');
    if (!audioUrl) return null;

    const bandwidth = Number(picked?.bandwidth) || 0;
    const estKbps = bandwidth > 0 ? Math.round(bandwidth / 1000) : undefined;
    const qualityLabel = isFlacPick
      ? 'Hi-Res'
      : Number(picked?.id) === 30280
        ? 'AAC 192k'
        : 'AAC 128k';
    const { playUrl } = buildPlayableUrl(audioUrl, true, BILI_REFERER);
    return {
      url: audioUrl,
      playUrl,
      sourceId: source.id,
      sourceName: source.name,
      requestedQuality: preferredQuality,
      actualQuality: qualityLabel,
      format: isFlacPick ? 'FLAC' : 'M4A',
      sizeBytes: null,
      latencyMs: Date.now() - t0,
      needsProxy: true,
      spec: {
        bitrateKbps: estKbps ?? (isFlacPick ? undefined : Number(picked?.id) === 30280 ? 192 : 128),
        isHiRes: isFlacPick ? true : undefined,
      },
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

/** 有限并发执行器，避免 20+ 音源同时启动拖垮事件循环或触发上游限流 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      if (signal?.aborted) break;
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

const ROUND1_SOURCE_LIMIT = 6;
const BACKUP_BATCH_SIZE = 6;

/** 音乐总调度器：按优质排序分梯队并发竞速（前 6 优质源 + 酷我跨源无损优先）→ 其余备用源分批竞速 → 降级音质/B站兜底 */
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

  // 第一轮：优先取排序最靠前且未冷却的 6 个优质源并发竞速 + 同步跨源匹配酷我无损（通常 0.2~0.8s）
  const activeOriginal = primarySources.filter(s => !isSourcePlatformCooledDown(s.id, track.platform));
  const orderedCandidates = activeOriginal.length > 0 ? activeOriginal : primarySources;
  const tier1Sources = orderedCandidates.slice(0, ROUND1_SOURCE_LIMIT);
  const tier2Sources = orderedCandidates.slice(ROUND1_SOURCE_LIMIT);

  const round1OrigPromise = racePreferQuality(
    tier1Sources.map(src =>
      src.kind === 'lx'
        ? resolveLxForTargetQuality(src, track, quality, quality, 4500).catch(() => null)
        : resolveViaHttpSource(src, track, quality).catch(() => null),
    ),
    quality,
    900,
  );

  // 非酷我曲目：后台并行查找严格匹配的酷我同版曲目；优先采用原平台解析结果（1.2s 内原平台优先，不让跨源抢跑覆盖原曲）
  let kwTrackPromise: Promise<MusicTrack | null> | null = null;
  let round1Hit: MusicResolvedAudio | null = null;
  if (track.platform !== 'kw' && primarySources.length > 0) {
    kwTrackPromise = findKuwoCounterpart(track);
    const activeKwSources = primarySources.filter(s => !isSourcePlatformCooledDown(s.id, 'kw'));
    const kwCandidates = (activeKwSources.length > 0 ? activeKwSources : primarySources).slice(0, 4);
    const round1KwPromise = kwTrackPromise.then(kwTrack => {
      if (!kwTrack) return null;
      return racePreferQuality(
        kwCandidates.map(src =>
          src.kind === 'lx'
            ? resolveLxForTargetQuality(src, kwTrack, quality, quality, 4000, 3500, track.durationSec).catch(() => null)
            : resolveViaHttpSource(src, kwTrack, quality).catch(() => null),
        ),
        quality,
        700,
      );
    });
    round1Hit = await racePreferPrimary(round1OrigPromise, round1KwPromise, 1200);
  } else {
    round1Hit = await round1OrigPromise;
  }
  if (round1Hit) {
    resolvedUrlCache.set(cacheKey, { expiresAt: Date.now() + RESOLVED_TTL_MS, data: round1Hit });
    return round1Hit;
  }

  // 第二轮：第一轮未命中时，按质量顺序分批调用其余备用源（避免一次性打爆 20+ 沙盒）
  const kwTrack = kwTrackPromise ? await kwTrackPromise : null;
  for (let i = 0; i < tier2Sources.length; i += BACKUP_BATCH_SIZE) {
    const batch = tier2Sources.slice(i, i + BACKUP_BATCH_SIZE);
    const origBatchTasks = batch.map(src =>
      src.kind === 'lx'
        ? resolveLxForTargetQuality(src, track, quality, quality, 4000).catch(() => null)
        : resolveViaHttpSource(src, track, quality).catch(() => null),
    );
    const kwBatchTasks = kwTrack
      ? batch
          .filter(src => src.kind === 'lx' && !isSourcePlatformCooledDown(src.id, 'kw'))
          .map(src =>
            resolveLxForTargetQuality(src, kwTrack, quality, quality, 3800, 3500, track.durationSec).catch(() => null),
          )
      : [];
    const batchHit =
      kwBatchTasks.length > 0
        ? await racePreferPrimary(
            racePreferQuality(origBatchTasks, quality, 700),
            racePreferQuality(kwBatchTasks, quality, 700),
            800,
          )
        : await racePreferQuality(origBatchTasks, quality, 700);
    if (batchHit) {
      resolvedUrlCache.set(cacheKey, { expiresAt: Date.now() + RESOLVED_TTL_MS, data: batchHit });
      return batchHit;
    }
  }

  // 第三轮：降级音质（如 hires/flac → 320k，取前 8 个优质源）+ B 站 DASH 纯音频并发竞速兜底
  const fallbackQual: MusicQuality =
    quality === 'hires' || quality === 'flac' ? '320k' : quality === '320k' ? '128k' : '320k';
  const round3Tasks: Array<Promise<MusicResolvedAudio | null>> = [];

  for (const src of primarySources.slice(0, 8)) {
    if (src.kind === 'lx') {
      round3Tasks.push(resolveLxAtQuality(src, track, fallbackQual, quality, 4000).catch(() => null));
      if (kwTrack) {
        round3Tasks.push(
          resolveLxAtQuality(src, kwTrack, fallbackQual, quality, 4000, 3500, track.durationSec).catch(() => null),
        );
      }
    }
  }
  if (biliSource) {
    round3Tasks.push(resolveViaBilibiliDash(biliSource, track, quality).catch(() => null));
  }

  const round3Hit = await raceFirstValid(round3Tasks);
  if (round3Hit) {
    resolvedUrlCache.set(cacheKey, { expiresAt: Date.now() + RESOLVED_TTL_MS, data: round3Hit });
    return round3Hit;
  }

  throw new Error(`全部音源均未能解析「${track.title}」，请在音源管理中检查或添加新音源`);
}

export interface ResolveAlternativesOptions {
  quality?: MusicQuality;
  refresh?: boolean;
  signal?: AbortSignal;
  onItem?: (item: MusicAlternativeResult, completed: number, total: number) => void;
}

function getCachedResolvedForSource(
  trackId: string,
  sourceId: string,
  quality: MusicQuality,
): MusicResolvedAudio | null {
  const now = Date.now();
  const exact = resolvedUrlCache.get(`${trackId}:${sourceId}:${quality}`);
  if (exact && exact.expiresAt > now) return exact.data;
  const auto = resolvedUrlCache.get(`${trackId}:auto:${quality}`);
  if (auto && auto.expiresAt > now && auto.data.sourceId === sourceId) return auto.data;
  return null;
}

function toAlternativeResult(
  src: MusicSourceConfig,
  res: MusicResolvedAudio,
  trackPlatform: MusicPlatform,
): MusicAlternativeResult {
  let host = '';
  try {
    host = new URL(res.url).host;
  } catch {
    host = '';
  }
  const crossNote =
    res.resolvedPlatform === 'kw' && trackPlatform !== 'kw'
      ? res.actualQuality === 'Hi-Res'
        ? '跨源 Hi-Res 匹配'
        : res.actualQuality === 'FLAC'
          ? '跨源无损匹配'
          : '跨源匹配'
      : '';
  return {
    sourceId: src.id,
    sourceName: src.name,
    ok: true,
    quality: res.actualQuality,
    format: res.format,
    sizeBytes: res.sizeBytes,
    latencyMs: res.latencyMs,
    host,
    note: crossNote || (res.needsProxy ? '服务端代理' : '浏览器直连'),
    playUrl: res.playUrl,
    rawUrl: res.url,
    needsProxy: res.needsProxy,
    corsOk: res.corsOk,
    spec: res.spec,
  };
}

function withDeadline<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<T>(resolve => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]);
}

const ALT_PROBE_CONCURRENCY = 10;
const ALT_PER_SOURCE_DEADLINE_MS = 5200;

/** 并发探测当前曲目的全部候选音源，支持流式逐条回调与短时缓存，供播放页「音源切换」实时展示 */
export async function resolveTrackAlternatives(
  track: MusicTrack,
  qualityOrOpts?: MusicQuality | ResolveAlternativesOptions,
): Promise<MusicAlternativeResult[]> {
  const opts: ResolveAlternativesOptions =
    typeof qualityOrOpts === 'string' || qualityOrOpts === undefined
      ? { quality: qualityOrOpts }
      : qualityOrOpts;
  const quality = opts.quality ?? musicStore.getPreferredQuality();
  const cacheKey = `${track.id}:${quality}`;

  if (!opts.refresh) {
    const cached = alternativesCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const total = cached.items.length;
      if (opts.onItem) {
        for (let i = 0; i < total; i++) {
          if (opts.signal?.aborted) break;
          opts.onItem(cached.items[i], i + 1, total);
        }
      }
      return cached.items;
    }
  }

  const enabled = musicStore.getEnabledSourcesOrdered();
  const total = enabled.length;
  // 后台异步查找酷我同名曲，不阻塞各音源首轮探测启动
  const kwTrackPromise =
    track.platform !== 'kw' ? findKuwoCounterpart(track).catch(() => null) : Promise.resolve(null);
  let completed = 0;

  const probeOneSource = async (src: MusicSourceConfig): Promise<MusicAlternativeResult> => {
    // 命中已解析缓存（如当前正在播放的音源），0ms 秒出
    if (!opts.refresh) {
      const cachedAudio = getCachedResolvedForSource(track.id, src.id, quality);
      if (cachedAudio) {
        const cachedItem = toAlternativeResult(src, cachedAudio, track.platform);
        if (!opts.signal?.aborted) {
          completed++;
          opts.onItem?.(cachedItem, completed, total);
        }
        return cachedItem;
      }
    }

    const t0 = Date.now();
    const run = async (): Promise<MusicAlternativeResult> => {
      try {
        let res: MusicResolvedAudio | null = null;
        if (src.kind === 'bilibili') {
          res = await resolveViaBilibiliDash(src, track, quality);
        } else if (src.kind === 'lx') {
          const origTimeout = isSourcePlatformCooledDown(src.id, track.platform) ? 1600 : 2800;
          const kwTimeout = isSourcePlatformCooledDown(src.id, 'kw') ? 1600 : 2800;
          const probeTimeout = 2200;

          const tryOrig = resolveLxForTargetQuality(
            src,
            track,
            quality,
            quality,
            origTimeout,
            probeTimeout,
          ).catch(() => null);

          if (track.platform !== 'kw') {
            const tryKw = kwTrackPromise.then(kw =>
              kw
                ? resolveLxForTargetQuality(
                    src,
                    kw,
                    quality,
                    quality,
                    kwTimeout,
                    probeTimeout,
                    track.durationSec,
                  ).catch(() => null)
                : null,
            );
            // 原平台优先（500ms 宽限窗口），避免跨源抢跑覆盖原曲，同时不拖慢失败回落
            res = await racePreferPrimary(tryOrig, tryKw, 500);
          } else {
            res = await tryOrig;
          }

          // 仅在首轮快速明确无损未命中（非超时卡死）时尝试降级 320k，避免慢源二次翻倍超时
          if (
            !res &&
            (quality === 'hires' || quality === 'flac') &&
            !opts.signal?.aborted &&
            Date.now() - t0 < 2200
          ) {
            const kwTrack = await withDeadline(kwTrackPromise, 300, null);
            const fallbackOrig = resolveLxAtQuality(src, track, '320k', quality, 2200, 2000).catch(
              () => null,
            );
            if (kwTrack) {
              const fallbackKw = resolveLxAtQuality(
                src,
                kwTrack,
                '320k',
                quality,
                2200,
                2000,
                track.durationSec,
              ).catch(() => null);
              res = await racePreferPrimary(fallbackOrig, fallbackKw, 400);
            } else {
              res = await fallbackOrig;
            }
          }
        } else {
          res = await resolveViaHttpSource(src, track, quality, 3500, 2200);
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

        resolvedUrlCache.set(`${track.id}:${src.id}:${quality}`, {
          expiresAt: Date.now() + RESOLVED_TTL_MS,
          data: res,
        });
        return toAlternativeResult(src, res, track.platform);
      } catch (err) {
        return {
          sourceId: src.id,
          sourceName: src.name,
          ok: false,
          latencyMs: Date.now() - t0,
          note: err instanceof Error ? err.message.slice(0, 40) : '解析异常',
        } satisfies MusicAlternativeResult;
      }
    };

    const result = await withDeadline(run(), ALT_PER_SOURCE_DEADLINE_MS, {
      sourceId: src.id,
      sourceName: src.name,
      ok: false,
      latencyMs: ALT_PER_SOURCE_DEADLINE_MS,
      note: '探测超时',
    } satisfies MusicAlternativeResult);

    if (!opts.signal?.aborted) {
      completed++;
      opts.onItem?.(result, completed, total);
    }
    return result;
  };

  const results = await mapWithConcurrency(
    enabled,
    ALT_PROBE_CONCURRENCY,
    probeOneSource,
    opts.signal,
  );
  const finalItems = results.filter((item): item is MusicAlternativeResult => Boolean(item));

  if (!opts.signal?.aborted && finalItems.length === total) {
    alternativesCache.set(cacheKey, {
      expiresAt: Date.now() + ALTERNATIVES_TTL_MS,
      items: finalItems,
    });
  }
  return finalItems;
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
  await mapWithConcurrency(sources, 8, async src => {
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
    });
  return musicStore.getSources();
}
