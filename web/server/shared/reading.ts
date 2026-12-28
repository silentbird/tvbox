export interface ReadingBook {
  id: string;
  title: string;
  author: string;
  kind: 'novel' | 'comic';
  format: 'classic' | 'pepper' | 'txt' | 'epub' | 'cbz' | 'zip' | 'online';
  sources?: { id: string; name: string }[];
  count: number;
  description?: string;
  hasCover?: boolean;
  revision?: number;
}

export interface ReadingProgress {
  chapter: number;
  offset: number;
  updated: number;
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

export interface OnlineChapter {
  source: string;
  name: string;
  switched: boolean;
  text?: string;
  pages?: string[];
  url?: string;
}

export type ReadingHealthStage = 'search' | 'toc' | 'text' | 'image' | 'ok' | 'empty';

export interface ReadingHealth {
  checked: number;
  elapsed: number;
  stage: ReadingHealthStage;
  failures: number;
  degraded: boolean;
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
  items: { key: string; title: string; author: string; genre: string; cover: string }[];
}
