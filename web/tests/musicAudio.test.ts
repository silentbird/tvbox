import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseAudioProbeSpec,
  parseFlacStreamInfo,
  parseMp3FrameHeader,
  parseWavHeader,
} from '../server/services/music/audioSpec.js';
import {
  DEFAULT_DSP_CONFIG,
  applyDspPreset,
  computeEffectiveBands,
  computeEffectivePeqFilters,
  computeEffectivePreampDb,
  computeEqFrequencyResponse,
  formatMusicAudioSpec,
  isDspProcessingActive,
  sanitizeDspConfig,
  volumeToPerceptualGain,
} from '../src/lib/musicDspConfig.js';
import {
  findHeadphoneProfile,
  isSpeakerOutputDevice,
  matchBuiltinHeadphoneForDevice,
  parseAutoEqParametricText,
} from '../src/lib/musicHeadphonePeq.js';

function makeFlacHeader(sampleRate: number, channels: number, bitDepth: number, totalSamples: number): Buffer {
  const buf = Buffer.alloc(42, 0);
  buf.write('fLaC', 0, 'ascii');
  // Last-metadata-block=0, blockType=0 (STREAMINFO), length=34
  buf[4] = 0x00;
  buf[5] = 0x00;
  buf[6] = 0x00;
  buf[7] = 34;

  const chBits = (channels - 1) & 0x07;
  const bpsBits = (bitDepth - 1) & 0x1f;
  const totalHigh = Math.floor(totalSamples / 4294967296) & 0x0f;
  const totalLow = totalSamples >>> 0;

  // bytes 18..25 inside buf (dataStart=8, +10 = 18)
  buf[18] = (sampleRate >> 12) & 0xff;
  buf[19] = (sampleRate >> 4) & 0xff;
  buf[20] = ((sampleRate & 0x0f) << 4) | (chBits << 1) | ((bpsBits >> 4) & 0x01);
  buf[21] = ((bpsBits & 0x0f) << 4) | totalHigh;
  buf[22] = (totalLow >>> 24) & 0xff;
  buf[23] = (totalLow >>> 16) & 0xff;
  buf[24] = (totalLow >>> 8) & 0xff;
  buf[25] = totalLow & 0xff;
  return buf;
}

test('FLAC STREAMINFO 解析可精确区分 16bit/44.1kHz CD 无损与 24bit/96kHz Hi-Res', () => {
  const cdHeader = makeFlacHeader(44100, 2, 16, 44100 * 240);
  const cdInfo = parseFlacStreamInfo(cdHeader);
  assert.ok(cdInfo);
  assert.equal(cdInfo.sampleRate, 44100);
  assert.equal(cdInfo.channels, 2);
  assert.equal(cdInfo.bitDepth, 16);
  assert.equal(Math.round(cdInfo.durationSec ?? 0), 240);

  const cdProbe = parseAudioProbeSpec({
    chunk: cdHeader,
    contentType: 'audio/flac',
    sizeBytes: 28_500_000,
    durationSec: 240,
  });
  assert.equal(cdProbe.format, 'FLAC');
  assert.equal(cdProbe.spec.isHiRes, false);
  assert.equal(cdProbe.spec.sampleRate, 44100);
  assert.equal(cdProbe.spec.bitDepth, 16);
  assert.equal(cdProbe.spec.bitrateKbps, 950);

  const hiResHeader = makeFlacHeader(96000, 2, 24, 96000 * 240);
  const hiResProbe = parseAudioProbeSpec({
    chunk: hiResHeader,
    contentType: 'audio/flac',
    sizeBytes: 85_200_000,
    durationSec: 240,
  });
  assert.equal(hiResProbe.format, 'FLAC');
  assert.equal(hiResProbe.spec.isHiRes, true);
  assert.equal(hiResProbe.spec.sampleRate, 96000);
  assert.equal(hiResProbe.spec.bitDepth, 24);
  assert.equal(hiResProbe.spec.bitrateKbps, 2840);
  assert.equal(formatMusicAudioSpec(hiResProbe.spec), '24bit/96kHz · 2840kbps');
  assert.equal(formatMusicAudioSpec(hiResProbe.spec, { compact: true }), '24bit/96kHz');
});

test('WAV 与 MP3 帧头解析提取真实采样率、位深与码率', () => {
  const wav = Buffer.alloc(44, 0);
  wav.write('RIFF', 0, 'ascii');
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt16LE(24, 34);
  const wavInfo = parseWavHeader(wav);
  assert.deepEqual(wavInfo, { sampleRate: 48000, bitDepth: 24, channels: 2 });

  // MPEG1 Layer III, 320kbps (index 14 = 0xE), 44.1kHz (index 0), Stereo (mode 0)
  const mp3 = Buffer.from([0xff, 0xfb, 0xe0, 0x00, 0x00, 0x00]);
  const mp3Info = parseMp3FrameHeader(mp3);
  assert.deepEqual(mp3Info, { sampleRate: 44100, bitrateKbps: 320, channels: 2 });
});

