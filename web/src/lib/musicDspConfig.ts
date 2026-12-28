import {
  findHeadphoneProfile,
  formatHeadphoneLabel,
  scaleHeadphoneFilters,
} from './musicHeadphonePeq';
import type {
  MusicAudioSpec,
  MusicDeviceProfileId,
  MusicDspConfig,
  MusicEqPresetId,
  MusicHeadphoneProfile,
  MusicPeqBand,
  MusicReverbPresetId,
} from './musicTypes';

export const MUSIC_EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export const MUSIC_EQ_BAND_LABELS = [
  '31',
  '62',
  '125',
  '250',
  '500',
  '1k',
  '2k',
  '4k',
  '8k',
  '16k',
] as const;

export interface MusicDspPresetDefinition {
  id: Exclude<MusicEqPresetId, 'custom'>;
  label: string;
  tagline: string;
  bands: readonly [number, number, number, number, number, number, number, number, number, number];
  stereoWidth: number;
  crossfeed: number;
  reverbPreset: MusicReverbPresetId;
  reverbWet: number;
  tubeWarmth: number;
  loudnessNormalize: boolean;
}

export const MUSIC_DSP_PRESETS: readonly MusicDspPresetDefinition[] = [
  {
    id: 'original',
    label: '原声纯净',
    tagline: '直出无染色，还原母带原貌',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    stereoWidth: 1,
    crossfeed: 0,
    reverbPreset: 'off',
    reverbWet: 0,
    tubeWarmth: 0,
    loudnessNormalize: false,
  },
  {
    id: 'vinyl',
    label: '黑胶暖声',
    tagline: '温润低频与模拟偶次谐波',
    bands: [1.5, 2.5, 2, 1, 0.5, 0.5, 0, -1, -2, -2.5],
    stereoWidth: 1.05,
    crossfeed: 0.25,
    reverbPreset: 'vinyl_room',
    reverbWet: 0.1,
    tubeWarmth: 0.42,
    loudnessNormalize: false,
  },
  {
    id: 'hifi',
    label: 'Hi-Fi 监听',
    tagline: '细腻空气感与精准乐器分离',
    bands: [1.5, 1, 0, -0.5, 0, 0.5, 1.5, 2, 2.5, 2],
    stereoWidth: 1.15,
    crossfeed: 0.15,
    reverbPreset: 'off',
    reverbWet: 0,
    tubeWarmth: 0.08,
    loudnessNormalize: false,
  },
  {
    id: 'vocal',
    label: '清澈人声',
    tagline: '突出嗓音质感，收紧低频浑浊',
    bands: [-1.5, -1, -1.5, -2, 1, 2.5, 3.5, 2.5, 1, 0],
    stereoWidth: 1.02,
    crossfeed: 0.1,
    reverbPreset: 'studio',
    reverbWet: 0.08,
    tubeWarmth: 0.12,
    loudnessNormalize: false,
  },
  {
    id: 'bass',
    label: '澎湃低音',
    tagline: '深潜弹性低频，自动防削波',
    bands: [5.5, 6, 4, 1, -0.5, 0, 0.5, 1.5, 1.5, 1],
    stereoWidth: 1.08,
    crossfeed: 0,
    reverbPreset: 'off',
    reverbWet: 0,
    tubeWarmth: 0.18,
    loudnessNormalize: false,
  },
  {
    id: 'live',
    label: 'Live 现场',
    tagline: '开阔临场声场与演出空间感',
    bands: [2, 2.5, 1, -1, 0, 1, 2.5, 3, 2.5, 1.5],
    stereoWidth: 1.32,
    crossfeed: 0.2,
    reverbPreset: 'livehouse',
    reverbWet: 0.22,
    tubeWarmth: 0.15,
    loudnessNormalize: false,
  },
  {
    id: 'classical',
    label: '古典交响',
    tagline: '自然高频延展与音乐厅纵深',
    bands: [1, 1.5, 0.5, 0, 0, 0.5, 1, 2, 3, 3.5],
    stereoWidth: 1.25,
    crossfeed: 0.3,
    reverbPreset: 'concert_hall',
    reverbWet: 0.18,
    tubeWarmth: 0,
    loudnessNormalize: false,
  },
  {
    id: 'acg',
    label: 'ACG / 电音',
    tagline: '紧实律动鼓点与通透高频泛音',
    bands: [4, 3.5, 1, -1.5, 0, 1, 2.5, 3.5, 3, 2],
    stereoWidth: 1.2,
    crossfeed: 0,
    reverbPreset: 'off',
    reverbWet: 0,
    tubeWarmth: 0.08,
    loudnessNormalize: false,
  },
  {
    id: 'night',
    label: '深夜护耳',
    tagline: '柔化刺耳频段，动态平衡不惊扰',
    bands: [-2.5, -1.5, 0, 1, 1.5, 2, 1.5, -1, -2.5, -3.5],
    stereoWidth: 0.95,
    crossfeed: 0.35,
    reverbPreset: 'off',
    reverbWet: 0,
    tubeWarmth: 0.2,
    loudnessNormalize: true,
  },
];

