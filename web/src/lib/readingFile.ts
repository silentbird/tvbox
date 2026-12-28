import { BlobReader, BlobWriter, TextWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';
import type { Chapter } from './readingApi';

export function splitText(source: string): Chapter[] {
  const chapters: Chapter[] = [];
  let title = '正文';
  let lines: string[] = [];
  function flush() {
    if (lines.length) chapters.push({ title, text: lines.join('\n') });
    lines = [];
  }
  for (const raw of source.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.length < 90 && /^(第[零〇一二三四五六七八九十百千万两\d０-９]+[章节卷回篇部]|序章|楔子|尾声|番外|chapter\s+\d+)/i.test(line)) {
      flush();
      title = line;
    } else lines.push(line);
  }
  flush();
  return chapters;
}

function xml(s: string) {
  const doc = new DOMParser().parseFromString(s.replace(/&nbsp;/g, ' '), 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('无法解析 EPUB 文档，请检查文件格式');
  return doc;
}

export async function parseFile(file: Blob, format: string): Promise<{ chapters: Chapter[]; title?: string; author?: string }> {
  if (format === 'txt') {
    const buffer = await file.arrayBuffer();
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { text = new TextDecoder('gb18030').decode(buffer); }
    if (text.includes('\0')) throw new Error('请导入 UTF-8 或 GBK 编码的文本');
    return { chapters: splitText(text) };
  }

  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  const entries = (await zip.getEntries()).filter((entry): entry is FileEntry =>
    !entry.directory && !entry.filename.startsWith('__MACOSX/'));
  if (entries.length > 20000 || entries.some(e => e.encrypted || e.uncompressedSize > 32 * 1024 * 1024) ||
      entries.reduce((sum, e) => sum + e.uncompressedSize, 0) > 256 * 1024 * 1024) {
    throw new Error('不支持加密或解压后过大的文件');
  }
  if (format !== 'epub') {
    const pages = entries.filter(e => /\.(png|jpe?g|webp|gif|avif)$/i.test(e.filename))
      .sort((a, b) => a.filename.localeCompare(b.filename, 'zh', { numeric: true }));
    return { chapters: pages.map((entry, i) => ({
      title: '第 ' + (i + 1) + ' 页',
      image: () => entry.getData(new BlobWriter('image/' + entry.filename.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg'))),
    })) };
  }

  const files = new Map(entries.map(e => [e.filename, e]));
  async function read(name: string) {
    const entry = files.get(name);
    if (!entry) throw new Error('EPUB 缺少所需的书籍文件');
    return xml(await entry.getData(new TextWriter()));
  }
  const container = await read('META-INF/container.xml');
  const path = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!path) throw new Error('EPUB 缺少目录信息');
  const pkg = await read(path);
  const manifest = new Map(Array.from(pkg.querySelectorAll('manifest item'), item =>
    [item.getAttribute('id'), item.getAttribute('href')]));
  const chapters: Chapter[] = [];
  for (const ref of pkg.querySelectorAll('spine itemref')) {
    const href = manifest.get(ref.getAttribute('idref'));
    if (!href) continue;
    const name = decodeURIComponent(new URL(href, 'https://epub.local/' + path).pathname.slice(1));
    const doc = await read(name);
    const body = doc.querySelector('body');
    if (!body) continue;
    body.querySelectorAll('style, script').forEach(el => el.remove());
    const heading = body.querySelector('h1,h2,h3');
    const title = (heading ?? doc.querySelector('title'))?.textContent?.trim();
    heading?.remove();
    body.querySelectorAll('p,br,div,li,h2,h3,h4').forEach(el => el.after('\n'));
    const text = body.textContent?.trim().replace(/\s*\n\s*/g, '\n');
    if (text) chapters.push({ title: title || '第 ' + (chapters.length + 1) + ' 节', text });
  }
  await zip.close();
  return {
    chapters,
    title: pkg.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim(),
    author: pkg.getElementsByTagNameNS('*', 'creator')[0]?.textContent?.trim(),
  };
}