test('DSP 配置：原声直出判定、设备补偿叠加与自动防削波净空计算', () => {
  assert.equal(isDspProcessingActive(DEFAULT_DSP_CONFIG), false);

  const bass = applyDspPreset(DEFAULT_DSP_CONFIG, 'bass');
  assert.equal(bass.enabled, true);
  assert.equal(isDspProcessingActive(bass), true);

  // 低频最大 +6dB 时，自动净空衰减应为 -5.1dB，防止数字削波
  const bassPreamp = computeEffectivePreampDb(bass);
  assert.equal(bassPreamp, -5.1);

  // 叠加设备补偿曲线后，自动净空按叠加后的最高峰计算
  const bassWithAirpods = { ...bass, deviceProfileId: 'airpods_pro' as const };
  const combined = computeEffectiveBands(bassWithAirpods);
  assert.equal(combined[0], 7.5); // 5.5 + 2
  assert.equal(combined[1], 7.5); // 6 + 1.5
  assert.equal(computeEffectivePreampDb(bassWithAirpods, combined), -6.4);

  // 关闭总开关（A/B 原声对比）立即进入纯 Bypass
  assert.equal(isDspProcessingActive({ ...bassWithAirpods, enabled: false }), false);

  // 异常配置自动限幅清洗
  const sanitized = sanitizeDspConfig({
    enabled: true,
    bands: [99, -99, NaN, 3],
    stereoWidth: 9,
    reverbWet: 5,
    crossfadeSec: 20,
  });
  assert.equal(sanitized.bands[0], 12);
  assert.equal(sanitized.bands[1], -12);
  assert.equal(sanitized.bands[2], 0);
  assert.equal(sanitized.stereoWidth, 1.6);
  assert.equal(sanitized.reverbWet, 0.45);
  assert.equal(sanitized.crossfadeSec, 6);
});

test('对数音量曲线与 10 段 Biquad 频响曲线计算准确', () => {
  assert.equal(volumeToPerceptualGain(0), 0);
  assert.equal(volumeToPerceptualGain(1), 1);
  // 中间音量 50% 在对数映射下明显低于线性 0.5，听感过渡更细腻
  assert.ok(volumeToPerceptualGain(0.5) > 0.18 && volumeToPerceptualGain(0.5) < 0.25);

  const flat = computeEqFrequencyResponse([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 48000, 32);
  assert.ok(flat.every(p => Math.abs(p.db) < 0.001));

  // 1kHz (index 5) +6dB 峰值滤波：1kHz 附近增益应接近 +6dB
  const boost1k = computeEqFrequencyResponse([0, 0, 0, 0, 0, 6, 0, 0, 0, 0], 48000, 64);
  const nearest1k = boost1k.reduce((best, p) =>
    Math.abs(p.freq - 1000) < Math.abs(best.freq - 1000) ? p : best,
  );
  assert.ok(nearest1k.db > 5.4 && nearest1k.db < 6.4, `expected ~6dB near 1kHz, got ${nearest1k.db}`);
});

test('耳机 PEQ 校准库（IE 200 / AirPods Pro 2）、AutoEQ 文本导入与设备自动识别', () => {
  const ie200 = findHeadphoneProfile('sennheiser-ie200-stock');
  const ie200Sealed = findHeadphoneProfile('sennheiser-ie200-sealed');
  const app2 = findHeadphoneProfile('apple-airpods-pro-2');
  assert.ok(ie200 && ie200Sealed && app2);

  // IE 200 精准 PEQ 在 5.85kHz 附近明显压制齿音峰，并自动计算合并防削波净空
  const cfg = { ...DEFAULT_DSP_CONFIG, enabled: true, headphoneProfileId: ie200.id, headphoneIntensity: 1 };
  assert.equal(isDspProcessingActive(cfg), true);
  const peq = computeEffectivePeqFilters(cfg);
  const curve = computeEqFrequencyResponse([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 48000, 96, peq);
  const at5850 = curve.reduce((best, p) => (Math.abs(p.freq - 5850) < Math.abs(best.freq - 5850) ? p : best));
  assert.ok(at5850.db < -3.0, `IE 200 should attenuate ~5.85kHz peak, got ${at5850.db}dB`);

  // 叠加低音预设时，自动净空会进一步加深保护防削波
  const stacked = { ...applyDspPreset(cfg, 'bass'), headphoneProfileId: ie200.id };
  const stackedPreamp = computeEffectivePreampDb(stacked, computeEffectiveBands(stacked), peq);
  assert.ok(stackedPreamp <= -7.0, `stacked preamp should prevent clipping, got ${stackedPreamp}dB`);

  // AutoEQ 标准 ParametricEQ 文本解析（含 ON/OFF、LS/PK/HS）
  const parsed = parseAutoEqParametricText(
    [
      'Preamp: -4.2 dB',
      'Filter 1: ON LSC Fc 85 Hz Gain 4.2 dB Q 0.71',
      'Filter 2: OFF PK Fc 500 Hz Gain 3.0 dB Q 1.00',
      'Filter 3: ON PK Fc 5850 Hz Gain -4.2 dB Q 4.20',
      'Filter 4: ON HSC Fc 13000 Hz Gain 1.5 dB Q 0.71',
    ].join('\n'),
    '我的 IE 200',
  );
  assert.ok(parsed);
  assert.equal(parsed.profile.model, '我的 IE 200');
  assert.equal(parsed.profile.preampDb, -4.2);
  assert.equal(parsed.profile.filters.length, 3);
  assert.equal(parsed.skippedCount, 1);

  // 输出设备自动匹配（AirPods Pro 命中内置轻校准；外放扬声器跳过耳机校准）
  assert.equal(matchBuiltinHeadphoneForDevice('Fly 的 AirPods Pro')?.id, 'apple-airpods-pro-2');
  assert.equal(isSpeakerOutputDevice('系统扬声器'), true);
  assert.equal(matchBuiltinHeadphoneForDevice('iPhone Speaker'), null);
});
