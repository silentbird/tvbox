import { accountFetch } from './accountSession';
import type { ReadingBook, ReadingLibrary } from '../../server/shared/reading';

export interface Chapter {
  key?: string;
  title: string;
  text?: string;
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

export const getLibrary = async (): Promise<ReadingLibrary> => (await readingRequest('library')).json();

export async function getChapters(book: ReadingBook, library: ReadingLibrary): Promise<Chapter[]> {
  if (book.format === 'pepper') return library.episodes;
  const response = await readingRequest('books/' + book.id);
  if (book.format === 'classic' || book.format === 'online') return response.json();
  const { parseFile } = await import('./readingFile');
  return (await parseFile(await response.blob(), book.format)).chapters;
}

export async function saveReading(id: string, value: { saved: boolean } | { chapter: number; offset: number; key?: string }) {
  return (await readingRequest('books/' + id, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value), keepalive: true,
  })).json();
}

export async function importBook(file: File) {
  if (file.size > 50 * 1024 * 1024) throw new Error('文件不能超过 50 MB');
  const format = file.name.split('.').pop()!.toLowerCase();
  if (!['txt', 'epub', 'zip', 'cbz'].includes(format)) throw new Error('请选择 TXT、EPUB、CBZ 或 ZIP 文件');
  const { parseFile } = await import('./readingFile');
  const { chapters, title, author } = await parseFile(file, format);
  if (!chapters.length || chapters.length > 20000) throw new Error('未找到可读内容或章节超过 2 万条');
  const params = new URLSearchParams({
    format, title: (title || file.name.replace(/\.[^.]+$/, '')).slice(0, 150),
    author: (author || '').slice(0, 150), count: String(chapters.length),
  });
  const response = await readingRequest('import?' + params, {
    method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' },
  });
  return { id: (await response.json()).id as string, chapters };
}