export interface MusicDeviceProfileDefinition {
  id: MusicDeviceProfileId;
  label: string;
  desc: string;
  bands: readonly [number, number, number, number, number, number, number, number, number, number];
}

export const MUSIC_DEVICE_PROFILES: readonly MusicDeviceProfileDefinition[] = [
  {
    id: 'none',
    label: '关闭补偿',
    desc: '不做耳机/音箱频响补偿',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'airpods_pro',
    label: '入耳式耳机',
    desc: '补足极低频下潜与高频空气感（AirPods 等）',
    bands: [2, 1.5, 0, -1, 0, 0.5, 0, -1, 1.5, 2],
  },
  {
    id: 'over_ear_anc',
    label: '头戴降噪耳机',
    desc: '削减中低频闷糊感，增强透明度（XM5 / Bose 等）',
    bands: [0, -1, -2, -1.5, 0, 1, 1.5, 2, 1.5, 1],
  },
  {
    id: 'desktop_speaker',
    label: '桌面小音箱',
    desc: '增强中低频厚度，缓解近场单薄感',
    bands: [1.5, 3, 2, 0.5, 0, 0.5, 1, 1, 0.5, 0],
  },
  {
    id: 'tv_speaker',
    label: '电视扬声器',
    desc: '增强人声对白清晰度并抑制破音',
    bands: [-3, -1, 1.5, 1, 1.5, 2.5, 2.5, 1, -0.5, -1.5],
  },
];

export const MUSIC_REVERB_PRESETS: ReadonlyArray<{
  id: MusicReverbPresetId;
  label: string;
  decaySec: number;
  predelayMs: number;
  dampingHz: number;
}> = [
  { id: 'off', label: '关闭', decaySec: 0, predelayMs: 0, dampingHz: 12000 },
  { id: 'studio', label: '录音室', decaySec: 0.55, predelayMs: 8, dampingHz: 7500 },
  { id: 'vinyl_room', label: '黑胶客厅', decaySec: 0.85, predelayMs: 12, dampingHz: 4800 },
  { id: 'livehouse', label: 'Livehouse', decaySec: 1.45, predelayMs: 18, dampingHz: 6200 },
  { id: 'concert_hall', label: '音乐厅', decaySec: 2.3, predelayMs: 28, dampingHz: 5400 },
];

