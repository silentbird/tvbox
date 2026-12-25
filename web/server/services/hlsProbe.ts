import crypto from 'node:crypto';
import type { VodPlaySource } from '../types.js';

/**
 * 服务端 256KB 轻探测（HLS + MP4 通用，不中转播放流量）：
 * - HLS：解析主清单 RESOLUTION=WxH（0 字节视频流量）；否则跳过短广告块，仅拉首个 .ts 分片前 256KB，
 *   支持 AES-128 解密，从 MPEG-TS 提取 H.264 / HEVC SPS 帧头获取真实像素分辨率；
 * - MP4：拉取前 256KB 解析 ISO BMFF 盒结构（ftyp/moov/mdat）；若 moov 在文件尾部，根据 mdat 偏移
 *   精准跳至 moov 起始位置再拉 256KB，提取 tkhd/stsd 真实像素分辨率、时长、总字节数与码率；
 * - 明确识别 404/410/5xx/HTML 报错页等失效线路（dead: true），避免坏链继续排在前面。
 */

export interface ServerHlsProbeResult {
  url: string;
  ok: boolean;
  /** 明确确认失效（HTTP 404/410/403/5xx、HTML 页面、非有效媒体流或解析空直链） */
  dead: boolean;
  httpStatus?: number;
  error?: string;
  container?: 'hls' | 'mp4' | 'other';
  latencyMs: number;
  width: number;
  height: number;
  tier: number;
  label: string | null;
  sizeBytes?: number;
  durationSec?: number;
  bitrateKbps?: number;
  probedAt: number;
}

const MAX_PROBE_BYTES = 262_144; // 256KB
const MAX_M3U8_TEXT_BYTES = 1_048_576; // 1MB（仅用于补读超长电影的 M3U8 清单文本以统计精确时长）
const CACHE_OK_TTL_MS = 15 * 60_000;
const CACHE_DEAD_TTL_MS = 8 * 60_000;
const CACHE_FAIL_TTL_MS = 2 * 60_000;
const MAX_CACHE_ENTRIES = 800;
const PROBE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const probeCache = new Map<string, ServerHlsProbeResult>();
const inFlight = new Map<string, Promise<ServerHlsProbeResult>>();

function setCache(key: string, res: ServerHlsProbeResult): void {
  if (probeCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = probeCache.keys().next().value;
    if (oldest) probeCache.delete(oldest);
  }
  probeCache.set(key, res);
}

function getCache(key: string): ServerHlsProbeResult | null {
  const hit = probeCache.get(key);
  if (!hit) return null;
  const ttl = hit.ok ? CACHE_OK_TTL_MS : hit.dead ? CACHE_DEAD_TTL_MS : CACHE_FAIL_TTL_MS;
  if (Date.now() - hit.probedAt > ttl) {
    probeCache.delete(key);
    return null;
  }
  return hit;
}

function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !h ||
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h === '0.0.0.0' ||
      h === 'host.docker.internal' ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(h) ||
      h.startsWith('169.254.')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isDirectMediaStreamUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!isPublicHttpUrl(trimmed)) return false;
  const cleanPath = trimmed.split('?')[0].toLowerCase();
  return (
    /\.(?:m3u8|mp4|mkv|flv|webm|ts|mov)$/.test(cleanPath) ||
    /[?&](?:type|format)=(?:m3u8|mp4)/i.test(trimmed)
  );
}

export function isDirectM3u8Url(raw: string | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!isPublicHttpUrl(trimmed)) return false;
  const cleanPath = trimmed.split('?')[0].toLowerCase();
  return cleanPath.endsWith('.m3u8') || /[?&](?:type|format)=m3u8/i.test(trimmed);
}

/** 从片源的线路列表里挑选最适合做 256KB 探测的一条公网直链 */
export function pickBestDirectM3u8Url(sources: VodPlaySource[]): string | null {
  const candidates: Array<{ url: string; priority: number }> = [];
  for (const src of sources) {
    const firstUrl = src.episodes?.[0]?.url?.trim();
    if (!firstUrl || !isDirectMediaStreamUrl(firstUrl)) continue;
    const flag = (src.flag ?? '').trim();
    const pri = /m3u8$/i.test(flag) ? 3 : isDirectM3u8Url(firstUrl) ? 2 : 1;
    candidates.push({ url: firstUrl, priority: pri });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.priority - a.priority);
  return candidates[0].url;
}

function normalizeEffectiveHeight(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 0;
  return Math.max(height, Math.floor((width * 9) / 16));
}

function heightToQualityLabel(height: number): string | null {
  if (height <= 0) return null;
  const presets: Array<[number, string]> = [
    [2160, '4K'],
    [1440, '2K'],
    [1080, '1080P'],
    [720, '720P'],
    [540, '540P'],
    [480, '480P'],
    [360, '360P'],
  ];
  for (const [target, label] of presets) {
    if (Math.abs(height - target) <= target * 0.09) return label;
  }
  if (height >= 2000) return '4K';
  if (height >= 1350) return '2K';
  if (height >= 980) return '1080P';
  if (height >= 660) return '720P';
  return `${height}P`;
}

