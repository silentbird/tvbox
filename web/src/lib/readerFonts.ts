export interface BuiltinFontDef {
  id: string;
  label: string;
  family: string;
  stylesheet?: string;
}

export interface CustomFontMeta {
  id: string;
  name: string;
  family: string;
  size: number;
}

export const BUILTIN_FONTS: BuiltinFontDef[] = [
  {
    id: 'song',
    label: '书宋',
    family: '"Songti SC","Noto Serif SC","Source Han Serif SC",STSong,SimSun,serif',
    stylesheet: 'https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@400;600;700&display=swap',
  },
  {
    id: 'wenkai',
    label: '霞鹜文楷',
    family: '"LXGW WenKai Screen","LXGW WenKai","Kaiti SC",STKaiti,KaiTi,serif',
    stylesheet: 'https://jsd.onmicrosoft.cn/npm/lxgw-wenkai-screen-webfont@1.7.0/style.min.css',
  },
  {
    id: 'sans',
    label: '黑体',
    family: '"PingFang SC","Noto Sans SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif',
    stylesheet: 'https://fonts.loli.net/css2?family=Noto+Sans+SC:wght@300;400;500;700&display=swap',
  },
  {
    id: 'kai',
    label: '楷体',
    family: '"Kaiti SC",STKaiti,KaiTi,"BiauKai","LXGW WenKai Screen",serif',
  },
  {
    id: 'fangsong',
    label: '仿宋',
    family: '"STFangsong","FangSong","FangSong_GB2312","Noto Serif SC",STSong,serif',
  },
  {
    id: 'yuan',
    label: '圆体',
    family: '"Yuanti SC","STYuanti","YouYuan","Hiragino Maru Gothic ProN","PingFang SC",sans-serif',
  },
  {
    id: 'mono',
    label: '等宽',
    family: '"SF Mono","Sarasa Mono SC","PingFang SC","JetBrains Mono",ui-monospace,monospace',
  },
];

export const fonts: Record<string, string> = Object.fromEntries(
  BUILTIN_FONTS.map(f => [f.id, f.family]),
);

const loadedStylesheets = new Set<string>();
const loadedCustomFonts = new Map<string, { family: string; blobUrl: string }>();

const FONT_DB = 'cinebox-reading-fonts';
const FONT_STORE = 'fonts';
let fontDbPromise: Promise<IDBDatabase> | undefined;

interface StoredFont {
  id: string;
  name: string;
  family: string;
  size: number;
  blob: Blob;
}

function openFontDb() {
  if (!fontDbPromise) {
    fontDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(FONT_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(FONT_STORE)) {
          req.result.createObjectStore(FONT_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return fontDbPromise;
}

function idbReq<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listCustomFonts(): Promise<CustomFontMeta[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const db = await openFontDb();
    const all = await idbReq<StoredFont[]>(db.transaction(FONT_STORE).objectStore(FONT_STORE).getAll());
    return all.map(({ id, name, family, size }) => ({ id, name, family, size }));
  } catch {
    return [];
  }
}

export async function saveCustomFont(file: File): Promise<CustomFontMeta> {
  if (file.size > 25 * 1024 * 1024) throw new Error('字体文件不能超过 25 MB');
  if (!/\.(woff2?|ttf|otf)$/i.test(file.name)) throw new Error('仅支持 WOFF2、WOFF、TTF、OTF 字体文件');
  const id = 'custom:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || '自定义字体';
  const family = 'CineboxCustomFont_' + id.replace(/[^a-zA-Z0-9_]/g, '_');
  const buffer = await file.arrayBuffer();
  const face = new FontFace(family, buffer);
  await face.load();
  document.fonts.add(face);
  const blobUrl = URL.createObjectURL(file);
  loadedCustomFonts.set(id, { family, blobUrl });

  const db = await openFontDb();
  const record: StoredFont = { id, name, family, size: file.size, blob: file };
  await idbReq(db.transaction(FONT_STORE, 'readwrite').objectStore(FONT_STORE).put(record));
  return { id, name, family, size: file.size };
}

export async function deleteCustomFont(id: string): Promise<void> {
  const existing = loadedCustomFonts.get(id);
  if (existing) {
    URL.revokeObjectURL(existing.blobUrl);
    loadedCustomFonts.delete(id);
  }
  const db = await openFontDb();
  await idbReq(db.transaction(FONT_STORE, 'readwrite').objectStore(FONT_STORE).delete(id));
}

export async function ensureFontLoaded(fontId: string): Promise<string> {
  const builtin = BUILTIN_FONTS.find(f => f.id === fontId);
  if (builtin) {
    if (builtin.stylesheet && typeof document !== 'undefined' && navigator.onLine && !loadedStylesheets.has(builtin.id)) {
      loadedStylesheets.add(builtin.id);
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = builtin.stylesheet;
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);
    }
    return builtin.family;
  }

  if (fontId.startsWith('custom:')) {
    const cached = loadedCustomFonts.get(fontId);
    if (cached) return `"${cached.family}", serif`;
    if (typeof indexedDB !== 'undefined') {
      try {
        const db = await openFontDb();
        const record = await idbReq<StoredFont | undefined>(db.transaction(FONT_STORE).objectStore(FONT_STORE).get(fontId));
        if (record) {
          const face = new FontFace(record.family, await record.blob.arrayBuffer());
          await face.load();
          document.fonts.add(face);
          const blobUrl = URL.createObjectURL(record.blob);
          loadedCustomFonts.set(fontId, { family: record.family, blobUrl });
          return `"${record.family}", serif`;
        }
      } catch {
        // Fallback to default serif if custom font fails to load.
      }
    }
  }
  return BUILTIN_FONTS[0].family;
}

export function resolveFontFamilySync(fontId: string): string {
  const builtin = BUILTIN_FONTS.find(f => f.id === fontId);
  if (builtin) return builtin.family;
  const custom = loadedCustomFonts.get(fontId);
  if (custom) return `"${custom.family}", serif`;
  return BUILTIN_FONTS[0].family;
}

export function getIframeFontRule(fontId: string): string {
  const builtin = BUILTIN_FONTS.find(f => f.id === fontId);
  if (builtin?.stylesheet && typeof navigator !== 'undefined' && navigator.onLine) {
    return `@import url("${builtin.stylesheet}");`;
  }
  const custom = loadedCustomFonts.get(fontId);
  if (custom) {
    return `@font-face { font-family: "${custom.family}"; src: url("${custom.blobUrl}"); font-display: swap; }`;
  }
  return '';
}
