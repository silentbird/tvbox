/**
 * 纯浏览器端 HLS 真实清晰度与首包耗时轻探测（0 VPS 媒体流量）：
 * 1) 拉取 M3U8 测真实响应耗时（ms）；若为主清单含 RESOLUTION=WxH 直接返回；
 * 2) 否则跳过短广告块（取最长 #EXT-X-DISCONTINUITY 块），仅拉取首个 .ts 分片前 128KB；
 * 3) 若带 AES-128 密钥，使用浏览器原生 WebCrypto 解密前 128KB；
 * 4) 从 MPEG-TS 抽取 Annex-B 视频流并解析 H.264 / HEVC SPS 帧头，得出真实像素分辨率。
 * 遇到 CORS 拦截或超时静默失败，绝不走服务端代理。
 */

export interface HlsProbeResult {
  url: string;
  ok: boolean;
  /** 明确确认失效（HTTP 404/410/403/5xx、HTML 页面、非有效媒体流或解析空直链） */
  dead?: boolean;
  httpStatus?: number;
  error?: string;
  container?: 'hls' | 'mp4' | 'other';
  latencyMs: number;
  width: number;
  height: number;
  label: string | null;
  sizeBytes?: number;
  durationSec?: number;
  bitrateKbps?: number;
  probedAt: number;
}

const MAX_PROBE_BYTES = 262_144; // 256KB
const CACHE_OK_TTL_MS = 15 * 60_000;
const CACHE_DEAD_TTL_MS = 8 * 60_000;
const CACHE_FAIL_TTL_MS = 2 * 60_000;
const MAX_CACHE_ENTRIES = 600;

const probeCache = new Map<string, HlsProbeResult>();
const inFlightProbes = new Map<string, Promise<HlsProbeResult>>();

export function makeRouteProbeKey(siteKey: string, flag: string, url: string): string {
  return `${siteKey}\u0000${flag.trim()}\u0000${url.trim()}`;
}

function setCache(key: string, res: HlsProbeResult): void {
  if (probeCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = probeCache.keys().next().value;
    if (oldest) probeCache.delete(oldest);
  }
  probeCache.set(key, res);
}

export function getCachedHlsProbe(key: string): HlsProbeResult | null {
  const hit = probeCache.get(key);
  if (!hit) return null;
  const ttl = hit.ok ? CACHE_OK_TTL_MS : hit.dead ? CACHE_DEAD_TTL_MS : CACHE_FAIL_TTL_MS;
  if (Date.now() - hit.probedAt > ttl) {
    probeCache.delete(key);
    return null;
  }
  return hit;
}

export function getCachedRouteProbe(siteKey: string, flag: string, url: string): HlsProbeResult | null {
  const key = makeRouteProbeKey(siteKey, flag, url);
  return getCachedHlsProbe(key) ?? getCachedHlsProbe(url.trim());
}

export function setCachedRouteProbe(siteKey: string, flag: string, url: string, res: HlsProbeResult): void {
  const key = makeRouteProbeKey(siteKey, flag, url);
  setCache(key, res);
}

export function markRouteProbeDead(siteKey: string, flag: string, url: string, error?: string): HlsProbeResult {
  const deadRes: HlsProbeResult = {
    url: url.trim(),
    ok: false,
    dead: true,
    error: error || '播放失败',
    latencyMs: -1,
    width: 0,
    height: 0,
    label: null,
    probedAt: Date.now(),
  };
  setCachedRouteProbe(siteKey, flag, url, deadRes);
  return deadRes;
}

export function normalizeEffectiveHeight(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 0;
  // 电影宽银幕 1920x800 按等效 16:9 高度归一为 1080
  return Math.max(height, Math.floor((width * 9) / 16));
}