function heightToQualityTier(height: number): number {
  if (height >= 2000) return 60;
  if (height >= 1350) return 50;
  if (height >= 980) return 40;
  if (height >= 660) return 30;
  if (height >= 460) return 15;
  if (height > 0) return 10;
  return 20;
}

interface MediaSegRef {
  uri: string;
  keyLine: string;
  sequence: number;
}

function parseAttr(line: string, name: string): string {
  const m = new RegExp(`${name}=("[^"]*"|[^,]*)`, 'i').exec(line);
  return m ? m[1].replace(/^"|"$/g, '').trim() : '';
}

/** 从 HLS 媒体清单的所有 #EXTINF 累加总时长（秒）；仅对带 ENDLIST 或明显为点播长片的清单生效 */
export function estimateHlsDurationSec(playlistText: string): number | undefined {
  let total = 0;
  let hasEndList = false;
  for (const raw of playlistText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#EXT-X-ENDLIST\b/i.test(line)) {
      hasEndList = true;
      continue;
    }
    if (line.startsWith('#EXTINF:') || line.startsWith('#extinf:')) {
      const m = /^#EXTINF:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(line);
      if (m) {
        const sec = Number.parseFloat(m[1]);
        if (Number.isFinite(sec) && sec > 0 && sec <= 3600) {
          total += sec;
        }
      }
    }
  }
  if (total <= 0) return undefined;
  if (!hasEndList && total < 120) return undefined;
  return Math.round(total);
}

function pickMainContentSegments(playlistText: string, maxCount = 2): MediaSegRef[] {
  const blocks: MediaSegRef[][] = [[]];
  let keyLine = '';
  let seq = 0;

  for (const raw of playlistText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const seqMatch = /^#EXT-X-MEDIA-SEQUENCE:\s*(\d+)/i.exec(line);
    if (seqMatch) {
      seq = Number(seqMatch[1]) || 0;
      continue;
    }
    if (/^#EXT-X-DISCONTINUITY$/i.test(line)) {
      if (blocks[blocks.length - 1].length > 0) blocks.push([]);
      continue;
    }
    if (/^#EXT-X-KEY:/i.test(line)) {
      keyLine = line.slice(line.indexOf(':') + 1);
      continue;
    }
    if (!line.startsWith('#')) {
      blocks[blocks.length - 1].push({ uri: line, keyLine, sequence: seq++ });
    }
  }

  let best = blocks[0];
  for (const blk of blocks) {
    if (blk.length > best.length) best = blk;
  }
  return best.slice(0, maxCount);
}

function hexToBuffer(hex: string): Buffer {
  const clean = hex.replace(/^0x/i, '').padStart(32, '0').slice(0, 32);
  return Buffer.from(clean, 'hex');
}

