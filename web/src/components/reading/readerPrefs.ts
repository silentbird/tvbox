import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ColumnMode, ComicBg, ComicFilter, ComicMode, ComicSpine, ComicTurnMode, MarginPreset, ReaderPrefsData, ReaderTheme,
} from '../../../server/shared/reading';
import { DEFAULT_CLEANUP_RULES } from '../../lib/readerText';
import {
  deleteCustomFont, ensureFontLoaded, listCustomFonts, resolveFontFamilySync, saveCustomFont,
  type CustomFontMeta,
} from '../../lib/readerFonts';
import { saveReadingPrefs } from '../../lib/readingApi';

export type ReaderPrefs = ReaderPrefsData;

export function readerMotionReduced(theme: ReaderTheme) {
  return theme === 'eink' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
}

export function readerScrollBehavior(theme: ReaderTheme): ScrollBehavior {
  return readerMotionReduced(theme) ? 'instant' : 'smooth';
}

export const DEFAULT_PREFS: ReaderPrefs = {
  font: 'song',
  size: 20,
  spacing: 1.9,
  paragraphSpacing: 0.6,
  letterSpacing: 0.02,
  fontWeight: 400,
  margin: 'medium',
  pageWidth: 0,
  textIndent: true,
  justify: true,
  titleCenter: false,
  columns: 'auto',
  theme: 'night',
  followSystem: false,
  brightness: 100,
  warmth: 0,
  statusBar: true,
  keepAwake: true,
  novelMode: 'flip',
  comicMode: 'auto',
  comicTurn: 'curl',
  comicFilter: 'none',
  comicBg: 'night',
  comicSpine: 'book',
  comicFlip: true,
  outerAutoPanel: false,
  showFilmstrip: true,
  rtl: false,
  speed: 32,
  tapZone: 'standard',
  allowTextSelect: false,
  opencc: 'none',
  cleanupEnabled: true,
  cleanupRules: DEFAULT_CLEANUP_RULES,
  txtRule: 'auto',
  updated: 0,
};

export const THEME_PALETTE: Record<ReaderTheme, { paper: string; ink: string; muted: string; link: string; dark: boolean; label: string }> = {
  night: { paper: '#17191e', ink: '#e2e4e8', muted: '#98a0ad', link: '#8ec0f8', dark: true, label: '夜间' },
  paper: { paper: '#f4ebd7', ink: '#372f26', muted: '#7a6c5a', link: '#1e5aa8', dark: false, label: '纸张' },
  white: { paper: '#fbfbfc', ink: '#1e2024', muted: '#6b7280', link: '#1d4ed8', dark: false, label: '纯白' },
  green: { paper: '#d6e6da', ink: '#253b32', muted: '#547366', link: '#1b6248', dark: false, label: '青绿' },
  sepia: { paper: '#e8d7bc', ink: '#42311f', muted: '#7d654b', link: '#854d0e', dark: false, label: '暖棕' },
  black: { paper: '#000000', ink: '#cfcfcf', muted: '#808080', link: '#7fb5f0', dark: true, label: '纯黑' },
  eink: { paper: '#ffffff', ink: '#000000', muted: '#333333', link: '#000000', dark: false, label: '墨水屏' },
};

function mergeCleanupRules(saved?: ReaderPrefs['cleanupRules']) {
  if (!Array.isArray(saved) || !saved.length) return DEFAULT_CLEANUP_RULES;
  const byId = new Map(saved.map(r => [r.id, r]));
  const merged = DEFAULT_CLEANUP_RULES.map(def => {
    const found = byId.get(def.id);
    return found ? { ...def, enabled: Boolean(found.enabled) } : def;
  });
  const custom = saved.filter(r => !r.builtin && r.id && r.pattern);
  return [...merged, ...custom];
}

export interface NovelTypographyPreset {
  id: 'compact' | 'standard' | 'comfort' | 'book' | 'large';
  label: string;
  patch: Partial<ReaderPrefs>;
}

export const DEFAULT_NOVEL_TYPOGRAPHY: Partial<ReaderPrefs> = {
  font: 'song',
  size: 20,
  spacing: 1.9,
  paragraphSpacing: 0.6,
  letterSpacing: 0.02,
  fontWeight: 400,
  margin: 'medium',
  pageWidth: 0,
  textIndent: true,
  justify: true,
  titleCenter: false,
};

