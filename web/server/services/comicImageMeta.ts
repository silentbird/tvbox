import type { ComicClarityInfo, ComicClarityLabel, ReadingHealthStage } from '../shared/reading.js';

export interface ParsedImageMeta {
  width: number;
  height: number;
  shortEdge: number;
  bytes: number;
  kbPerMp: number;
  format: string;
}

export interface ComicImageSample extends ParsedImageMeta {
  elapsedMs?: number;
}

const VALID_DIM = (w: number, h: number) =>
  Number.isFinite(w) && Number.isFinite(h) && w >= 16 && h >= 16 && w <= 32768 && h <= 65536;

function parsePng(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return VALID_DIM(width, height) ? { width, height } : null;
}

function parseGif(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 10) return null;
  const sig = buf.toString('ascii', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  return VALID_DIM(width, height) ? { width, height } : null;
}

function parseJpeg(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset++];
    // Standalone markers without payload length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
    if (offset + 2 > buf.length) break;
    const length = buf.readUInt16BE(offset);
    if (length < 2 || offset + length > buf.length) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (offset + 7 > buf.length) break;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return VALID_DIM(width, height) ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

function parseWebp(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return VALID_DIM(width, height) ? { width, height } : null;
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return VALID_DIM(width, height) ? { width, height } : null;
  }
  if (chunk === 'VP8 ') {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return VALID_DIM(width, height) ? { width, height } : null;
  }
  return null;
}

function parseAvif(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf.toString('ascii', 4, 8) !== 'ftyp') return null;
  const brand = buf.toString('ascii', 8, 12);
  if (brand !== 'avif' && brand !== 'avis' && brand !== 'mif1' && brand !== 'heic') return null;
  // Walk top-level/nested meta -> iprp -> ipco -> ispe by scanning bounded `ispe` fullbox headers.
  const limit = Math.min(buf.length, 256 * 1024);
  for (let i = 16; i + 16 <= limit; i++) {
    if (buf[i] === 0x69 && buf[i + 1] === 0x73 && buf[i + 2] === 0x70 && buf[i + 3] === 0x65) {
      const boxSize = buf.readUInt32BE(i - 4);
      const version = buf[i + 4];
      if (boxSize === 20 && version === 0) {
        const width = buf.readUInt32BE(i + 8);
        const height = buf.readUInt32BE(i + 12);
        if (VALID_DIM(width, height)) return { width, height };
      }
    }
  }
  return null;
}

export function inspectComicImage(bytes: Buffer, contentType = ''): ParsedImageMeta | null {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16) return null;
  const type = contentType.toLowerCase();
  const candidates: Array<[string, (b: Buffer) => { width: number; height: number } | null]> = [
    ['jpeg', parseJpeg],
    ['png', parsePng],
    ['webp', parseWebp],
    ['gif', parseGif],
    ['avif', parseAvif],
  ];
  const hint = type.includes('png') ? 'png' : type.includes('webp') ? 'webp'
    : type.includes('gif') ? 'gif' : type.includes('avif') ? 'avif'
    : type.includes('jpeg') || type.includes('jpg') ? 'jpeg' : '';
  if (hint) candidates.sort((a, b) => Number(b[0] === hint) - Number(a[0] === hint));
  for (const [format, parser] of candidates) {
    const dim = parser(bytes);
    if (!dim) continue;
    const pixels = dim.width * dim.height;
    const kbPerMp = Math.round(((bytes.length / 1024) / (pixels / 1_000_000)) * 10) / 10;
    return {
      width: dim.width,
      height: dim.height,
      shortEdge: Math.min(dim.width, dim.height),
      bytes: bytes.length,
      kbPerMp,
      format,
    };
  }
  return null;
}

