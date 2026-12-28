import type { MusicAudioSpec } from './types.js';

export interface ParsedHeaderAudioInfo {
  format: string;
  spec: MusicAudioSpec;
}

const MPEG1_L3_BITRATES = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const MPEG2_L3_BITRATES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000, 0];
const MPEG2_SAMPLE_RATES = [22050, 24000, 16000, 0];
const MPEG25_SAMPLE_RATES = [11025, 12000, 8000, 0];

/**
 * 解析 FLAC 前 42 字节中的 STREAMINFO 元数据块，提取真实采样率、位深、声道数与总采样数。
 * 布局（紧接 4 字节 "fLaC"）：
 * - byte 4: bit7 = last-metadata-block flag, bits 6..0 = block type (0 = STREAMINFO)
 * - bytes 5..7: block length (big-endian 24-bit, 标准为 34)
 * - bytes 8..17: min/max blocksize (4B) + min/max framesize (6B)
 * - bytes 18..25 (64 bits):
 *   - 20 bits: sample rate (Hz)
 *   -  3 bits: (channels - 1)
 *   -  5 bits: (bits per sample - 1)
 *   - 36 bits: total samples
 */
export function parseFlacStreamInfo(chunk: Buffer): {
  sampleRate?: number;
  bitDepth?: number;
  channels?: number;
  durationSec?: number;
} | null {
  if (chunk.length < 26) return null;
  if (chunk.subarray(0, 4).toString('ascii') !== 'fLaC') return null;

  let offset = 4;
  // 遍历前几个 metadata block 找到 STREAMINFO（通常就是第一个）
  while (offset + 4 <= chunk.length) {
    const headerByte = chunk[offset];
    const isLast = (headerByte & 0x80) !== 0;
    const blockType = headerByte & 0x7f;
    const blockLen = (chunk[offset + 1] << 16) | (chunk[offset + 2] << 8) | chunk[offset + 3];
    const dataStart = offset + 4;

    if (blockType === 0 && blockLen >= 18 && dataStart + 18 <= chunk.length) {
      const b0 = chunk[dataStart + 10];
      const b1 = chunk[dataStart + 11];
      const b2 = chunk[dataStart + 12];
      const b3 = chunk[dataStart + 13];
      const b4 = chunk[dataStart + 14];
      const b5 = chunk[dataStart + 15];
      const b6 = chunk[dataStart + 16];
      const b7 = chunk[dataStart + 17];

      const sampleRate = (b0 << 12) | (b1 << 4) | (b2 >> 4);
      const channels = ((b2 >> 1) & 0x07) + 1;
      const bitDepth = (((b2 & 0x01) << 4) | (b3 >> 4)) + 1;
      const totalSamplesHigh = b3 & 0x0f;
      const totalSamplesLow =
        b4 * 16777216 + ((b5 << 16) | (b6 << 8) | b7);
      const totalSamples = totalSamplesHigh * 4294967296 + totalSamplesLow;

      const validSampleRate = sampleRate >= 8000 && sampleRate <= 768000 ? sampleRate : undefined;
      const validBitDepth = bitDepth >= 8 && bitDepth <= 32 ? bitDepth : undefined;
      const validChannels = channels >= 1 && channels <= 8 ? channels : undefined;
      const durationSec =
        validSampleRate && totalSamples > 0 ? totalSamples / validSampleRate : undefined;

      return {
        sampleRate: validSampleRate,
        bitDepth: validBitDepth,
        channels: validChannels,
        durationSec,
      };
    }

    if (isLast || blockLen <= 0) break;
    offset = dataStart + blockLen;
  }
  return null;
}

