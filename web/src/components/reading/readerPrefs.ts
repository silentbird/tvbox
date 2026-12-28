import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReaderPrefsData, ReaderTheme } from '../../../server/shared/reading';
import { DEFAULT_CLEANUP_RULES } from '../../lib/readerText';
import {
  deleteCustomFont, ensureFontLoaded, listCustomFonts, resolveFontFamilySync, saveCustomFont,
  type CustomFontMeta,
} from '../../lib/readerFonts';
import { saveReadingPrefs } from '../../lib/readingApi';

export type ReaderPrefs = ReaderPrefsData;

export const DEFAULT_PREFS: ReaderPrefs = {
  font: 'song',
  size: 20,
  spacing: 1.9,
  paragraphSpacing: 0.6,
  letterSpacing: 0.02,
  fontWeight: 400,
  margin: 'medium',
  textIndent: true,
  justify: true,
  columns: 'auto',
  theme: 'night',
  followSystem: false,
  brightness: 100,
  warmth: 0,
  statusBar: true,
  keepAwake: true,
  novelMode: 'scroll',
  comicMode: 'scroll',
  rtl: false,
  speed: 32,
  tapZone: 'standard',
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

export function normalizePrefs(raw: Partial<ReaderPrefs> | null | undefined): ReaderPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS };
  return {
    ...DEFAULT_PREFS,
    ...raw,
    size: clamp(Number(raw.size) || DEFAULT_PREFS.size, 14, 36),
    spacing: clamp(Number(raw.spacing) || DEFAULT_PREFS.spacing, 1.3, 2.6),
    paragraphSpacing: clamp(typeof raw.paragraphSpacing === 'number' ? raw.paragraphSpacing : DEFAULT_PREFS.paragraphSpacing, 0.15, 2.2),
    letterSpacing: clamp(typeof raw.letterSpacing === 'number' ? raw.letterSpacing : DEFAULT_PREFS.letterSpacing, 0, 0.18),
    fontWeight: clamp(Number(raw.fontWeight) || DEFAULT_PREFS.fontWeight, 300, 700),
    brightness: clamp(Number(raw.brightness) || DEFAULT_PREFS.brightness, 35, 100),
    warmth: clamp(typeof raw.warmth === 'number' ? raw.warmth : DEFAULT_PREFS.warmth, 0, 50),
    speed: clamp(Number(raw.speed) || DEFAULT_PREFS.speed, 10, 120),
    theme: raw.theme && raw.theme in THEME_PALETTE ? raw.theme : DEFAULT_PREFS.theme,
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
