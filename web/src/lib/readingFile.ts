import { BlobReader, BlobWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';
import { isRichEbookFormat } from '../../server/shared/reading';
import type { FoliateTOCItem } from 'foliate-js/view.js';
import type { Chapter } from './readingApi';
import { splitText } from './readerText';

export { splitText };

function formatLangMap(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object') {
    const map = value as Record<string, string>;
    for (const key of ['zh', 'zh-CN', 'zh-Hans', 'zh-TW', 'en']) {
      if (map[key]) return String(map[key]).trim();
    }
    const first = Object.values(map).find(Boolean);
    return first ? String(first).trim() : '';
  }
  return '';
}

function formatAuthor(author: unknown): string {
  if (!author) return '';
  if (Array.isArray(author)) {
    return author.map(formatAuthor).filter(Boolean).join(' · ');
  }
  if (typeof author === 'string') return author.trim();
  if (typeof author === 'object' && author !== null && 'name' in author) {
    return formatLangMap((author as { name?: unknown }).name);
  }
  return formatLangMap(author);
}

function flattenToc(items: FoliateTOCItem[] | undefined, level = 0, out: Chapter[] = []): Chapter[] {
  if (!items) return out;
  for (const item of items) {
    const title = (item.label || '').trim();
    if (title || item.href) {
      out.push({
        title: title || '第 ' + (out.length + 1) + ' 节',
        href: item.href,
        key: item.href || String(out.length),
        level,
      });
    }
    if (item.subitems?.length) flattenToc(item.subitems, level + 1, out);
  }
  return out;
}

export async function decodeTextBlob(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    text = new TextDecoder('gb18030').decode(buffer);
  }
  if (text.includes('\0')) throw new Error('请导入 UTF-8 或 GBK 编码的文本');
  return text;
}

export async function parseFile(
  file: Blob,
  format: string,
  txtRule?: string,
): Promise<{ chapters: Chapter[]; title?: string; author?: string; cover?: Blob; sectionCount?: number }> {
  if (format === 'txt') {
    const text = await decodeTextBlob(file);
    return { chapters: splitText(text, txtRule) };
  }

  if (isRichEbookFormat(format)) {
    const { makeBook } = await import('foliate-js/view.js');
    const named = file instanceof File ? file : new File([file], 'book.' + format);
    let book;
    try {
      book = await makeBook(named);
    } catch {
      throw new Error('无法解析该电子书文件，请确认文件未损坏且未加密');
    }
    try {
      const sectionCount = Math.max(1, book.sections?.length || 0);
      const tocChapters = flattenToc(book.toc);
      const chapters: Chapter[] = tocChapters.length
        ? tocChapters
        : Array.from({ length: sectionCount }, (_, i) => ({
            title: '第 ' + (i + 1) + ' 节',
            key: String(i),
          }));
      let cover: Blob | undefined;
      try {
        const rawCover = await book.getCover?.();
        if (rawCover && rawCover.size > 0) cover = rawCover;
      } catch {
        // Cover extraction is optional.
      }
      return {
        chapters,
        sectionCount,
        title: formatLangMap(book.metadata?.title) || undefined,
        author: formatAuthor(book.metadata?.author) || undefined,
        cover,
      };
    } finally {
      try { book.destroy?.(); } catch { /* ignore cleanup errors */ }
    }
  }

  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  const entries = (await zip.getEntries()).filter((entry): entry is FileEntry =>
    !entry.directory && !entry.filename.startsWith('__MACOSX/'));
  if (entries.length > 20000 || entries.some(e => e.encrypted || e.uncompressedSize > 32 * 1024 * 1024) ||
      entries.reduce((sum, e) => sum + e.uncompressedSize, 0) > 256 * 1024 * 1024) {
    throw new Error('不支持加密或解压后过大的文件');
  }
  const pages = entries.filter(e => /\.(png|jpe?g|webp|gif|avif)$/i.test(e.filename))
    .sort((a, b) => a.filename.localeCompare(b.filename, 'zh', { numeric: true }));
  return {
    chapters: pages.map((entry, i) => ({
      title: '第 ' + (i + 1) + ' 页',
      image: () => entry.getData(new BlobWriter('image/' + entry.filename.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg'))),
    })),
  };
}
