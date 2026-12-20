import zlib from 'node:zlib';
import { getBilibiliDanmuConfig } from './bilibili.js';
import { getDouyinDanmuConfig } from './douyin.js';
import { getDouyuDanmuConfig } from './douyu.js';
import {
  buildSingleEmojiSegment,
  normalizeDouyinRtfSegments,
  parseBilibiliDanmakuSegments,
  parseDouyinTextSegments,
  parseDouyuSegments,
  parseHuyaSegments,
  warmupDouyinEmojis,
  warmupDouyuEmojis,
} from './emoji.js';
import { getHuyaDanmuConfig } from './huya.js';
import type { LiveDanmakuEvent, LiveDanmakuSegment, WebLivePlatform } from './types.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_PACKET_BYTES = 4 * 1024 * 1024;

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function normalizeColor(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff) {
    return `#${value.toString(16).padStart(6, '0')}`;
  }
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
    return value.toLowerCase();
  }
  return undefined;
}

// ==================== Bilibili Protocol ====================
function biliPacket(op: number, body: string | Record<string, unknown> = ''): Uint8Array {
  const data = encoder.encode(typeof body === 'string' ? body : JSON.stringify(body));
  const out = new Uint8Array(16 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length);
  view.setUint16(4, 16);
  view.setUint16(6, 1);
  view.setUint32(8, op);
  view.setUint32(12, 1);
  out.set(data, 16);
  return out;
}

function decodeBiliPackets(buf: Uint8Array, depth = 0): Array<{ op: number; body: Record<string, unknown> | null }> {
  if (depth > 4 || buf.byteLength > MAX_PACKET_BYTES) return [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: Array<{ op: number; body: Record<string, unknown> | null }> = [];
  for (let i = 0; i + 16 <= buf.length; ) {
    const n = view.getUint32(i);
    const h = view.getUint16(i + 4);
    const ver = view.getUint16(i + 6);
    const op = view.getUint32(i + 8);
    if (n < 16 || h < 16 || h > n || i + n > buf.length) break;
    const body = buf.subarray(i + h, i + n);
    if (ver === 2) {
      try {
        const inflated = zlib.inflateSync(body);
        out.push(...decodeBiliPackets(new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength), depth + 1));
      } catch {
        // ignore bad deflate frame
      }
    } else if (ver === 3) {
      try {
        const brotli = zlib.brotliDecompressSync(body);
        out.push(...decodeBiliPackets(new Uint8Array(brotli.buffer, brotli.byteOffset, brotli.byteLength), depth + 1));
      } catch {
        // ignore bad brotli frame
      }
    } else if (op === 3) {
      out.push({ op, body: null });
    } else if (op === 5 || op === 8) {
      try {
        out.push({ op, body: JSON.parse(decoder.decode(body)) as Record<string, unknown> });
      } catch {
        // ignore non-json frame
      }
    }
    i += n;
  }
  return out;
}

function normalizeBiliMessage(body: Record<string, unknown>, roomId: string): LiveDanmakuEvent | null {
  if (typeof body.cmd !== 'string') return null;
  const cmd = body.cmd.split(':')[0];
  const now = Date.now();
  if (cmd === 'DANMU_MSG' && Array.isArray(body.info)) {
    const info = body.info as unknown[];
    const text = String(info[1] || '').trim().slice(0, 500);
    if (!text) return null;
    const meta0 = Array.isArray(info[0]) ? info[0] : [];
    const meta2 = Array.isArray(info[2]) ? info[2] : [];
    const segments = parseBilibiliDanmakuSegments(text, meta0);
    return {
      type: 'message',
      platform: 'bilibili',
      roomId,
      user: String(meta2[1] || '观众').slice(0, 64),
      uid: String(meta2[0] || ''),
      text,
      ...(segments ? { segments } : {}),
      color: normalizeColor(meta0[3]),
      receivedAt: now,
    };
  }
  if (cmd === 'SUPER_CHAT_MESSAGE' && body.data && typeof body.data === 'object') {
    const d = body.data as Record<string, unknown>;
    const userInfo = (d.user_info as Record<string, unknown>) || {};
    const text = String(d.message || '').trim().slice(0, 500);
    if (!text) return null;
    const duration = Math.max(10, Math.min(7200, Number(d.time) || 60));
    const endTimeSec = Number(d.end_time) || 0;
    const expiresAt =
      endTimeSec > 1_000_000_000
        ? Math.max(now + 10_000, Math.min(now + 7200_000, endTimeSec * 1000))
        : now + duration * 1000;
    const face = typeof userInfo.face === 'string' ? userInfo.face.trim() : '';
    return {
      type: 'superchat',
      platform: 'bilibili',
      roomId,
      id: String(d.id ?? `${now}_${Math.random().toString(36).slice(2, 7)}`),
      user: String(userInfo.uname || '观众').slice(0, 64),
      uid: String(d.uid || userInfo.uid || ''),
      ...(face ? { avatar: face } : {}),
      text,
      color: normalizeColor(d.background_bottom_color) || normalizeColor(d.background_color),
      bgColor: normalizeColor(d.background_color),
      price: Number(d.price) || 0,
      duration,
      expiresAt,
      scLabel: '醒目留言',
      receivedAt: now,
    };
  }
  if (cmd === 'SUPER_CHAT_MESSAGE_DELETE' && body.data && typeof body.data === 'object') {
    const d = body.data as Record<string, unknown>;
    const ids = Array.isArray(d.ids)
      ? d.ids.map(x => String(x || '').trim()).filter(Boolean)
      : [];
    if (ids.length === 0) return null;
    return {
      type: 'superchat_delete',
      platform: 'bilibili',
      roomId,
      deleteIds: ids,
      text: '',
      receivedAt: now,
    };
  }
  return null;
}

export { normalizeBiliMessage };

// ==================== Douyu Protocol ====================
function douyuPacket(fields: Record<string, string>): Uint8Array {
  const esc = (x: string) => x.replaceAll('@', '@A').replaceAll('/', '@S');
  const text = Object.entries(fields)
    .map(([k, v]) => `${esc(k)}@=${esc(v)}/`)
    .join('');
  const b = encoder.encode(text);
  const out = new Uint8Array(b.length + 13);
  const v = new DataView(out.buffer);
  v.setUint32(0, b.length + 9, true);
  v.setUint32(4, b.length + 9, true);
  v.setUint16(8, 689, true);
  out.set(b, 12);
  return out;
}

class DouyuDecoder {
  private pending = new Uint8Array();

  read(chunk: Uint8Array): Array<Record<string, string>> {
    const b = concatBytes([this.pending, chunk]);
    if (b.length > MAX_PACKET_BYTES) {
      this.pending = new Uint8Array();
      return [];
    }
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out: Array<Record<string, string>> = [];
    let i = 0;
    while (b.length - i >= 12) {
      const n = v.getUint32(i, true);
      if (n < 9 || n > MAX_PACKET_BYTES || n !== v.getUint32(i + 4, true)) {
        this.pending = new Uint8Array();
        return out;
      }
      if (i + n + 4 > b.length) break;
      const obj: Record<string, string> = {};
      const bodyStr = decoder.decode(b.subarray(i + 12, i + n + 3));
      for (const part of bodyStr.split('/')) {
        const at = part.indexOf('@=');
        if (at < 0) continue;
        const un = (s: string) => s.replaceAll('@S', '/').replaceAll('@A', '@');
        obj[un(part.slice(0, at))] = un(part.slice(at + 2));
      }
      out.push(obj);
      i += n + 4;
    }
    this.pending = b.slice(i);
    return out;
  }
}

