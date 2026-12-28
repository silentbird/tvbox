import type { CleanupRule, OpenCCMode } from '../../server/shared/reading';
import type { Chapter } from './readingApi';

export interface TxtSplitPreset {
  id: string;
  label: string;
  description: string;
  regex?: RegExp;
}

export const TXT_SPLIT_PRESETS: TxtSplitPreset[] = [
  {
    id: 'auto',
    label: '智能识别',
    description: '支持「第X章/回/卷/节」、序章/番外、Chapter、数字序号开头',
    regex: /^(?:第[零〇一二三四五六七八九十百千万两\d０-９]+[章节卷回篇部集话](?:[\s　:：·、.-].*)?|(?:序[章言幕]?|楔子|引子|前言|尾声|番外|后记|终章)(?:[\s　:：·、.-].*)?|卷[零〇一二三四五六七八九十百千万两\d]+[\s　:：·、.-].*|chapter\s+\d+(?:[\s:.-].*)?|\d{1,4}[\s　.、．]\s*\S.*)$/i,
  },
  {
    id: 'standard',
    label: '标准章节',
    description: '仅识别「第X章/节/回/卷/篇/部」、序章、楔子、尾声、番外、Chapter',
    regex: /^(?:第[零〇一二三四五六七八九十百千万两\d０-９]+[章节卷回篇部]|序章|楔子|尾声|番外|chapter\s+\d+)/i,
  },
  {
    id: 'numbered',
    label: '数字序号',
    description: '按 001 / 1. / 1、 / (1) 等数字开头分章',
    regex: /^(?:[\(（【\[]?\d{1,5}[\)）】\]]?[\s　.、．:：-]+\S+|第\d+[章节回话].*)$/,
  },
  {
    id: 'volume',
    label: '分卷长篇',
    description: '优先按卷/部/篇/回/章切分',
    regex: /^(?:[卷部篇][零〇一二三四五六七八九十百千万两\d０-９]+|第[零〇一二三四五六七八九十百千万两\d０-９]+[卷部篇回章节]|序[章言]?|番外|尾声)/i,
  },
  {
    id: 'none',
    label: '按字数均分',
    description: '不分章标题，每约 6000 字自动切分为一节',
  },
];

export const DEFAULT_CLEANUP_RULES: CleanupRule[] = [
  {
    id: 'builtin-spaces',
    name: '去除段首多余空格',
    pattern: '^[\\s\\u3000\\u00a0]+',
    replacement: '',
    isRegex: true,
    enabled: true,
    builtin: true,
  },
  {
    id: 'builtin-ads',
    name: '过滤常见网文推广/催更行',
    pattern: '^.*(?:请收藏本站|手机版阅读网址|最新章节请访问|本章未完[，,]?请点击下一页|章节错误[，,]?点此举报|求推荐票|求月票|求订阅|投推荐票|加入书签|免费阅读全文|笔趣阁手机版|天才一秒记住本站地址|一秒记住.*为您提供精彩小说阅读).*$',
    replacement: '',
    isRegex: true,
    enabled: true,
    builtin: true,
  },
  {
    id: 'builtin-blank-lines',
    name: '合并多余空行',
    pattern: '\\n{2,}',
    replacement: '\n',
    isRegex: true,
    enabled: true,
    builtin: true,
  },
  {
    id: 'builtin-url-line',
    name: '去除纯网址广告行',
    pattern: '^\\s*(?:https?://|www\\.)\\S+\\s*$',
    replacement: '',
    isRegex: true,
    enabled: false,
    builtin: true,
  },
];

export function compileCustomRegex(pattern: string): RegExp | null {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 240) return null;
  try {
    return new RegExp(trimmed, 'i');
  } catch {
    return null;
  }
}

export function splitByLength(source: string, chunkSize = 6000): Chapter[] {
  const lines = source.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return [];
  const chapters: Chapter[] = [];
  let bucket: string[] = [];
  let chars = 0;
  for (const line of lines) {
    bucket.push(line);
    chars += line.length;
    if (chars >= chunkSize) {
      chapters.push({ title: '第 ' + (chapters.length + 1) + ' 节', text: bucket.join('\n') });
      bucket = [];
      chars = 0;
    }
  }
  if (bucket.length) {
    chapters.push({ title: chapters.length ? '第 ' + (chapters.length + 1) + ' 节' : '正文', text: bucket.join('\n') });
  }
  return chapters;
}

export function splitText(source: string, rule = 'auto'): Chapter[] {
  if (rule === 'none') return splitByLength(source);
  let regex: RegExp | null = null;
  if (rule.startsWith('custom:')) {
    regex = compileCustomRegex(rule.slice(7));
  } else {
    regex = TXT_SPLIT_PRESETS.find(p => p.id === rule)?.regex ?? TXT_SPLIT_PRESETS[0].regex!;
  }
  if (!regex) return splitByLength(source);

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
    if (line.length < 90 && regex.test(line)) {
      flush();
      title = line;
    } else {
      lines.push(line);
    }
  }
  flush();
  // If a huge TXT matched zero headings, fall back to readable chunks so rendering never freezes.
  if (chapters.length === 1 && chapters[0].text && chapters[0].text.length > 24000) {
    return splitByLength(source, 8000);
  }
  return chapters;
}