export const NOVEL_TYPOGRAPHY_PRESETS: readonly NovelTypographyPreset[] = [
  {
    id: 'compact',
    label: '紧凑',
    patch: {
      size: 17,
      spacing: 1.55,
      paragraphSpacing: 0.35,
      letterSpacing: 0,
      fontWeight: 400,
      margin: 'narrow',
      textIndent: true,
      justify: true,
      titleCenter: false,
    },
  },
  {
    id: 'standard',
    label: '标准',
    patch: {
      size: 20,
      spacing: 1.9,
      paragraphSpacing: 0.6,
      letterSpacing: 0.02,
      fontWeight: 400,
      margin: 'medium',
      textIndent: true,
      justify: true,
      titleCenter: false,
    },
  },
  {
    id: 'comfort',
    label: '舒适',
    patch: {
      size: 21,
      spacing: 2.15,
      paragraphSpacing: 0.9,
      letterSpacing: 0.04,
      fontWeight: 400,
      margin: 'medium',
      textIndent: true,
      justify: true,
      titleCenter: false,
    },
  },
  {
    id: 'book',
    label: '纸书',
    patch: {
      font: 'song',
      size: 19,
      spacing: 1.85,
      paragraphSpacing: 0.45,
      letterSpacing: 0.03,
      fontWeight: 400,
      margin: 'wide',
      textIndent: true,
      justify: true,
      titleCenter: true,
    },
  },
  {
    id: 'large',
    label: '大字',
    patch: {
      size: 26,
      spacing: 2.2,
      paragraphSpacing: 1.0,
      letterSpacing: 0.04,
      fontWeight: 500,
      margin: 'narrow',
      textIndent: true,
      justify: false,
      titleCenter: false,
    },
  },
];

export const LINE_SPACING_PRESETS: readonly { value: number; label: string }[] = [
  { value: 1.5, label: '紧凑' },
  { value: 1.85, label: '适中' },
  { value: 2.15, label: '宽松' },
  { value: 2.45, label: '超宽' },
];

export function matchNovelPreset(prefs: ReaderPrefs): NovelTypographyPreset['id'] | null {
  for (const preset of NOVEL_TYPOGRAPHY_PRESETS) {
    const p = preset.patch;
    const sameFont = !p.font || prefs.font === p.font;
    const sameSize = p.size === undefined || prefs.size === p.size;
    const sameSpacing = p.spacing === undefined || Math.abs(prefs.spacing - p.spacing) < 0.03;
    const samePara = p.paragraphSpacing === undefined || Math.abs(prefs.paragraphSpacing - p.paragraphSpacing) < 0.06;
    const sameMargin = p.margin === undefined || prefs.margin === p.margin;
    const sameTitle = p.titleCenter === undefined || Boolean(prefs.titleCenter) === p.titleCenter;
    if (sameFont && sameSize && sameSpacing && samePara && sameMargin && sameTitle) {
      return preset.id;
    }
  }
  return null;
}

export const PAGE_WIDTH_PRESETS: readonly { value: number; label: string }[] = [
  { value: 0, label: '自动' },
  { value: 76, label: '较宽' },
  { value: 88, label: '宽屏' },
  { value: 100, label: '铺满' },
];

const VALID_COLUMNS: readonly ColumnMode[] = ['auto', '1', '2', '3'];
const VALID_MARGINS: readonly MarginPreset[] = ['xsmall', 'narrow', 'medium', 'wide'];
const VALID_COMIC_MODES: readonly ComicMode[] = ['auto', 'page', 'spread', 'panel'];
const VALID_COMIC_TURNS: readonly ComicTurnMode[] = ['curl', 'ribbon', 'slide', 'cover', 'depth', 'book3d', 'fade', 'none'];
const VALID_COMIC_FILTERS: readonly ComicFilter[] = ['none', 'crisp', 'bleach', 'ink'];
const VALID_COMIC_BGS: readonly ComicBg[] = ['black', 'night', 'paper'];
const VALID_COMIC_SPINES: readonly ComicSpine[] = ['book', 'seamless', 'crease'];

