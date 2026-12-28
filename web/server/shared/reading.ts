export interface ReadingBook {
  id: string;
  title: string;
  author: string;
  kind: 'novel' | 'comic';
  format: 'classic' | 'pepper' | 'txt' | 'epub' | 'cbz' | 'zip' | 'online';
  sources?: { id: string; name: string }[];
  count: number;
  description?: string;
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
}

export interface ReadingSearch {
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