export function heightToQualityLabel(height: number): string | null {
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

export function heightToQualityTier(height: number): number {
  if (height >= 2000) return 60; // 4K
  if (height >= 1350) return 50; // 2K
  if (height >= 980) return 40; // 1080P
  if (height >= 660) return 30; // 720P/HD
  if (height >= 460) return 15; // 标清
  if (height > 0) return 10; // 低清
  return 20;
}

export function isProbeableHlsUrl(url: string | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (typeof window !== 'undefined' && window.location.protocol === 'https:' && /^http:\/\//i.test(trimmed)) {
    return false;
  }
  const cleanPath = trimmed.split('?')[0].toLowerCase();
  return cleanPath.endsWith('.m3u8') || /[?&](?:type|format)=m3u8/i.test(trimmed);
}

// ============================================================
// M3U8 解析与最长正片块选取
// ============================================================

interface MediaSegRef {
  uri: string;
  keyLine: string;
  sequence: number;
}

function parseAttr(line: string, name: string): string {
  const m = new RegExp(`${name}=("[^"]*"|[^,]*)`, 'i').exec(line);
  return m ? m[1].replace(/^"|"$/g, '').trim() : '';
}

/** 从 HLS 媒体清单的所有 #EXTINF 累加总时长（秒） */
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
      if (blocks[blocks.length - 1].length > 0) {
        blocks.push([]);
      }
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

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, '').padStart(32, '0').slice(0, 32);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function seqToIv(seq: number): Uint8Array {
  const iv = new Uint8Array(16);
  let v = seq;
  for (let i = 15; i >= 8 && v > 0; i -= 1) {
    iv[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  return iv;
}

async function decryptAes128(
  data: Uint8Array,
  keyBytes: Uint8Array,
  ivBytes: Uint8Array,
): Promise<Uint8Array> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return data;
  const alignedLen = Math.floor(data.byteLength / 16) * 16;
  if (alignedLen < 16) return data;
  try {
    const keyBuf = new Uint8Array(keyBytes).buffer;
    const ivBuf = new Uint8Array(ivBytes).buffer;
    const cipherSlice = data.subarray(0, alignedLen);
    const cryptoKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, [
      'encrypt',
      'decrypt',
    ]);
    // 截断的 128KB 前缀末尾无合法 PKCS#7 填充：用末 16 字节密文作 IV 加密空块构造合法尾块，再一次性解密
    const lastBlock = new Uint8Array(cipherSlice.subarray(alignedLen - 16, alignedLen)).buffer;
    const padBlock = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-CBC', iv: lastBlock }, cryptoKey, new Uint8Array(0)),
    );
    const paddedCipher = new Uint8Array(alignedLen + padBlock.byteLength);
    paddedCipher.set(cipherSlice, 0);
    paddedCipher.set(padBlock, alignedLen);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: ivBuf },
      cryptoKey,
      paddedCipher.buffer,
    );
    return new Uint8Array(plain);
  } catch {
    return data;
  }
}

// ============================================================
// MPEG-TS 解复用 + H.264 / HEVC SPS 帧头解析
// ============================================================

