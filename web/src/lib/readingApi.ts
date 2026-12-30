import { accountFetch } from './accountSession';
import { IMPORTABLE_FORMATS, type ReaderPrefsData, type ReadingBook, type ReadingHealth, type ReadingLibrary, type ReadingSource } from '../../server/shared/reading';

export async function getReadingSources(): Promise<ReadingSource[]> {
  return (await readingRequest('sources')).json();
}

export function comicScoreTier(score?: number): 'high' | 'mid' | 'low' | undefined {
  if (typeof score !== 'number') return undefined;
  return score >= 80 ? 'high' : score >= 60 ? 'mid' : 'low';
}

export function formatComicSourceScore(health?: ReadingHealth, includeDims = false): string {
  if (!health || typeof health.score !== 'number') return '';
  const parts: string[] = [];
  if (health.clarity) parts.push(health.clarity.label);
  parts.push(`${health.score}分`);
  if (includeDims && health.clarity) parts.push(`${health.clarity.width}×${health.clarity.height}`);
  return parts.join(' ');
}

export interface Chapter {
  key?: string;
  title: string;
  text?: string;
  href?: string;
  level?: number;
  image?: () => Promise<Blob>;
}

export async function readingRequest(path: string, init?: RequestInit) {
  const response = await accountFetch('/api/reading/' + path, init);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || '书库暂时不可用，请稍后重试');
  }
  return response;
}

export async function getLibrary(open?: string): Promise<ReadingLibrary & { directory?: Chapter[] }> {
  return (await readingRequest(open ? 'library?open=' + encodeURIComponent(open) : 'library')).json();
}

export async function getBookBlob(bookId: string): Promise<Blob> {
  const response = await readingRequest('books/' + bookId);
  return response.blob();
}

export async function getChapters(book: ReadingBook, library: ReadingLibrary, txtRule?: string, file?: Promise<Blob>): Promise<Chapter[]> {
  if (book.format === 'pepper') return library.episodes;
  if (book.format === 'classic' || book.format === 'online') return (await readingRequest('books/' + book.id)).json();
  const [{ parseFile }, blob] = await Promise.all([import('./readingFile'), file ?? getBookBlob(book.id)]);
  return (await parseFile(blob, book.format, txtRule)).chapters;
}

export async function saveReading(
  id: string,
  value: { saved: boolean } | { chapter: number; offset: number; key?: string; anchor?: string; fraction?: number },
) {
  return (await readingRequest('books/' + id, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value), keepalive: true,
  })).json();
}

export async function saveReadingPrefs(prefs: Partial<ReaderPrefsData>): Promise<Partial<ReaderPrefsData>> {
  return (await readingRequest('prefs', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prefs), keepalive: true,
  })).json();
}

export async function importBook(file: File, txtRule?: string) {
  if (file.size > 50 * 1024 * 1024) throw new Error('文件不能超过 50 MB');
  const format = (file.name.split('.').pop() || '').toLowerCase();
  if (!(IMPORTABLE_FORMATS as readonly string[]).includes(format)) {
    throw new Error('请选择 EPUB、MOBI、AZW3、KF8、FB2、TXT、CBZ 或 ZIP 文件');
  }
  const { parseFile } = await import('./readingFile');
  const { chapters, title, author, cover, sectionCount } = await parseFile(file, format, txtRule);
  const count = sectionCount ?? chapters.length;
  if (!chapters.length || count < 1 || count > 20000) throw new Error('未找到可读内容或章节超过 2 万条');
  const params = new URLSearchParams({
    format, title: (title || file.name.replace(/\.[^.]+$/, '')).slice(0, 150),
    author: (author || '').slice(0, 150), count: String(count),
  });
  const response = await readingRequest('import?' + params, {
    method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' },
  });
  const id = (await response.json()).id as string;
  if (cover && cover.size > 0 && cover.size <= 2 * 1024 * 1024) {
    const type = (cover.type || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) {
      await readingRequest('import/' + id + '/cover?type=' + encodeURIComponent(type), {
        method: 'PUT', body: cover, headers: { 'Content-Type': 'application/octet-stream' },
      }).catch(() => { /* cover upload failure should not block book import */ });
    }
  }
  return { id, chapters };
}