const DOUYU_COLORS = ['#ff0000', '#1e87f0', '#7ac84b', '#ff7f00', '#9b39f4', '#ff69b4'];

function parseDouyuSttString(raw: string): Record<string, string> {
  const obj: Record<string, string> = {};
  if (!raw) return obj;
  const un = (s: string) => s.replaceAll('@S', '/').replaceAll('@A', '@');
  for (const part of raw.split('/')) {
    const at = part.indexOf('@=');
    if (at < 0) continue;
    obj[un(part.slice(0, at))] = un(part.slice(at + 2));
  }
  return obj;
}

export function normalizeDouyuItem(
  item: Record<string, string>,
  roomId: string,
  cfgRoomId = roomId,
  now = Date.now(),
): LiveDanmakuEvent | null {
  if (item.type === 'chatmsg') {
    const text = String(item.txt || '').trim().slice(0, 500);
    if (!text) return null;
    const colIdx = Number(item.col);
    const gag = Number(item.gag) || 0;
    const segments = parseDouyuSegments(cfgRoomId, text, gag);
    return {
      type: 'message',
      platform: 'douyu',
      roomId,
      id: item.cid || '',
      user: String(item.nn || '观众').slice(0, 64),
      uid: String(item.uid || ''),
      text,
      ...(segments ? { segments } : {}),
      color: colIdx >= 1 && colIdx <= 6 ? DOUYU_COLORS[colIdx - 1] : undefined,
      receivedAt: now,
    };
  }

  // 斗鱼醒目留言（comm_chatmsg）：cprice 单位通常为“分”，cet 为持续秒数或结束时间戳；0 元多为开箱系统通知，需过滤
  if (item.type === 'comm_chatmsg') {
    const nested = item.chatmsg ? parseDouyuSttString(item.chatmsg) : {};
    const text = String(item.txt || item.content || nested.txt || '').trim().slice(0, 500);
    if (!text) return null;

    const rawCprice = Number(item.cprice ?? nested.cprice ?? 0);
    const rawPrice = Number(item.price ?? nested.price ?? 0);
    const priceYuan =
      rawCprice > 0
        ? Math.round((rawCprice / 100) * 100) / 100
        : rawPrice > 0
          ? rawPrice
          : 0;

    const rawCet = Number(item.cet ?? item.cdur ?? nested.cet ?? 0);
    let duration = 0;
    if (rawCet > 1_000_000_000) {
      duration = Math.max(0, Math.round(rawCet - now / 1000));
    } else if (rawCet > 0) {
      duration = Math.round(rawCet);
    }

    // 仅将真正付费且有停留时长的醒目留言识别为 SC，避免 0 元开箱通知误入
    if (priceYuan <= 0 || duration <= 0) return null;
    const clampedDur = Math.max(15, Math.min(3600, duration));
    const gag = Number(item.gag ?? nested.gag) || 0;
    const segments = parseDouyuSegments(cfgRoomId, text, gag);
    const user = String(item.nn || nested.nn || item.snick || '观众').slice(0, 64);
    const uid = String(item.uid || nested.uid || '');
    const id = String(item.cid || nested.cid || item.scid || `dy_sc_${now}_${Math.random().toString(36).slice(2, 6)}`);

    return {
      type: 'superchat',
      platform: 'douyu',
      roomId,
      id,
      user,
      uid,
      text,
      ...(segments ? { segments } : {}),
      price: priceYuan,
      duration: clampedDur,
      expiresAt: now + clampedDur * 1000,
      scLabel: '醒目留言',
      receivedAt: now,
    };
  }

  // 斗鱼超级弹幕（ssd / super_chat）
  if (item.type === 'ssd' || item.type === 'super_chat') {
    const text = String(item.content || item.txt || '').trim().slice(0, 500);
    if (!text) return null;
    // 跳过全站跳转推广类广告（存在跳转房间 trid 且与当前房不同且无发送者昵称）
    if (item.trid && item.trid !== cfgRoomId && !item.nn && !item.snick) {
      return null;
    }
    const rawCprice = Number(item.cprice || 0);
    const rawPrice = Number(item.price || 0);
    const priceYuan =
      rawCprice > 0
        ? Math.round((rawCprice / 100) * 100) / 100
        : rawPrice > 0
          ? rawPrice
          : 0;
    const duration = Math.max(20, Math.min(600, Number(item.cet || item.duration) || 45));
    const segments = parseDouyuSegments(cfgRoomId, text, 0);
    return {
      type: 'superchat',
      platform: 'douyu',
      roomId,
      id: String(item.sdid || item.cid || `dy_ssd_${now}_${Math.random().toString(36).slice(2, 6)}`),
      user: String(item.nn || item.snick || '超级弹幕').slice(0, 64),
      uid: String(item.uid || ''),
      text,
      ...(segments ? { segments } : {}),
      ...(priceYuan > 0 ? { price: priceYuan } : {}),
      duration,
      expiresAt: now + duration * 1000,
      scLabel: '超级弹幕',
      scPriority: 15,
      receivedAt: now,
    };
  }

  return null;
}

// ==================== Douyin Protobuf Protocol ====================
function pbEncodeVarint(value: bigint): Uint8Array {
  let n = value < 0n ? 0n : value;
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return Uint8Array.from(out);
}

function pbEncodeFieldVarint(field: number, value: bigint): Uint8Array {
  const tag = pbEncodeVarint(BigInt((field << 3) | 0));
  return concatBytes([tag, pbEncodeVarint(value)]);
}

function pbEncodeFieldBytes(field: number, bytes: Uint8Array): Uint8Array {
  const tag = pbEncodeVarint(BigInt((field << 3) | 2));
  const len = pbEncodeVarint(BigInt(bytes.length));
  return concatBytes([tag, len, bytes]);
}

function pbEncodeDouyinPushFrame(opts: {
  logId?: bigint;
  payloadType: string;
  payload?: Uint8Array;
}): Uint8Array {
  const parts: Uint8Array[] = [];
  if (opts.logId !== undefined && opts.logId > 0n) {
    parts.push(pbEncodeFieldVarint(2, opts.logId));
  }
  if (opts.payloadType) {
    parts.push(pbEncodeFieldBytes(7, encoder.encode(opts.payloadType)));
  }
  if (opts.payload && opts.payload.length > 0) {
    parts.push(pbEncodeFieldBytes(8, opts.payload));
  }
  return concatBytes(parts);
}

interface PbField {
  field: number;
  wireType: number;
  varint?: bigint;
  bytes?: Uint8Array;
}

