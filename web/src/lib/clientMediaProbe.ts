import { isNativeShell, rewriteUrlForNativeShell } from './nativeShellBridge';
import {
  getCachedHlsProbe, heightToQualityLabel, isExternalProbeUrl, isProbeableHlsUrl,
  normalizeEffectiveHeight, probeHlsStreamInBrowser, readMediaBytes, setCachedHlsProbe, type HlsProbeResult,
} from './clientHlsProbe';

export interface ClientMediaFormatInfo {
  width?: number;
  height?: number;
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: string;
  fps?: number;
  bitDepth?: number;
  fileSizeBytes?: number;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i += 1) {
    const ch = bytes[i];
    if (ch >= 32 && ch <= 126) out += String.fromCharCode(ch);
  }
  return out;
}

function findAscii(bytes: Uint8Array, needle: string, from = 0): number {
  const nLen = needle.length;
  if (nLen === 0 || bytes.length < nLen) return -1;
  const first = needle.charCodeAt(0);
  outer: for (let i = from; i <= bytes.length - nLen; i += 1) {
    if (bytes[i] !== first) continue;
    for (let j = 1; j < nLen; j += 1) {
      if (bytes[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

function formatChannels(ch: number): string | undefined {
  if (!Number.isFinite(ch) || ch <= 0) return undefined;
  if (ch === 1) return '1.0';
  if (ch === 2) return '2.0';
  if (ch === 6) return '5.1';
  if (ch === 8) return '7.1';
  return `${ch}ch`;
}

/** 读取 EBML VINT（Matroska / WebM），返回数值与字节长度 */
function readEbmlVint(bytes: Uint8Array, offset: number, keepMarker = false): { val: number; len: number } | null {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let mask = 0x80;
  let len = 1;
  while (len <= 8 && (first & mask) === 0) {
    mask >>= 1;
    len += 1;
  }
  if (len > 8 || offset + len > bytes.length) return null;
  let val = keepMarker ? first : first & (mask - 1);
  for (let i = 1; i < len; i += 1) {
    val = val * 256 + bytes[offset + i];
  }
  return { val, len };
}

function readUintBE(bytes: Uint8Array, offset: number, len: number): number {
  let v = 0;
  const end = Math.min(bytes.length, offset + len);
  for (let i = offset; i < end; i += 1) {
    v = v * 256 + bytes[i];
  }
  return v;
}

function mapMkvVideoCodec(codecId: string): string | undefined {
  const u = codecId.toUpperCase();
  if (u.includes('HEVC') || u.includes('H265')) return 'HEVC';
  if (u.includes('AVC') || u.includes('H264')) return 'H.264';
  if (u.includes('AV1')) return 'AV1';
  if (u.includes('VP9')) return 'VP9';
  if (u.includes('VP8')) return 'VP8';
  if (u.includes('MPEG2')) return 'MPEG2';
  return undefined;
}

function mapMkvAudioCodec(codecId: string): string | undefined {
  const u = codecId.toUpperCase();
  if (u.includes('EAC3') || u.includes('E-AC-3')) return 'E-AC-3';
  if (u.includes('AC3')) return 'AC-3';
  if (u.includes('TRUEHD')) return 'TrueHD';
  if (u.includes('DTS')) return 'DTS';
  if (u.includes('FLAC')) return 'FLAC';
  if (u.includes('AAC')) return 'AAC';
  if (u.includes('OPUS')) return 'Opus';
  if (u.includes('VORBIS')) return 'Vorbis';
  if (u.includes('MPEG/L3')) return 'MP3';
  if (u.includes('PCM')) return 'PCM';
  return undefined;
}

/** 纯前端解析 Matroska / WebM 二进制头部（0 VPS 流量） */
function parseEbmlHeader(bytes: Uint8Array): ClientMediaFormatInfo {
  const info: ClientMediaFormatInfo = { container: 'MKV' };
  const textScan = readAscii(bytes, 0, Math.min(bytes.length, 4096));
  if (textScan.includes('webm')) {
    info.container = 'WebM';
  }

  // 直接遍历前 64KB 的 EBML 元素，提取 Tracks -> TrackEntry 里的 CodecID / DefaultDuration / Channels / BitsPerChannel
  const MASTER_IDS = new Set([
    0x1a45dfa3, // EBML
    0x18538067, // Segment
    0x1654ae6b, // Tracks
    0xae, // TrackEntry
    0xe0, // Video
    0xe1, // Audio
    0x55b0, // Colour
  ]);

  let currentTrackType = 0; // 1=video, 2=audio
  let currentDefaultDuration = 0;
  let currentAudioChannels = 0;

  const walk = (start: number, end: number, depth: number) => {
    if (depth > 8) return;
    let pos = start;
    while (pos < end - 2) {
      const idVint = readEbmlVint(bytes, pos, true);
      if (!idVint) break;
      const sizeVint = readEbmlVint(bytes, pos + idVint.len, false);
      if (!sizeVint) break;
      const dataStart = pos + idVint.len + sizeVint.len;
      // Unknown size (all 1s) -> clamp to end
      const isUnknownSize =
        sizeVint.len === 1
          ? sizeVint.val === 0x7f
          : sizeVint.len === 8
            ? sizeVint.val >= 0x00ffffffffffffff
            : false;
      const dataEnd = isUnknownSize ? end : Math.min(end, dataStart + sizeVint.val);
      if (dataStart > end) break;

      const id = idVint.val;
      if (id === 0xae) {
        // TrackEntry 开始，重置当前轨临时变量
        currentTrackType = 0;
        currentDefaultDuration = 0;
        currentAudioChannels = 0;
        walk(dataStart, dataEnd, depth + 1);
        if (currentTrackType === 1 && currentDefaultDuration > 0 && !info.fps) {
          const fps = Math.round((1e9 / currentDefaultDuration) * 100) / 100;
          if (fps >= 10 && fps <= 240) {
            info.fps = Math.abs(fps - Math.round(fps)) < 0.08 ? Math.round(fps) : fps;
          }
        }
        if (currentTrackType === 2 && currentAudioChannels > 0 && !info.audioChannels) {
          info.audioChannels = formatChannels(currentAudioChannels);
        }
      } else if (MASTER_IDS.has(id)) {
        walk(dataStart, dataEnd, depth + 1);
      } else if (id === 0x83) {
        // TrackType
        currentTrackType = readUintBE(bytes, dataStart, dataEnd - dataStart);
      } else if (id === 0x86) {
        // CodecID
        const codecId = readAscii(bytes, dataStart, dataEnd - dataStart).trim();
        if (codecId.startsWith('V_') && !info.videoCodec) {
          info.videoCodec = mapMkvVideoCodec(codecId);
        } else if (codecId.startsWith('A_') && !info.audioCodec) {
          info.audioCodec = mapMkvAudioCodec(codecId);
        }
      } else if (id === 0x23e383) {
        // DefaultDuration (ns)
        currentDefaultDuration = readUintBE(bytes, dataStart, dataEnd - dataStart);
      } else if (id === 0x9f) {
        // Channels
        currentAudioChannels = readUintBE(bytes, dataStart, dataEnd - dataStart);
      } else if (currentTrackType === 1 && (id === 0xb0 || id === 0xba)) {
        info[id === 0xb0 ? 'width' : 'height'] = readUintBE(bytes, dataStart, dataEnd - dataStart);
      } else if (id === 0x55b2 && !info.bitDepth) {
        // BitsPerChannel
        const bits = readUintBE(bytes, dataStart, dataEnd - dataStart);
        if (bits === 8 || bits === 10 || bits === 12) info.bitDepth = bits;
      }

      if (isUnknownSize) break;
      pos = dataEnd;
    }
  };

  walk(0, bytes.length, 0);

  // 如果 EBML 遍历提前截断，再扫一次明文 CodecID 兜底
  if (!info.videoCodec) {
    for (const [marker, label] of [
      ['V_MPEGH/ISO/HEVC', 'HEVC'],
      ['V_MPEG4/ISO/AVC', 'H.264'],
      ['V_AV1', 'AV1'],
      ['V_VP9', 'VP9'],
    ] as const) {
      if (findAscii(bytes, marker) >= 0) {
        info.videoCodec = label;
        break;
      }
    }
  }
  if (!info.audioCodec) {
    for (const [marker, label] of [
      ['A_TRUEHD', 'TrueHD'],
      ['A_DTS', 'DTS'],
      ['A_EAC3', 'E-AC-3'],
      ['A_AC3', 'AC-3'],
      ['A_FLAC', 'FLAC'],
      ['A_AAC', 'AAC'],
      ['A_OPUS', 'Opus'],
      ['A_MPEG/L3', 'MP3'],
    ] as const) {
      if (findAscii(bytes, marker) >= 0) {
        info.audioCodec = label;
        break;
      }
    }
  }

  return info;
}

/** 纯前端解析 MP4 / MOV（ISO BMFF）头部（0 VPS 流量） */
function parseMp4Header(bytes: Uint8Array): ClientMediaFormatInfo {
  const info: ClientMediaFormatInfo = { container: 'MP4' };
  const ftypIdx = findAscii(bytes, 'ftyp', 0);
  if (ftypIdx >= 0 && ftypIdx < 32) {
    const brand = readAscii(bytes, ftypIdx + 4, 4);
    if (brand.startsWith('qt')) info.container = 'MOV';
  }

  // 在 moov / stsd 区域内扫描标准编解码 FourCC
  const track = findAscii(bytes, 'tkhd');
  if (track >= 4) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const end = track - 4 + view.getUint32(track - 4);
    if (end >= track + 88 && end <= bytes.length) {
      info.width = view.getUint16(end - 8);
      info.height = view.getUint16(end - 4);
    }
  }
  const stsdIdx = findAscii(bytes, 'stsd', 0);
  const scanFrom = stsdIdx >= 0 ? Math.max(0, stsdIdx - 8) : 0;

  for (const [fourcc, label] of [
    ['dvh1', 'DV (HEVC)'],
    ['dvhe', 'DV (HEVC)'],
    ['hvc1', 'HEVC'],
    ['hev1', 'HEVC'],
    ['av01', 'AV1'],
    ['vp09', 'VP9'],
    ['avc1', 'H.264'],
    ['avc3', 'H.264'],
  ] as const) {
    if (findAscii(bytes, fourcc, scanFrom) >= 0) {
      info.videoCodec = label;
      break;
    }
  }

  for (const [fourcc, label] of [
    ['ec-3', 'E-AC-3'],
    ['ac-3', 'AC-3'],
    ['mlpa', 'TrueHD'],
    ['dtsc', 'DTS'],
    ['dtsh', 'DTS-HD'],
    ['fLaC', 'FLAC'],
    ['Opus', 'Opus'],
    ['mp4a', 'AAC'],
  ] as const) {
    if (findAscii(bytes, fourcc, scanFrom) >= 0) {
      info.audioCodec = label;
      break;
    }
  }

  return info;
}

/** 从文件名/集名中提取格式元信息作为零请求补充（如 H265 / 10bit / 60fps / FLAC / 6.8GB） */
export function parseFormatFromFileName(name?: string, formatHint?: string): ClientMediaFormatInfo {
  const info: ClientMediaFormatInfo = {};
  const text = `${name || ''} ${formatHint || ''}`;
  if (!text.trim()) return info;

  const lower = text.toLowerCase();
  if (/\.mkv\b|matroska/.test(lower)) info.container = 'MKV';
  else if (/\.mp4\b|\.m4v\b|video\/mp4/.test(lower)) info.container = 'MP4';
  else if (/\.webm\b/.test(lower)) info.container = 'WebM';
  else if (/\.m3u8\b|mpegurl|hls/.test(lower)) info.container = 'HLS';
  else if (/\.flv\b/.test(lower)) info.container = 'FLV';
  else if (/\.ts\b|mp2t/.test(lower)) info.container = 'TS';

  if (/杜比视界|\bdv\b|dolby\s*vision/i.test(text)) info.videoCodec = 'DV';
  else if (/hevc|h\.?265|x265/i.test(text)) info.videoCodec = 'HEVC';
  else if (/avc|h\.?264|x264/i.test(text)) info.videoCodec = 'H.264';
  else if (/\bav1\b/i.test(text)) info.videoCodec = 'AV1';
  else if (/\bvp9\b/i.test(text)) info.videoCodec = 'VP9';

  if (/truehd/i.test(text)) info.audioCodec = 'TrueHD';
  else if (/dts[-\s]?hd|dts/i.test(text)) info.audioCodec = 'DTS';
  else if (/e-?ac-?3|ddp|dd\+|atmos/i.test(text)) info.audioCodec = 'E-AC-3';
  else if (/\bac-?3\b|\bdd5\.1\b/i.test(text)) info.audioCodec = 'AC-3';
  else if (/\bflac\b/i.test(text)) info.audioCodec = 'FLAC';
  else if (/\baac\b/i.test(text)) info.audioCodec = 'AAC';
  else if (/\bopus\b/i.test(text)) info.audioCodec = 'Opus';

  const chMatch = text.match(/\b(7\.1|5\.1|2\.0)\b/);
  if (chMatch) info.audioChannels = chMatch[1];

  const fpsMatch = text.match(/\b(\d{2,3})\s*(?:fps|帧)\b/i);
  if (fpsMatch) {
    const fps = Number(fpsMatch[1]);
    if (fps >= 20 && fps <= 240) info.fps = fps;
  }

  const bitMatch = text.match(/\b(10|12)\s*bit\b/i);
  if (bitMatch) info.bitDepth = Number(bitMatch[1]);

  const sizeMatch = text.match(/(?:[\[【(（]\s*)?(\d+(?:\.\d+)?)\s*(GB|MB|TB)(?:\s*[\]】)）])?/i);
  if (sizeMatch) {
    const val = Number(sizeMatch[1]);
    const unit = sizeMatch[2].toUpperCase();
    if (Number.isFinite(val) && val > 0) {
      info.fileSizeBytes =
        unit === 'TB' ? val * 1024 ** 4 : unit === 'GB' ? val * 1024 ** 3 : val * 1024 ** 2;
    }
  }

  return info;
}

export function formatBytesShort(bytes?: number): string | undefined {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return undefined;
}

/**
 * 纯前端直连 CDN 拉取前 64KB（必要时补尾 128KB）解析真实容器与编码信息，
 * 不经过 VPS 服务器（0 VPS 流量）。
 */
export async function probeMediaHeaderInBrowser(
  url: string,
  signal?: AbortSignal,
  headers?: Record<string, string>,
  redirect: RequestRedirect = 'follow',
): Promise<ClientMediaFormatInfo | null> {
  if (!url || /^blob:/i.test(url)) return null;
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.m3u8') || clean.endsWith('.mpd')) {
    return { container: clean.endsWith('.m3u8') ? 'HLS' : 'DASH' };
  }

  try {
    const fetchUrl = isNativeShell()
      ? await rewriteUrlForNativeShell(url, headers)
      : url;
    if (signal?.aborted) return null;

    const res = await fetch(fetchUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-65535' },
      redirect,
      mode: 'cors',
      credentials: 'omit',
      signal,
    });
    if (!res.ok) {
      void res.body?.cancel();
      return null;
    }

    let totalSize: number | undefined;
    const contentRange = res.headers.get('content-range');
    if (contentRange) {
      const m = contentRange.match(/\/(\d+)$/);
      if (m) totalSize = Number(m[1]);
    }
    if (!totalSize) {
      const cl = res.headers.get('content-length');
      if (cl && res.status === 200) totalSize = Number(cl);
    }

    const buf = await readMediaBytes(res, 65536);
    if (buf.length < 16) return null;

    // 1. Matroska / WebM (magic: 1A 45 DF A3)
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      const mkv = parseEbmlHeader(buf);
      if (totalSize) mkv.fileSizeBytes = totalSize;
      return mkv;
    }

    // 2. MP4 / MOV (bytes 4..7 == 'ftyp')
    if (readAscii(buf, 4, 4) === 'ftyp') {
      let mp4 = parseMp4Header(buf);
      // 部分 MP4 的 moov 元数据在文件末尾，如果前 64KB 没读到编解码则补拉末尾 128KB
      if (!mp4.videoCodec && res.status === 206 && totalSize && totalSize > 131072) {
        try {
          const tailStart = Math.max(0, totalSize - 131072);
          const tailRes = await fetch(fetchUrl, {
            method: 'GET',
            headers: { Range: `bytes=${tailStart}-${totalSize - 1}` },
            redirect,
            mode: 'cors',
            credentials: 'omit',
            signal,
          });
          if (tailRes.status === 206) {
            const tailBuf = await readMediaBytes(tailRes, 131072);
            const tailParsed = parseMp4Header(tailBuf);
            mp4 = { ...mp4, ...tailParsed, container: mp4.container || tailParsed.container };
          } else {
            void tailRes.body?.cancel();
          }
        } catch {
          // ignore tail fetch error
        }
      }
      if (totalSize) mp4.fileSizeBytes = totalSize;
      return mp4;
    }

    // 3. FLV (magic: 'FLV')
    if (buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56) {
      return { container: 'FLV', ...(totalSize ? { fileSizeBytes: totalSize } : {}) };
    }

    // 4. HLS text manifest
    const headText = readAscii(buf, 0, 32).trimStart();
    if (headText.startsWith('#EXTM3U')) {
      return { container: 'HLS' };
    }

    return totalSize ? { fileSizeBytes: totalSize } : null;
  } catch {
    return null;
  }
}

export function canProbeRoute(url: string) {
  return (isProbeableHlsUrl(url) || /\.(?:mp4|mkv|webm|flv)$/i.test(url.split(/[?#]/, 1)[0])) &&
    isExternalProbeUrl(url);
}

const inFlightProbes = new Map<string, Promise<HlsProbeResult>>();

// 只在用户点「本机测速」后调用。不可直测的线路保留原有排序，不向 VPS 请求解析。
export async function probeRouteInBrowser(url: string, signal?: AbortSignal): Promise<HlsProbeResult> {
  const unavailable: HlsProbeResult = {
    url, ok: false, latencyMs: -1, width: 0, height: 0, label: null, probedAt: Date.now(),
  };
  if (signal?.aborted || !canProbeRoute(url)) return unavailable;
  const cached = getCachedHlsProbe(url) ?? inFlightProbes.get(url);
  if (cached) return cached;
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  const timeout = setTimeout(abort, 5500);
  signal?.addEventListener('abort', abort, { once: true });
  const task = (async (): Promise<HlsProbeResult> => {
    if (isProbeableHlsUrl(url)) return probeHlsStreamInBrowser(url, ctrl.signal);
    const start = performance.now();
    const info = await probeMediaHeaderInBrowser(url, ctrl.signal, undefined, 'error');
    if (!info?.container) return unavailable;
    const width = info.width ?? 0;
    const height = normalizeEffectiveHeight(width, info.height ?? 0);
    return {
      url, ok: true, width, height, label: heightToQualityLabel(height),
      container: info.container === 'MP4' ? 'mp4' : 'other', sizeBytes: info.fileSizeBytes,
      latencyMs: Math.max(1, Math.round(performance.now() - start)), probedAt: Date.now(),
    };
  })().catch(() => unavailable);
  inFlightProbes.set(url, task);
  try {
    const result = await task;
    if (!signal?.aborted) setCachedHlsProbe(url, result);
    return result;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    inFlightProbes.delete(url);
  }
}