export function classifyComicClarity(meta: Pick<ParsedImageMeta, 'shortEdge' | 'kbPerMp' | 'format'> & Partial<Pick<ParsedImageMeta, 'width' | 'height'>>): {
  label: ComicClarityLabel;
  score: number;
} {
  const { shortEdge, kbPerMp, format, width, height } = meta;
  // Sliced webtoon tiles (e.g. 640x500) are limited by horizontal width rather than slice height.
  const isWebtoonTile = typeof width === 'number' && typeof height === 'number'
    && width >= 600 && width <= 1000 && height >= 300 && width > height && width / height <= 1.5;
  const effectiveEdge = isWebtoonTile ? width : shortEdge;
  let label: ComicClarityLabel;
  let base: number;
  if (effectiveEdge >= 1400) { label = '原画'; base = 65; }
  else if (effectiveEdge >= 1050) { label = '超清'; base = 57; }
  else if (effectiveEdge >= 900) { label = '高清'; base = 49; }
  else if (effectiveEdge >= 780) { label = '高清'; base = 42; }
  else if (effectiveEdge >= 640) { label = '标清'; base = 32; }
  else if (effectiveEdge >= 450) { label = '偏糊'; base = 20; }
  else { label = '低清'; base = 10; }

  // WebP/AVIF achieve comparable visual fidelity at ~30% fewer bytes than JPEG.
  const equivKbPerMp = (format === 'webp' || format === 'avif') ? kbPerMp * 1.45 : kbPerMp;
  let density = 0;
  if (equivKbPerMp >= 140) density = 5;
  else if (equivKbPerMp >= 80) density = 2;
  else if (equivKbPerMp < 35 && effectiveEdge >= 640) density = -4;

  return { label, score: Math.max(0, Math.min(70, base + density)) };
}

export function summarizeComicClarity(
  samples: ComicImageSample[],
  pages?: number,
): { clarity: ComicClarityInfo; clarityScore: number } | undefined {
  const valid = samples.filter(s => s && s.width >= 16 && s.height >= 16 && s.bytes > 0);
  if (!valid.length) return undefined;
  const sorted = [...valid].sort((a, b) => a.shortEdge - b.shortEdge || a.kbPerMp - b.kbPerMp);
  const picked = sorted[Math.floor((sorted.length - 1) / 2)];
  const timed = valid.map(s => s.elapsedMs).filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0);
  const avgMs = timed.length ? Math.round(timed.reduce((sum, v) => sum + v, 0) / timed.length) : undefined;
  const { label, score } = classifyComicClarity(picked);
  return {
    clarityScore: score,
    clarity: {
      width: picked.width,
      height: picked.height,
      shortEdge: picked.shortEdge,
      bytes: picked.bytes,
      kbPerMp: picked.kbPerMp,
      format: picked.format,
      label,
      samples: valid.length,
      ...(pages !== undefined ? { pages } : {}),
      ...(avgMs !== undefined ? { imageMs: avgMs } : {}),
    },
  };
}

export function scoreComicNode(input: {
  stage: ReadingHealthStage;
  failures: number;
  elapsed: number;
  clarityScore?: number;
  pages?: number;
  imageMs?: number;
}): { score: number; clarityScore: number; speedScore: number; coverageScore: number } {
  const { stage, failures, elapsed, pages, imageMs } = input;
  const clarityScore = stage === 'ok'
    ? Math.max(0, Math.min(70, Math.round(input.clarityScore ?? 30)))
    : 0;

  let speedScore: number;
  if (stage === 'ok') {
    const ms = imageMs ?? elapsed;
    const base = ms <= 600 ? 20
      : ms <= 1200 ? 17
      : ms <= 2200 ? 13
      : ms <= 3500 ? 9
      : ms <= 5500 ? 6
      : 3;
    speedScore = Math.max(0, Math.min(20, base - failures * 4));
  } else if (stage === 'empty') {
    speedScore = 8;
  } else {
    speedScore = Math.max(0, 4 - failures * 2);
  }

  let coverageScore: number;
  if (stage === 'ok') {
    const bonus = pages === undefined ? 2 : pages >= 10 ? 4 : pages >= 3 ? 2 : pages >= 1 ? 1 : 0;
    coverageScore = Math.min(10, 6 + bonus);
  } else if (stage === 'empty') {
    coverageScore = 4;
  } else {
    coverageScore = 0;
  }

  return {
    score: clarityScore + speedScore + coverageScore,
    clarityScore,
    speedScore,
    coverageScore,
  };
}
