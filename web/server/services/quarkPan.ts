import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayerContent } from '../types.js';
import { selectQuarkStream, type QuarkPlayback, type QuarkStream } from '../shared/quark.js';
import { store } from './store.js';

export interface QuarkSharePayload {
  pwdId: string;
  stoken: string;
  fid: string;
  shareFidToken: string;
  passcode?: string;
  fileName?: string;
  mode?: 'original' | 'transcode';
  flag?: string;
}

const TEMP_DIR_NAME = 'TVBox_Temp';
const MAX_TEMP_FILES = 15;
const KEEP_TEMP_FILES = 10;
const PLAY_URL_CACHE_TTL_MS = 10 * 60_000;
const TRANSCODE_URL_CACHE_TTL_MS = 6 * 60_000;
const TRANSFERRED_FAST_TTL_MS = 25 * 60_000;
const TEMP_DIR_SNAPSHOT_TTL_MS = 90_000;
const STOKEN_CACHE_TTL_MS = 15 * 60_000;
const MAX_PLAY_URL_CACHE_SIZE = 200;

const QUARK_API_BASE = 'https://drive-pc.quark.cn/1/clouddrive';
const QUARK_COMMON_QUERY = 'pr=ucpro&fr=pc&uc_param_str=';
const QUARK_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch';
const QUARK_REFERER = 'https://pan.quark.cn/';

interface QuarkLink {
  url: string;
  format?: string;
  sizeBytes?: number;
  stream?: QuarkStream;
}