export function normalizePrefs(raw: Partial<ReaderPrefs> | null | undefined): ReaderPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS };
  const legacyVerticalComic = raw.comicMode === 'scroll';
  const comicTurn: ComicTurnMode =
    raw.comicTurn && (VALID_COMIC_TURNS as readonly string[]).includes(raw.comicTurn)
      ? raw.comicTurn
      : legacyVerticalComic
        ? 'ribbon'
        : typeof raw.comicFlip === 'boolean'
          ? (raw.comicFlip ? 'curl' : 'none')
          : DEFAULT_PREFS.comicTurn;
  return {
    ...DEFAULT_PREFS,
    ...raw,
    size: clamp(Number(raw.size) || DEFAULT_PREFS.size, 12, 40),
    spacing: clamp(Number(raw.spacing) || DEFAULT_PREFS.spacing, 1.25, 2.8),
    paragraphSpacing: clamp(typeof raw.paragraphSpacing === 'number' ? raw.paragraphSpacing : DEFAULT_PREFS.paragraphSpacing, 0.1, 2.4),
    letterSpacing: clamp(typeof raw.letterSpacing === 'number' ? raw.letterSpacing : DEFAULT_PREFS.letterSpacing, 0, 0.2),
    fontWeight: clamp(Number(raw.fontWeight) || DEFAULT_PREFS.fontWeight, 300, 700),
    margin: raw.margin && (VALID_MARGINS as readonly string[]).includes(raw.margin)
      ? raw.margin
      : DEFAULT_PREFS.margin,
    pageWidth: typeof raw.pageWidth === 'number' && Number.isFinite(raw.pageWidth) && raw.pageWidth > 0
      ? clamp(Math.round(raw.pageWidth), 50, 100)
      : 0,
    columns: raw.columns && (VALID_COLUMNS as readonly string[]).includes(raw.columns)
      ? raw.columns
      : DEFAULT_PREFS.columns,
    titleCenter: typeof raw.titleCenter === 'boolean' ? raw.titleCenter : Boolean(DEFAULT_PREFS.titleCenter),
    brightness: clamp(Number(raw.brightness) || DEFAULT_PREFS.brightness, 35, 100),
    warmth: clamp(typeof raw.warmth === 'number' ? raw.warmth : DEFAULT_PREFS.warmth, 0, 50),
    speed: clamp(Number(raw.speed) || DEFAULT_PREFS.speed, 10, 120),
    theme: raw.theme && raw.theme in THEME_PALETTE ? raw.theme : DEFAULT_PREFS.theme,
    comicMode: raw.comicMode && (VALID_COMIC_MODES as readonly string[]).includes(raw.comicMode)
      ? raw.comicMode
      : DEFAULT_PREFS.comicMode,
    comicTurn,
    comicFilter: raw.comicFilter && (VALID_COMIC_FILTERS as readonly string[]).includes(raw.comicFilter)
      ? raw.comicFilter
      : DEFAULT_PREFS.comicFilter,
    comicBg: raw.comicBg && (VALID_COMIC_BGS as readonly string[]).includes(raw.comicBg)
      ? raw.comicBg
      : DEFAULT_PREFS.comicBg,
    comicSpine: raw.comicSpine && (VALID_COMIC_SPINES as readonly string[]).includes(raw.comicSpine)
      ? raw.comicSpine
      : DEFAULT_PREFS.comicSpine,
    comicFlip: comicTurn === 'curl',
    outerAutoPanel: typeof raw.outerAutoPanel === 'boolean' ? raw.outerAutoPanel : DEFAULT_PREFS.outerAutoPanel,
    showFilmstrip: typeof raw.showFilmstrip === 'boolean' ? raw.showFilmstrip : DEFAULT_PREFS.showFilmstrip,
    allowTextSelect: typeof raw.allowTextSelect === 'boolean' ? raw.allowTextSelect : DEFAULT_PREFS.allowTextSelect,
    cleanupRules: mergeCleanupRules(raw.cleanupRules),
  };
}

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

export function loadPrefs(key: string, serverPrefs?: Partial<ReaderPrefs>): ReaderPrefs {
  let local: Partial<ReaderPrefs> | null = null;
  try {
    const parsed = JSON.parse(localStorage.getItem(key + ':prefs') || 'null');
    if (parsed && typeof parsed === 'object') {
      local = parsed;
    } else {
      const legacyTheme = localStorage.getItem(key + ':theme');
      const legacySize = Number(localStorage.getItem(key + ':size'));
      const legacySpacing = Number(localStorage.getItem(key + ':spacing'));
      if (legacyTheme || legacySize || legacySpacing) {
        local = {
          ...(legacyTheme ? { theme: legacyTheme as ReaderTheme } : {}),
          ...(legacySize ? { size: legacySize } : {}),
          ...(legacySpacing ? { spacing: legacySpacing } : {}),
        };
      }
    }
  } catch { /* Private browsing */ }

  const localUpdated = Number(local?.updated) || 0;
  const serverUpdated = Number(serverPrefs?.updated) || 0;
  if (serverPrefs && Object.keys(serverPrefs).length > 0 && serverUpdated >= localUpdated) {
    const merged = normalizePrefs({ ...local, ...serverPrefs });
    try { localStorage.setItem(key + ':prefs', JSON.stringify(merged)); } catch { /* ignore */ }
    return merged;
  }
  return normalizePrefs(local);
}

