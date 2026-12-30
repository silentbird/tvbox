export const RICH_EBOOK_FORMATS = ['epub', 'mobi', 'azw3', 'kf8', 'fb2'] as const;
export const IMPORTABLE_FORMATS = ['txt', 'epub', 'mobi', 'azw3', 'kf8', 'fb2', 'cbz', 'zip'] as const;
export type RichEbookFormat = typeof RICH_EBOOK_FORMATS[number];
export type ReadingBookFormat = 'classic' | 'pepper' | 'online' | typeof IMPORTABLE_FORMATS[number];

export function isRichEbookFormat(format: string): format is RichEbookFormat {
  return (RICH_EBOOK_FORMATS as readonly string[]).includes(format);
}

export interface ReadingBook {
  id: string;
  title: string;
  author: string;
  kind: 'novel' | 'comic';
  format: ReadingBookFormat;
  sources?: { id: string; name: string }[];
  count: number;
  description?: string;
  hasCover?: boolean;
  directCover?: string;
  revision?: number;
}

export interface ReadingProgress {
  chapter: number;
  offset: number;
  updated: number;
  anchor?: string;
  fraction?: number;
}

export interface CleanupRule {
  id: string;
  name: string;
  pattern: string;
  replacement: string;
  isRegex: boolean;
  enabled: boolean;
  builtin?: boolean;
}

export type NovelMode = 'scroll' | 'slide' | 'cover' | 'flip' | 'none';
export type ComicMode = 'auto' | 'scroll' | 'page' | 'spread' | 'panel';
export type ComicTurnMode = 'curl' | 'ribbon' | 'slide' | 'cover' | 'depth' | 'book3d' | 'fade' | 'none';
export type ComicFilter = 'none' | 'crisp' | 'bleach' | 'ink';
export type ComicBg = 'black' | 'night' | 'paper';
export type ComicSpine = 'book' | 'seamless' | 'crease';
export type TapZonePreset = 'standard' | 'onehand-right' | 'onehand-left' | 'vertical';
export type ColumnMode = 'auto' | '1' | '2' | '3';
export type MarginPreset = 'xsmall' | 'narrow' | 'medium' | 'wide';
export type OpenCCMode = 'none' | 't2s' | 's2t';
export type ReaderTheme = 'night' | 'paper' | 'white' | 'green' | 'sepia' | 'black' | 'eink';

export interface ReaderPrefsData {
  font: string;
  size: number;
  spacing: number;
  paragraphSpacing: number;
  letterSpacing: number;
  fontWeight: number;
  margin: MarginPreset;
  pageWidth?: number;
  textIndent: boolean;
  justify: boolean;
  titleCenter?: boolean;
  columns: ColumnMode;
  theme: ReaderTheme;
  followSystem: boolean;
  brightness: number;
  warmth: number;
  statusBar: boolean;
  keepAwake: boolean;
  novelMode: NovelMode;
  comicMode: ComicMode;
  comicTurn: ComicTurnMode;
  comicFilter: ComicFilter;
  comicBg: ComicBg;
  comicSpine: ComicSpine;
  comicFlip: boolean;
  outerAutoPanel: boolean;
  showFilmstrip: boolean;
  rtl: boolean;
  speed: number;
  tapZone: TapZonePreset;
  allowTextSelect?: boolean;
  opencc: OpenCCMode;
  cleanupEnabled: boolean;
  cleanupRules: CleanupRule[];
  txtRule: string;
  updated?: number;
}

export interface ReadingFollow {
  enabled: boolean;
  checked: number;
  failed: boolean;
  unread: number[];
}

export interface ReadingLibrary {
  follows: Record<string, ReadingFollow>;
  books: ReadingBook[];
  shelf: string[];
  progress: Record<string, ReadingProgress>;
  episodes: { title: string; url: string; credit: string; pages: number }[];
  prefs?: Partial<ReaderPrefsData>;
}

export interface ReadingSource {
  id: string;
  name: string;
  type: 'venera' | 'legado';
  enabled: boolean;
  builtin: boolean;
  health?: ReadingHealth;
  probing?: boolean;
}

export interface ReadingSearch {
  total: number;
  results: { key: string; title: string; author: string; kind: ReadingBook['kind']; sources: string[] }[];
  status: { name: string; count: number; failed: boolean }[];
}

export interface ComicSourcePage {
  url: string;
  referer?: string;
}

export interface OnlineChapter {
  chapterKey?: string;
  source: string;
  name: string;
  switched: boolean;
  text?: string;
  pages?: string[];
  directPages?: (string | null)[];
  directCors?: boolean;
  sourcePages?: (ComicSourcePage | null)[];
  url?: string;
}

export type ReadingHealthStage = 'search' | 'toc' | 'text' | 'image' | 'ok' | 'empty';
export type ComicClarityLabel = '原画' | '超清' | '高清' | '标清' | '偏糊' | '低清';

export interface ComicClarityInfo {
  width: number;
  height: number;
  shortEdge: number;
  bytes: number;
  kbPerMp: number;
  format: string;
  label: ComicClarityLabel;
  samples: number;
  pages?: number;
  imageMs?: number;
}

export interface ReadingHealth {
  checked: number;
  elapsed: number;
  stage: ReadingHealthStage;
  failures: number;
  degraded: boolean;
  score?: number;
  clarityScore?: number;
  speedScore?: number;
  coverageScore?: number;
  clarity?: ComicClarityInfo;
  directOk?: boolean;
  directCors?: boolean;
  coverDirectOk?: boolean;
}

export const readingGenres = {
  novel: { 玄幻: 21, 仙侠: 22, 都市: 4, 历史: 5, 科幻: 9, 奇幻: 1, 武侠: 2, 游戏: 7 },
  comic: { 恋爱: 20, 古风: 46, 校园: 74, 悬疑: 65, 奇幻: 22, 热血: 67, 剧情: 23, 都市: 48 },
};

export interface ReadingChart {
  label: string;
  url: string;
  updated: number;
  stale: boolean;
  items: { key: string; title: string; author: string; genre: string; cover: string; directCover?: string }[];
}