export const DEFAULT_DSP_CONFIG: MusicDspConfig = {
  enabled: false,
  presetId: 'original',
  bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  preampAuto: true,
  preampDb: 0,
  limiterEnabled: true,
  loudnessNormalize: false,
  stereoWidth: 1,
  crossfeed: 0,
  reverbPreset: 'off',
  reverbWet: 0,
  tubeWarmth: 0,
  deviceProfileId: 'none',
  headphoneProfileId: 'none',
  headphoneIntensity: 1,
  autoSwitchByOutputDevice: true,
  crossfadeSec: 0,
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function sanitizeDspConfig(raw: Partial<MusicDspConfig> | null | undefined): MusicDspConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_DSP_CONFIG, bands: [...DEFAULT_DSP_CONFIG.bands] };
  const validPreset: MusicEqPresetId =
    raw.presetId === 'custom' || MUSIC_DSP_PRESETS.some(p => p.id === raw.presetId)
      ? (raw.presetId as MusicEqPresetId)
      : 'original';
  const validReverb = MUSIC_REVERB_PRESETS.some(r => r.id === raw.reverbPreset)
    ? raw.reverbPreset!
    : 'off';
  const validDevice = MUSIC_DEVICE_PROFILES.some(d => d.id === raw.deviceProfileId)
    ? raw.deviceProfileId!
    : 'none';
  const bands = Array.from({ length: MUSIC_EQ_BANDS.length }, (_, idx) => {
    const val = Array.isArray(raw.bands) ? Number(raw.bands[idx]) : 0;
    return Number.isFinite(val) ? Math.round(clamp(val, -12, 12) * 10) / 10 : 0;
  });

  return {
    enabled: Boolean(raw.enabled),
    presetId: validPreset,
    bands,
    preampAuto: raw.preampAuto !== false,
    preampDb: Number.isFinite(Number(raw.preampDb))
      ? Math.round(clamp(Number(raw.preampDb), -12, 6) * 10) / 10
      : 0,
    limiterEnabled: raw.limiterEnabled !== false,
    loudnessNormalize: Boolean(raw.loudnessNormalize),
    stereoWidth: Number.isFinite(Number(raw.stereoWidth))
      ? Math.round(clamp(Number(raw.stereoWidth), 0, 1.6) * 100) / 100
      : 1,
    crossfeed: Number.isFinite(Number(raw.crossfeed))
      ? Math.round(clamp(Number(raw.crossfeed), 0, 1) * 100) / 100
      : 0,
    reverbPreset: validReverb,
    reverbWet: Number.isFinite(Number(raw.reverbWet))
      ? Math.round(clamp(Number(raw.reverbWet), 0, 0.45) * 100) / 100
      : 0,
    tubeWarmth: Number.isFinite(Number(raw.tubeWarmth))
      ? Math.round(clamp(Number(raw.tubeWarmth), 0, 1) * 100) / 100
      : 0,
    deviceProfileId: validDevice,
    headphoneProfileId:
      typeof raw.headphoneProfileId === 'string' && raw.headphoneProfileId.trim()
        ? raw.headphoneProfileId.trim()
        : 'none',
    headphoneIntensity: Number.isFinite(Number(raw.headphoneIntensity))
      ? Math.round(clamp(Number(raw.headphoneIntensity), 0.25, 1.25) * 100) / 100
      : 1,
    autoSwitchByOutputDevice: raw.autoSwitchByOutputDevice !== false,
    crossfadeSec: Number.isFinite(Number(raw.crossfadeSec))
      ? Math.round(clamp(Number(raw.crossfadeSec), 0, 6))
      : 0,
  };
}

/** 将场景预设应用到当前配置（保留耳机 PEQ 校准、设备补偿、限幅与交叉淡化偏好） */
export function applyDspPreset(
  current: MusicDspConfig,
  presetId: Exclude<MusicEqPresetId, 'custom'>,
): MusicDspConfig {
  const def = MUSIC_DSP_PRESETS.find(p => p.id === presetId) ?? MUSIC_DSP_PRESETS[0];
  const hasOtherEffect =
    current.deviceProfileId !== 'none' ||
    (current.headphoneProfileId !== 'none' && Boolean(current.headphoneProfileId)) ||
    current.crossfadeSec > 0 ||
    current.preampDb !== 0;
  return {
    ...current,
    enabled: presetId === 'original' ? hasOtherEffect : true,
    presetId: def.id,
    bands: [...def.bands],
    stereoWidth: def.stereoWidth,
    crossfeed: def.crossfeed,
    reverbPreset: def.reverbPreset,
    reverbWet: def.reverbWet,
    tubeWarmth: def.tubeWarmth,
    loudnessNormalize: def.loudnessNormalize,
  };
}

/** 解析当前激活的耳机 PEQ 滤波器（按校准强度缩放） */
export function computeEffectivePeqFilters(
  config: MusicDspConfig,
  customProfiles: readonly MusicHeadphoneProfile[] = [],
): MusicPeqBand[] {
  const profile = findHeadphoneProfile(config.headphoneProfileId, customProfiles);
  return scaleHeadphoneFilters(profile, config.headphoneIntensity);
}

/** 叠加场景 EQ 与设备声学补偿曲线，输出最终作用于 10 段滤波器的增益（dB） */
export function computeEffectiveBands(config: MusicDspConfig): number[] {
  const device =
    MUSIC_DEVICE_PROFILES.find(d => d.id === config.deviceProfileId) ?? MUSIC_DEVICE_PROFILES[0];
  return MUSIC_EQ_BANDS.map((_, i) => {
    const base = Number(config.bands[i]) || 0;
    const comp = device.bands[i] || 0;
    return Math.round(clamp(base + comp, -15, 15) * 10) / 10;
  });
}