/** 解析 WAV RIFF/WAVE fmt 块 */
export function parseWavHeader(chunk: Buffer): {
  sampleRate?: number;
  bitDepth?: number;
  channels?: number;
} | null {
  if (chunk.length < 36) return null;
  if (chunk.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (chunk.subarray(8, 12).toString('ascii') !== 'WAVE') return null;

  let offset = 12;
  while (offset + 8 <= chunk.length) {
    const id = chunk.subarray(offset, offset + 4).toString('ascii');
    const size = chunk.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 8 + 16 <= chunk.length) {
      const channels = chunk.readUInt16LE(offset + 10);
      const sampleRate = chunk.readUInt32LE(offset + 12);
      const bitDepth = chunk.readUInt16LE(offset + 22);
      return {
        sampleRate: sampleRate >= 8000 && sampleRate <= 768000 ? sampleRate : undefined,
        bitDepth: bitDepth >= 8 && bitDepth <= 32 ? bitDepth : undefined,
        channels: channels >= 1 && channels <= 8 ? channels : undefined,
      };
    }
    if (size <= 0) break;
    offset += 8 + size + (size % 2);
  }
  return null;
}

/** 在前 2KB 数据中尝试解析 MP3 帧头（跳过短 ID3v2 标签） */
export function parseMp3FrameHeader(chunk: Buffer): {
  sampleRate?: number;
  bitrateKbps?: number;
  channels?: number;
} | null {
  if (chunk.length < 4) return null;
  let start = 0;
  if (chunk.subarray(0, 3).toString('ascii') === 'ID3' && chunk.length >= 10) {
    const tagSize =
      ((chunk[6] & 0x7f) << 21) |
      ((chunk[7] & 0x7f) << 14) |
      ((chunk[8] & 0x7f) << 7) |
      (chunk[9] & 0x7f);
    start = 10 + tagSize;
    if (start + 4 > chunk.length) return null;
  }

  for (let i = start; i + 4 <= chunk.length; i++) {
    if (chunk[i] !== 0xff || (chunk[i + 1] & 0xe0) !== 0xe0) continue;
    const versionBits = (chunk[i + 1] >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layerBits = (chunk[i + 1] >> 1) & 0x03; // 1 = Layer III
    if (versionBits === 1 || layerBits === 0) continue;
    const bitrateIdx = (chunk[i + 2] >> 4) & 0x0f;
    const sampleRateIdx = (chunk[i + 2] >> 2) & 0x03;
    if (bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) continue;

    const sampleRate =
      versionBits === 3
        ? MPEG1_SAMPLE_RATES[sampleRateIdx]
        : versionBits === 2
          ? MPEG2_SAMPLE_RATES[sampleRateIdx]
          : MPEG25_SAMPLE_RATES[sampleRateIdx];
    const bitrateKbps =
      versionBits === 3 ? MPEG1_L3_BITRATES[bitrateIdx] : MPEG2_L3_BITRATES[bitrateIdx];
    const channelMode = (chunk[i + 3] >> 6) & 0x03;
    const channels = channelMode === 3 ? 1 : 2;
    if (sampleRate > 0) {
      return {
        sampleRate,
        bitrateKbps: bitrateKbps > 0 ? bitrateKbps : undefined,
        channels,
      };
    }
  }
  return null;
}

/** 解析 Ogg Vorbis/Opus 基础头 */
export function parseOggHeader(chunk: Buffer): {
  sampleRate?: number;
  channels?: number;
} | null {
  if (chunk.length < 48) return null;
  if (chunk.subarray(0, 4).toString('ascii') !== 'OggS') return null;
  const opusIdx = chunk.indexOf('OpusHead');
  if (opusIdx >= 0 && opusIdx + 16 <= chunk.length) {
    const channels = chunk[opusIdx + 9];
    const sampleRate = chunk.readUInt32LE(opusIdx + 12) || 48000;
    return { sampleRate, channels: channels >= 1 && channels <= 8 ? channels : 2 };
  }
  const vorbisIdx = chunk.indexOf('\x01vorbis');
  if (vorbisIdx >= 0 && vorbisIdx + 16 <= chunk.length) {
    const channels = chunk[vorbisIdx + 11];
    const sampleRate = chunk.readUInt32LE(vorbisIdx + 12);
    return {
      sampleRate: sampleRate >= 8000 && sampleRate <= 192000 ? sampleRate : undefined,
      channels: channels >= 1 && channels <= 8 ? channels : 2,
    };
  }
  return null;
}

/**
 * 综合前 2048 字节、Content-Type、文件总大小与时长，提取精准音频格式和真实音频规格。
 */
export function parseAudioProbeSpec(input: {
  chunk: Buffer;
  contentType: string;
  sizeBytes: number | null;
  durationSec: number;
}): ParsedHeaderAudioInfo {
  const { chunk, contentType, sizeBytes, durationSec } = input;
  const ct = contentType.toLowerCase();
  const ascii4 = chunk.subarray(0, 4).toString('ascii');
  const ascii4_8 = chunk.subarray(4, 8).toString('ascii');

  let format = 'unknown';
  if (ascii4 === 'fLaC') format = 'FLAC';
  else if (
    ascii4.startsWith('ID3') ||
    (chunk.length >= 2 && chunk[0] === 0xff && (chunk[1] & 0xe0) === 0xe0)
  ) {
    format = 'MP3';
  } else if (ascii4_8 === 'ftyp') format = 'M4A';
  else if (ascii4 === 'OggS') format = 'OGG';
  else if (ascii4 === 'RIFF') format = 'WAV';
  else if (/flac/i.test(ct)) format = 'FLAC';
  else if (/mpeg|mp3/i.test(ct)) format = 'MP3';
  else if (/mp4|aac|m4a/i.test(ct)) format = 'M4A';
  else if (/ogg|opus/i.test(ct)) format = 'OGG';
  else if (/wav/i.test(ct)) format = 'WAV';

  const spec: MusicAudioSpec = {};
  let effectiveDuration = durationSec;

  if (format === 'FLAC') {
    const flac = parseFlacStreamInfo(chunk);
    if (flac) {
      if (flac.sampleRate) spec.sampleRate = flac.sampleRate;
      if (flac.bitDepth) spec.bitDepth = flac.bitDepth;
      if (flac.channels) spec.channels = flac.channels;
      if (flac.durationSec && flac.durationSec > 10) {
        effectiveDuration = flac.durationSec;
      }
    }
  } else if (format === 'WAV') {
    const wav = parseWavHeader(chunk);
    if (wav) {
      if (wav.sampleRate) spec.sampleRate = wav.sampleRate;
      if (wav.bitDepth) spec.bitDepth = wav.bitDepth;
      if (wav.channels) spec.channels = wav.channels;
    }
  } else if (format === 'MP3') {
    const mp3 = parseMp3FrameHeader(chunk);
    if (mp3) {
      if (mp3.sampleRate) spec.sampleRate = mp3.sampleRate;
      if (mp3.channels) spec.channels = mp3.channels;
      if (mp3.bitrateKbps) spec.bitrateKbps = mp3.bitrateKbps;
    }
  } else if (format === 'OGG') {
    const ogg = parseOggHeader(chunk);
    if (ogg) {
      if (ogg.sampleRate) spec.sampleRate = ogg.sampleRate;
      if (ogg.channels) spec.channels = ogg.channels;
    }
  }

  // 根据完整文件体积与时长估算真实平均码率（优先用更准确的体积计算覆盖单帧值，特别是 VBR/FLAC）
  if (sizeBytes !== null && sizeBytes > 0 && effectiveDuration >= 20) {
    const avgKbps = Math.round((sizeBytes * 8) / effectiveDuration / 1000);
    if (avgKbps >= 32 && avgKbps <= 20000) {
      if (format === 'FLAC' || format === 'WAV' || format === 'M4A' || !spec.bitrateKbps) {
        spec.bitrateKbps = avgKbps;
      }
    }
  }

  const isLossless = format === 'FLAC' || format === 'WAV';
  if (isLossless) {
    const isHiRes =
      (spec.bitDepth !== undefined && spec.bitDepth >= 24) ||
      (spec.sampleRate !== undefined && spec.sampleRate > 48000) ||
      // 若 FLAC 帧头未能读出位深但真实码率显著高于 16bit/44.1kHz 上限（>1450kbps）
      (spec.bitDepth === undefined &&
        spec.sampleRate === undefined &&
        spec.bitrateKbps !== undefined &&
        spec.bitrateKbps >= 1450);
    spec.isHiRes = isHiRes;
  }

  return { format, spec };
}