function pbDecodeFields(buf: Uint8Array): PbField[] {
  if (buf.length > MAX_PACKET_BYTES) return [];
  const fields: PbField[] = [];
  let i = 0;

  const readVarint = (): bigint | null => {
    let result = 0n;
    let shift = 0n;
    while (i < buf.length && shift <= 63n) {
      const byte = buf[i++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
    }
    return null;
  };

  while (i < buf.length) {
    const tag = readVarint();
    if (tag === null || tag <= 0n) break;
    const field = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      const val = readVarint();
      if (val === null) break;
      fields.push({ field, wireType, varint: val });
    } else if (wireType === 1) {
      if (i + 8 > buf.length) break;
      i += 8;
    } else if (wireType === 2) {
      const lenBig = readVarint();
      if (lenBig === null || lenBig < 0n) break;
      const len = Number(lenBig);
      if (!Number.isSafeInteger(len) || i + len > buf.length) break;
      fields.push({ field, wireType, bytes: buf.subarray(i, i + len) });
      i += len;
    } else if (wireType === 5) {
      if (i + 4 > buf.length) break;
      i += 4;
    } else {
      break;
    }
  }
  return fields;
}

function decodeDouyinPushFrame(buf: Uint8Array): {
  logId: bigint;
  payloadType: string;
  payload: Uint8Array;
  gzipped: boolean;
} {
  let logId = 0n;
  let payloadType = '';
  let payload: Uint8Array = new Uint8Array();
  let gzipped = false;

  for (const f of pbDecodeFields(buf)) {
    if (f.field === 2 && f.varint !== undefined) {
      logId = f.varint;
    } else if (f.field === 5 && f.bytes) {
      let key = '';
      let val = '';
      for (const hf of pbDecodeFields(f.bytes)) {
        if (hf.field === 1 && hf.bytes) key = decoder.decode(hf.bytes);
        else if (hf.field === 2 && hf.bytes) val = decoder.decode(hf.bytes);
      }
      if (key === 'compress_type' && val === 'gzip') {
        gzipped = true;
      }
    } else if (f.field === 7 && f.bytes) {
      payloadType = decoder.decode(f.bytes);
    } else if (f.field === 8 && f.bytes) {
      payload = f.bytes;
    }
  }

  if (!gzipped && payload.length >= 2 && payload[0] === 0x1f && payload[1] === 0x8b) {
    gzipped = true;
  }

  return { logId, payloadType, payload, gzipped };
}

function decodeDouyinResponse(buf: Uint8Array): {
  messages: Array<{ method: string; payload: Uint8Array; msgId: string }>;
  internalExt: string;
  needAck: boolean;
} {
  const messages: Array<{ method: string; payload: Uint8Array; msgId: string }> = [];
  let internalExt = '';
  let needAck = false;

  for (const f of pbDecodeFields(buf)) {
    if (f.field === 1 && f.bytes) {
      let method = '';
      let payload: Uint8Array = new Uint8Array();
      let msgId = '';
      for (const mf of pbDecodeFields(f.bytes)) {
        if (mf.field === 1 && mf.bytes) method = decoder.decode(mf.bytes);
        else if (mf.field === 2 && mf.bytes) payload = mf.bytes;
        else if (mf.field === 3 && mf.varint !== undefined) msgId = mf.varint.toString();
      }
      if (method && payload.length > 0) {
        messages.push({ method, payload, msgId });
      }
    } else if (f.field === 5 && f.bytes) {
      internalExt = decoder.decode(f.bytes);
    } else if (f.field === 9 && f.varint !== undefined) {
      needAck = f.varint !== 0n;
    }
  }

  return { messages, internalExt, needAck };
}

function decodeDouyinImage(buf: Uint8Array): {
  url: string;
  width?: number;
  height?: number;
} | null {
  let url = '';
  let height: number | undefined;
  let width: number | undefined;
  for (const f of pbDecodeFields(buf)) {
    if (f.field === 1 && f.bytes && !url) {
      const candidate = decoder.decode(f.bytes).trim();
      if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
        url = candidate;
      }
    } else if (f.field === 3 && f.varint !== undefined) {
      height = Number(f.varint) || undefined;
    } else if (f.field === 4 && f.varint !== undefined) {
      width = Number(f.varint) || undefined;
    }
  }
  return url ? { url, width, height } : null;
}

function decodeDouyinTextPieces(
  buf: Uint8Array,
  isBig = false,
): Array<
  | { type: 'text'; text: string }
  | { type: 'image'; alt: string; url: string; width?: number; height?: number; isBig?: boolean }
> {
  const pieces: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; alt: string; url: string; width?: number; height?: number; isBig?: boolean }
  > = [];

  for (const tf of pbDecodeFields(buf)) {
    if (tf.field !== 4 || !tf.bytes) continue;
    let pieceText = '';
    let pieceImg: { url: string; width?: number; height?: number } | null = null;
    for (const pf of pbDecodeFields(tf.bytes)) {
      if ((pf.field === 3 || pf.field === 11) && pf.bytes && !pieceText) {
        pieceText = decoder.decode(pf.bytes);
      } else if (pf.field === 8 && pf.bytes) {
        for (const imf of pbDecodeFields(pf.bytes)) {
          if (imf.field === 1 && imf.bytes) {
            pieceImg = decodeDouyinImage(imf.bytes);
            break;
          }
        }
      }
    }
    if (pieceImg) {
      pieces.push({
        type: 'image',
        alt: pieceText || '[表情]',
        url: pieceImg.url,
        width: pieceImg.width,
        height: pieceImg.height,
        isBig,
      });
    } else if (pieceText) {
      pieces.push({ type: 'text', text: pieceText });
    }
  }

  return pieces;
}

function decodeDouyinUser(buf: Uint8Array): { user: string; uid: string } {
  let user = '观众';
  let uid = '';
  for (const uf of pbDecodeFields(buf)) {
    if (uf.field === 1 && uf.varint !== undefined) {
      uid = uf.varint.toString();
    } else if (uf.field === 3 && uf.bytes) {
      const nick = decoder.decode(uf.bytes).trim();
      if (nick) user = nick.slice(0, 64);
    }
  }
  return { user, uid };
}

function decodeDouyinChatMessage(buf: Uint8Array): {
  user: string;
  uid: string;
  text: string;
  segments?: LiveDanmakuSegment[];
  color?: string;
} | null {
  let user = '观众';
  let uid = '';
  let text = '';
  let color: string | undefined;
  let rtfBytes: Uint8Array | null = null;

  for (const f of pbDecodeFields(buf)) {
    if (f.field === 2 && f.bytes) {
      const u = decodeDouyinUser(f.bytes);
      user = u.user;
      uid = u.uid;
    } else if (f.field === 3 && f.bytes) {
      text = decoder.decode(f.bytes).trim().slice(0, 500);
    } else if (f.field === 6 && f.bytes) {
      color = normalizeColor(decoder.decode(f.bytes).trim());
    } else if (f.field === 22 && f.bytes) {
      rtfBytes = f.bytes;
    }
  }

  let segments: LiveDanmakuSegment[] | undefined;
  if (rtfBytes) {
    const pieces = decodeDouyinTextPieces(rtfBytes, false);
    const hasImg = pieces.some(p => p.type === 'image');
    if (hasImg) {
      segments = normalizeDouyinRtfSegments(pieces);
      if (!text) {
        text = pieces
          .map(p => (p.type === 'text' ? p.text : p.alt))
          .join('')
          .trim()
          .slice(0, 500);
      }
    }
  }

  if (!text) return null;
  if (!segments) {
    segments = parseDouyinTextSegments(text);
  }
  return { user, uid, text, segments, color };
}