/** 计算前置衰减净空（Headroom）：综合 10 段 EQ 与耳机 PEQ 叠加后的真实峰值自动衰减，避免数字削波 */
export function computeEffectivePreampDb(
  config: MusicDspConfig,
  effectiveBands?: number[],
  peqFilters?: readonly MusicPeqBand[],
): number {
  const bands = effectiveBands ?? computeEffectiveBands(config);
  const peakBandBoost = bands.reduce((acc, v) => (v > acc ? v : acc), 0);
  let autoHeadroom = config.preampAuto && peakBandBoost > 0 ? -peakBandBoost * 0.85 : 0;

  if (config.preampAuto && peqFilters && peqFilters.length > 0) {
    const curve = computeEqFrequencyResponse(bands, 48000, 64, peqFilters);
    const maxCombinedPeak = curve.reduce((acc, p) => (p.db > acc ? p.db : acc), 0);
    if (maxCombinedPeak > 0) {
      autoHeadroom = Math.min(autoHeadroom, -maxCombinedPeak * 0.92);
    }
  }
  return Math.round(clamp(autoHeadroom + config.preampDb, -18, 6) * 10) / 10;
}

/** 判断当前配置是否需要经过 DSP 管线（false 表示完全直出 Bypass，零损耗、零额外代理流量） */
export function isDspProcessingActive(
  config: MusicDspConfig,
  customProfiles: readonly MusicHeadphoneProfile[] = [],
): boolean {
  if (!config.enabled) return false;
  const effectiveBands = computeEffectiveBands(config);
  if (effectiveBands.some(db => Math.abs(db) >= 0.05)) return true;
  if (computeEffectivePeqFilters(config, customProfiles).length > 0) return true;
  if (config.loudnessNormalize) return true;
  if (Math.abs(config.stereoWidth - 1) >= 0.01) return true;
  if (config.crossfeed >= 0.01) return true;
  if (config.reverbPreset !== 'off' && config.reverbWet >= 0.01) return true;
  if (config.tubeWarmth >= 0.01) return true;
  if (Math.abs(config.preampDb) >= 0.05) return true;
  if (config.crossfadeSec > 0) return true;
  return false;
}

/** 人耳对数听感音量映射（0~1 UI 滑块 → 实际线性能量增益 0~1） */
export function volumeToPerceptualGain(volume: number): number {
  const v = clamp(Number.isFinite(volume) ? volume : 0, 0, 1);
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return Math.pow(v, 2.2);
}

/** 获取当前配置在界面上的简短徽标文案 */
export function getDspBadgeLabel(
  config: MusicDspConfig,
  customProfiles: readonly MusicHeadphoneProfile[] = [],
): string {
  if (!isDspProcessingActive(config, customProfiles)) return '原声';
  const hp = findHeadphoneProfile(config.headphoneProfileId, customProfiles);
  if (config.presetId === 'custom') return hp ? `${hp.model} · 自定义` : '自定义音效';
  const preset = MUSIC_DSP_PRESETS.find(p => p.id === config.presetId);
  if (preset && preset.id !== 'original') {
    return hp ? `${hp.model} · ${preset.label}` : preset.label;
  }
  if (hp) return formatHeadphoneLabel(hp);
  if (config.deviceProfileId !== 'none') {
    return MUSIC_DEVICE_PROFILES.find(d => d.id === config.deviceProfileId)?.label ?? '已开音效';
  }
  if (config.loudnessNormalize) return '响度均衡';
  if (config.reverbPreset !== 'off' && config.reverbWet > 0) return '空间混响';
  if (Math.abs(config.stereoWidth - 1) > 0.01) return '声场拓宽';
  if (config.crossfeed > 0) return '耳机声场';
  return '音效开';
}

/** 格式化真实音频规格，例如 "24bit / 96kHz · 2840kbps" 或 "16bit / 44.1kHz" */
export function formatMusicAudioSpec(
  spec?: MusicAudioSpec | null,
  opts?: { compact?: boolean },
): string {
  if (!spec) return '';
  const parts: string[] = [];
  const srText =
    spec.sampleRate && spec.sampleRate > 0
      ? `${Number((spec.sampleRate / 1000).toFixed(1))}kHz`
      : '';
  if (spec.bitDepth && srText) {
    parts.push(`${spec.bitDepth}bit/${srText}`);
  } else if (spec.bitDepth) {
    parts.push(`${spec.bitDepth}bit`);
  } else if (srText) {
    parts.push(srText);
  }
  if (!opts?.compact && spec.bitrateKbps && spec.bitrateKbps > 0) {
    parts.push(`${spec.bitrateKbps}kbps`);
  }
  return parts.join(' · ');
}

