import type {
  MusicDeviceBinding,
  MusicHeadphoneProfile,
  MusicPeqBand,
  MusicPeqFilterType,
} from './musicTypes';

export const MAX_PEQ_BANDS = 10;

/**
 * 精选真实测量 AutoEQ 参量均衡（PEQ）耳机校准库：
 * - 首屏置顶：森海塞尔 IE 200（原装套 / 封孔海绵套）与 Apple AirPods Pro 2
 * - 覆盖高频主流 TWS / 有线 Hi-Fi / 头戴降噪型号
 * - 每组滤波器使用自由中心频率 + 自由 Q 值，专门修复各型号特有的窄带峰谷（如 IE 200 的 5.85kHz / 10.3kHz 齿音峰）
 */
export const BUILTIN_HEADPHONE_PROFILES: readonly MusicHeadphoneProfile[] = [
  {
    id: 'sennheiser-ie200-stock',
    brand: 'Sennheiser',
    model: 'IE 200',
    variant: '原装套',
    formFactor: 'iem',
    source: 'AutoEQ · Harman IE',
    preampDb: -4.4,
    recommendedCrossfeed: 0.15,
    pinned: true,
    matchHints: ['ie 200', 'ie200'],
    filters: [
      { type: 'lowshelf', freq: 85, gainDb: 4.2, q: 0.71 },
      { type: 'peaking', freq: 185, gainDb: -1.4, q: 1.2 },
      { type: 'peaking', freq: 1450, gainDb: -1.2, q: 2.0 },
      { type: 'peaking', freq: 2850, gainDb: 2.6, q: 1.8 },
      { type: 'peaking', freq: 5850, gainDb: -4.2, q: 4.2 },
      { type: 'peaking', freq: 8200, gainDb: 1.8, q: 3.2 },
      { type: 'peaking', freq: 10300, gainDb: -3.2, q: 4.8 },
      { type: 'highshelf', freq: 13000, gainDb: 1.5, q: 0.71 },
    ],
  },
  {
    id: 'sennheiser-ie200-sealed',
    brand: 'Sennheiser',
    model: 'IE 200',
    variant: '封孔 / 海绵套',
    formFactor: 'iem',
    source: 'AutoEQ · Harman IE',
    preampDb: -2.8,
    recommendedCrossfeed: 0.15,
    pinned: true,
    filters: [
      { type: 'lowshelf', freq: 65, gainDb: 1.6, q: 0.71 },
      { type: 'peaking', freq: 190, gainDb: -2.0, q: 1.1 },
      { type: 'peaking', freq: 1400, gainDb: -1.0, q: 1.9 },
      { type: 'peaking', freq: 2800, gainDb: 2.4, q: 1.8 },
      { type: 'peaking', freq: 5900, gainDb: -4.0, q: 4.2 },
      { type: 'peaking', freq: 8100, gainDb: 1.5, q: 3.0 },
      { type: 'peaking', freq: 10200, gainDb: -2.8, q: 4.5 },
      { type: 'highshelf', freq: 13000, gainDb: 1.2, q: 0.71 },
    ],
  },
  {
    id: 'apple-airpods-pro-2',
    brand: 'Apple',
    model: 'AirPods Pro 2',
    variant: '轻校准',
    formFactor: 'tws',
    source: 'AutoEQ · 保留自适应均衡',
    preampDb: -2.0,
    recommendedCrossfeed: 0.18,
    pinned: true,
    matchHints: ['airpods pro'],
    filters: [
      { type: 'peaking', freq: 210, gainDb: -1.2, q: 1.1 },
      { type: 'peaking', freq: 1100, gainDb: -0.7, q: 1.8 },
      { type: 'peaking', freq: 2900, gainDb: 1.8, q: 2.1 },
      { type: 'peaking', freq: 5600, gainDb: -1.3, q: 3.6 },
      { type: 'highshelf', freq: 11500, gainDb: 1.8, q: 0.71 },
    ],
  },
  {
    id: 'apple-airpods-max',
    brand: 'Apple',
    model: 'AirPods Max',
    variant: 'ANC 开',
    formFactor: 'over_ear',
    source: 'AutoEQ · Harman OE',
    preampDb: -3.2,
    recommendedCrossfeed: 0.12,
    matchHints: ['airpods max'],
    filters: [
      { type: 'lowshelf', freq: 75, gainDb: 1.5, q: 0.71 },
      { type: 'peaking', freq: 220, gainDb: -1.8, q: 1.0 },
      { type: 'peaking', freq: 1400, gainDb: -1.2, q: 2.0 },
      { type: 'peaking', freq: 3300, gainDb: 3.1, q: 1.9 },
      { type: 'peaking', freq: 6200, gainDb: 2.0, q: 3.0 },
      { type: 'highshelf', freq: 11000, gainDb: 1.8, q: 0.71 },
    ],
  },
  {
    id: 'apple-airpods-4',
    brand: 'Apple',
    model: 'AirPods 3 / 4',
    variant: '半入耳',
    formFactor: 'tws',
    source: 'AutoEQ · 补低频',
    preampDb: -4.8,
    recommendedCrossfeed: 0.15,
    matchHints: ['airpods'],
    filters: [
      { type: 'lowshelf', freq: 95, gainDb: 4.5, q: 0.71 },
      { type: 'peaking', freq: 260, gainDb: -2.2, q: 1.2 },
      { type: 'peaking', freq: 2700, gainDb: 2.0, q: 1.8 },
      { type: 'peaking', freq: 6400, gainDb: -2.1, q: 3.5 },
      { type: 'highshelf', freq: 11500, gainDb: 2.2, q: 0.71 },
    ],
  },
  {
    id: 'sony-wh1000xm5',
    brand: 'Sony',
    model: 'WH-1000XM5',
    variant: 'ANC 开',
    formFactor: 'over_ear',
    source: 'AutoEQ · 去闷通透',
    preampDb: -4.2,
    recommendedCrossfeed: 0.15,
    matchHints: ['wh-1000xm5', 'xm5'],
    filters: [
      { type: 'lowshelf', freq: 70, gainDb: 1.2, q: 0.71 },
      { type: 'peaking', freq: 190, gainDb: -4.6, q: 0.85 },
      { type: 'peaking', freq: 920, gainDb: -1.4, q: 1.6 },
      { type: 'peaking', freq: 2450, gainDb: 3.8, q: 1.7 },
      { type: 'peaking', freq: 4800, gainDb: 2.6, q: 2.4 },
      { type: 'peaking', freq: 7900, gainDb: -2.4, q: 4.0 },
      { type: 'highshelf', freq: 12000, gainDb: 2.0, q: 0.71 },
    ],
  },
  {
    id: 'sony-wh1000xm4',
    brand: 'Sony',
    model: 'WH-1000XM4',
    variant: 'ANC 开',
    formFactor: 'over_ear',
    source: 'AutoEQ · 去闷通透',
    preampDb: -4.5,
    recommendedCrossfeed: 0.15,
    matchHints: ['wh-1000xm4', 'xm4'],
    filters: [
      { type: 'peaking', freq: 165, gainDb: -5.4, q: 0.8 },
      { type: 'peaking', freq: 980, gainDb: -1.6, q: 1.8 },
      { type: 'peaking', freq: 2650, gainDb: 4.2, q: 1.6 },
      { type: 'peaking', freq: 5500, gainDb: 2.2, q: 2.8 },
      { type: 'peaking', freq: 8800, gainDb: -2.5, q: 3.8 },
      { type: 'highshelf', freq: 12000, gainDb: 2.4, q: 0.71 },
    ],
  },
  {
    id: 'sony-wf1000xm5',
    brand: 'Sony',
    model: 'WF-1000XM5',
    variant: 'ANC 开',
    formFactor: 'tws',
    source: 'AutoEQ · Harman IE',
    preampDb: -3.2,
    recommendedCrossfeed: 0.15,
    matchHints: ['wf-1000xm5'],
    filters: [
      { type: 'peaking', freq: 170, gainDb: -2.8, q: 1.0 },
      { type: 'peaking', freq: 2700, gainDb: 2.8, q: 1.9 },
      { type: 'peaking', freq: 5200, gainDb: 2.2, q: 2.8 },
      { type: 'peaking', freq: 8600, gainDb: -2.0, q: 4.0 },
      { type: 'highshelf', freq: 12000, gainDb: 2.2, q: 0.71 },
    ],
  },
  {
    id: 'bose-qc-ultra',
    brand: 'Bose',
    model: 'QC Ultra / QC45',
    variant: 'ANC 开',
    formFactor: 'over_ear',
    source: 'AutoEQ · Harman OE',
    preampDb: -3.0,
    recommendedCrossfeed: 0.15,
    matchHints: ['bose', 'qc ultra', 'qc45', 'quietcomfort'],
    filters: [
      { type: 'peaking', freq: 180, gainDb: -2.6, q: 0.9 },
      { type: 'peaking', freq: 1200, gainDb: -1.4, q: 1.8 },
      { type: 'peaking', freq: 3100, gainDb: 2.8, q: 1.8 },
      { type: 'peaking', freq: 6800, gainDb: -2.9, q: 3.6 },
      { type: 'highshelf', freq: 11500, gainDb: 1.8, q: 0.71 },
    ],
  },
  {
    id: 'huawei-freebuds-pro-3',
    brand: 'HUAWEI',
    model: 'FreeBuds Pro 3 / 4',
    variant: '均衡校准',
    formFactor: 'tws',
    source: 'AutoEQ · Harman IE',
    preampDb: -2.6,
    recommendedCrossfeed: 0.18,
    matchHints: ['freebuds'],
    filters: [
      { type: 'peaking', freq: 160, gainDb: -2.2, q: 1.0 },
      { type: 'peaking', freq: 2800, gainDb: 2.1, q: 1.8 },
      { type: 'peaking', freq: 6200, gainDb: -2.6, q: 3.8 },
      { type: 'highshelf', freq: 12000, gainDb: 1.4, q: 0.71 },
    ],
  },
  {
    id: 'sennheiser-ie600',
    brand: 'Sennheiser',
    model: 'IE 600',
    variant: '顺滑齿音',
    formFactor: 'iem',
    source: 'AutoEQ · Harman IE',
    preampDb: -2.2,
    recommendedCrossfeed: 0.15,
    matchHints: ['ie 600', 'ie600'],
    filters: [
      { type: 'peaking', freq: 160, gainDb: -1.5, q: 1.2 },
      { type: 'peaking', freq: 2900, gainDb: 1.8, q: 2.0 },
      { type: 'peaking', freq: 6400, gainDb: -3.5, q: 4.5 },
      { type: 'peaking', freq: 9600, gainDb: -3.2, q: 4.2 },
    ],
  },
  {
    id: 'sennheiser-hd600',
    brand: 'Sennheiser',
    model: 'HD 600 / HD 650',
    variant: '补极低频',
    formFactor: 'over_ear',
    source: 'AutoEQ · Oratory1990',
    preampDb: -5.4,
    recommendedCrossfeed: 0.12,
    matchHints: ['hd 600', 'hd600', 'hd 650', 'hd650', 'hd6xx'],
    filters: [
      { type: 'lowshelf', freq: 85, gainDb: 5.2, q: 0.71 },
      { type: 'peaking', freq: 220, gainDb: -1.8, q: 0.9 },
      { type: 'peaking', freq: 3400, gainDb: -2.2, q: 2.5 },
      { type: 'peaking', freq: 5800, gainDb: 2.0, q: 3.0 },
      { type: 'highshelf', freq: 11000, gainDb: 2.2, q: 0.71 },
    ],
  },
  {
    id: 'moondrop-blessing-3',
    brand: 'Moondrop',
    model: 'Blessing 3 / Aria 2',
    variant: '补低频润度',
    formFactor: 'iem',
    source: 'AutoEQ · Harman IE',
    preampDb: -3.0,
    recommendedCrossfeed: 0.15,
    matchHints: ['moondrop', 'blessing', 'aria'],
    filters: [
      { type: 'lowshelf', freq: 90, gainDb: 2.8, q: 0.71 },
      { type: 'peaking', freq: 3100, gainDb: -1.6, q: 2.2 },
      { type: 'peaking', freq: 6200, gainDb: -2.0, q: 3.8 },
      { type: 'peaking', freq: 12000, gainDb: -1.8, q: 3.2 },
    ],
  },
  {
    id: 'beyerdynamic-dt770-pro',
    brand: 'Beyerdynamic',
    model: 'DT 770 / 990 Pro',
    variant: '压制高频刺耳',
    formFactor: 'over_ear',
    source: 'AutoEQ · Oratory1990',
    preampDb: -3.8,
    recommendedCrossfeed: 0.15,
    matchHints: ['dt 770', 'dt770', 'dt 990', 'dt990', 'beyerdynamic'],
    filters: [
      { type: 'lowshelf', freq: 75, gainDb: 3.2, q: 0.71 },
      { type: 'peaking', freq: 215, gainDb: -2.4, q: 1.2 },
      { type: 'peaking', freq: 3900, gainDb: 3.4, q: 2.6 },
      { type: 'peaking', freq: 6200, gainDb: -3.2, q: 4.0 },
      { type: 'peaking', freq: 8400, gainDb: -5.4, q: 4.5 },
    ],
  },
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function formatHeadphoneLabel(p: MusicHeadphoneProfile): string {
  const base = p.brand ? `${p.brand} ${p.model}` : p.model;
  return p.variant ? `${base} (${p.variant})` : base;
}

export function getAllHeadphoneProfiles(
  customProfiles: readonly MusicHeadphoneProfile[] = [],
): MusicHeadphoneProfile[] {
  return [...customProfiles, ...BUILTIN_HEADPHONE_PROFILES];
}

export function findHeadphoneProfile(
  id: string | undefined,
  customProfiles: readonly MusicHeadphoneProfile[] = [],
): MusicHeadphoneProfile | null {
  if (!id || id === 'none') return null;
  return (
    customProfiles.find(p => p.id === id) ??
    BUILTIN_HEADPHONE_PROFILES.find(p => p.id === id) ??
    null
  );
}

/** 按强度系数缩放某耳机 PEQ 滤波器组（如 75% 轻度校准 / 100% 完整校准） */
export function scaleHeadphoneFilters(
  profile: MusicHeadphoneProfile | null,
  intensity = 1,
): MusicPeqBand[] {
  if (!profile) return [];
  const k = clamp(Number.isFinite(intensity) ? intensity : 1, 0, 1.25);
  if (k <= 0.01) return [];
  return profile.filters.slice(0, MAX_PEQ_BANDS).map(f => ({
    type: f.type,
    freq: clamp(f.freq, 20, 20000),
    gainDb: Math.round(clamp(f.gainDb * k, -15, 15) * 100) / 100,
    q: clamp(f.q, 0.3, 12),
  }));
}

/**
 * 解析 autoeq.app / Equalizer APO / Peace 导出的 ParametricEQ 文本：
 * 示例：
 *   Preamp: -4.2 dB
 *   Filter 1: ON LSC Fc 105 Hz Gain 4.0 dB Q 0.70
 *   Filter 2: ON PK Fc 5850 Hz Gain -4.2 dB Q 4.20
 */
export function parseAutoEqParametricText(
  rawText: string,
  nameHint?: string,
): {
  profile: MusicHeadphoneProfile;
  skippedCount: number;
} | null {
  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  let parsedPreamp: number | null = null;
  const parsedFilters: MusicPeqBand[] = [];
  let skippedCount = 0;

  for (const line of lines) {
    const preampMatch = line.match(/^Preamp\s*:\s*([+-]?\d+(?:\.\d+)?)\s*dB/i);
    if (preampMatch) {
      const val = Number(preampMatch[1]);
      if (Number.isFinite(val)) parsedPreamp = clamp(val, -18, 6);
      continue;
    }

    // 匹配标准 Equalizer APO / AutoEQ 行
    const filterMatch = line.match(
      /^Filter(?:\s+\d+)?\s*:\s*(ON|OFF)\s+(PK|LSC|LSQ|LS|HSC|HSQ|HS)\s+Fc\s+(\d+(?:\.\d+)?)\s*Hz\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB(?:\s+Q\s+(\d+(?:\.\d+)?))?/i,
    );
    if (!filterMatch) continue;
    if (filterMatch[1].toUpperCase() === 'OFF') {
      skippedCount++;
      continue;
    }
    const rawType = filterMatch[2].toUpperCase();
    const type: MusicPeqFilterType = rawType.startsWith('LS')
      ? 'lowshelf'
      : rawType.startsWith('HS')
        ? 'highshelf'
        : 'peaking';
    const freq = Number(filterMatch[3]);
    const gainDb = Number(filterMatch[4]);
    const q = filterMatch[5] ? Number(filterMatch[5]) : type === 'peaking' ? 1.41 : 0.71;

    if (!Number.isFinite(freq) || !Number.isFinite(gainDb) || !Number.isFinite(q)) continue;
    if (Math.abs(gainDb) < 0.05) {
      skippedCount++;
      continue;
    }
    parsedFilters.push({
      type,
      freq: Math.round(clamp(freq, 20, 20000)),
      gainDb: Math.round(clamp(gainDb, -15, 15) * 100) / 100,
      q: Math.round(clamp(q, 0.3, 12) * 100) / 100,
    });
  }

  if (parsedFilters.length === 0) return null;

  // 若导入超过 10 段，保留增益绝对值最大的 10 段并按频率升序排列
  const finalFilters =
    parsedFilters.length > MAX_PEQ_BANDS
      ? parsedFilters
          .slice()
          .sort((a, b) => Math.abs(b.gainDb) - Math.abs(a.gainDb))
          .slice(0, MAX_PEQ_BANDS)
          .sort((a, b) => a.freq - b.freq)
      : parsedFilters.sort((a, b) => a.freq - b.freq);

  const maxPositive = finalFilters.reduce((m, f) => (f.gainDb > m ? f.gainDb : m), 0);
  const preampDb =
    parsedPreamp !== null
      ? Math.round(parsedPreamp * 10) / 10
      : Math.round(-maxPositive * 0.9 * 10) / 10;

  const cleanName = (nameHint || '').trim() || `自定义耳机 #${Math.floor(Date.now() % 10000)}`;
  const profile: MusicHeadphoneProfile = {
    id: `custom_hp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    brand: '',
    model: cleanName,
    variant: 'AutoEQ 导入',
    formFactor: 'iem',
    source: '自定义 AutoEQ 导入',
    preampDb,
    filters: finalFilters,
    recommendedCrossfeed: 0.15,
    isCustom: true,
  };

  return { profile, skippedCount };
}

/** 归一化输出设备名称作为绑定键 */
export function normalizeOutputDeviceKey(deviceName?: string | null): string {
  const clean = (deviceName || '').trim().toLowerCase();
  if (!clean) return '';
  return clean.replace(/\s+/g, ' ');
}

/** 判断输出设备名是否属于外放/扬声器/电视（自动跳过耳机校准） */
export function isSpeakerOutputDevice(deviceName?: string | null): boolean {
  const k = normalizeOutputDeviceKey(deviceName);
  if (!k) return false;
  return /扬声器|speaker|iphone|ipad|hdmi|displayport|tv|电视/i.test(k);
}

/** 首次遇到某蓝牙/有线输出设备时，尝试按名称自动匹配最合适的内置耳机型号 */
export function matchBuiltinHeadphoneForDevice(
  deviceName?: string | null,
): MusicHeadphoneProfile | null {
  const key = normalizeOutputDeviceKey(deviceName);
  if (!key || isSpeakerOutputDevice(key)) return null;
  for (const profile of BUILTIN_HEADPHONE_PROFILES) {
    if (!profile.matchHints) continue;
    if (profile.matchHints.some(hint => key.includes(hint.toLowerCase()))) {
      return profile;
    }
  }
  return null;
}

const STORAGE_CUSTOM_HEADPHONES = 'cinebox:music:customHeadphones:v1';
const STORAGE_DEVICE_BINDINGS = 'cinebox:music:deviceBindings:v1';

export function readStoredCustomHeadphones(): MusicHeadphoneProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_HEADPHONES);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (x): x is MusicHeadphoneProfile =>
          Boolean(x && typeof x.id === 'string' && typeof x.model === 'string' && Array.isArray(x.filters)),
      )
      .slice(0, 32);
  } catch {
    return [];
  }
}

export function writeStoredCustomHeadphones(profiles: readonly MusicHeadphoneProfile[]): void {
  try {
    localStorage.setItem(STORAGE_CUSTOM_HEADPHONES, JSON.stringify(profiles.slice(0, 32)));
  } catch {
    // ignore storage errors
  }
}

export function readStoredDeviceBindings(): Record<string, MusicDeviceBinding> {
  try {
    const raw = localStorage.getItem(STORAGE_DEVICE_BINDINGS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, MusicDeviceBinding>;
  } catch {
    return {};
  }
}

export function writeStoredDeviceBindings(map: Record<string, MusicDeviceBinding>): void {
  try {
    localStorage.setItem(STORAGE_DEVICE_BINDINGS, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}