function decodeDouyinEmojiChatMessage(buf: Uint8Array): {
  user: string;
  uid: string;
  text: string;
  segments?: LiveDanmakuSegment[];
} | null {
  let user = '观众';
  let uid = '';
  let defaultContent = '';
  let emojiTextBytes: Uint8Array | null = null;

  for (const f of pbDecodeFields(buf)) {
    if (f.field === 2 && f.bytes) {
      const u = decodeDouyinUser(f.bytes);
      user = u.user;
      uid = u.uid;
    } else if (f.field === 4 && f.bytes) {
      emojiTextBytes = f.bytes;
    } else if (f.field === 5 && f.bytes) {
      defaultContent = decoder.decode(f.bytes).trim().slice(0, 120);
    }
  }

  let segments: LiveDanmakuSegment[] | undefined;
  if (emojiTextBytes) {
    const pieces = decodeDouyinTextPieces(emojiTextBytes, true);
    const firstImg = pieces.find(p => p.type === 'image');
    if (firstImg && firstImg.type === 'image') {
      const alt = defaultContent || firstImg.alt || '[表情]';
      segments = buildSingleEmojiSegment(alt, firstImg.url, {
        width: firstImg.width,
        height: firstImg.height,
        isBig: true,
      });
      if (!defaultContent) defaultContent = alt;
    }
  }

  const text = defaultContent || (segments ? '[表情]' : '');
  if (!text) return null;
  if (!segments) {
    segments = parseDouyinTextSegments(text);
  }
  return { user, uid, text, segments };
}

export function decodeDouyinScreenChatMessage(
  buf: Uint8Array,
  isPrivilege = false,
): {
  user: string;
  uid: string;
  text: string;
  segments?: LiveDanmakuSegment[];
  color?: string;
  priority: number;
  duration: number;
  scLabel: string;
} | null {
  let user = '观众';
  let uid = '';
  let text = '';
  let color: string | undefined;
  let priority = isPrivilege ? 25 : 10;
  let rtfBytes: Uint8Array | null = null;

  for (const f of pbDecodeFields(buf)) {
    if (f.field === 2 && f.bytes) {
      const u = decodeDouyinUser(f.bytes);
      user = u.user;
      uid = u.uid;
    } else if (f.field === 3 && f.bytes) {
      text = decoder.decode(f.bytes).trim().slice(0, 500);
    } else if (f.field === 4 && f.varint !== undefined) {
      const val = Number(f.varint);
      if (Number.isFinite(val) && val > 0) {
        priority = isPrivilege ? Math.max(25, Math.min(100, val + 20)) : Math.max(10, Math.min(50, val));
      }
    } else if (f.field === 6 && f.bytes) {
      const candidate = decoder.decode(f.bytes).trim();
      const normalized = normalizeColor(candidate);
      if (normalized) color = normalized;
    } else if ((f.field === 12 || f.field === 22) && f.bytes && !rtfBytes) {
      rtfBytes = f.bytes;
    }
  }

  let segments: LiveDanmakuSegment[] | undefined;
  if (rtfBytes) {
    const pieces = decodeDouyinTextPieces(rtfBytes, false);
    if (pieces.some(p => p.type === 'image')) {
      segments = normalizeDouyinRtfSegments(pieces);
      if (!text) {
        text = pieces
          .map(p => (p.type === 'text' ? p.text : p.alt))
          .join('')
          .trim()
          .slice(0, 500);
      }
    }
  }

  if (!text) return null;
  if (!segments) {
    segments = parseDouyinTextSegments(text);
  }
  return {
    user,
    uid,
    text,
    segments,
    color,
    priority,
    duration: isPrivilege ? 45 : 30,
    scLabel: isPrivilege ? '特权飘屏' : '飘屏',
  };
}

type NodeWebSocketCtor = new (
  url: string,
  init?: { headers?: Record<string, string> },
) => WebSocket;

// ==================== Huya Tars Protocol ====================
class TarsWriter {
  private parts: Uint8Array[] = [];

  head(tag: number, type: number): this {
    this.parts.push(Uint8Array.from(tag < 15 ? [tag * 16 + type] : [240 + type, tag]));
    return this;
  }

  int(tag: number, value: string | number | bigint): this {
    const n = BigInt(value || 0);
    if (n === 0n) return this.head(tag, 12);
    const size =
      n >= -128n && n <= 127n
        ? 1
        : n >= -32768n && n <= 32767n
          ? 2
          : n >= -2147483648n && n <= 2147483647n
            ? 4
            : 8;
    const b = new Uint8Array(size);
    const v = new DataView(b.buffer);
    this.head(tag, { 1: 0, 2: 1, 4: 2, 8: 3 }[size] as number);
    if (size === 8) v.setBigInt64(0, n);
    else if (size === 4) v.setInt32(0, Number(n));
    else if (size === 2) v.setInt16(0, Number(n));
    else v.setInt8(0, Number(n));
    this.parts.push(b);
    return this;
  }

  string(tag: number, text: string): this {
    const b = encoder.encode(text);
    this.head(tag, b.length < 256 ? 6 : 7);
    const len = new Uint8Array(b.length < 256 ? 1 : 4);
    const v = new DataView(len.buffer);
    if (len.length === 1) len[0] = b.length;
    else v.setUint32(0, b.length);
    this.parts.push(len, b);
    return this;
  }

  data(tag: number, bytes: Uint8Array): this {
    this.head(tag, 13).head(0, 0).int(0, bytes.length);
    this.parts.push(bytes);
    return this;
  }

  struct(tag: number, innerBytes: Uint8Array): this {
    this.head(tag, 10);
    this.parts.push(innerBytes);
    this.head(0, 11);
    return this;
  }

  stringList(tag: number, items: string[]): this {
    this.head(tag, 9).int(0, items.length);
    for (const item of items) {
      this.string(0, item);
    }
    return this;
  }

  mapStringBytes(tag: number, entries: Array<[string, Uint8Array]>): this {
    this.head(tag, 8).int(0, entries.length);
    for (const [k, bytes] of entries) {
      this.string(0, k);
      this.data(1, bytes);
    }
    return this;
  }

  mapStringString(tag: number, entries: Array<[string, string]>): this {
    this.head(tag, 8).int(0, entries.length);
    for (const [k, val] of entries) {
      this.string(0, k);
      this.string(1, val);
    }
    return this;
  }

  finish(): Uint8Array {
    return concatBytes(this.parts);
  }
}