/**
 * 纯数学计算 10 段双二阶滤波器 + 可选耳机真 PEQ 滤波器（Audio EQ Cookbook）的合成幅频响应曲线（单位 dB），
 * 不依赖 AudioContext，供音效面板在直出模式与原生引擎模式下都能实时渲染频响曲线。
 */
export function computeEqFrequencyResponse(
  effectiveBands: readonly number[],
  sampleRate = 48000,
  numPoints = 64,
  peqFilters: readonly MusicPeqBand[] = [],
): Array<{ freq: number; db: number }> {
  const minLog = Math.log10(20);
  const maxLog = Math.log10(20000);
  const eqCoeffs = MUSIC_EQ_BANDS.map((fc, idx) => {
    const gainDb = Number(effectiveBands[idx]) || 0;
    const type: 'lowshelf' | 'peaking' | 'highshelf' =
      idx === 0 ? 'lowshelf' : idx === MUSIC_EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
    return makeBiquadCoeffs(type, fc, sampleRate, gainDb, type === 'peaking' ? 1.41 : 0.707);
  });
  const peqCoeffs = peqFilters.map(f =>
    makeBiquadCoeffs(f.type, f.freq, sampleRate, f.gainDb, f.q),
  );
  const coeffs = [...peqCoeffs, ...eqCoeffs];

  const points: Array<{ freq: number; db: number }> = [];
  for (let i = 0; i < numPoints; i++) {
    const t = numPoints <= 1 ? 0 : i / (numPoints - 1);
    const freq = Math.pow(10, minLog + t * (maxLog - minLog));
    const w = (2 * Math.PI * freq) / sampleRate;
    const cosW = Math.cos(w);
    const cos2W = Math.cos(2 * w);
    const sinW = Math.sin(w);
    const sin2W = Math.sin(2 * w);

    let totalDb = 0;
    for (const c of coeffs) {
      if (c.unity) continue;
      const numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W;
      const numIm = -c.b1 * sinW - c.b2 * sin2W;
      const denRe = 1 + c.a1 * cosW + c.a2 * cos2W;
      const denIm = -c.a1 * sinW - c.a2 * sin2W;
      const magSq = (numRe * numRe + numIm * numIm) / Math.max(1e-18, denRe * denRe + denIm * denIm);
      totalDb += 10 * Math.log10(Math.max(1e-12, magSq));
    }
    points.push({ freq, db: clamp(totalDb, -18, 18) });
  }
  return points;
}

function makeBiquadCoeffs(
  type: 'lowshelf' | 'peaking' | 'highshelf',
  fc: number,
  fs: number,
  gainDb: number,
  Q: number,
): { b0: number; b1: number; b2: number; a1: number; a2: number; unity: boolean } {
  if (Math.abs(gainDb) < 0.01) {
    return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0, unity: true };
  }
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * Math.min(fc, fs * 0.45)) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'peaking') {
    const alpha = sinW0 / (2 * Math.max(0.25, Q));
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const alpha = sinW0 / (2 * Math.max(0.25, Q));
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else {
    const alpha = sinW0 / (2 * Math.max(0.25, Q));
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
    unity: false,
  };
}

const STORAGE_DSP = 'cinebox:music:dsp:v2';
const LEGACY_STORAGE_EQ = 'cinebox:music:eq';

export function readStoredDspConfig(): MusicDspConfig {
  try {
    const raw = localStorage.getItem(STORAGE_DSP);
    if (raw) {
      return sanitizeDspConfig(JSON.parse(raw) as Partial<MusicDspConfig>);
    }
    // 兼容迁移旧版 4 预设设置
    const legacy = localStorage.getItem(LEGACY_STORAGE_EQ);
    if (legacy === 'vinyl' || legacy === 'bass' || legacy === 'night') {
      return applyDspPreset(DEFAULT_DSP_CONFIG, legacy);
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_DSP_CONFIG, bands: [...DEFAULT_DSP_CONFIG.bands] };
}

export function writeStoredDspConfig(config: MusicDspConfig): void {
  try {
    localStorage.setItem(STORAGE_DSP, JSON.stringify(config));
  } catch {
    // ignore storage errors
  }
}