export function useReaderPrefs(
  owner: string,
  serverPrefs?: Partial<ReaderPrefs>,
  offline?: boolean,
  onSynced?: (prefs: Partial<ReaderPrefs>) => void,
) {
  const storageKey = 'reading:' + owner;
  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadPrefs(storageKey, serverPrefs));
  const [systemDark, setSystemDark] = useState(() =>
    typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : true);
  const [fontFamily, setFontFamily] = useState(() => resolveFontFamilySync(prefs.font));
  const [customFonts, setCustomFonts] = useState<CustomFontMeta[]>([]);
  const [fontError, setFontError] = useState('');
  const syncTimer = useRef<number>(0);

  // Sync newer server preferences when library finishes loading.
  useEffect(() => {
    if (!serverPrefs) return;
    const serverUpdated = Number(serverPrefs.updated) || 0;
    setPrefs(current => {
      if (serverUpdated > (Number(current.updated) || 0)) {
        const next = normalizePrefs({ ...current, ...serverPrefs });
        try { localStorage.setItem(storageKey + ':prefs', JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      }
      return current;
    });
  }, [serverPrefs, storageKey]);

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    let active = true;
    void listCustomFonts().then(list => { if (active) setCustomFonts(list); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    void ensureFontLoaded(prefs.font).then(family => {
      if (active) setFontFamily(family);
    });
    return () => { active = false; };
  }, [prefs.font]);

  useEffect(() => () => clearTimeout(syncTimer.current), []);

  const change = useCallback((patch: Partial<ReaderPrefs>) => {
    setPrefs(prev => {
      const next: ReaderPrefs = normalizePrefs({ ...prev, ...patch, updated: Date.now() });
      try { localStorage.setItem(storageKey + ':prefs', JSON.stringify(next)); } catch { /* ignore */ }
      if (!offline) {
        clearTimeout(syncTimer.current);
        syncTimer.current = window.setTimeout(() => {
          void saveReadingPrefs(next).then(saved => onSynced?.(saved)).catch(() => { /* offline fallback */ });
        }, 700);
      }
      return next;
    });
  }, [storageKey, offline, onSynced]);

  const uploadFont = useCallback(async (file: File) => {
    setFontError('');
    try {
      const meta = await saveCustomFont(file);
      setCustomFonts(prev => [...prev.filter(f => f.id !== meta.id), meta]);
      change({ font: meta.id });
    } catch (err) {
      setFontError((err as Error).message || '字体加载失败');
    }
  }, [change]);

  const removeFont = useCallback(async (id: string) => {
    setFontError('');
    await deleteCustomFont(id);
    setCustomFonts(prev => prev.filter(f => f.id !== id));
    setPrefs(prev => {
      if (prev.font !== id) return prev;
      const next = { ...prev, font: 'song', updated: Date.now() };
      try { localStorage.setItem(storageKey + ':prefs', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, [storageKey]);

  const effectiveTheme: ReaderTheme = prefs.followSystem
    ? (systemDark ? 'night' : 'paper')
    : prefs.theme;

  return {
    prefs,
    change,
    effectiveTheme,
    fontFamily,
    customFonts,
    fontError,
    uploadFont,
    removeFont,
  };
}

export function useWakeLock(enabled: boolean) {
  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let disposed = false;
    async function acquire() {
      if (disposed || document.hidden) return;
      try {
        sentinel = await navigator.wakeLock.request('screen');
      } catch {
        // Browsers may reject wakeLock on low battery or unsupported environments.
      }
    }
    void acquire();
    const onVisibility = () => {
      if (document.hidden) {
        void sentinel?.release().catch(() => {});
        sentinel = null;
      } else {
        void acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      void sentinel?.release().catch(() => {});
    };
  }, [enabled]);
}

export function useClock(enabled: boolean) {
  const format = () => {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  };
  const [time, setTime] = useState(format);
  useEffect(() => {
    if (!enabled) return;
    setTime(format());
    const id = window.setInterval(() => setTime(format()), 30000);
    return () => clearInterval(id);
  }, [enabled]);
  return time;
}