interface QuarkFileItem {
  fid?: string;
  file_name?: string;
  dir?: boolean;
  size?: number;
  updated_at?: number;
  created_at?: number;
  share_fid_token?: string;
  file_type?: number;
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

export function parseQuarkShareUrl(
  rawUrl: string,
  fallbackPasscode?: string,
): { pwdId: string; passcode?: string } | null {
  const trimmed = rawUrl.trim();
  const m = trimmed.match(/pan\.quark\.cn\/s\/([a-zA-Z0-9]+)/i);
  if (!m?.[1]) return null;
  let passcode = fallbackPasscode?.trim() || undefined;
  try {
    const parsed = new URL(trimmed);
    const qPwd = parsed.searchParams.get('pwd')?.trim();
    if (qPwd) passcode = qPwd;
  } catch {
    const pm = trimmed.match(/[?&#]pwd=([a-zA-Z0-9]+)/i);
    if (pm?.[1]) passcode = pm[1];
  }
  return { pwdId: m[1], passcode };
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

function mergeSetCookies(baseCookie: string, setCookieHeaders: string[]): string {
  if (!setCookieHeaders.length) return baseCookie;
  const map = new Map<string, string>();
  const order: string[] = [];

  for (const part of baseCookie.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (!map.has(k)) order.push(k);
    map.set(k, v);
  }

  for (const sc of setCookieHeaders) {
    const firstPart = sc.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eq = firstPart.indexOf('=');
    if (eq <= 0) continue;
    const k = firstPart.slice(0, eq).trim();
    const v = firstPart.slice(eq + 1).trim();
    if (!v || v.toLowerCase() === 'deleted') continue;
    if (!map.has(k)) order.push(k);
    map.set(k, v);
  }

  return order.map(k => `${k}=${map.get(k) ?? ''}`).join('; ');
}

function getSetCookiesFromResponse(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

/**
 * 识别 Android JAR 爬虫返回的夸克网盘分享载荷，支持：
 * 1. 王二小新版 Wex JAR Base64 紧凑 JSON：
 *    {"a":"quark","b":"{\"a\":fid,\"b\":shareFidToken,\"c\":pwdId,\"d\":stoken,\"e\":fileName}","c":"original"|"transcode","d":"..."}
 * 2. 标准 providerId Base64 JSON：
 *    {"providerId":"quark","playToken":"{\"fid\":...,\"shareFidToken\":...,\"pwdId\":...,\"stoken\":...,\"name\":...}"}
 * 3. 明文 JSON 或 `++` 分隔格式（如饭太硬系夸克线路）
 */
export function parseQuarkSharePayload(rawId: string, flag?: string): QuarkSharePayload | null {
  const trimmed = rawId.trim();
  if (!trimmed) return null;

  // 格式 1 & 2：Base64 编码 JSON（王二小新 JAR 如 💓花卷┃4K💓 等）
  const b64Obj = tryDecodeBase64Json(trimmed);
  if (b64Obj) {
    // 1) 王二小紧凑格式
    if (String(b64Obj.a ?? '').toLowerCase() === 'quark') {
      const inner = tryParseJsonObject(b64Obj.b);
      if (inner) {
        const fid = String(inner.a ?? inner.fid ?? '').trim();
        const shareFidToken = String(
          inner.b ?? inner.share_fid_token ?? inner.shareFidToken ?? '',
        ).trim();
        const pwdId = String(inner.c ?? inner.pwd_id ?? inner.pwdId ?? '').trim();
        const stoken = String(inner.d ?? inner.stoken ?? '').trim();
        const fileName =
          typeof inner.e === 'string' && inner.e.trim()
            ? inner.e.trim()
            : typeof inner.name === 'string' && inner.name.trim()
              ? inner.name.trim()
              : typeof b64Obj.d === 'string' && b64Obj.d.trim()
                ? b64Obj.d.trim()
                : undefined;
        const passcode =
          typeof inner.f === 'string' && inner.f.trim()
            ? inner.f.trim()
            : typeof inner.passcode === 'string' && inner.passcode.trim()
              ? inner.passcode.trim()
              : undefined;
        const rawMode = String(b64Obj.c ?? '').toLowerCase();
        const mode: 'original' | 'transcode' =
          rawMode === 'transcode' || rawMode === 'fast' || rawMode === 'speed'
            ? 'transcode'
            : 'original';
        if (pwdId && fid && shareFidToken) {
          return {
            pwdId,
            stoken,
            fid,
            shareFidToken,
            passcode,
            fileName,
            mode,
            flag: flag || '夸克原画',
          };
        }
      }
    }

    // 2) 标准 providerId + playToken 格式
    if (String(b64Obj.providerId ?? '').toLowerCase() === 'quark') {
      const token = tryParseJsonObject(b64Obj.playToken);
      if (token) {
        const fid = String(token.fid ?? b64Obj.fileId ?? '').trim();
        const shareFidToken = String(
          token.shareFidToken ?? token.share_fid_token ?? '',
        ).trim();
        const pwdId = String(
          token.pwdId ?? token.pwd_id ?? b64Obj.shareId ?? '',
        ).trim();
        const stoken = String(token.stoken ?? '').trim();
        const fileName =
          typeof token.name === 'string' && token.name.trim()
            ? token.name.trim()
            : typeof b64Obj.name === 'string' && b64Obj.name.trim()
              ? b64Obj.name.trim()
              : undefined;
        const passcode =
          typeof token.passcode === 'string' && token.passcode.trim()
            ? token.passcode.trim()
            : undefined;
        if (pwdId && fid && shareFidToken) {
          return {
            pwdId,
            stoken,
            fid,
            shareFidToken,
            passcode,
            fileName,
            mode: 'original',
            flag: flag || '夸克原画',
          };
        }
      }
    }
    return null;
  }

  // 格式 3：明文 JSON
  const obj = tryParseJsonObject(trimmed);
  if (obj) {
    const pwdId = String(obj.pwd_id ?? obj.pwdId ?? '').trim();
    const fid = String(obj.fid ?? obj.file_id ?? '').trim();
    const shareFidToken = String(obj.share_fid_token ?? obj.shareFidToken ?? '').trim();
    const stoken = String(obj.stoken ?? '').trim();
    if (pwdId && fid && shareFidToken) {
      const combinedFlag = `${flag ?? ''} ${String(obj.flag ?? '')}`;
      if (!combinedFlag.trim() || /夸克|夸父|quark/i.test(combinedFlag)) {
        return {
          pwdId,
          stoken,
          fid,
          shareFidToken,
          passcode: typeof obj.passcode === 'string' ? obj.passcode.trim() : undefined,
          fileName:
            typeof obj.file_name === 'string'
              ? obj.file_name.trim()
              : typeof obj.name === 'string'
                ? obj.name.trim()
                : undefined,
          mode: 'original',
          flag: flag || '夸克原画',
        };
      }
    }
  }

  // 格式 4：经典 `++` 分隔格式（pwdId++stoken++fid++shareFidToken 或 quark++...）
  if (trimmed.includes('++') && /夸克|夸父|quark/i.test(flag || trimmed)) {
    const parts = trimmed.split('++').map(p => p.trim());
    const offset = parts[0]?.toLowerCase() === 'quark' ? 1 : 0;
    if (parts.length - offset >= 4) {
      const [p0, p1, p2, p3] = parts.slice(offset, offset + 4);
      // 兼容 (pwdId, stoken, fid, shareFidToken) 与 (fid, shareFidToken, pwdId, stoken)
      if (/^[a-f0-9]{10,16}$/i.test(p0) && /^[a-f0-9]{24,40}$/i.test(p2)) {
        return {
          pwdId: p0,
          stoken: p1,
          fid: p2,
          shareFidToken: p3,
          mode: 'original',
          flag: flag || '夸克原画',
        };
      }
      if (/^[a-f0-9]{24,40}$/i.test(p0) && /^[a-f0-9]{10,16}$/i.test(p2)) {
        return {
          fid: p0,
          shareFidToken: p1,
          pwdId: p2,
          stoken: p3,
          mode: 'original',
          flag: flag || '夸克原画',
        };
      }
    }
  }

  return null;
}

class QuarkPanService {
  private tempDirFidCache = new Map<string, string>();
  private tempDirSnapshot = new Map<
    string,
    { dirFid: string; items: QuarkFileItem[]; fetchedAt: number }
  >();
  private stokenCache = new Map<string, { stoken: string; expiresAt: number }>();
  private transferredCache = new Map<
    string,
    { fid: string; fileName?: string; cachedAt: number; account: string }
  >();
  private playUrlCache = new Map<
    string,
    { url: string; format?: string; cookie: string; expiresAt: number; quark: QuarkPlayback }
  >();
  private inFlightResolves = new Map<string, Promise<PlayerContent>>();
  private refreshedCookies = new Map<string, string>();

  private setPlayUrlCache(
    key: string,
    entry: { url: string; format?: string; cookie: string; expiresAt: number; quark: QuarkPlayback },
  ): void {
    if (this.playUrlCache.size >= MAX_PLAY_URL_CACHE_SIZE) {
      const oldestKey = this.playUrlCache.keys().next().value;
      if (oldestKey) this.playUrlCache.delete(oldestKey);
    }
    this.playUrlCache.set(key, entry);
  }

  private readRawCookie(): string {
    const cfgPath = path.join(store.dataDir, 'catnode', 'wexfnwconfig.json');
    if (!fs.existsSync(cfgPath)) return '';
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        pan?: { quark?: { cookie?: string } };
      };
      return typeof raw.pan?.quark?.cookie === 'string' ? raw.pan.quark.cookie.trim() : '';
    } catch {
      return '';
    }
  }

  private cookieHash(cookie: string): string {
    return crypto.createHash('md5').update(cookie).digest('hex').slice(0, 12);
  }

  private getActiveCookie(): { cookie: string; baseHash: string } {
    const raw = this.readRawCookie();
    if (!raw) return { cookie: '', baseHash: '' };
    const baseHash = this.cookieHash(raw);
    const merged = this.refreshedCookies.get(baseHash);
    return { cookie: merged || raw, baseHash };
  }

  hasCookie(): boolean {
    const raw = this.readRawCookie();
    return Boolean(raw && /__pus=|__puus=/i.test(raw));
  }

  private async quarkFetch<T = Record<string, unknown>>(
    endpoint: string,
    cookieState: { cookie: string; baseHash: string },
    options: {
      method?: 'GET' | 'POST';
      query?: Record<string, string | number>;
      body?: Record<string, unknown>;
      timeoutMs?: number;
    } = {},
  ): Promise<{ httpStatus: number; data: T & { status?: number; code?: number; message?: string } }> {
    const method = options.method ?? 'GET';
    const qs = new URLSearchParams(QUARK_COMMON_QUERY);
    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        qs.set(k, String(v));
      }
    }
    const url = `${QUARK_API_BASE}${endpoint}?${qs.toString()}`;
    const headers: Record<string, string> = {
      Cookie: cookieState.cookie,
      'User-Agent': QUARK_UA,
      Referer: QUARK_REFERER,
      Origin: 'https://pan.quark.cn',
      Accept: 'application/json, text/plain, */*',
    };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json;charset=UTF-8';
    }

    const res = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(options.body ?? {}) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });

    const setCookies = getSetCookiesFromResponse(res);
    if (setCookies.length > 0) {
      const nextCookie = mergeSetCookies(cookieState.cookie, setCookies);
      if (nextCookie && nextCookie !== cookieState.cookie) {
        cookieState.cookie = nextCookie;
        if (cookieState.baseHash) {
          this.refreshedCookies.set(cookieState.baseHash, nextCookie);
        }
      }
    }

    let data: Record<string, unknown> = {};
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }

    if (res.status === 401 || data.code === 31001 || data.code === 31002) {
      throw new Error('夸克网盘授权已失效，请重新扫码登录夸克网盘');
    }

    return {
      httpStatus: res.status,
      data: data as T & { status?: number; code?: number; message?: string },
    };
  }

  private async listFolder(
    cookieState: { cookie: string; baseHash: string },
    pdirFid: string,
  ): Promise<QuarkFileItem[]> {
    const { data } = await this.quarkFetch<{ data?: { list?: QuarkFileItem[] } }>(
      '/file/sort',
      cookieState,
      {
        query: {
          pdir_fid: pdirFid,
          _page: 1,
          _size: 100,
          _fetch_total: 1,
          _fetch_sub_dirs: 0,
          _sort: 'file_type:asc,updated_at:desc',
        },
      },
    );
    if (data.code && data.code !== 0) {
      if (data.code === 31001 || data.code === 31002) {
        throw new Error('夸克网盘授权已失效，请重新扫码登录夸克网盘');
      }
      throw new Error(data.message || `读取夸克目录失败 (code=${data.code})`);
    }
    return Array.isArray(data.data?.list) ? data.data!.list! : [];
  }

  private async ensureTempDir(
    cookieState: { cookie: string; baseHash: string },
    forceRefresh = false,
  ): Promise<{ dirFid: string; items: QuarkFileItem[] }> {
    if (!forceRefresh) {
      const snap = this.tempDirSnapshot.get(cookieState.baseHash);
      if (snap && Date.now() - snap.fetchedAt < TEMP_DIR_SNAPSHOT_TTL_MS) {
        return { dirFid: snap.dirFid, items: snap.items };
      }
    }

    const cachedFid = this.tempDirFidCache.get(cookieState.baseHash);
    if (cachedFid) {
      try {
        const items = await this.listFolder(cookieState, cachedFid);
        this.tempDirSnapshot.set(cookieState.baseHash, {
          dirFid: cachedFid,
          items,
          fetchedAt: Date.now(),
        });
        return { dirFid: cachedFid, items };
      } catch (err) {
        if (err instanceof Error && /授权已失效/.test(err.message)) throw err;
        this.tempDirFidCache.delete(cookieState.baseHash);
        this.tempDirSnapshot.delete(cookieState.baseHash);
      }
    }

    const rootItems = await this.listFolder(cookieState, '0');
    const existing = rootItems.find(it => it.dir && it.file_name === TEMP_DIR_NAME && it.fid);
    if (existing?.fid) {
      this.tempDirFidCache.set(cookieState.baseHash, existing.fid);
      const items = await this.listFolder(cookieState, existing.fid);
      this.tempDirSnapshot.set(cookieState.baseHash, {
        dirFid: existing.fid,
        items,
        fetchedAt: Date.now(),
      });
      return { dirFid: existing.fid, items };
    }

    const { data } = await this.quarkFetch<{ data?: { fid?: string } }>('/file', cookieState, {
      method: 'POST',
      body: {
        pdir_fid: '0',
        file_name: TEMP_DIR_NAME,
        dir_path: '',
        dir_init_lock: false,
      },
    });
    const createdFid = data.data?.fid;
    if (!createdFid) {
      throw new Error(data.message || '创建夸克临时目录失败');
    }
    this.tempDirFidCache.set(cookieState.baseHash, createdFid);
    this.tempDirSnapshot.set(cookieState.baseHash, {
      dirFid: createdFid,
      items: [],
      fetchedAt: Date.now(),
    });
    return { dirFid: createdFid, items: [] };
  }

  private async fetchFreshStoken(
    cookieState: { cookie: string; baseHash: string },
    pwdId: string,
    passcode?: string,
    forceRefresh = false,
  ): Promise<string> {
    const stokenKey = `${cookieState.baseHash}|${pwdId}`;
    if (!forceRefresh) {
      const cached = this.stokenCache.get(stokenKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.stoken;
      }
    }
    const { data } = await this.quarkFetch<{ data?: { stoken?: string } }>(
      '/share/sharepage/token',
      cookieState,
      {
        method: 'POST',
        body: {
          pwd_id: pwdId,
          passcode: passcode ?? '',
        },
      },
    );
    if (data.code && data.code !== 0) {
      if (data.code === 41004 || data.code === 41008 || data.code === 41010 || data.code === 41011) {
        throw new Error('该夸克分享链接已失效或被取消');
      }
      throw new Error(data.message || `获取夸克分享令牌失败 (code=${data.code})`);
    }
    const token = data.data?.stoken?.trim() || '';
    if (token) {
      this.stokenCache.set(stokenKey, {
        stoken: token,
        expiresAt: Date.now() + STOKEN_CACHE_TTL_MS,
      });
    }
    return token;
  }

  private async saveFromShare(
    cookieState: { cookie: string; baseHash: string },
    tempDirFid: string,
    payload: QuarkSharePayload,
  ): Promise<{ savedFid?: string }> {
    let stoken = payload.stoken;
    if (!stoken) {
      stoken = await this.fetchFreshStoken(cookieState, payload.pwdId, payload.passcode);
    }

    const attemptSave = async (tok: string) =>
      this.quarkFetch<{
        data?: {
          task_id?: string;
          finish?: boolean;
          save_as?: { save_as_top_fids?: string[] };
        };
      }>('/share/sharepage/save', cookieState, {
        method: 'POST',
        body: {
          fid_list: [payload.fid],
          fid_token_list: [payload.shareFidToken],
          to_pdir_fid: tempDirFid,
          pwd_id: payload.pwdId,
          stoken: tok,
          pdir_fid: '0',
          scene: 'link',
        },
      });

    let res = await attemptSave(stoken);
    if (res.data.code && res.data.code !== 0) {
      // stoken 过期或校验失败时尝试重新拉取 stoken 再转存一次
      if (res.data.code === 41004 || res.data.code === 41008 || res.data.code === 41010 || res.data.code === 41028) {
        const fresh = await this.fetchFreshStoken(cookieState, payload.pwdId, payload.passcode, true);
        if (fresh && fresh !== stoken) {
          stoken = fresh;
          res = await attemptSave(stoken);
        }
      }
    }

    if (res.data.code && res.data.code !== 0) {
      const code = res.data.code;
      if (code === 31001 || code === 31002) {
        throw new Error('夸克网盘授权已失效，请重新扫码登录夸克网盘');
      }
      if (code === 41004 || code === 41008 || code === 41010 || code === 41011) {
        throw new Error('该夸克分享链接已失效或被取消');
      }
      if (code === 23008 || code === 23018 || /容量|空间不足/.test(res.data.message || '')) {
        throw new Error('夸克网盘容量不足，请清理网盘空间后重试');
      }
      throw new Error(res.data.message || `夸克网盘转存失败 (code=${code})`);
    }

    const immediateFid = res.data.data?.save_as?.save_as_top_fids?.[0];
    if (immediateFid) {
      return { savedFid: immediateFid };
    }

    const taskId = res.data.data?.task_id;
    if (!taskId) {
      return {};
    }

    // 轮询异步转存任务结果（前几次采用更短间隔以加快秒播）
    for (let i = 0; i < 16; i += 1) {
      const waitMs = i === 0 ? 80 : i === 1 ? 140 : i < 4 ? 220 : 380;
      await new Promise(r => setTimeout(r, waitMs));
      const { data: taskRes } = await this.quarkFetch<{
        data?: {
          status?: number;
          save_as?: { save_as_top_fids?: string[] };
          message?: string;
        };
      }>('/task', cookieState, {
        query: { task_id: taskId, retry_index: i },
      });

      const status = taskRes.data?.status;
      const topFid = taskRes.data?.save_as?.save_as_top_fids?.[0];
      if (topFid) {
        return { savedFid: topFid };
      }
      if (status === 2) {
        return {};
      }
      if (status === 3) {
        throw new Error(taskRes.data?.message || '夸克网盘转存任务失败');
      }
    }

    return {};
  }

  private async fetchDownloadUrl(
    cookieState: { cookie: string; baseHash: string },
    fid: string,
    preferTranscode: boolean,
  ): Promise<QuarkLink> {
    if (preferTranscode) {
      const stream = selectQuarkStream(await this.fetchTranscodeStreams(cookieState, fid));
      if (stream) return { url: stream.url, format: stream.format, stream };
    }

    const { data } = await this.quarkFetch<{
      data?: Array<{ download_url?: string; file_name?: string; size?: number }>;
    }>('/file/download', cookieState, {
      method: 'POST',
      body: { fids: [fid] },
      timeoutMs: 18_000,
    });

    if (data.code === 31001 || data.code === 31002) {
      throw new Error('夸克网盘授权已失效，请重新扫码登录夸克网盘');
    }

    const item = Array.isArray(data.data) ? data.data[0] : undefined;
    const downloadUrl = item?.download_url?.trim();
    if (downloadUrl && /^https?:\/\//i.test(downloadUrl)) {
      return {
        url: downloadUrl,
        format: guessVideoFormat(item?.file_name),
        sizeBytes: Number(item?.size) || undefined,
      };
    }

    // 原画下载链接获取失败时兜底尝试转码直链
    if (!preferTranscode) {
      const stream = selectQuarkStream(await this.fetchTranscodeStreams(cookieState, fid));
      if (stream) return { url: stream.url, format: stream.format, stream };
    }

    throw new Error(data.message || '获取夸克网盘直链失败，请稍后重试或切换线路');
  }

  async playbackStreams(key: string): Promise<QuarkStream[]> {
    const saved = this.transferredCache.get(key);
    if (!saved) return [];
    const session = this.getActiveCookie();
    if (!session.cookie || session.baseHash !== saved.account) return [];
    return this.fetchTranscodeStreams(session, saved.fid);
  }

  private async fetchTranscodeStreams(
    cookieState: { cookie: string; baseHash: string },
    fid: string,
  ): Promise<QuarkStream[]> {
    try {
      const { data } = await this.quarkFetch<{
        data?: {
          video_list?: Array<{
            accessable?: boolean;
            trans_status?: string;
            video_info?: {
              url?: string; format?: string; height?: number; duration?: number; size?: number;
              bitrate?: number; success?: boolean; finish?: boolean;
            };
          }>;
        };
      }>('/file/v2/play', cookieState, {
        method: 'POST',
        body: { fid, resolutions: 'normal,low,high,super,2k,4k', supports: 'fmp4,m3u8' },
        timeoutMs: 6_000,
      });
      const streams: QuarkStream[] = [];
      for (const item of data.data?.video_list ?? []) {
        const info = item.video_info;
        if (item.accessable === false || (item.trans_status && item.trans_status !== 'success') ||
          !info?.url || info.success === false || info.finish === false) continue;
        const url = info.url.trim();
        // 直连扩展的夸克凭据仅能用于夸克域名。
        if (!/^https:\/\/(?:[\w-]+\.)*quark\.cn\//i.test(url)) continue;
        const sizeBytes = Number(info.size) || 0;
        const durationSec = Number(info.duration) || 0;
        const bytesPerSecond = Math.round(sizeBytes > 0 && durationSec > 0
          ? sizeBytes / durationSec : Number(info.bitrate) * 1000 / 8);
        if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) continue;
        streams.push({
          url, height: Number(info.height) || 0, sizeBytes, durationSec, bytesPerSecond,
          format: /m3u8|mpegurl/i.test(info.format ?? '') || /\.m3u8/i.test(url)
            ? 'application/vnd.apple.mpegurl' : 'video/mp4',
        });
      }
      return streams;
    } catch {
      // 云端画质不可用时继续使用原画，不能拖垮正在播放的文件。
      return [];
    }
  }

  private scheduleTempCleanup(
    cookieState: { cookie: string; baseHash: string },
    items: QuarkFileItem[],
    keepFid: string,
  ): void {
    const files = items.filter(it => !it.dir && it.fid && it.fid !== keepFid);
    if (files.length < MAX_TEMP_FILES) return;

    const sorted = [...files].sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
    const toDelete = sorted
      .slice(Math.max(0, KEEP_TEMP_FILES - 1))
      .map(it => it.fid!)
      .filter(Boolean);
    if (toDelete.length === 0) return;

    void this.quarkFetch('/file/delete', cookieState, {
      method: 'POST',
      body: {
        action_type: 2,
        filelist: toDelete,
        exclude_fids: [],
      },
      timeoutMs: 12_000,
    }).catch(() => {
      // 清理失败不影响播放
    });
  }

  async resolveShareToPlay(
    payload: QuarkSharePayload,
    flag: string,
    options?: { forceRefresh?: boolean },
  ): Promise<PlayerContent> {
    const cookieState = this.getActiveCookie();
    if (!cookieState.cookie || !/__pus=|__puus=/i.test(cookieState.cookie)) {
      return {
        url: '',
        parse: 0,
        flag,
        message: '夸克网盘未配置，请先在网盘配置中心扫码登录夸克网盘',
        subs: [],
      };
    }

    const preferTranscode = payload.mode === 'transcode' || /极速|流畅|普清/.test(flag);
    const cacheKey = crypto.createHash('sha256')
      .update(JSON.stringify([cookieState.baseHash, payload.pwdId, payload.fid])).digest('base64url');
    const playCacheKey = `${cacheKey}|${preferTranscode ? 'tc' : 'orig'}`;

    // 0. 命中直链短缓存时直接秒出（0 次远端请求）
    if (!options?.forceRefresh) {
      const hitPlay = this.playUrlCache.get(playCacheKey);
      if (hitPlay && hitPlay.expiresAt > Date.now()) {
        return {
          url: hitPlay.url,
          quark: hitPlay.quark,
          parse: 0,
          flag,
          format: hitPlay.format || guessVideoFormat(payload.fileName),
          header: {
            Cookie: cookieState.cookie || hitPlay.cookie,
            'User-Agent': QUARK_UA,
            Referer: QUARK_REFERER,
          },
          subs: [],
        };
      }
    } else {
      this.playUrlCache.delete(playCacheKey);
    }

    // 并发去重：若后台预热或同集并发请求正在进行，直接复用同一 Promise
    const existingFlight = this.inFlightResolves.get(playCacheKey);
    if (existingFlight && !options?.forceRefresh) {
      return existingFlight;
    }

    const work = this.resolveShareToPlayUncached(
      cookieState,
      payload,
      flag,
      cacheKey,
      playCacheKey,
      preferTranscode,
      Boolean(options?.forceRefresh),
    ).finally(() => {
      if (this.inFlightResolves.get(playCacheKey) === work) {
        this.inFlightResolves.delete(playCacheKey);
      }
    });

    this.inFlightResolves.set(playCacheKey, work);
    return work;
  }

  private async resolveShareToPlayUncached(
    cookieState: { cookie: string; baseHash: string },
    payload: QuarkSharePayload,
    flag: string,
    cacheKey: string,
    playCacheKey: string,
    preferTranscode: boolean,
    forceRefresh: boolean,
  ): Promise<PlayerContent> {
    const buildResult = ({ url, format, stream, sizeBytes }: QuarkLink, fileName?: string): PlayerContent => {
      const quark: QuarkPlayback = {
        key: cacheKey, original: !stream, height: stream?.height, sizeBytes: stream?.sizeBytes || sizeBytes,
        bytesPerSecond: stream?.bytesPerSecond,
      };
      const resolvedFormat = format || guessVideoFormat(fileName || payload.fileName);
      this.setPlayUrlCache(playCacheKey, {
        url,
        quark,
        format: resolvedFormat,
        cookie: cookieState.cookie,
        expiresAt:
          Date.now() + (preferTranscode ? TRANSCODE_URL_CACHE_TTL_MS : PLAY_URL_CACHE_TTL_MS),
      });
      return {
        url,
        quark,
        parse: 0,
        flag,
        format: resolvedFormat,
        header: {
          Cookie: cookieState.cookie,
          'User-Agent': QUARK_UA,
          Referer: QUARK_REFERER,
        },
        subs: [],
      };
    };

    // 快速通道：已缓存转存 fid 时跳过 listFolder，直接取直链（仅 1 个 RTT）
    const cached = this.transferredCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < TRANSFERRED_FAST_TTL_MS) {
      try {
        const link = await this.fetchDownloadUrl(cookieState, cached.fid, preferTranscode);
        console.log(`[quark-pan] 极速复用 fid 取链成功 (${flag}): ${cached.fileName || cached.fid}`);
        return buildResult(link, cached.fileName);
      } catch (err) {
        if (err instanceof Error && /授权已失效/.test(err.message)) throw err;
        // 若文件被外部清理或失效，清空缓存后走完整兜底流程
        this.transferredCache.delete(cacheKey);
      }
    }

    const { dirFid, items: tempItems } = await this.ensureTempDir(cookieState, forceRefresh);

    let savedFid: string | undefined;
    let savedFileName: string | undefined;

    // 1. 按文件名匹配临时目录中已存在的转存文件
    if (payload.fileName) {
      const wantNorm = normalizeCompareName(payload.fileName);
      const matched = tempItems.find(
        it => !it.dir && it.fid && normalizeCompareName(it.file_name ?? '') === wantNorm,
      );
      if (matched?.fid) {
        savedFid = matched.fid;
        savedFileName = matched.file_name;
      }
    }

    // 2. 未命中则从分享链接转存到 /TVBox_Temp
    if (!savedFid) {
      const saved = await this.saveFromShare(cookieState, dirFid, payload);
      if (saved.savedFid) {
        savedFid = saved.savedFid;
        savedFileName = payload.fileName;
      } else {
        const afterItems = await this.listFolder(cookieState, dirFid);
        this.tempDirSnapshot.set(cookieState.baseHash, {
          dirFid,
          items: afterItems,
          fetchedAt: Date.now(),
        });
        const wantNorm = payload.fileName ? normalizeCompareName(payload.fileName) : '';
        const matched =
          afterItems.find(
            it => !it.dir && it.fid && wantNorm && normalizeCompareName(it.file_name ?? '') === wantNorm,
          ) ?? afterItems.find(it => !it.dir && it.fid);
        if (matched?.fid) {
          savedFid = matched.fid;
          savedFileName = matched.file_name || payload.fileName;
        }
      }
    }

    if (!savedFid) {
      throw new Error('夸克网盘转存后未找到目标文件');
    }

    this.transferredCache.set(cacheKey, {
      account: cookieState.baseHash,
      fid: savedFid,
      fileName: savedFileName,
      cachedAt: Date.now(),
    });

    // 增量更新目录快照，供紧随其后的下一集预热复用
    const snap = this.tempDirSnapshot.get(cookieState.baseHash);
    if (snap && !snap.items.some(it => it.fid === savedFid)) {
      snap.items.unshift({
        fid: savedFid,
        file_name: savedFileName || payload.fileName,
        dir: false,
        updated_at: Date.now(),
      });
    }

    // 3. 异步清理旧临时文件
    this.scheduleTempCleanup(cookieState, snap?.items ?? tempItems, savedFid);

    // 4. 获取公网高速直链
    const link = await this.fetchDownloadUrl(cookieState, savedFid, preferTranscode);
    console.log(`[quark-pan] 直连解析成功 (${flag}): ${savedFileName || savedFid}`);
    return buildResult(link, savedFileName);
  }

  /**
   * 递归列出夸克分享链接内的视频文件（最多 2 层子目录），直接产出可供 resolveShareToPlay 播放的剧集列表
   */
  async listShareVideos(
    shareUrl: string,
    passcode?: string,
    options?: { maxDepth?: number; maxDirs?: number; maxVideos?: number },
  ): Promise<{
    pwdId: string;
    folderTitle?: string;
    files: Array<{ name: string; rawName: string; size?: number; playId: string }>;
  }> {
    const parsed = parseQuarkShareUrl(shareUrl, passcode);
    if (!parsed) {
      throw new Error('无效的夸克分享链接');
    }
    const cookieState = this.getActiveCookie();
    const stoken = await this.fetchFreshStoken(cookieState, parsed.pwdId, parsed.passcode);
    if (!stoken) {
      throw new Error('未能获取夸克分享令牌');
    }

    const maxDepth = options?.maxDepth ?? 2;
    const maxDirs = options?.maxDirs ?? 8;
    const maxVideos = options?.maxVideos ?? 160;
    let visitedDirs = 0;
    let rootFolderTitle: string | undefined;
    const collected: Array<{ rawName: string; size?: number; fid: string; shareFidToken: string }> = [];

    const walk = async (pdirFid: string, depth: number) => {
      if (collected.length >= maxVideos) return;
      const { data } = await this.quarkFetch<{ data?: { list?: QuarkFileItem[] } }>(
        '/share/sharepage/detail',
        cookieState,
        {
          query: {
            pwd_id: parsed.pwdId,
            stoken,
            pdir_fid: pdirFid,
            force: 0,
            _page: 1,
            _size: 100,
            _fetch_banner: 0,
            _fetch_share: 0,
            _fetch_total: 1,
            _sort: 'file_type:asc,file_name:asc',
          },
          timeoutMs: 10_000,
        },
      );
      if (data.code && data.code !== 0) {
        if (depth === 0) {
          throw new Error(data.message || `读取夸克分享目录失败 (code=${data.code})`);
        }
        return;
      }
      const list = Array.isArray(data.data?.list) ? data.data!.list! : [];
      const dirs: QuarkFileItem[] = [];
      for (const item of list) {
        const isDir = Boolean(item.dir || item.file_type === 0);
        const fname = (item.file_name || '').trim();
        if (!fname || !item.fid) continue;
        if (isDir) {
          dirs.push(item);
        } else if (
          VIDEO_EXT_RE.test(fname) &&
          !AD_VIDEO_NAME_RE.test(fname) &&
          item.share_fid_token
        ) {
          // 跳过极小广告视频（<5MB）
          if (typeof item.size === 'number' && item.size > 0 && item.size < 5 * 1024 * 1024) {
            continue;
          }
          collected.push({
            rawName: fname,
            size: item.size,
            fid: item.fid,
            shareFidToken: item.share_fid_token,
          });
          if (collected.length >= maxVideos) break;
        }
      }

      if (depth === 0 && dirs.length === 1 && collected.length === 0) {
        rootFolderTitle = dirs[0].file_name?.trim() || undefined;
      }

      if (depth < maxDepth && collected.length < maxVideos) {
        for (const d of dirs) {
          if (visitedDirs >= maxDirs || collected.length >= maxVideos) break;
          if (!d.fid) continue;
          visitedDirs += 1;
          await walk(d.fid, depth + 1);
        }
      }
    };

    await walk('0', 0);

    collected.sort((a, b) =>
      a.rawName.localeCompare(b.rawName, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }),
    );

    const files = collected.map(item => {
      const sizeStr = formatBytesCompact(item.size);
      const displayName = sizeStr ? `${item.rawName} [${sizeStr}]` : item.rawName;
      const playId = JSON.stringify({
        pwd_id: parsed.pwdId,
        stoken,
        fid: item.fid,
        share_fid_token: item.shareFidToken,
        passcode: parsed.passcode,
        file_name: item.rawName,
        flag: '夸克原画',
      });
      return {
        name: displayName,
        rawName: item.rawName,
        size: item.size,
        playId,
      };
    });

    return {
      pwdId: parsed.pwdId,
      folderTitle: rootFolderTitle,
      files,
    };
  }
}

export const quarkPanService = new QuarkPanService();