function seqToIv(seq: number): Buffer {
  const iv = Buffer.alloc(16);
  let v = seq;
  for (let i = 15; i >= 8 && v > 0; i -= 1) {
    iv[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  return iv;
}

function decryptAes128Prefix(data: Uint8Array, key: Buffer, iv: Buffer): Uint8Array {
  const alignedLen = Math.floor(data.byteLength / 16) * 16;
  if (alignedLen < 16) return data;
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    decipher.setAutoPadding(false);
    const out = Buffer.concat([decipher.update(data.subarray(0, alignedLen)), decipher.final()]);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch {
    return data;
  }
}

function extractVideoEsFromTs(buf: Uint8Array): Uint8Array {
  let offset = -1;
  const maxScan = Math.min(buf.length - 376, 2048);
  for (let i = 0; i <= maxScan; i += 1) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) {
      offset = i;
      break;
    }
  }
  if (offset < 0) return buf;

  const pidBuffers = new Map<number, Uint8Array[]>();
  const videoPids = new Set<number>();
  let pmtPid = -1;

  for (let pos = offset; pos + 188 <= buf.length; pos += 188) {
    if (buf[pos] !== 0x47) break;
    const pusi = (buf[pos + 1] & 0x40) !== 0;
    const pid = ((buf[pos + 1] & 0x1f) << 8) | buf[pos + 2];
    const afc = (buf[pos + 3] >> 4) & 0x03;
    if (afc === 0 || afc === 2) continue;

    let payloadStart = pos + 4;
    if (afc === 3) {
      payloadStart += 1 + buf[payloadStart];
    }
    if (payloadStart >= pos + 188) continue;

    if (pid === 0 && pusi) {
      const sec = payloadStart + 1 + buf[payloadStart];
      if (sec + 12 < pos + 188 && buf[sec] === 0x00) {
        const secLen = ((buf[sec + 1] & 0x0f) << 8) | buf[sec + 2];
        const secEnd = Math.min(pos + 188, sec + 3 + secLen - 4);
        for (let p = sec + 8; p + 4 <= secEnd; p += 4) {
          if (((buf[p] << 8) | buf[p + 1]) !== 0) {
            pmtPid = ((buf[p + 2] & 0x1f) << 8) | buf[p + 3];
            break;
          }
        }
      }
      continue;
    }

    if (pid === pmtPid && pusi) {
      const sec = payloadStart + 1 + buf[payloadStart];
      if (sec + 12 < pos + 188 && buf[sec] === 0x02) {
        const secLen = ((buf[sec + 1] & 0x0f) << 8) | buf[sec + 2];
        const progInfoLen = ((buf[sec + 10] & 0x0f) << 8) | buf[sec + 11];
        const secEnd = Math.min(pos + 188, sec + 3 + secLen - 4);
        let p = sec + 12 + progInfoLen;
        while (p + 5 <= secEnd) {
          const streamType = buf[p];
          const esPid = ((buf[p + 1] & 0x1f) << 8) | buf[p + 2];
          const esInfoLen = ((buf[p + 3] & 0x0f) << 8) | buf[p + 4];
          if (streamType === 0x1b || streamType === 0x24) {
            videoPids.add(esPid);
          }
          p += 5 + esInfoLen;
        }
      }
      continue;
    }

    if (pid < 0x20 || pid === 0x1fff) continue;
    if (videoPids.size > 0 && !videoPids.has(pid)) continue;

    let dataStart = payloadStart;
    if (pusi) {
      if (
        dataStart + 9 <= pos + 188 &&
        buf[dataStart] === 0x00 &&
        buf[dataStart + 1] === 0x00 &&
        buf[dataStart + 2] === 0x01
      ) {
        const streamId = buf[dataStart + 3];
        if (streamId >= 0xe0 && streamId <= 0xef) {
          videoPids.add(pid);
          dataStart += 9 + buf[dataStart + 8];
        } else {
          continue;
        }
      } else if (videoPids.size === 0) {
        continue;
      }
    } else if (!videoPids.has(pid)) {
      continue;
    }

    if (dataStart < pos + 188) {
      const arr = pidBuffers.get(pid) ?? [];
      arr.push(buf.subarray(dataStart, pos + 188));
      pidBuffers.set(pid, arr);
    }
  }

  let bestChunks: Uint8Array[] = [];
  let bestLen = 0;
  for (const chunks of pidBuffers.values()) {
    const len = chunks.reduce((s, c) => s + c.length, 0);
    if (len > bestLen) {
      bestLen = len;
      bestChunks = chunks;
    }
  }
  if (bestLen === 0) return new Uint8Array(0);
  const merged = new Uint8Array(bestLen);
  let cursor = 0;
  for (const c of bestChunks) {
    merged.set(c, cursor);
    cursor += c.length;
  }
  return merged;
}

function removeEmulationPrevention(nal: Uint8Array): Uint8Array {
  const out = new Uint8Array(nal.length);
  let j = 0;
  for (let i = 0; i < nal.length; i += 1) {
    if (i >= 2 && nal[i] === 0x03 && nal[i - 1] === 0x00 && nal[i - 2] === 0x00) continue;
    out[j++] = nal[i];
  }
  return out.subarray(0, j);
}

class BitReader {
  private bitPos = 0;
  constructor(private readonly data: Uint8Array) {}

  bitsLeft(): number {
    return this.data.length * 8 - this.bitPos;
  }

  readBits(n: number): number {
    let val = 0;
    for (let i = 0; i < n; i += 1) {
      if (this.bitPos >= this.data.length * 8) return val;
      const byteIdx = this.bitPos >> 3;
      const bitIdx = 7 - (this.bitPos & 7);
      val = val * 2 + ((this.data[byteIdx] >> bitIdx) & 1);
      this.bitPos += 1;
    }
    return val;
  }

  skipBits(n: number): void {
    this.bitPos = Math.min(this.data.length * 8, this.bitPos + n);
  }

  readUE(): number {
    let zeros = 0;
    while (this.bitPos < this.data.length * 8 && this.readBits(1) === 0) {
      zeros += 1;
      if (zeros > 31) return 0;
    }
    if (zeros === 0) return 0;
    return (1 << zeros) - 1 + this.readBits(zeros);
  }

  readSE(): number {
    const ue = this.readUE();
    return (ue & 1) === 1 ? (ue + 1) >> 1 : -(ue >> 1);
  }
}