function extractVideoEsFromTs(buf: Uint8Array): Uint8Array {
  // 找第一个 TS 同步字节 0x47
  let offset = -1;
  const maxScan = Math.min(buf.length - 376, 2048);
  for (let i = 0; i <= maxScan; i += 1) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) {
      offset = i;
      break;
    }
  }
  if (offset < 0) return buf; // 可能是裸 Annex-B 或 fMP4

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
      const afl = buf[payloadStart];
      payloadStart += 1 + afl;
    }
    if (payloadStart >= pos + 188) continue;

    // PAT (PID 0) -> 定位 PMT PID
    if (pid === 0 && pusi) {
      const pointer = buf[payloadStart];
      const sec = payloadStart + 1 + pointer;
      if (sec + 12 < pos + 188 && buf[sec] === 0x00) {
        const secLen = ((buf[sec + 1] & 0x0f) << 8) | buf[sec + 2];
        const secEnd = Math.min(pos + 188, sec + 3 + secLen - 4);
        for (let p = sec + 8; p + 4 <= secEnd; p += 4) {
          const progNum = (buf[p] << 8) | buf[p + 1];
          if (progNum !== 0) {
            pmtPid = ((buf[p + 2] & 0x1f) << 8) | buf[p + 3];
            break;
          }
        }
      }
      continue;
    }

    // PMT -> 识别 H.264 (0x1b) / HEVC (0x24) 视频 PID
    if (pid === pmtPid && pusi) {
      const pointer = buf[payloadStart];
      const sec = payloadStart + 1 + pointer;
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
          const pesHeaderLen = buf[dataStart + 8];
          dataStart += 9 + pesHeaderLen;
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
    if (i >= 2 && nal[i] === 0x03 && nal[i - 1] === 0x00 && nal[i - 2] === 0x00) {
      continue;
    }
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
  br.skipBits(16); // constraint flags + level_idc
  br.readUE(); // seq_parameter_set_id

  let chromaFormatIdc = 1;
  const highProfiles = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);
  if (highProfiles.has(profileIdc)) {
    chromaFormatIdc = br.readUE();
    if (chromaFormatIdc === 3) br.skipBits(1);
    br.readUE(); // bit_depth_luma_minus8
    br.readUE(); // bit_depth_chroma_minus8
    br.skipBits(1); // qpprime_y_zero_transform_bypass_flag
    const seqScalingMatrixPresent = br.readBits(1);
    if (seqScalingMatrixPresent) {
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

  br.readUE(); // log2_max_frame_num_minus4
  const picOrderCntType = br.readUE();
  if (picOrderCntType === 0) {
    br.readUE();
  } else if (picOrderCntType === 1) {
    br.skipBits(1);
    br.readSE();
    br.readSE();
    const numRef = br.readUE();
    for (let i = 0; i < numRef && br.bitsLeft() > 0; i += 1) {
      br.readSE();
    }
  }

  br.readUE(); // max_num_ref_frames
  br.skipBits(1); // gaps_in_frame_num_value_allowed_flag
  const picWidthInMbs = br.readUE() + 1;
  const picHeightInMapUnits = br.readUE() + 1;
  const frameMbsOnly = br.readBits(1);
  if (!frameMbsOnly) br.skipBits(1);
  br.skipBits(1); // direct_8x8_inference_flag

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

  const cropUnitX = chromaFormatIdc === 0 ? 1 : chromaFormatIdc === 3 ? 1 : 2;
  const cropUnitY = (chromaFormatIdc === 0 ? 1 : chromaFormatIdc === 1 ? 2 : 1) * (2 - frameMbsOnly);
  const width = picWidthInMbs * 16 - (cropLeft + cropRight) * cropUnitX;
  const height = (2 - frameMbsOnly) * picHeightInMapUnits * 16 - (cropTop + cropBottom) * cropUnitY;
  if (width >= 160 && width <= 7680 && height >= 120 && height <= 4320) {
    return [width, height];
  }
  return null;
}

function parseHevcSps(rawNal: Uint8Array): [number, number] | null {
  if (rawNal.length < 16) return null;
  const rbsp = removeEmulationPrevention(rawNal.subarray(2));
  const br = new BitReader(rbsp);
  br.skipBits(4); // sps_video_parameter_set_id
  const maxSubLayersMinus1 = br.readBits(3);
  br.skipBits(1); // sps_temporal_id_nesting_flag

  // profile_tier_level(1, maxSubLayersMinus1)
  br.skipBits(88); // general profile/tier/compat/constraint flags
  br.skipBits(8); // general_level_idc
  const subProfilePresent: number[] = [];
  const subLevelPresent: number[] = [];
  for (let i = 0; i < maxSubLayersMinus1; i += 1) {
    subProfilePresent.push(br.readBits(1));
    subLevelPresent.push(br.readBits(1));
  }
  if (maxSubLayersMinus1 > 0) {
    for (let i = maxSubLayersMinus1; i < 8; i += 1) {
      br.skipBits(2);
    }
  }
  for (let i = 0; i < maxSubLayersMinus1; i += 1) {
    if (subProfilePresent[i]) br.skipBits(88);
    if (subLevelPresent[i]) br.skipBits(8);
  }

  br.readUE(); // sps_seq_parameter_set_id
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
  if (width >= 160 && width <= 7680 && height >= 120 && height <= 4320) {
    return [width, height];
  }
  return null;
}

function parseResolutionFromVideoEs(es: Uint8Array): [number, number] | null {
  if (es.length < 12) return null;
  // 扫描 Annex-B start codes (0x000001 / 0x00000001)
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
    const avcType = nal[0] & 0x1f;
    if (avcType === 7) {
      const dims = parseH264Sps(nal);
      if (dims) return dims;
    }
    const hevcType = (nal[0] >> 1) & 0x3f;
    if (hevcType === 33) {
      const dims = parseHevcSps(nal);
      if (dims) return dims;
    }
  }
  return null;
}

