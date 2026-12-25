import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayerContent } from '../types.js';
import { store } from './store.js';

export interface BaiduSharePayload {
  shareId: string;
  uk: string;
  surl?: string;
  fsId: string;
  seKey?: string;
  pwd?: string;
  path?: string;
  serverFilename?: string;
  size?: number;
  flag?: string;
}

const TEMP_DIR = '/TVBox_Temp';
const MAX_TEMP_FILES = 15;
const KEEP_TEMP_FILES = 10;
const PLAY_URL_CACHE_TTL_MS = 12 * 60_000;
const TRANSFERRED_FAST_TTL_MS = 25 * 60_000;
const TEMP_DIR_SNAPSHOT_TTL_MS = 90_000;
const MAX_PLAY_URL_CACHE_SIZE = 200;
const NETDISK_UA =
  'netdisk;13.35.7;24031PN0DC;android-android;12;JSbridge4.4.0;jointBridge;1.1.0;';
const PLAYER_UA =
  'com.android.chrome/131.0.6778.200 (Linux;Android 10) AndroidXMedia3/1.5.1';
const DOWNLOAD_UA = 'netdisk;P2SP;3.0.10.22';
const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface BaiduListItem {
  fs_id?: number;
  path?: string;
  server_filename?: string;
  size?: number;
  isdir?: number;
  server_mtime?: number;
}

const VIDEO_EXT_RE = /\.(mp4|mkv|mov|m4v|ts|webm|flv|avi|rmvb|wmv|mpg|mpeg)$/i;
const AD_VIDEO_NAME_RE = /(?:扫码|关注|公众号|加群|防失联|广告|推广|免责声明|解压密码)/i;