function parseH264Sps(rawNal: Uint8Array): [number, number] | null {
  if (rawNal.length < 5) return null;
  const rbsp = removeEmulationPrevention(rawNal.subarray(1));
  const br = new BitReader(rbsp);
  const profileIdc = br.readBits(8);
  br.skipBits(16);
  br.readUE();

  let chromaFormatIdc = 1;
  const highProfiles = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);
  if (highProfiles.has(profileIdc)) {
    chromaFormatIdc = br.readUE();
    if (chromaFormatIdc === 3) br.skipBits(1);
    br.readUE();
    br.readUE();
    br.skipBits(1);
    if (br.readBits(1)) {
      const count = chromaFormatIdc !== 3 ? 8 : 12;
      for (let i = 0; i < count; i += 1) {
        if (br.readBits(1)) {
          const size = i < 6 ? 16 : 64;
          let lastScale = 8;
          let nextScale = 8;
          for (let j = 0; j < size; j += 1) {
            if (nextScale !== 0) {
              const delta = br.readSE();
              nextScale = (lastScale + delta + 256) % 256;
            }
            lastScale = nextScale === 0 ? lastScale : nextScale;
          }
        }
      }
    }
  }

  br.readUE();
  const picOrderCntType = br.readUE();
  if (picOrderCntType === 0) {
    br.readUE();
  } else if (picOrderCntType === 1) {
    br.skipBits(1);
    br.readSE();
    br.readSE();
    const numRef = br.readUE();
    for (let i = 0; i < numRef && br.bitsLeft() > 0; i += 1) br.readSE();
  }

  br.readUE();
  br.skipBits(1);
  const picWidthInMbs = br.readUE() + 1;
  const picHeightInMapUnits = br.readUE() + 1;
  const frameMbsOnly = br.readBits(1);
  if (!frameMbsOnly) br.skipBits(1);
  br.skipBits(1);

  let cropLeft = 0;
  let cropRight = 0;
  let cropTop = 0;
  let cropBottom = 0;
  if (br.readBits(1)) {
    cropLeft = br.readUE();
    cropRight = br.readUE();
    cropTop = br.readUE();
    cropBottom = br.readUE();
  }

  const cropUnitX = chromaFormatIdc === 0 || chromaFormatIdc === 3 ? 1 : 2;
  const cropUnitY = (chromaFormatIdc === 0 ? 1 : chromaFormatIdc === 1 ? 2 : 1) * (2 - frameMbsOnly);
  const width = picWidthInMbs * 16 - (cropLeft + cropRight) * cropUnitX;
  const height = (2 - frameMbsOnly) * picHeightInMapUnits * 16 - (cropTop + cropBottom) * cropUnitY;
  return width >= 160 && width <= 7680 && height >= 120 && height <= 4320 ? [width, height] : null;
}

function parseHevcSps(rawNal: Uint8Array): [number, number] | null {
  if (rawNal.length < 16) return null;
  const rbsp = removeEmulationPrevention(rawNal.subarray(2));
  const br = new BitReader(rbsp);
  br.skipBits(4);
  const maxSubLayersMinus1 = br.readBits(3);
  br.skipBits(1);
  br.skipBits(88);
  br.skipBits(8);
  const subProfilePresent: number[] = [];
  const subLevelPresent: number[] = [];
  for (let i = 0; i < maxSubLayersMinus1; i += 1) {
    subProfilePresent.push(br.readBits(1));
    subLevelPresent.push(br.readBits(1));
  }
  if (maxSubLayersMinus1 > 0) {
    for (let i = maxSubLayersMinus1; i < 8; i += 1) br.skipBits(2);
  }
  for (let i = 0; i < maxSubLayersMinus1; i += 1) {
    if (subProfilePresent[i]) br.skipBits(88);
    if (subLevelPresent[i]) br.skipBits(8);
  }
  br.readUE();
  const chromaFormatIdc = br.readUE();
  if (chromaFormatIdc === 3) br.skipBits(1);
  let width = br.readUE();
  let height = br.readUE();
  if (br.readBits(1)) {
    const left = br.readUE();
    const right = br.readUE();
    const top = br.readUE();
    const bottom = br.readUE();
    const subW = chromaFormatIdc === 1 || chromaFormatIdc === 2 ? 2 : 1;
    const subH = chromaFormatIdc === 1 ? 2 : 1;
    width -= (left + right) * subW;
    height -= (top + bottom) * subH;
  }
  return width >= 160 && width <= 7680 && height >= 120 && height <= 4320 ? [width, height] : null;
}

function parseResolutionFromVideoEs(es: Uint8Array): [number, number] | null {
  if (es.length < 12) return null;
  const starts: number[] = [];
  for (let i = 0; i + 4 < es.length; i += 1) {
    if (es[i] === 0 && es[i + 1] === 0) {
      if (es[i + 2] === 1) {
        starts.push(i + 3);
        i += 2;
      } else if (es[i + 2] === 0 && es[i + 3] === 1) {
        starts.push(i + 4);
        i += 3;
      }
    }
  }
  for (let idx = 0; idx < starts.length; idx += 1) {
    const start = starts[idx];
    const end = idx + 1 < starts.length ? Math.max(start, starts[idx + 1] - 4) : es.length;
    if (end <= start + 2) continue;
    const nal = es.subarray(start, Math.min(end, start + 256));
    if ((nal[0] & 0x1f) === 7) {
      const dims = parseH264Sps(nal);
      if (dims) return dims;
    }
    if (((nal[0] >> 1) & 0x3f) === 33) {
      const dims = parseHevcSps(nal);
      if (dims) return dims;
    }
  }
  return null;
}

interface PartialFetchResult {
  ok: boolean;
  status: number;
  contentType: string;
  contentRange: string;
  totalBytes: number;
  finalUrl: string;
  data: Buffer;
}

function sanitizeProbeHeaders(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { 'User-Agent': PROBE_UA };
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    if (!v || typeof v !== 'string') continue;
    const lower = k.toLowerCase();
    if (lower === 'host' || lower === 'content-length' || lower === 'range' || lower === 'connection') {
      continue;
    }
    out[k] = v;
  }
  return out;
}