async function fetchPartialBytes(url: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, {
    headers: { Range: `bytes=0-${maxBytes - 1}` },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (!res.ok || !res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const out = new Uint8Array(maxBytes);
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
  return out.subarray(0, offset);
}

/**
 * 对单条公网直链 M3U8 做浏览器端轻量实测（耗时 + 真实分辨率）。
 * 始终安全返回，不会抛出异常。
 */
export async function probeHlsStreamInBrowser(
  m3u8Url: string,
  timeoutMs = 5_500,
): Promise<HlsProbeResult> {
  const cached = getCachedHlsProbe(m3u8Url);
  if (cached) return cached;

  const existing = inFlightProbes.get(m3u8Url);
  if (existing) return existing;

  const work = (async (): Promise<HlsProbeResult> => {
    if (!isProbeableHlsUrl(m3u8Url)) {
      const skipped: HlsProbeResult = {
        url: m3u8Url,
        ok: false,
        latencyMs: -1,
        width: 0,
        height: 0,
        label: null,
        probedAt: Date.now(),
      };
      setCache(m3u8Url, skipped);
      return skipped;
    }

    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), timeoutMs);
    const t0 = performance.now();

    try {
      const res = await fetch(m3u8Url, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: ac.signal,
      });
      if (!res.ok) {
        const isDead = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410 || res.status >= 500;
        const fail: HlsProbeResult = {
          url: m3u8Url,
          ok: false,
          dead: isDead,
          httpStatus: res.status,
          error: `HTTP ${res.status}`,
          latencyMs: -1,
          width: 0,
          height: 0,
          label: null,
          probedAt: Date.now(),
        };
        setCache(m3u8Url, fail);
        return fail;
      }

      let text = await res.text();
      let baseUrl = res.url || m3u8Url;
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));

      if (!text.trimStart().startsWith('#EXTM3U')) {
        const fail: HlsProbeResult = {
          url: m3u8Url,
          ok: false,
          dead: true,
          httpStatus: res.status,
          error: '非有效 M3U8 清单',
          latencyMs: -1,
          width: 0,
          height: 0,
          label: null,
          probedAt: Date.now(),
        };
        setCache(m3u8Url, fail);
        return fail;
      }

      // 1) 主清单带 RESOLUTION=WxH 时直接出分辨率，顺便拉取子清单文本统计总时长（零视频字节）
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
              const subRes = await fetch(subUrl, {
                credentials: 'omit',
                referrerPolicy: 'no-referrer',
                signal: ac.signal,
              });
              if (subRes.ok) {
                durationSec = estimateHlsDurationSec(await subRes.text());
              }
            } catch {
              // ignore duration sub-playlist error
            }
          }
          const result: HlsProbeResult = {
            url: m3u8Url,
            ok: true,
            latencyMs,
            width: bestW,
            height: bestNorm,
            label: heightToQualityLabel(bestNorm),
            durationSec,
            probedAt: Date.now(),
          };
          setCache(m3u8Url, result);
          return result;
        }

        // 无 RESOLUTION 标签则跟进首个子清单
        if (subRef) {
          const subUrl = new URL(subRef, baseUrl).href;
          const subRes = await fetch(subUrl, {
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            signal: ac.signal,
          });
          if (subRes.ok) {
            text = await subRes.text();
            baseUrl = subRes.url || subUrl;
          }
        }
      }

      const durationSec = estimateHlsDurationSec(text);
      // 2) 拉取最长非广告块的首个分片前 128KB 并解析真实像素分辨率
      let width = 0;
      let normHeight = 0;
      const segs = pickMainContentSegments(text, 2);
      const keyCache = new Map<string, Uint8Array | null>();

      for (const seg of segs) {
        if (ac.signal.aborted) break;
        let keyBytes: Uint8Array | null = null;
        let ivBytes: Uint8Array | null = null;

        if (seg.keyLine) {
          const method = parseAttr(seg.keyLine, 'METHOD');
          if (/^AES-128$/i.test(method)) {
            const keyUriRaw = parseAttr(seg.keyLine, 'URI');
            if (!keyUriRaw) continue;
            const keyUrl = new URL(keyUriRaw, baseUrl).href;
            if (!keyCache.has(keyUrl)) {
              try {
                const kr = await fetch(keyUrl, {
                  credentials: 'omit',
                  referrerPolicy: 'no-referrer',
                  signal: ac.signal,
                });
                if (kr.ok) {
                  const kb = new Uint8Array(await kr.arrayBuffer());
                  keyCache.set(keyUrl, kb.length === 16 ? kb : null);
                } else {
                  keyCache.set(keyUrl, null);
                }
              } catch {
                keyCache.set(keyUrl, null);
              }
            }
            keyBytes = keyCache.get(keyUrl) ?? null;
            if (!keyBytes) continue;
            const ivRaw = parseAttr(seg.keyLine, 'IV');
            ivBytes = ivRaw ? hexToBytes(ivRaw) : seqToIv(seg.sequence);
          } else if (method && !/^NONE$/i.test(method)) {
            continue;
          }
        }

        try {
          const segUrl = new URL(seg.uri, baseUrl).href;
          let chunk = await fetchPartialBytes(segUrl, MAX_PROBE_BYTES, ac.signal);
          if (chunk.length < 188) continue;
          if (keyBytes && ivBytes) {
            chunk = await decryptAes128(chunk, keyBytes, ivBytes);
          }
          const es = extractVideoEsFromTs(chunk);
          const dims = parseResolutionFromVideoEs(es);
          if (dims) {
            width = dims[0];
            normHeight = normalizeEffectiveHeight(dims[0], dims[1]);
            break;
          }
        } catch {
          // 单个分片 CORS/网络受限时不影响记录 M3U8 延迟结果
        }
      }

      const result: HlsProbeResult = {
        url: m3u8Url,
        ok: true,
        latencyMs,
        width,
        height: normHeight,
        label: heightToQualityLabel(normHeight),
        durationSec,
        probedAt: Date.now(),
      };
      setCache(m3u8Url, result);
      return result;
    } catch {
      const fail: HlsProbeResult = {
        url: m3u8Url,
        ok: false,
        latencyMs: -1,
        width: 0,
        height: 0,
        label: null,
        probedAt: Date.now(),
      };
      setCache(m3u8Url, fail);
      return fail;
    } finally {
      window.clearTimeout(timer);
    }
  })().finally(() => {
    if (inFlightProbes.get(m3u8Url) === work) {
      inFlightProbes.delete(m3u8Url);
    }
  });

  inFlightProbes.set(m3u8Url, work);
  return work;
}