function decodeTars(b: Uint8Array): Record<number, unknown> {
  if (b.length > MAX_PACKET_BYTES) return {};
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 0;
  let nodes = 0;

  const need = (n: number) => {
    if (n < 0 || i + n > b.length) throw new Error('Tars truncated');
  };
  const head = () => {
    need(1);
    const x = b[i++];
    let tag = x >> 4;
    if (tag === 15) {
      need(1);
      tag = b[i++];
    }
    return { tag, type: x & 15 };
  };
  const count = (depth: number): number => {
    const n = Number(read(head().type, depth));
    if (!Number.isInteger(n) || n < 0 || n > 100000) throw new Error('Tars length invalid');
    return n;
  };

  function read(type: number, depth: number): unknown {
    if (depth > 20 || ++nodes > 100000) throw new Error('Tars overflow');
    let n: number;
    let x: unknown;
    switch (type) {
      case 12:
        return 0;
      case 0:
        need(1);
        return v.getInt8(i++);
      case 1:
        need(2);
        x = v.getInt16(i);
        i += 2;
        return x;
      case 2:
        need(4);
        x = v.getInt32(i);
        i += 4;
        return x;
      case 3:
        need(8);
        x = v.getBigInt64(i).toString();
        i += 8;
        return x;
      case 4:
        need(4);
        x = v.getFloat32(i);
        i += 4;
        return x;
      case 5:
        need(8);
        x = v.getFloat64(i);
        i += 8;
        return x;
      case 6:
        need(1);
        n = b[i++];
        need(n);
        x = decoder.decode(b.subarray(i, i + n));
        i += n;
        return x;
      case 7:
        need(4);
        n = v.getUint32(i);
        i += 4;
        need(n);
        x = decoder.decode(b.subarray(i, i + n));
        i += n;
        return x;
      case 13:
        if (head().type !== 0) throw new Error('Tars bytes type invalid');
        n = count(depth + 1);
        need(n);
        x = b.slice(i, i + n);
        i += n;
        return x;
      case 9: {
        n = count(depth + 1);
        const arr: unknown[] = [];
        for (let k = 0; k < n; k++) arr.push(read(head().type, depth + 1));
        return arr;
      }
      case 8: {
        n = count(depth + 1);
        const pairs: unknown[] = [];
        for (let k = 0; k < n; k++) pairs.push([read(head().type, depth + 1), read(head().type, depth + 1)]);
        return pairs;
      }
      case 10:
        return fields(depth + 1, true);
      default:
        throw new Error('Tars unknown type');
    }
  }

  function fields(depth: number, struct = false): Record<number, unknown> {
    const out: Record<number, unknown> = {};
    while (i < b.length) {
      const h = head();
      if (h.type === 11) {
        if (!struct) throw new Error('Tars bad struct end');
        return out;
      }
      out[h.tag] = read(h.type, depth);
    }
    return out;
  }

  return fields(0);
}

const HUYA_HYSDK_UA =
  'HYSDK(Windows,30000002)_APP(pc_exe&7100004&official)_SDK(trans&2.40.0.6448)';
const HUYA_HEADLINE_SC_REGEX = /\(来自.+?上头条\)/;
const HUYA_SC_RETRY_DELAYS_MS = [0, 600, 1800, 4000] as const;

function huyaRegisterGroupPacket(tid: string): Uint8Array {
  const group = new TarsWriter()
    .stringList(0, [`live:${tid}`, `chat:${tid}`])
    .string(1, '')
    .finish();
  return new TarsWriter().int(0, 16).data(1, group).finish();
}

const HUYA_HEARTBEAT_V2 = new TarsWriter().int(0, 20).data(1, new Uint8Array(0)).finish();

function extractHuyaPushEntries(command: Record<number, unknown>): Array<{ uri: number; payload: Uint8Array }> {
  const type = Number(command[0]);
  const entries: Array<{ uri: number; payload: Uint8Array }> = [];
  if (type === 7 && command[1] instanceof Uint8Array) {
    const push = decodeTars(command[1]);
    const uri = Number(push[1]);
    if (Number.isFinite(uri) && push[2] instanceof Uint8Array) {
      entries.push({ uri, payload: push[2] });
    }
  } else if (type === 22 && command[1] instanceof Uint8Array) {
    const pushV2 = decodeTars(command[1]);
    const items = Array.isArray(pushV2[1]) ? pushV2[1] : [];
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<number, unknown>;
      const uri = Number(item[0]);
      if (Number.isFinite(uri) && item[1] instanceof Uint8Array) {
        entries.push({ uri, payload: item[1] });
      }
    }
  }
  return entries;
}

export function decodeHuyaMessageBoardPanel(
  panelOrPayload: Uint8Array | Record<number, unknown>,
  roomId: string,
  now = Date.now(),
): LiveDanmakuEvent[] {
  let panel: Record<number, unknown>;
  if (panelOrPayload instanceof Uint8Array) {
    if (panelOrPayload.length === 0) return [];
    try {
      panel = decodeTars(panelOrPayload);
    } catch {
      return [];
    }
  } else {
    panel = panelOrPayload;
  }

  const rawItems = Array.isArray(panel[1]) ? panel[1] : [];
  const events: LiveDanmakuEvent[] = [];

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<number, unknown>;
    const text = String(item[1] || '').trim().slice(0, 500);
    if (!text) continue;

    const totalSec = Number(item[4]) || 0;
    const countDown = Number(item[5]) || 0;

    let expireSec = 0;
    if (Array.isArray(item[8])) {
      for (const pair of item[8]) {
        if (Array.isArray(pair) && pair[0] === 'lExpireTime') {
          const parsed = Number(pair[1]);
          if (Number.isFinite(parsed) && parsed > 1_000_000_000) {
            expireSec = parsed;
          }
        }
      }
    }

    let remainSec = 0;
    if (countDown > 0) {
      remainSec = countDown;
    } else if (expireSec > 1_000_000_000) {
      remainSec = Math.round(expireSec - now / 1000);
    } else {
      remainSec = totalSec;
    }
    if (remainSec <= 0) continue;

    const clampedRemain = Math.max(1, Math.min(7200, Math.round(remainSec)));
    const duration = Math.max(
      10,
      Math.min(7200, Math.round(totalSec > 0 ? Math.max(totalSec, clampedRemain) : clampedRemain)),
    );
    const expiresAt = now + clampedRemain * 1000;
    const receivedAt = Math.min(now, Math.max(0, expiresAt - duration * 1000));

    const rawCost = Number(item[2]) || 0;
    const rawCostPay = Number(item[12]) || 0;
    const price =
      rawCost > 0
        ? Math.round(rawCost * 100) / 100
        : rawCostPay > 0
          ? Math.round((rawCostPay / 100) * 100) / 100
          : 0;

    const userObj = (item[0] as Record<number, unknown>) || {};
    const uid = String(userObj[0] || '');
    const user = String(userObj[1] || '观众').trim().slice(0, 64) || '观众';
    const avatar = typeof userObj[2] === 'string' ? userObj[2].trim() : '';

    const rawMsgId = item[9] ?? item[6];
    const msgIdStr = rawMsgId !== undefined && rawMsgId !== null && String(rawMsgId) !== '0'
      ? String(rawMsgId)
      : '';
    const id = msgIdStr ? `hy_mb_${msgIdStr}` : `hy_mb_${uid}_${text.slice(0, 16)}`;
    const segments = parseHuyaSegments(text);

    events.push({
      type: 'superchat',
      platform: 'huya',
      roomId,
      id,
      user,
      uid,
      ...(avatar ? { avatar } : {}),
      text,
      ...(segments ? { segments } : {}),
      ...(price > 0 ? { price } : {}),
      duration,
      expiresAt,
      scLabel: '醒目留言',
      scPriority: 20,
      receivedAt,
    });
  }

  events.sort((a, b) => b.receivedAt - a.receivedAt);
  return events;
}