function formatBytesCompact(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)}GB`;
  const mb = bytes / (1024 ** 2);
  if (mb >= 1) return `${Math.round(mb)}MB`;
  return '';
}

export function parseBaiduShareUrl(
  rawUrl: string,
  fallbackPwd?: string,
): { surl: string; pwd?: string } | null {
  const trimmed = rawUrl.trim();
  let surl = '';
  const m = trimmed.match(/pan\.baidu\.com\/s\/([a-zA-Z0-9_-]+)/i);
  if (m?.[1]) {
    surl = m[1];
  } else {
    const sm = trimmed.match(/[?&]surl=([a-zA-Z0-9_-]+)/i);
    if (sm?.[1]) surl = sm[1];
  }
  if (!surl) return null;
  let pwd = fallbackPwd?.trim() || undefined;
  try {
    const parsed = new URL(trimmed);
    const qPwd = parsed.searchParams.get('pwd')?.trim();
    if (qPwd) pwd = qPwd;
  } catch {
    const pm = trimmed.match(/[?&#]pwd=([a-zA-Z0-9]+)/i);
    if (pm?.[1]) pwd = pm[1];
  }
  return { surl, pwd };
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function normalizeCompareName(name: string): string {
  return name.toLowerCase().replace(/[\s._-]+/g, '');
}

function guessVideoFormat(filename?: string): string | undefined {
  if (!filename) return undefined;
  const lower = filename.toLowerCase();
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.ts')) return 'video/mp2t';
  if (lower.endsWith('.flv')) return 'video/x-flv';
  return undefined;
}

function extractSeKey(raw?: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const m = trimmed.match(/(?:^|;\s*)BDCLND=([^;]+)/i);
  return (m ? m[1] : trimmed).trim() || undefined;
}

function tryDecodeBase64Json(raw: string): Record<string, unknown> | null {
  if (!/^[A-Za-z0-9+/=_-]{20,}$/.test(raw)) return null;
  try {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const decoded = Buffer.from(normalized + pad, 'base64').toString('utf8').trim();
    if (!decoded.startsWith('{') || !decoded.endsWith('}')) return null;
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function tryParseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 识别 Android JAR 爬虫返回的百度网盘分享载荷，支持：
 * 1. 饭太硬等直接 JSON：{"share_id":"...","uk":"...","surl":"...","fs_id":"...","seKey":"..."}
 * 2. 王二小新版 JAR Base64 紧凑 JSON：{"a":"baidu","b":"{\"a\":fsId,\"b\":name,\"c\":uk,\"d\":shareId,\"e\":surl,\"f\":pwd,\"g\":\"BDCLND=...\"}","c":"original"|"unlimited"}
 * 3. 标准 providerId Base64 JSON：{"providerId":"baidu","playToken":"{\"fsId\":...,\"uk\":...,\"shareId\":...,\"surl\":...,\"pwd\":...,\"tempCookie\":\"BDCLND=...\"}"}
 */
export function parseBaiduSharePayload(rawId: string, flag?: string): BaiduSharePayload | null {
  const trimmed = rawId.trim();
  if (!trimmed) return null;

  // 格式 2 & 3：Base64 编码 JSON（如王二小新 JAR 的 💓花卷┃4K💓 等）
  const b64Obj = tryDecodeBase64Json(trimmed);
  if (b64Obj) {
    // 2) 王二小紧凑格式 {"a":"baidu","b":"{...}","c":"unlimited","d":"..."}
    if (String(b64Obj.a ?? '').toLowerCase() === 'baidu') {
      const inner = tryParseJsonObject(b64Obj.b);
      if (inner) {
        const fsId = String(inner.a ?? inner.fsId ?? inner.fs_id ?? '').trim();
        const serverFilename =
          typeof inner.b === 'string' && inner.b.trim()
            ? inner.b.trim()
            : typeof inner.name === 'string' && inner.name.trim()
              ? inner.name.trim()
              : undefined;
        const uk = String(inner.c ?? inner.uk ?? '').trim();
        const shareId = String(inner.d ?? inner.shareId ?? inner.share_id ?? '').trim();
        const surl = typeof inner.e === 'string' && inner.e.trim() ? inner.e.trim() : undefined;
        const pwd = typeof inner.f === 'string' && inner.f.trim() ? inner.f.trim() : undefined;
        const seKey = extractSeKey(inner.g ?? inner.tempCookie ?? inner.seKey);
        if (shareId && uk && fsId) {
          return {
            shareId,
            uk,
            surl,
            fsId,
            seKey,
            pwd,
            serverFilename,
            flag: flag || '百度原画',
          };
        }
      }
    }

    // 3) 标准 providerId + playToken 格式
    if (String(b64Obj.providerId ?? '').toLowerCase() === 'baidu') {
      const token = tryParseJsonObject(b64Obj.playToken);
      if (token) {
        const fsId = String(token.fsId ?? token.fs_id ?? b64Obj.fileId ?? '').trim();
        const uk = String(token.uk ?? '').trim();
        const shareId = String(token.shareId ?? token.share_id ?? '').trim();
        const surl =
          typeof token.surl === 'string' && token.surl.trim()
            ? token.surl.trim()
            : typeof b64Obj.shareId === 'string' && b64Obj.shareId.trim()
              ? b64Obj.shareId.trim()
              : undefined;
        const pwd = typeof token.pwd === 'string' && token.pwd.trim() ? token.pwd.trim() : undefined;
        const seKey = extractSeKey(token.tempCookie ?? token.seKey ?? token.randsk);
        const serverFilename =
          typeof token.name === 'string' && token.name.trim()
            ? token.name.trim()
            : typeof b64Obj.name === 'string' && b64Obj.name.trim()
              ? b64Obj.name.trim()
              : undefined;
        if (shareId && uk && fsId) {
          return {
            shareId,
            uk,
            surl,
            fsId,
            seKey,
            pwd,
            serverFilename,
            flag: flag || '百度原画',
          };
        }
      }
    }
    return null;
  }

  // 格式 1：明文 JSON（饭太硬等）
  const obj = tryParseJsonObject(trimmed);
  if (!obj) return null;

  const shareId = String(obj.share_id ?? obj.shareid ?? '').trim();
  const uk = String(obj.uk ?? '').trim();
  const fsId = String(obj.fs_id ?? obj.fsid ?? '').trim();
  if (!shareId || !uk || !fsId) return null;

  const surl = typeof obj.surl === 'string' ? obj.surl.trim() : undefined;
  const payloadFlag = typeof obj.flag === 'string' ? obj.flag.trim() : '';
  const combinedFlag = `${flag ?? ''} ${payloadFlag}`;
  const isBaiduFlag = /嘟嘟|百度|度盘|baidu/i.test(combinedFlag);
  if (!isBaiduFlag && !surl) return null;

  const seKey = extractSeKey(obj.seKey ?? obj.randsk ?? obj.tempCookie);
  const pwd = typeof obj.pwd === 'string' && obj.pwd.trim() ? obj.pwd.trim() : undefined;
  const filePath = typeof obj.path === 'string' && obj.path.trim() ? obj.path.trim() : undefined;
  const serverFilename =
    typeof obj.server_filename === 'string' && obj.server_filename.trim()
      ? obj.server_filename.trim()
      : undefined;
  const size = typeof obj.size === 'number' && Number.isFinite(obj.size) ? obj.size : undefined;

  return {
    shareId,
    uk,
    surl,
    fsId,
    seKey,
    pwd,
    path: filePath,
    serverFilename,
    size,
    flag: payloadFlag || flag,
  };
}

class BaiduPanService {
  private bdstokenCache: { cookieHash: string; token: string; expiresAt: number } | null = null;
  private tempDirSnapshot = new Map<string, { items: BaiduListItem[]; fetchedAt: number }>();
  private transferredCache = new Map<string, { remotePath: string; fsId?: number; cachedAt: number }>();
  private playUrlCache = new Map<
    string,
    { url: string; headers: Record<string, string>; format?: string; expiresAt: number }
  >();
  private inFlightResolves = new Map<string, Promise<PlayerContent>>();

  private setPlayUrlCache(
    key: string,
    entry: { url: string; headers: Record<string, string>; format?: string; expiresAt: number },
  ): void {
    if (this.playUrlCache.size >= MAX_PLAY_URL_CACHE_SIZE) {
      const oldestKey = this.playUrlCache.keys().next().value;
      if (oldestKey) this.playUrlCache.delete(oldestKey);
    }
    this.playUrlCache.set(key, entry);
  }

  readCookie(): string {
    const cfgPath = path.join(store.dataDir, 'catnode', 'wexfnwconfig.json');
    if (!fs.existsSync(cfgPath)) return '';
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        pan?: { baidu?: { cookie?: string } };
      };
      return typeof raw.pan?.baidu?.cookie === 'string' ? raw.pan.baidu.cookie.trim() : '';
    } catch {
      return '';
    }
  }

  hasCookie(): boolean {
    const ck = this.readCookie();
    return Boolean(ck && /BDUSS=/i.test(ck));
  }

  private cookieHash(cookie: string): string {
    return crypto.createHash('sha256').update(cookie).digest('hex').slice(0, 16);
  }

  private async getBdsToken(cookie: string, forceRefresh = false): Promise<string> {
    const hash = this.cookieHash(cookie);
    if (
      !forceRefresh &&
      this.bdstokenCache &&
      this.bdstokenCache.cookieHash === hash &&
      this.bdstokenCache.expiresAt > Date.now()
    ) {
      return this.bdstokenCache.token;
    }

    const res = await fetch(
      'https://pan.baidu.com/api/gettemplatevariable?fields=[%22bdstoken%22]',
      {
        headers: { Cookie: cookie, 'User-Agent': NETDISK_UA },
        signal: AbortSignal.timeout(12_000),
      },
    );
    const data = (await res.json()) as { errno?: number; result?: { bdstoken?: string } };
    if (data.errno === -6) {
      throw new Error('百度网盘授权已失效，请重新扫码登录百度网盘');
    }
    const token = data.result?.bdstoken?.trim() || '';
    if (!token) {
      throw new Error(`获取百度网盘 bdstoken 失败 (errno=${data.errno ?? 'unknown'})`);
    }
    this.bdstokenCache = { cookieHash: hash, token, expiresAt: Date.now() + 10 * 60 * 1000 };
    return token;
  }

  private async listTempDir(cookie: string): Promise<{ exists: boolean; items: BaiduListItem[] }> {
    const url = `https://pan.baidu.com/api/list?dir=${encodeURIComponent(TEMP_DIR)}&num=100&order=time&desc=1`;
    const res = await fetch(url, {
      headers: { Cookie: cookie, 'User-Agent': NETDISK_UA },
      signal: AbortSignal.timeout(12_000),
    });
    const data = (await res.json()) as { errno?: number; list?: BaiduListItem[] };
    if (data.errno === -6) {
      throw new Error('百度网盘授权已失效，请重新扫码登录百度网盘');
    }
    if (data.errno === -9) {
      return { exists: false, items: [] };
    }
    return { exists: true, items: Array.isArray(data.list) ? data.list : [] };
  }

  private async ensureTempDir(
    cookie: string,
    bdstoken: string,
    cookieHash: string,
    forceRefresh = false,
  ): Promise<BaiduListItem[]> {
    if (!forceRefresh) {
      const snap = this.tempDirSnapshot.get(cookieHash);
      if (snap && Date.now() - snap.fetchedAt < TEMP_DIR_SNAPSHOT_TTL_MS) {
        return snap.items;
      }
    }

    const { exists, items } = await this.listTempDir(cookie);
    if (exists) {
      this.tempDirSnapshot.set(cookieHash, { items, fetchedAt: Date.now() });
      return items;
    }

    await fetch(
      `https://pan.baidu.com/api/create?a=commit&bdstoken=${encodeURIComponent(bdstoken)}`,
      {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'User-Agent': NETDISK_UA,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ path: TEMP_DIR, isdir: '1', block_list: '[]' }),
        signal: AbortSignal.timeout(12_000),
      },
    );
    this.tempDirSnapshot.set(cookieHash, { items: [], fetchedAt: Date.now() });
    return [];
  }

  private async verifySharePwd(
    cookie: string,
    surl: string,
    pwd: string,
  ): Promise<string | undefined> {
    const shortSurl = surl.startsWith('1') ? surl.slice(1) : surl;
    const res = await fetch(
      `https://pan.baidu.com/share/verify?surl=${encodeURIComponent(shortSurl)}&t=${Date.now()}&channel=chunlei&web=1&app_id=250528&clienttype=0`,
      {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'User-Agent': WEB_UA,
          Referer: `https://pan.baidu.com/share/init?surl=${encodeURIComponent(shortSurl)}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ pwd, vcode: '', vcode_str: '' }),
        signal: AbortSignal.timeout(12_000),
      },
    );
    const data = (await res.json()) as { errno?: number; randsk?: string };
    return data.errno === 0 && data.randsk ? data.randsk : undefined;
  }

  private async transferFile(
    cookie: string,
    bdstoken: string,
    payload: BaiduSharePayload,
  ): Promise<{ savedPath?: string; savedFsId?: number; errno: number; raw?: unknown }> {
    let randsk = payload.seKey ? safeDecode(payload.seKey) : '';
    if (!randsk && payload.surl && payload.pwd) {
      randsk = (await this.verifySharePwd(cookie, payload.surl, payload.pwd)) ?? '';
    }

    const transferUrl =
      `https://pan.baidu.com/share/transfer?shareid=${encodeURIComponent(payload.shareId)}` +
      `&from=${encodeURIComponent(payload.uk)}` +
      `&ondup=newcopy&async=1&channel=chunlei&web=1&app_id=250528&clienttype=0` +
      `&bdstoken=${encodeURIComponent(bdstoken)}`;

    const transferCookie = randsk
      ? `${cookie}; BDCLND=${encodeURIComponent(randsk)}`
      : cookie;

    const res = await fetch(transferUrl, {
      method: 'POST',
      headers: {
        Cookie: transferCookie,
        'User-Agent': WEB_UA,
        Referer: payload.surl
          ? `https://pan.baidu.com/s/${payload.surl.startsWith('1') ? payload.surl : `1${payload.surl}`}`
          : 'https://pan.baidu.com/',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        fsidlist: `[${payload.fsId}]`,
        path: TEMP_DIR,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const data = (await res.json()) as {
      errno?: number;
      extra?: { list?: Array<{ to?: string; to_fs_id?: number }> };
    };
    const first = data.extra?.list?.[0];
    return {
      savedPath: first?.to,
      savedFsId: first?.to_fs_id,
      errno: typeof data.errno === 'number' ? data.errno : -1,
      raw: data,
    };
  }

  private async resolveDlnaDlink(
    cookie: string,
    remotePath: string,
  ): Promise<{ url: string; headers: Record<string, string> } | null> {
    const devuid = `${crypto.randomBytes(16).toString('hex')}|${crypto.randomBytes(5).toString('hex').slice(0, 9)}`;
    const apiUrl =
      `https://pan.baidu.com/api/mediainfo?type=M3U8_FLV_264_480` +
      `&path=${encodeURIComponent(remotePath)}` +
      `&origin=dlna&check_blue=1&app_id=250528` +
      `&devuid=${encodeURIComponent(devuid)}` +
      `&clienttype=80&channel=android_12_V2238A_bd-netdisk_1024266g&network_type=wifi&version=12.11.9`;

    const res = await fetch(apiUrl, {
      headers: {
        'User-Agent': NETDISK_UA,
        Origin: 'https://pan.baidu.com',
        Referer: 'https://pan.baidu.com/',
        Cookie: cookie,
      },
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json()) as {
      errno?: number;
      info?: { dlink?: string };
    };
    if (data.errno === -6) {
      throw new Error('百度网盘授权已失效，请重新扫码登录百度网盘');
    }
    const rawDlink = data.info?.dlink?.trim();
    if (!rawDlink) return null;

    // 仅跟随 302 Location 拿到最终 CDN 地址（redirect: manual，零目标 CDN 建连与零媒体字节消耗）
    let finalUrl = rawDlink;
    try {
      let current = rawDlink;
      for (let hop = 0; hop < 3; hop += 1) {
        const probeRes = await fetch(current, {
          method: 'GET',
          headers: {
            'User-Agent': PLAYER_UA,
            Range: 'bytes=0-0',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(6_000),
        });
        const loc = probeRes.headers.get('location');
        await probeRes.body?.cancel().catch(() => {});
        if (probeRes.status >= 300 && probeRes.status < 400 && loc) {
          current = new URL(loc, current).toString();
          finalUrl = current;
          continue;
        }
        break;
      }
    } catch {
      // 预跟随失败时仍返回 rawDlink，交由播放器直接跟随重定向
    }

    return {
      url: finalUrl,
      headers: {
        'User-Agent': PLAYER_UA,
      },
    };
  }

  private async locateDownloadUrl(
    cookie: string,
    remotePath: string,
    fsId?: number,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    // 1. 首选百度 DLNA 播流直链（支持浏览器原生 <video>、开放式 Range: bytes=0- 及 FFmpeg 直接拉流）
    try {
      const dlna = await this.resolveDlnaDlink(cookie, remotePath);
      if (dlna) return dlna;
    } catch (err) {
      if (err instanceof Error && err.message.includes('授权已失效')) {
        throw err;
      }
    }

    // 2. 兜底：locatedownload（P2SP 节点）
    const locUrl =
      `https://d.pcs.baidu.com/rest/2.0/pcs/file?method=locatedownload` +
      `&app_id=250528&ver=4.0&dtype=1&esl=1&ehps=0&path=${encodeURIComponent(remotePath)}`;
    try {
      const res = await fetch(locUrl, {
        headers: { Cookie: cookie, 'User-Agent': DOWNLOAD_UA },
        signal: AbortSignal.timeout(15_000),
      });
      const data = (await res.json()) as {
        error_code?: number;
        errno?: number;
        urls?: Array<{ url?: string }>;
      };
      if (Array.isArray(data.urls) && data.urls.length > 0) {
        const candidates = data.urls
          .map(u => u.url?.trim())
          .filter((u): u is string => Boolean(u));
        const httpsUrl = candidates.find(u => u.startsWith('https://')) ?? candidates[0];
        if (httpsUrl) {
          return {
            url: httpsUrl,
            headers: {
              'User-Agent': DOWNLOAD_UA,
              Cookie: cookie,
            },
          };
        }
      }
      if (data.error_code === 31045 || data.errno === -6) {
        throw new Error('百度网盘授权已失效，请重新扫码登录百度网盘');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('授权已失效')) {
        throw err;
      }
    }

    // 3. 兜底：通过 xpan filemetas 获取 dlink
    if (fsId) {
      const metaRes = await fetch(
        `https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=[${fsId}]&dlink=1`,
        {
          headers: { Cookie: cookie, 'User-Agent': NETDISK_UA },
          signal: AbortSignal.timeout(12_000),
        },
      );
      const metaData = (await metaRes.json()) as {
        errno?: number;
        list?: Array<{ dlink?: string }>;
      };
      const dlink = metaData.list?.[0]?.dlink?.trim();
      if (dlink) {
        return {
          url: dlink,
          headers: {
            'User-Agent': 'pan.baidu.com',
            Cookie: cookie,
          },
        };
      }
    }

    throw new Error('获取百度网盘直链失败，请稍后重试或切换线路');
  }

  private scheduleTempCleanup(cookie: string, bdstoken: string, items: BaiduListItem[]): void {
    const files = items.filter(it => it.isdir !== 1 && it.path);
    if (files.length <= MAX_TEMP_FILES) return;

    const sorted = [...files].sort((a, b) => (b.server_mtime ?? 0) - (a.server_mtime ?? 0));
    const toDelete = sorted
      .slice(KEEP_TEMP_FILES)
      .map(it => it.path!)
      .filter(Boolean);
    if (toDelete.length === 0) return;

    void fetch(
      `https://pan.baidu.com/api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&web=1&app_id=250528&clienttype=0&bdstoken=${encodeURIComponent(bdstoken)}`,
      {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'User-Agent': NETDISK_UA,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ filelist: JSON.stringify(toDelete) }),
        signal: AbortSignal.timeout(12_000),
      },
    ).catch(() => {
      // 清理失败不影响正常播放
    });
  }

  async resolveShareToPlay(
    payload: BaiduSharePayload,
    flag: string,
    options?: { forceRefresh?: boolean },
  ): Promise<PlayerContent> {
    const cookie = this.readCookie();
    if (!cookie || !/BDUSS=/i.test(cookie)) {
      return {
        url: '',
        parse: 0,
        flag,
        message: '百度网盘未配置，请先在网盘配置中心扫码登录百度网盘',
        subs: [],
      };
    }

    const cookieHash = this.cookieHash(cookie);
    const cacheKey = `${cookieHash}|${payload.shareId}|${payload.fsId}`;

    // 0. 命中直链短缓存时直接秒出（0 次远端请求）
    if (!options?.forceRefresh) {
      const hitPlay = this.playUrlCache.get(cacheKey);
      if (hitPlay && hitPlay.expiresAt > Date.now()) {
        return {
          url: hitPlay.url,
          parse: 0,
          flag,
          format: hitPlay.format || guessVideoFormat(payload.serverFilename),
          header: hitPlay.headers,
          subs: [],
        };
      }
    } else {
      this.playUrlCache.delete(cacheKey);
    }

    // 并发去重：若后台预热或同集并发请求正在进行，直接复用同一 Promise
    const existingFlight = this.inFlightResolves.get(cacheKey);
    if (existingFlight && !options?.forceRefresh) {
      return existingFlight;
    }

    const work = this.resolveShareToPlayUncached(
      cookie,
      cookieHash,
      cacheKey,
      payload,
      flag,
      Boolean(options?.forceRefresh),
    ).finally(() => {
      if (this.inFlightResolves.get(cacheKey) === work) {
        this.inFlightResolves.delete(cacheKey);
      }
    });

    this.inFlightResolves.set(cacheKey, work);
    return work;
  }

  private async resolveShareToPlayUncached(
    cookie: string,
    cookieHash: string,
    cacheKey: string,
    payload: BaiduSharePayload,
    flag: string,
    forceRefresh: boolean,
  ): Promise<PlayerContent> {
    const buildResult = (
      url: string,
      headers: Record<string, string>,
      remotePath: string,
    ): PlayerContent => {
      const format = guessVideoFormat(payload.serverFilename || remotePath);
      this.setPlayUrlCache(cacheKey, {
        url,
        headers,
        format,
        expiresAt: Date.now() + PLAY_URL_CACHE_TTL_MS,
      });
      return {
        url,
        parse: 0,
        flag,
        format,
        header: headers,
        subs: [],
      };
    };

    // 快速通道：已缓存转存路径时跳过 bdstoken 与 listTempDir，直接取直链
    const cached = this.transferredCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < TRANSFERRED_FAST_TTL_MS) {
      try {
        const { url, headers } = await this.locateDownloadUrl(cookie, cached.remotePath, cached.fsId);
        console.log(`[baidu-pan] 极速复用路径取链成功 (${flag}): ${path.posix.basename(cached.remotePath)}`);
        return buildResult(url, headers, cached.remotePath);
      } catch (err) {
        if (err instanceof Error && /授权已失效/.test(err.message)) throw err;
        this.transferredCache.delete(cacheKey);
      }
    }

    const bdstoken = await this.getBdsToken(cookie);

    // 1. 检查 /TVBox_Temp 目录快照是否已转存过同文件，避免重复转存
    const tempItems = await this.ensureTempDir(cookie, bdstoken, cookieHash, forceRefresh);
    let remotePath: string | undefined;
    let savedFsId: number | undefined;

    if ((payload.size && payload.size > 0) || payload.serverFilename) {
      const wantNorm = payload.serverFilename ? normalizeCompareName(payload.serverFilename) : '';
      const matched = tempItems.find(it => {
        if (it.isdir === 1 || !it.path) return false;
        if (payload.size && payload.size > 0) {
          if (it.size !== payload.size) return false;
          return !wantNorm || normalizeCompareName(it.server_filename ?? '') === wantNorm;
        }
        return Boolean(wantNorm) && normalizeCompareName(it.server_filename ?? '') === wantNorm;
      });
      if (matched?.path) {
        remotePath = matched.path;
        savedFsId = matched.fs_id;
      }
    }

    // 2. 未命中则从分享转存到 /TVBox_Temp
    if (!remotePath) {
      let tr = await this.transferFile(cookie, bdstoken, payload);
      if (tr.errno === 111 || tr.errno === -32) {
        const freshToken = await this.getBdsToken(cookie, true);
        tr = await this.transferFile(cookie, freshToken, payload);
      }
      if (tr.errno === -6) {
        throw new Error('百度网盘授权已失效，请重新扫码登录百度网盘');
      }
      if (tr.errno === 2 || tr.errno === -9 || tr.errno === 105) {
        throw new Error('该百度网盘分享链接已失效或被取消');
      }
      if (tr.errno === 120) {
        throw new Error('百度网盘容量不足，请清理网盘空间后重试');
      }
      if (tr.savedPath) {
        remotePath = tr.savedPath;
        savedFsId = tr.savedFsId;
      } else if (tr.errno === 0 || tr.errno === 12) {
        const afterList = await this.listTempDir(cookie);
        this.tempDirSnapshot.set(cookieHash, {
          items: afterList.items,
          fetchedAt: Date.now(),
        });
        const wantNorm = payload.serverFilename ? normalizeCompareName(payload.serverFilename) : '';
        const matched = afterList.items.find(it => {
          if (it.isdir === 1 || !it.path) return false;
          if (payload.size && it.size === payload.size) return true;
          if (wantNorm && normalizeCompareName(it.server_filename ?? '') === wantNorm) return true;
          return !payload.size && !wantNorm;
        });
        remotePath = matched?.path;
        savedFsId = matched?.fs_id;
      } else {
        throw new Error(`百度网盘转存失败 (errno=${tr.errno})`);
      }
    }

    if (!remotePath) {
      throw new Error('百度网盘转存后未找到目标文件');
    }

    this.transferredCache.set(cacheKey, {
      remotePath,
      fsId: savedFsId,
      cachedAt: Date.now(),
    });

    // 增量更新目录快照，便于紧随其后的下一集预热复用
    const snap = this.tempDirSnapshot.get(cookieHash);
    if (snap && !snap.items.some(it => it.path === remotePath)) {
      snap.items.unshift({
        path: remotePath,
        fs_id: savedFsId,
        server_filename: payload.serverFilename || path.posix.basename(remotePath),
        size: payload.size,
        isdir: 0,
        server_mtime: Math.floor(Date.now() / 1000),
      });
    }

    // 3. 异步清理 /TVBox_Temp 旧缓存文件，防止占满网盘空间
    this.scheduleTempCleanup(cookie, bdstoken, snap?.items ?? tempItems);

    // 4. 获取高速直链
    const { url, headers } = await this.locateDownloadUrl(cookie, remotePath, savedFsId);
    console.log(`[baidu-pan] 直连解析成功 (${flag}): ${path.posix.basename(remotePath)}`);
    return buildResult(url, headers, remotePath);
  }

  /**
   * 递归列出百度网盘分享链接内的视频文件（最多 2 层子目录），产出可供 resolveShareToPlay 播放的剧集列表
   */
  async listShareVideos(
    shareUrl: string,
    pwd?: string,
    options?: { maxDepth?: number; maxDirs?: number; maxVideos?: number },
  ): Promise<{
    surl: string;
    folderTitle?: string;
    files: Array<{ name: string; rawName: string; size?: number; playId: string }>;
  }> {
    const parsed = parseBaiduShareUrl(shareUrl, pwd);
    if (!parsed) {
      throw new Error('无效的百度网盘分享链接');
    }
    const cookie = this.readCookie();
    const shortSurl = parsed.surl.startsWith('1') ? parsed.surl.slice(1) : parsed.surl;
    let randsk = '';
    if (parsed.pwd) {
      randsk = (await this.verifySharePwd(cookie, parsed.surl, parsed.pwd)) ?? '';
    }

    const reqCookie = [cookie, randsk ? `BDCLND=${encodeURIComponent(randsk)}` : '']
      .filter(Boolean)
      .join('; ');

    const maxDepth = options?.maxDepth ?? 2;
    const maxDirs = options?.maxDirs ?? 8;
    const maxVideos = options?.maxVideos ?? 160;
    let visitedDirs = 0;
    let rootFolderTitle: string | undefined;
    let uk = '';
    let shareId = '';
    const collected: Array<{ rawName: string; path: string; size?: number; fsId: string }> = [];

    const fetchWxList = async (dirPath?: string) => {
      const params = new URLSearchParams({
        channel: 'weixin',
        version: '2.2.2',
        clienttype: '25',
        web: '1',
        shorturl: shortSurl,
        page: '1',
        num: '100',
        order: 'name',
        root: dirPath ? '0' : '1',
      });
      if (dirPath) params.set('dir', dirPath);
      if (parsed.pwd) params.set('pwd', parsed.pwd);

      const res = await fetch(`https://pan.baidu.com/share/wxlist?${params.toString()}`, {
        method: 'POST',
        headers: {
          Cookie: reqCookie,
          'User-Agent': 'netdisk',
          Referer: 'https://pan.baidu.com/disk/home',
        },
        signal: AbortSignal.timeout(10_000),
      });
      return (await res.json()) as {
        errno?: number;
        data?: {
          uk?: number | string;
          shareid?: number | string;
          seckey?: string;
          list?: Array<{
            fs_id?: number | string;
            server_filename?: string;
            path?: string;
            size?: number | string;
            isdir?: number | string;
          }>;
        };
      };
    };

    const walk = async (dirPath: string | undefined, depth: number) => {
      if (collected.length >= maxVideos) return;
      const res = await fetchWxList(dirPath);
      if (res.errno !== 0 || !res.data) {
        if (depth === 0) {
          throw new Error(`读取百度分享目录失败 (errno=${res.errno ?? 'unknown'})`);
        }
        return;
      }
      if (!uk && res.data.uk != null) uk = String(res.data.uk);
      if (!shareId && res.data.shareid != null) shareId = String(res.data.shareid);
      if (!randsk && res.data.seckey) randsk = String(res.data.seckey);

      const list = Array.isArray(res.data.list) ? res.data.list : [];
      const dirs: Array<{ name: string; path: string }> = [];
      for (const item of list) {
        const fname = (item.server_filename || '').trim();
        const fpath = (item.path || '').trim();
        const isDir = Number(item.isdir ?? 0) === 1;
        if (!fname || !fpath) continue;
        if (isDir) {
          dirs.push({ name: fname, path: fpath });
        } else if (VIDEO_EXT_RE.test(fname) && !AD_VIDEO_NAME_RE.test(fname) && item.fs_id != null) {
          const sizeNum = Number(item.size ?? 0);
          if (Number.isFinite(sizeNum) && sizeNum > 0 && sizeNum < 5 * 1024 * 1024) {
            continue;
          }
          collected.push({
            rawName: fname,
            path: fpath,
            size: Number.isFinite(sizeNum) && sizeNum > 0 ? sizeNum : undefined,
            fsId: String(item.fs_id),
          });
          if (collected.length >= maxVideos) break;
        }
      }

      if (depth === 0 && dirs.length === 1 && collected.length === 0) {
        rootFolderTitle = dirs[0].name;
      }

      if (depth < maxDepth && collected.length < maxVideos) {
        for (const d of dirs) {
          if (visitedDirs >= maxDirs || collected.length >= maxVideos) break;
          visitedDirs += 1;
          await walk(d.path, depth + 1);
        }
      }
    };

    await walk(undefined, 0);

    collected.sort((a, b) =>
      a.rawName.localeCompare(b.rawName, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }),
    );

    const files = collected.map(item => {
      const sizeStr = formatBytesCompact(item.size);
      const displayName = sizeStr ? `${item.rawName} [${sizeStr}]` : item.rawName;
      const playId = JSON.stringify({
        share_id: shareId,
        uk,
        surl: parsed.surl,
        fs_id: item.fsId,
        seKey: randsk || undefined,
        pwd: parsed.pwd,
        path: item.path,
        server_filename: item.rawName,
        size: item.size,
        flag: '百度原画',
      });
      return {
        name: displayName,
        rawName: item.rawName,
        size: item.size,
        playId,
      };
    });

    return {
      surl: parsed.surl,
      folderTitle: rootFolderTitle,
      files,
    };
  }
}

export const baiduPanService = new BaiduPanService();