function parseTotalBytesFromHeaders(contentRange: string, contentLength: string, status: number): number {
  const crMatch = /\/(\d+)$/.exec(contentRange.trim());
  if (crMatch) {
    const n = Number(crMatch[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  if (status === 200 && contentLength) {
    const n = Number(contentLength);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

async function fetchPartialBytesDetailed(
  url: string,
  maxBytes: number,
  signal: AbortSignal,
  headers?: Record<string, string>,
  rangeStart = 0,
): Promise<PartialFetchResult> {
  if (!isPublicHttpUrl(url)) {
    return { ok: false, status: 0, contentType: '', contentRange: '', totalBytes: 0, finalUrl: url, data: Buffer.alloc(0) };
  }
  const reqHeaders = sanitizeProbeHeaders(headers);
  const endByte = Math.max(rangeStart, rangeStart + maxBytes - 1);
  reqHeaders.Range = `bytes=${rangeStart}-${endByte}`;

  const res = await fetch(url, {
    headers: reqHeaders,
    redirect: 'follow',
    signal,
  });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const contentRange = res.headers.get('content-range') || '';
  const contentLength = res.headers.get('content-length') || '';
  const totalBytes = parseTotalBytesFromHeaders(contentRange, contentLength, res.status);
  const finalUrl = res.url || url;

  if (!res.ok || !res.body) {
    try {
      await res.body?.cancel();
    } catch {
      // ignore
    }
    return { ok: false, status: res.status, contentType, contentRange, totalBytes, finalUrl, data: Buffer.alloc(0) };
  }

  const reader = res.body.getReader();
  const out = Buffer.allocUnsafe(maxBytes);
  let offset = 0;
  try {
    while (offset < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.byteLength, maxBytes - offset);
      out.set(value.subarray(0, take), offset);
      offset += take;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
  return {
    ok: true,
    status: res.status,
    contentType,
    contentRange,
    totalBytes,
    finalUrl,
    data: out.subarray(0, offset),
  };
}

async function fetchPartialBytes(
  url: string,
  maxBytes: number,
  signal: AbortSignal,
  headers?: Record<string, string>,
): Promise<Uint8Array> {
  const res = await fetchPartialBytesDetailed(url, maxBytes, signal, headers, 0);
  return res.ok ? res.data : new Uint8Array(0);
}

interface Mp4BoxInfo {
  type: string;
  offset: number;
  size: number;
}

function scanMp4TopBoxes(buf: Buffer): Mp4BoxInfo[] {
  const boxes: Mp4BoxInfo[] = [];
  let off = 0;
  while (off + 8 <= buf.length && boxes.length < 24) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (!/^[\x20-\x7e]{4}$/.test(type)) break;
    if (size === 1) {
      if (off + 16 > buf.length) break;
      const big = Number(buf.readBigUInt64BE(off + 8));
      if (!Number.isFinite(big) || big < 16) break;
      size = big;
    } else if (size === 0) {
      boxes.push({ type, offset: off, size: 0 });
      break;
    } else if (size < 8) {
      break;
    }
    boxes.push({ type, offset: off, size });
    if (off + size > buf.length) break;
    off += size;
  }
  return boxes;
}

function parseMp4MoovMetadata(buf: Buffer): { width: number; height: number; durationSec: number } {
  let bestW = 0;
  let bestH = 0;

  // 1) tkhd（ISO/IEC 14496-12）：box = size(4) + "tkhd"(4) + version(1)+flags(3) + ... + width(4) + height(4)
  // pos 指向 "tkhd"（boxStart + 4），v0 width 在 pos + 80、height 在 pos + 84；v1 在 pos + 92 / 96
  let idx = 0;
  while ((idx = buf.indexOf('tkhd', idx)) !== -1) {
    if (idx >= 4 && idx + 88 <= buf.length) {
      const ver = buf[idx + 4];
      if (ver === 0 || ver === 1) {
        const wOff = ver === 1 ? idx + 92 : idx + 80;
        const hOff = ver === 1 ? idx + 96 : idx + 84;
        if (hOff + 4 <= buf.length) {
          const w = buf.readUInt32BE(wOff) >>> 16;
          const h = buf.readUInt32BE(hOff) >>> 16;
          if (w >= 160 && w <= 7680 && h >= 90 && h <= 4320) {
            if (w * h > bestW * bestH) {
              bestW = w;
              bestH = h;
            }
          }
        }
      }
    }
    idx += 4;
  }

  // 2) 兜底：解析 VisualSampleEntry（avc1 / hev1 / hvc1 / vp09 / av01）内 width/height（pos + 28 / 30）
  if (bestW === 0 || bestH === 0) {
    for (const fourcc of ['avc1', 'hev1', 'hvc1', 'vp09', 'av01']) {
      let p = 0;
      while ((p = buf.indexOf(fourcc, p)) !== -1) {
        if (p >= 4 && p + 32 <= buf.length) {
          const w = buf.readUInt16BE(p + 28);
          const h = buf.readUInt16BE(p + 30);
          if (w >= 160 && w <= 7680 && h >= 90 && h <= 4320) {
            if (w * h > bestW * bestH) {
              bestW = w;
              bestH = h;
            }
          }
        }
        p += 4;
      }
    }
  }

  // 3) mvhd 时长
  let durationSec = 0;
  const mvhd = buf.indexOf('mvhd');
  if (mvhd >= 4 && mvhd + 24 <= buf.length) {
    const ver = buf[mvhd + 4];
    if (ver === 0 && mvhd + 24 <= buf.length) {
      const ts = buf.readUInt32BE(mvhd + 16);
      const dur = buf.readUInt32BE(mvhd + 20);
      if (ts > 0 && dur > 0) durationSec = Math.round(dur / ts);
    } else if (ver === 1 && mvhd + 36 <= buf.length) {
      const ts = buf.readUInt32BE(mvhd + 24);
      const dur = Number(buf.readBigUInt64BE(mvhd + 28));
      if (ts > 0 && dur > 0 && Number.isFinite(dur)) durationSec = Math.round(dur / ts);
    }
  }

  return { width: bestW, height: bestH, durationSec };
}

function isDefinitelyDeadHttpStatus(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status === 404 || status === 405 || status === 410 || status === 451 || status >= 500;
}

export interface MediaProbeOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 写入结果的原始 key URL（例如未解析的 token url，方便调用方匹配） */
  sourceUrl?: string;
}

export async function probeMediaStreamOnServer(
  mediaUrl: string,
  options: MediaProbeOptions = {},
): Promise<ServerHlsProbeResult> {
  const timeoutMs = options.timeoutMs ?? 5_500;
  const headerSig = options.headers ? Object.keys(options.headers).sort().map(k => `${k}:${options.headers![k]}`).join('|') : '';
  const cacheKey = `${mediaUrl}||${headerSig}`;
  const cached = getCache(cacheKey);
  if (cached) {
    return options.sourceUrl && cached.url !== options.sourceUrl
      ? { ...cached, url: options.sourceUrl }
      : cached;
  }

  const existing = inFlight.get(cacheKey);
  if (existing) {
    const hit = await existing;
    return options.sourceUrl && hit.url !== options.sourceUrl
      ? { ...hit, url: options.sourceUrl }
      : hit;
  }

  const work = (async (): Promise<ServerHlsProbeResult> => {
    const makeFail = (dead: boolean, error?: string, httpStatus?: number): ServerHlsProbeResult => ({
      url: mediaUrl,
      ok: false,
      dead,
      httpStatus,
      error,
      latencyMs: -1,
      width: 0,
      height: 0,
      tier: 20,
      label: null,
      probedAt: Date.now(),
    });

    if (!isPublicHttpUrl(mediaUrl)) {
      const fail = makeFail(true, '非公网媒体地址');
      setCache(cacheKey, fail);
      return fail;
    }

    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const sig = options.signal ? AbortSignal.any([timeoutSig, options.signal]) : timeoutSig;
    const t0 = Date.now();

    try {
      // 第一步：统一按 256KB Range 拉取首包（兼容 M3U8 / MP4 / 无后缀大厂直链）
      const first = await fetchPartialBytesDetailed(mediaUrl, MAX_PROBE_BYTES, sig, options.headers, 0);
      const latencyMs = Math.max(1, Date.now() - t0);

      if (!first.ok) {
        const dead = isDefinitelyDeadHttpStatus(first.status);
        const fail = makeFail(dead, first.status > 0 ? `HTTP ${first.status}` : '请求失败', first.status || undefined);
        setCache(cacheKey, fail);
        return fail;
      }

      if (first.data.length === 0) {
        const fail = makeFail(true, '空响应', first.status);
        setCache(cacheKey, fail);
        return fail;
      }

      const headAscii = first.data.toString('utf8', 0, Math.min(first.data.length, 512)).trimStart();
      const isHtml =
        first.contentType.includes('text/html') ||
        /^<!doctype\s+html/i.test(headAscii) ||
        /^<html[\s>]/i.test(headAscii);
      if (isHtml) {
        const fail = makeFail(true, '返回网页而非视频流', first.status);
        setCache(cacheKey, fail);
        return fail;
      }

      const isHls =
        headAscii.startsWith('#EXTM3U') ||
        first.contentType.includes('mpegurl') ||
        isDirectM3u8Url(first.finalUrl);

      if (isHls) {
        let text = first.data.toString('utf8');
        let baseUrl = first.finalUrl || mediaUrl;

        if (!text.trimStart().startsWith('#EXTM3U')) {
          const fail = makeFail(true, '非有效 M3U8 清单', first.status);
          setCache(cacheKey, fail);
          return fail;
        }

        // 若单层媒体 M3U8 清单超过 256KB 被截断（常见于 2+ 小时电影短分片），补读完整文本上限 1MB 以精确统计时长
        if (
          first.data.length >= MAX_PROBE_BYTES &&
          !/#EXT-X-ENDLIST\b/i.test(text) &&
          !/#EXT-X-STREAM-INF/i.test(text) &&
          isPublicHttpUrl(baseUrl)
        ) {
          try {
            const fullRes = await fetchPartialBytesDetailed(baseUrl, MAX_M3U8_TEXT_BYTES, sig, options.headers, 0);
            if (fullRes.ok && fullRes.data.length > first.data.length) {
              text = fullRes.data.toString('utf8');
              baseUrl = fullRes.finalUrl || baseUrl;
            }
          } catch {
            // 截断清单仍可继续用于分辨率探测与时长下界估算
          }
        }

        if (/#EXT-X-STREAM-INF/i.test(text)) {
          let bestW = 0;
          let bestNorm = 0;
          for (const m of text.matchAll(/RESOLUTION=(\d+)x(\d+)/gi)) {
            const w = Number(m[1]);
            const h = Number(m[2]);
            const norm = normalizeEffectiveHeight(w, h);
            if (norm > bestNorm) {
              bestNorm = norm;
              bestW = w;
            }
          }

          const subRef = text
            .split(/\r?\n/)
            .map(l => l.trim())
            .find(l => l.length > 0 && !l.startsWith('#'));

          if (bestNorm > 0) {
            let durationSec: number | undefined;
            if (subRef) {
              try {
                const subUrl = new URL(subRef, baseUrl).href;
                if (isPublicHttpUrl(subUrl)) {
                  const subRes = await fetchPartialBytesDetailed(
                    subUrl,
                    MAX_M3U8_TEXT_BYTES,
                    sig,
                    options.headers,
                    0,
                  );
                  if (subRes.ok && subRes.data.length > 0) {
                    durationSec = estimateHlsDurationSec(subRes.data.toString('utf8'));
                  }
                }
              } catch {
                // 仅补充时长，失败不影响已获取的分辨率
              }
            }
            const result: ServerHlsProbeResult = {
              url: mediaUrl,
              ok: true,
              dead: false,
              httpStatus: first.status,
              container: 'hls',
              latencyMs,
              width: bestW,
              height: bestNorm,
              tier: heightToQualityTier(bestNorm),
              label: heightToQualityLabel(bestNorm),
              durationSec,
              probedAt: Date.now(),
            };
            setCache(cacheKey, result);
            return result;
          }

          if (subRef) {
            const subUrl = new URL(subRef, baseUrl).href;
            if (isPublicHttpUrl(subUrl)) {
              const subRes = await fetchPartialBytesDetailed(subUrl, MAX_M3U8_TEXT_BYTES, sig, options.headers, 0);
              if (subRes.ok && subRes.data.length > 0) {
                text = subRes.data.toString('utf8');
                baseUrl = subRes.finalUrl || subUrl;
              }
            }
          }
        }

        const durationSec = estimateHlsDurationSec(text);
        let width = 0;
        let normHeight = 0;
        const segs = pickMainContentSegments(text, 2);
        const keyCache = new Map<string, Buffer | null>();

        for (const seg of segs) {
          if (sig.aborted) break;
          let keyBuf: Buffer | null = null;
          let ivBuf: Buffer | null = null;

          if (seg.keyLine) {
            const method = parseAttr(seg.keyLine, 'METHOD');
            if (/^AES-128$/i.test(method)) {
              const keyUriRaw = parseAttr(seg.keyLine, 'URI');
              if (!keyUriRaw) continue;
              const keyUrl = new URL(keyUriRaw, baseUrl).href;
              if (!keyCache.has(keyUrl)) {
                if (!isPublicHttpUrl(keyUrl)) {
                  keyCache.set(keyUrl, null);
                } else {
                  try {
                    const kr = await fetch(keyUrl, {
                      headers: sanitizeProbeHeaders(options.headers),
                      redirect: 'follow',
                      signal: sig,
                    });
                    if (kr.ok) {
                      const kb = Buffer.from(await kr.arrayBuffer());
                      keyCache.set(keyUrl, kb.length === 16 ? kb : null);
                    } else {
                      keyCache.set(keyUrl, null);
                    }
                  } catch {
                    keyCache.set(keyUrl, null);
                  }
                }
              }
              keyBuf = keyCache.get(keyUrl) ?? null;
              if (!keyBuf) continue;
              const ivRaw = parseAttr(seg.keyLine, 'IV');
              ivBuf = ivRaw ? hexToBuffer(ivRaw) : seqToIv(seg.sequence);
            } else if (method && !/^NONE$/i.test(method)) {
              continue;
            }
          }

          try {
            const segUrl = new URL(seg.uri, baseUrl).href;
            let chunk = await fetchPartialBytes(segUrl, MAX_PROBE_BYTES, sig, options.headers);
            if (chunk.length < 188) continue;
            if (keyBuf && ivBuf) {
              chunk = decryptAes128Prefix(chunk, keyBuf, ivBuf);
            }
            const es = extractVideoEsFromTs(chunk);
            const dims = parseResolutionFromVideoEs(es);
            if (dims) {
              width = dims[0];
              normHeight = normalizeEffectiveHeight(dims[0], dims[1]);
              break;
            }
          } catch {
            // ignore individual segment errors
          }
        }

        const result: ServerHlsProbeResult = {
          url: mediaUrl,
          ok: true,
          dead: false,
          httpStatus: first.status,
          container: 'hls',
          latencyMs,
          width,
          height: normHeight,
          tier: heightToQualityTier(normHeight),
          label: heightToQualityLabel(normHeight),
          durationSec,
          probedAt: Date.now(),
        };
        setCache(cacheKey, result);
        return result;
      }

      // 第二分支：直链 MP4 / ISO BMFF（检查 ftyp magic 或 content-type: video/mp4）
      const isMp4 =
        (first.data.length >= 12 && first.data.toString('ascii', 4, 8) === 'ftyp') ||
        first.contentType.includes('video/mp4') ||
        /\.mp4(?:$|\?)/i.test(first.finalUrl);

      if (isMp4) {
        const topBoxes = scanMp4TopBoxes(first.data);
        let meta = parseMp4MoovMetadata(first.data);

        // 若前 256KB 不含完整 moov，精准定位 mdat 之后的 moov 起始偏移（或尾部 256KB）再拉 256KB
        if ((meta.width === 0 || meta.height === 0) && first.totalBytes > MAX_PROBE_BYTES && !sig.aborted) {
          const mdat = topBoxes.find(b => b.type === 'mdat');
          let moovStart = -1;
          if (mdat && mdat.size > 0 && mdat.offset + mdat.size < first.totalBytes) {
            moovStart = mdat.offset + mdat.size;
          } else {
            moovStart = Math.max(0, first.totalBytes - MAX_PROBE_BYTES);
          }
          if (moovStart > 0) {
            try {
              const second = await fetchPartialBytesDetailed(
                first.finalUrl || mediaUrl,
                MAX_PROBE_BYTES,
                sig,
                options.headers,
                moovStart,
              );
              if (second.ok && second.data.length > 0) {
                const tailMeta = parseMp4MoovMetadata(second.data);
                if (tailMeta.width > 0 && tailMeta.height > 0) {
                  meta = tailMeta;
                } else if (tailMeta.durationSec > 0 && meta.durationSec === 0) {
                  meta.durationSec = tailMeta.durationSec;
                }
              }
            } catch {
              // ignore tail probe error
            }
          }
        }

        const normHeight = normalizeEffectiveHeight(meta.width, meta.height);
        const bitrateKbps =
          first.totalBytes > 0 && meta.durationSec > 0
            ? Math.round((first.totalBytes * 8) / meta.durationSec / 1000)
            : undefined;

        const result: ServerHlsProbeResult = {
          url: mediaUrl,
          ok: true,
          dead: false,
          httpStatus: first.status,
          container: 'mp4',
          latencyMs,
          width: meta.width,
          height: normHeight,
          tier: heightToQualityTier(normHeight),
          label: heightToQualityLabel(normHeight),
          sizeBytes: first.totalBytes > 0 ? first.totalBytes : undefined,
          durationSec: meta.durationSec > 0 ? meta.durationSec : undefined,
          bitrateKbps,
          probedAt: Date.now(),
        };
        setCache(cacheKey, result);
        return result;
      }

      // 其他有效二进制视频/音频流（如 FLV/MKV/TS）：若返回的是 video/* 或 octet-stream 且非文本错误，视为存活
      const isBinaryMedia =
        first.contentType.startsWith('video/') ||
        first.contentType.includes('octet-stream') ||
        (first.data.length >= 188 && first.data[0] === 0x47);
      if (isBinaryMedia) {
        let width = 0;
        let normHeight = 0;
        if (first.data.length >= 188 && first.data[0] === 0x47) {
          const es = extractVideoEsFromTs(first.data);
          const dims = parseResolutionFromVideoEs(es);
          if (dims) {
            width = dims[0];
            normHeight = normalizeEffectiveHeight(dims[0], dims[1]);
          }
        }
        const result: ServerHlsProbeResult = {
          url: mediaUrl,
          ok: true,
          dead: false,
          httpStatus: first.status,
          container: 'other',
          latencyMs,
          width,
          height: normHeight,
          tier: heightToQualityTier(normHeight),
          label: heightToQualityLabel(normHeight),
          sizeBytes: first.totalBytes > 0 ? first.totalBytes : undefined,
          probedAt: Date.now(),
        };
        setCache(cacheKey, result);
        return result;
      }

      const fail = makeFail(true, `非有效视频流 (${first.contentType || 'unknown'})`, first.status);
      setCache(cacheKey, fail);
      return fail;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const fail = makeFail(false, msg);
      setCache(cacheKey, fail);
      return fail;
    }
  })().finally(() => {
    if (inFlight.get(cacheKey) === work) {
      inFlight.delete(cacheKey);
    }
  });

  inFlight.set(cacheKey, work);
  const finalRes = await work;
  return options.sourceUrl && finalRes.url !== options.sourceUrl
    ? { ...finalRes, url: options.sourceUrl }
    : finalRes;
}

export async function probeHlsStreamOnServer(
  m3u8Url: string,
  externalSignal?: AbortSignal,
  timeoutMs = 3_800,
): Promise<ServerHlsProbeResult> {
  return probeMediaStreamOnServer(m3u8Url, { signal: externalSignal, timeoutMs });
}