async function fetchHuyaHeadLineSuperchats(
  lPid: string,
  roomId: string,
  now = Date.now(),
): Promise<LiveDanmakuEvent[]> {
  if (!/^\d+$/.test(lPid)) return [];

  const userId = new TarsWriter()
    .int(0, 0)
    .string(1, '')
    .string(2, '')
    .string(3, HUYA_HYSDK_UA)
    .string(4, '')
    .int(5, 0)
    .string(6, '')
    .string(7, '')
    .finish();
  const reqBody = new TarsWriter()
    .int(0, lPid)
    .string(1, '')
    .struct(2, userId)
    .int(3, 0)
    .int(4, 50)
    .finish();
  const tReqWrapped = new TarsWriter().struct(0, reqBody).finish();
  const sBuffer = new TarsWriter().mapStringBytes(0, [['tReq', tReqWrapped]]).finish();
  const packetBody = new TarsWriter()
    .int(1, 3)
    .int(2, 0)
    .int(3, 0)
    .int(4, 0)
    .string(5, 'wupui')
    .string(6, 'getHeadLineMessageBoard')
    .data(7, sBuffer)
    .int(8, 0)
    .mapStringString(9, [])
    .mapStringString(10, [])
    .finish();

  const header = new Uint8Array(4);
  new DataView(header.buffer).setInt32(0, packetBody.length + 4, false);
  const reqBytes = concatBytes([header, packetBody]);

  const res = await fetch('https://wup.huya.com', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-wup',
      Origin: 'https://www.huya.com',
      Referer: 'https://www.huya.com',
      'User-Agent': HUYA_HYSDK_UA,
    },
    body: reqBytes,
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) return [];

  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length <= 4) return [];

  const respPacket = decodeTars(buf.subarray(4));
  if (!(respPacket[7] instanceof Uint8Array)) return [];
  const innerMap = decodeTars(respPacket[7]);
  const pairs = Array.isArray(innerMap[0]) ? innerMap[0] : [];
  const mapObj = new Map<string, Uint8Array>();
  for (const pair of pairs) {
    if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] instanceof Uint8Array) {
      mapObj.set(pair[0], pair[1]);
    }
  }

  const codeBytes = mapObj.get('');
  if (codeBytes) {
    const code = Number(decodeTars(codeBytes)[0]);
    if (Number.isFinite(code) && code !== 0) return [];
  }

  const tRspBytes = mapObj.get('tRsp');
  if (!tRspBytes) return [];
  const tRsp = decodeTars(tRspBytes)[0] as Record<number, unknown> | undefined;
  const panel = tRsp?.[1] as Record<number, unknown> | undefined;
  if (!panel || typeof panel !== 'object') return [];

  return decodeHuyaMessageBoardPanel(panel, roomId, now).slice(0, 20);
}

export function normalizeHuyaPushEntry(
  uri: number,
  payload: Uint8Array,
  roomId: string,
  now = Date.now(),
): { event: LiveDanmakuEvent | null; superchats?: LiveDanmakuEvent[]; triggerScRefresh?: boolean } {
  if (uri === 1400) {
    const chat = decodeTars(payload);
    const userObj = (chat[0] as Record<number, unknown>) || {};
    const text = String(chat[3] || '').trim().slice(0, 500);
    if (!text) return { event: null };
    const colorObj = (chat[6] as Record<number, unknown>) || (chat[5] as Record<number, unknown>) || {};
    const segments = parseHuyaSegments(text);
    const user = String(userObj[2] || '观众').slice(0, 64);
    const uid = String(userObj[0] || '');
    const color = normalizeColor(colorObj[0]);

    // 虎牙上头条醒目留言会在弹幕区播报“xxx(来自XX上头条)”或触发弹窗样式，
    // 真实 SC 金额与倒计时统一由 getHeadLineMessageBoard / URI 2001314 拉取，不再伪造无价格的 SC 卡片
    const popupStyle = Number(colorObj[4]) || 0;
    const triggerScRefresh = HUYA_HEADLINE_SC_REGEX.test(text) || popupStyle > 0;

    return {
      event: {
        type: 'message',
        platform: 'huya',
        roomId,
        user,
        uid,
        text,
        ...(segments ? { segments } : {}),
        color,
        receivedAt: now,
      },
      ...(triggerScRefresh ? { triggerScRefresh: true } : {}),
    };
  }

  // 虎牙头条留言板（醒目留言 / SuperChat）推送：URI 2001314
  if (uri === 2001314) {
    const superchats = decodeHuyaMessageBoardPanel(payload, roomId, now);
    if (superchats.length > 0) {
      return { event: null, superchats };
    }
    // 部分 2001314 为轻量变更通知（无内联面板），需要通过 WUP 接口补拉最新留言板快照
    return { event: null, triggerScRefresh: true };
  }

  return { event: null };
}

// ==================== Shared Room Channel ====================
type Listener = (event: LiveDanmakuEvent) => void;

const MAX_CACHED_SUPERCHATS = 30;

class SharedRoomChannel {
  readonly key: string;
  private listeners = new Set<Listener>();
  private activeSuperchats = new Map<string, LiveDanmakuEvent>();
  private seenHuyaScIds = new Set<string>();
  private huyaRefreshRunning = false;
  private huyaRefreshQueued = false;
  private huyaRefreshGen = 0;
  private huyaTopSid = '';
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private idleCloseTimer: NodeJS.Timeout | null = null;
  private attempt = 0;
  private closed = false;
  private lastStatus = '正在连接弹幕…';

  constructor(
    readonly platform: WebLivePlatform,
    readonly roomId: string,
    private getBiliCookie: () => string,
    private onDispose: () => void,
  ) {
    this.key = `${platform}:${roomId}`;
  }

  private pruneExpiredSuperchats(now = Date.now()): void {
    for (const [k, sc] of this.activeSuperchats) {
      const exp = sc.expiresAt ?? sc.receivedAt + Math.max(10, sc.duration ?? 60) * 1000;
      if (exp <= now) {
        this.activeSuperchats.delete(k);
      }
    }
  }