export function applyTextCleanup(text: string, enabled: boolean, rules: CleanupRule[]): string {
  if (!enabled || !text) return text;
  const active = rules.filter(r => r.enabled && r.pattern);
  if (!active.length) return text;
  let result = text;
  for (const rule of active) {
    try {
      if (rule.isRegex) {
        if (rule.pattern.length > 400) continue;
        const re = new RegExp(rule.pattern, 'gm');
        result = result.replace(re, rule.replacement);
      } else {
        result = result.split(rule.pattern).join(rule.replacement);
      }
    } catch {
      // Ignore invalid user regex without breaking reading.
    }
  }
  return result
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim().length > 0)
    .join('\n');
}

const converterCache = new Map<OpenCCMode, Promise<(s: string) => string>>();

export async function getChineseConverter(mode: OpenCCMode): Promise<(s: string) => string> {
  if (mode === 'none') return s => s;
  let cached = converterCache.get(mode);
  if (!cached) {
    cached = (async () => {
      if (mode === 't2s') {
        const mod = await import('opencc-js/t2cn');
        return mod.Converter({ from: 't', to: 'cn' });
      }
      const mod = await import('opencc-js/cn2t');
      return mod.Converter({ from: 'cn', to: 'tw' });
    })();
    converterCache.set(mode, cached);
  }
  return cached;
}

export async function convertChinese(text: string, mode: OpenCCMode): Promise<string> {
  if (mode === 'none' || !text) return text;
  const fn = await getChineseConverter(mode);
  return fn(text);
}

export function encodeTextAnchor(paragraph: number, charOffset = 0): string {
  const p = Math.max(0, Math.floor(paragraph));
  const c = Math.max(0, Math.floor(charOffset));
  return c > 0 ? `p:${p}:${c}` : `p:${p}`;
}

export function decodeTextAnchor(anchor?: string): { paragraph: number; charOffset: number } | null {
  if (!anchor) return null;
  const match = /^p:(\d+)(?::(\d+))?$/.exec(anchor.trim());
  if (!match) return null;
  return { paragraph: Number(match[1]), charOffset: Number(match[2] || 0) };
}

export interface TextSearchMatch {
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex: number;
  charOffset: number;
  before: string;
  match: string;
  after: string;
}

export function searchChapters(
  chapters: Chapter[],
  query: string,
  options: { limit?: number; currentOnly?: number } = {},
): TextSearchMatch[] {
  const needle = query.trim();
  if (!needle) return [];
  const lower = needle.toLowerCase();
  const limit = options.limit ?? 150;
  const results: TextSearchMatch[] = [];
  const startIdx = options.currentOnly ?? 0;
  const endIdx = options.currentOnly !== undefined ? options.currentOnly : chapters.length - 1;

  for (let ci = startIdx; ci <= endIdx && results.length < limit; ci++) {
    const ch = chapters[ci];
    if (!ch?.text) continue;
    const paragraphs = ch.text.split('\n');
    for (let pi = 0; pi < paragraphs.length && results.length < limit; pi++) {
      const p = paragraphs[pi];
      const hay = p.toLowerCase();
      let pos = 0;
      while (results.length < limit) {
        const idx = hay.indexOf(lower, pos);
        if (idx === -1) break;
        const beforeStart = Math.max(0, idx - 22);
        const afterEnd = Math.min(p.length, idx + needle.length + 34);
        results.push({
          chapterIndex: ci,
          chapterTitle: ch.title,
          paragraphIndex: pi,
          charOffset: idx,
          before: (beforeStart > 0 ? '…' : '') + p.slice(beforeStart, idx),
          match: p.slice(idx, idx + needle.length),
          after: p.slice(idx + needle.length, afterEnd) + (afterEnd < p.length ? '…' : ''),
        });
        pos = idx + Math.max(1, needle.length);
      }
    }
  }
  return results;
}

export interface BookProgressStats {
  bookPercent: number;
  chapterRemainingMins: number;
  chapterChars: number;
  totalChars: number;
}

export function estimateBookProgress(
  chapters: Chapter[],
  currentIndex: number,
  chapterOffset: number,
  currentText?: string,
  charsPerMinute = 450,
): BookProgressStats {
  const clampedOffset = Math.max(0, Math.min(1, chapterOffset));
  const chapterChars = (currentText ?? chapters[currentIndex]?.text ?? '').replace(/\s+/g, '').length;
  const remainingChars = Math.max(0, Math.round(chapterChars * (1 - clampedOffset)));
  const chapterRemainingMins = chapterChars > 0 ? Math.max(1, Math.ceil(remainingChars / charsPerMinute)) : 0;

  let totalChars = 0;
  let beforeChars = 0;
  let hasAllText = chapters.length > 0;
  for (let i = 0; i < chapters.length; i++) {
    const t = i === currentIndex ? (currentText ?? chapters[i]?.text) : chapters[i]?.text;
    if (typeof t !== 'string') {
      hasAllText = false;
      break;
    }
    const len = t.length;
    if (i < currentIndex) beforeChars += len;
    totalChars += len;
  }

  let bookPercent: number;
  if (hasAllText && totalChars > 0) {
    const currentLen = (currentText ?? chapters[currentIndex]?.text ?? '').length;
    bookPercent = ((beforeChars + currentLen * clampedOffset) / totalChars) * 100;
  } else if (chapters.length > 0) {
    bookPercent = ((currentIndex + clampedOffset) / chapters.length) * 100;
  } else {
    bookPercent = clampedOffset * 100;
  }

  return {
    bookPercent: Math.max(0, Math.min(100, bookPercent)),
    chapterRemainingMins,
    chapterChars,
    totalChars,
  };
}