  subscribe(listener: Listener): () => void {
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
    this.listeners.add(listener);
    const now = Date.now();
    listener({
      type: 'status',
      platform: this.platform,
      roomId: this.roomId,
      text: this.lastStatus,
      receivedAt: now,
    });
    // 回放房间内仍在停留中的 SC，刷新或新进房不会丢掉当前活跃 SC
    this.pruneExpiredSuperchats(now);
    for (const sc of this.activeSuperchats.values()) {
      try {
        listener(sc);
      } catch {
        // ignore listener failure
      }
    }
    if (!this.ws && !this.reconnectTimer && !this.closed) {
      void this.connect();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.idleCloseTimer = setTimeout(() => {
          if (this.listeners.size === 0) {
            this.close();
            this.onDispose();
          }
        }, 10_000);
      }
    };
  }

  private emit(ev: LiveDanmakuEvent): void {
    if (ev.type === 'status') {
      this.lastStatus = ev.text;
    } else if (ev.type === 'superchat') {
      const now = Date.now();
      this.pruneExpiredSuperchats(now);
      const idKey = ev.id || `${ev.receivedAt}_${ev.user || ''}_${ev.text.slice(0, 16)}`;
      this.activeSuperchats.set(idKey, ev);
      if (this.activeSuperchats.size > MAX_CACHED_SUPERCHATS) {
        const oldestKey = this.activeSuperchats.keys().next().value;
        if (oldestKey) this.activeSuperchats.delete(oldestKey);
      }
    } else if (ev.type === 'superchat_delete' && ev.deleteIds?.length) {
      for (const delId of ev.deleteIds) {
        this.activeSuperchats.delete(delId);
      }
    }
    for (const fn of this.listeners) {
      try {
        fn(ev);
      } catch {
        // ignore listener failure
      }
    }
  }

  private emitStatus(text: string): void {
    this.emit({
      type: 'status',
      platform: this.platform,
      roomId: this.roomId,
      text,
      receivedAt: Date.now(),
    });
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(reason: string): void {
    if (this.closed || this.listeners.size === 0) return;
    this.clearTimers();
    const waitSec = Math.min(30, 2 ** Math.min(++this.attempt, 5));
    this.emitStatus(`${reason} · ${waitSec}s 后重连`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, waitSec * 1000);
  }

  private async connect(): Promise<void> {
    if (this.closed || this.listeners.size === 0) return;
    this.clearTimers();
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.emitStatus('正在连接弹幕…');

    try {
      if (this.platform === 'bilibili') {
        await this.connectBilibili();
      } else if (this.platform === 'huya') {
        await this.connectHuya();
      } else if (this.platform === 'douyu') {
        await this.connectDouyu();
      } else if (this.platform === 'douyin') {
        await this.connectDouyin();
      } else {
        this.emitStatus('该平台暂不支持实时弹幕');
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '弹幕连接失败';
      this.scheduleReconnect(msg);
    }
  }

  private async connectBilibili(): Promise<void> {
    const cfg = await getBilibiliDanmuConfig(this.roomId, this.getBiliCookie());
    if (this.closed || this.listeners.size === 0) return;
    const host = cfg.hosts[this.attempt % cfg.hosts.length];
    const ws = new WebSocket(`wss://${host}/sub`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      ws.send(
        biliPacket(7, {
          uid: cfg.uid,
          buvid: cfg.buvid,
          roomid: cfg.roomId,
          protover: 3,
          platform: 'web',
          type: 2,
          key: cfg.token,
        }),
      );
    });

    ws.addEventListener('message', event => {
      if (this.ws !== ws) return;
      const raw = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : null;
      if (!raw) return;
      for (const p of decodeBiliPackets(raw)) {
        if (p.op === 8) {
          if (Number(p.body?.code) !== 0) {
            ws.close();
            this.scheduleReconnect('B 站弹幕鉴权失败');
            return;
          }
          this.attempt = 0;
          this.emitStatus('弹幕已连接');
          ws.send(biliPacket(2, '[object Object]'));
          this.heartbeatTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(biliPacket(2, '[object Object]'));
            }
          }, 25_000);
        } else if (p.op === 5 && p.body) {
          const msg = normalizeBiliMessage(p.body, this.roomId);
          if (msg) this.emit(msg);
        }
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      this.scheduleReconnect('B 站弹幕线路异常');
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.scheduleReconnect('弹幕连接中断');
    });
  }

  private emitHuyaSuperchats(list: LiveDanmakuEvent[]): boolean {
    let emittedAny = false;
    for (const sc of list) {
      const scId = sc.id || `${sc.uid || sc.user}_${sc.text.slice(0, 16)}`;
      if (this.seenHuyaScIds.has(scId)) continue;
      this.seenHuyaScIds.add(scId);
      if (this.seenHuyaScIds.size > 512) {
        const oldest = this.seenHuyaScIds.values().next().value;
        if (oldest) this.seenHuyaScIds.delete(oldest);
      }
      emittedAny = true;
      this.emit(sc);
    }
    return emittedAny;
  }

  private scheduleHuyaSuperChatRefresh(tid: string, delays: readonly number[] = HUYA_SC_RETRY_DELAYS_MS): void {
    if (this.closed || this.listeners.size === 0 || !tid) return;
    this.huyaTopSid = tid;
    if (this.huyaRefreshRunning) {
      this.huyaRefreshQueued = true;
      return;
    }
    const gen = this.huyaRefreshGen;
    this.huyaRefreshRunning = true;
    this.huyaRefreshQueued = false;

    void (async () => {
      try {
        const hadBaseline = this.seenHuyaScIds.size > 0;
        for (let idx = 0; idx < delays.length; idx++) {
          const delayMs = delays[idx];
          if (delayMs > 0) {
            await new Promise<void>(resolve => setTimeout(resolve, delayMs));
          }
          if (this.closed || this.listeners.size === 0 || gen !== this.huyaRefreshGen) return;
          try {
            const list = await fetchHuyaHeadLineSuperchats(tid, this.roomId);
            if (this.closed || this.listeners.size === 0 || gen !== this.huyaRefreshGen) return;
            const emittedNew = this.emitHuyaSuperchats(list);
            if (hadBaseline && emittedNew) return;
          } catch {
            // ignore transient WUP errors and continue bounded retries
          }
        }
      } finally {
        this.huyaRefreshRunning = false;
        if (this.huyaRefreshQueued && !this.closed && this.listeners.size > 0 && gen === this.huyaRefreshGen) {
          this.huyaRefreshQueued = false;
          this.scheduleHuyaSuperChatRefresh(this.huyaTopSid, HUYA_SC_RETRY_DELAYS_MS);
        }
      }
    })();
  }

  private async connectHuya(): Promise<void> {
    const cfg = await getHuyaDanmuConfig(this.roomId);
    if (this.closed || this.listeners.size === 0) return;
    this.huyaTopSid = cfg.tid;
    const ws = new WebSocket(cfg.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      ws.send(huyaRegisterGroupPacket(cfg.tid));
      ws.send(HUYA_HEARTBEAT_V2);
      this.attempt = 0;
      this.emitStatus('弹幕已连接');
      // 进房立即拉一次头条留言板，回放房间内正在停留中的真实付费 SC（含真实金额与倒计时）
      this.scheduleHuyaSuperChatRefresh(cfg.tid, [0]);
      this.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(HUYA_HEARTBEAT_V2);
        }
      }, 25_000);
    });

    ws.addEventListener('message', event => {
      if (this.ws !== ws) return;
      const raw = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : null;
      if (!raw) return;
      try {
        const command = decodeTars(raw);
        const now = Date.now();
        for (const entry of extractHuyaPushEntries(command)) {
          const res = normalizeHuyaPushEntry(entry.uri, entry.payload, this.roomId, now);
          if (res.event) this.emit(res.event);
          if (res.superchats && res.superchats.length > 0) {
            this.emitHuyaSuperchats(res.superchats);
          }
          if (res.triggerScRefresh) {
            this.scheduleHuyaSuperChatRefresh(cfg.tid, HUYA_SC_RETRY_DELAYS_MS);
          }
        }
      } catch {
        // ignore malformed tars packet
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      this.scheduleReconnect('虎牙弹幕线路异常');
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.scheduleReconnect('弹幕连接中断');
    });
  }

  private async connectDouyu(): Promise<void> {
    const cfg = await getDouyuDanmuConfig(this.roomId);
    if (this.closed || this.listeners.size === 0) return;
    warmupDouyuEmojis(cfg.roomId);
    const url = cfg.urls[this.attempt % cfg.urls.length];
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    const dec = new DouyuDecoder();

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      ws.send(douyuPacket({ type: 'loginreq', roomid: cfg.roomId, ver: '20190610' }));
      ws.send(douyuPacket({ type: 'mrkl' }));
      this.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(douyuPacket({ type: 'mrkl' }));
        }
      }, 25_000);
    });

    ws.addEventListener('message', event => {
      if (this.ws !== ws) return;
      const raw = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : null;
      if (!raw) return;
      for (const item of dec.read(raw)) {
        if (item.type === 'loginres') {
          ws.send(douyuPacket({ type: 'joingroup', rid: cfg.roomId, gid: '-9999' }));
          this.attempt = 0;
          this.emitStatus('弹幕已连接');
        } else {
          const ev = normalizeDouyuItem(item, this.roomId, cfg.roomId);
          if (ev) this.emit(ev);
        }
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      this.scheduleReconnect('斗鱼弹幕线路异常');
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.scheduleReconnect('弹幕连接中断');
    });
  }

  private async connectDouyin(): Promise<void> {
    const cfg = await getDouyinDanmuConfig(this.roomId, this.getBiliCookie());
    if (this.closed || this.listeners.size === 0) return;
    warmupDouyinEmojis();

    const url = cfg.urls[this.attempt % cfg.urls.length];
    const WsCtor = WebSocket as unknown as NodeWebSocketCtor;
    const headers: Record<string, string> = {
      'User-Agent': cfg.userAgent,
      Origin: 'https://live.douyin.com',
    };
    if (cfg.cookie) {
      headers.Cookie = cfg.cookie;
    }

    const ws = new WsCtor(url, { headers });
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    const hbFrame = pbEncodeDouyinPushFrame({ payloadType: 'hb' });

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.emitStatus('弹幕已连接');
      try {
        ws.send(hbFrame);
      } catch {
        // ignore
      }
      this.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(hbFrame);
          } catch {
            // ignore
          }
        }
      }, 10_000);
    });

    ws.addEventListener('message', event => {
      if (this.ws !== ws) return;
      const raw = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : null;
      if (!raw || raw.length === 0) return;
      try {
        const frame = decodeDouyinPushFrame(raw);
        if (frame.payload.length === 0) return;
        const payloadBytes = frame.gzipped
          ? (() => {
              const unzipped = zlib.gunzipSync(frame.payload);
              return new Uint8Array(unzipped.buffer, unzipped.byteOffset, unzipped.byteLength);
            })()
          : frame.payload;
        const resp = decodeDouyinResponse(payloadBytes);
        if (resp.needAck && ws.readyState === WebSocket.OPEN) {
          const ack = pbEncodeDouyinPushFrame({
            logId: frame.logId,
            payloadType: 'ack',
            payload: resp.internalExt ? encoder.encode(resp.internalExt) : undefined,
          });
          try {
            ws.send(ack);
          } catch {
            // ignore
          }
        }
        const now = Date.now();
        for (const msg of resp.messages) {
          if (msg.method === 'WebcastChatMessage') {
            const chat = decodeDouyinChatMessage(msg.payload);
            if (!chat) continue;
            this.emit({
              type: 'message',
              platform: 'douyin',
              roomId: this.roomId,
              id: msg.msgId,
              user: chat.user,
              uid: chat.uid,
              text: chat.text,
              ...(chat.segments ? { segments: chat.segments } : {}),
              color: chat.color,
              receivedAt: now,
            });
          } else if (msg.method === 'WebcastEmojiChatMessage') {
            const emojiChat = decodeDouyinEmojiChatMessage(msg.payload);
            if (!emojiChat) continue;
            this.emit({
              type: 'message',
              platform: 'douyin',
              roomId: this.roomId,
              id: msg.msgId,
              user: emojiChat.user,
              uid: emojiChat.uid,
              text: emojiChat.text,
              ...(emojiChat.segments ? { segments: emojiChat.segments } : {}),
              receivedAt: now,
            });
          } else if (
            msg.method === 'WebcastScreenChatMessage' ||
            msg.method === 'WebcastPrivilegeScreenChatMessage'
          ) {
            const isPriv = msg.method === 'WebcastPrivilegeScreenChatMessage';
            const screenChat = decodeDouyinScreenChatMessage(msg.payload, isPriv);
            if (!screenChat) continue;
            this.emit({
              type: 'superchat',
              platform: 'douyin',
              roomId: this.roomId,
              id: msg.msgId || `dyin_sc_${now}_${Math.random().toString(36).slice(2, 6)}`,
              user: screenChat.user,
              uid: screenChat.uid,
              text: screenChat.text,
              ...(screenChat.segments ? { segments: screenChat.segments } : {}),
              color: screenChat.color,
              duration: screenChat.duration,
              expiresAt: now + screenChat.duration * 1000,
              scLabel: screenChat.scLabel,
              scPriority: screenChat.priority,
              receivedAt: now,
            });
          }
        }
      } catch {
        // ignore malformed douyin frame
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      this.scheduleReconnect('抖音弹幕线路异常');
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.scheduleReconnect('弹幕连接中断');
    });
  }

  close(): void {
    this.closed = true;
    this.huyaRefreshGen++;
    this.huyaRefreshQueued = false;
    this.clearTimers();
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.listeners.clear();
  }
}

class LiveDanmakuHub {
  private channels = new Map<string, SharedRoomChannel>();

  subscribe(
    platform: WebLivePlatform,
    roomId: string,
    getBiliCookie: () => string,
    listener: Listener,
  ): () => void {
    const key = `${platform}:${roomId}`;
    let ch = this.channels.get(key);
    if (!ch) {
      ch = new SharedRoomChannel(platform, roomId, getBiliCookie, () => {
        if (this.channels.get(key) === ch) {
          this.channels.delete(key);
        }
      });
      this.channels.set(key, ch);
    }
    return ch.subscribe(listener);
  }

  shutdownAll(): void {
    for (const ch of this.channels.values()) {
      ch.close();
    }
    this.channels.clear();
  }
}

export const liveDanmakuHub = new LiveDanmakuHub();
