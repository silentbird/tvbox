import fs from 'node:fs';
import path from 'node:path';
import type {
  TMDBDiscoverSortBy,
  TMDBEpisode,
  TMDBEpisodeBrief,
  TMDBFilterParams,
  TMDBMediaType,
  TMDBPerson,
  TMDBPersonCredit,
  TMDBPersonDetail,
  TMDBPersonKnownForItem,
  TMDBPersonSearchItem,
  TMDBSearchItem,
  TMDBSeason,
  VodMetadata,
} from '../types.js';
import {
  isAmbiguousMixedVariety,
  mixedVarietyRefs,
  resolveEpisodeByRef,
} from '../shared/episodes.js';
import { searchDoubanPersonAliases } from './douban.js';
import { profileId } from './accounts.js';
import { store } from './store.js';

const BUILT_IN_API_KEY = '18ecaade61d81dcfbcfd19966163bd7b';
const MATCHED_TTL_MS = 7 * 24 * 3600 * 1000;
const AIRING_TTL_MS = 6 * 3600 * 1000;
const UNMATCHED_TTL_MS = 24 * 3600 * 1000;

interface CacheEntry {
  metadata: VodMetadata | null;
  date: number;
}

const CN_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function chineseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed === '十') return 10;
  const tenIdx = trimmed.indexOf('十');
  if (tenIdx >= 0) {
    if (trimmed.indexOf('十', tenIdx + 1) >= 0) return null;
    if (tenIdx > 1 || trimmed.length - tenIdx - 1 > 1) return null;
    const tens = tenIdx === 1 ? CN_DIGITS[trimmed[0]] : 1;
    if (!tens) return null;
    const ones = tenIdx + 1 < trimmed.length ? CN_DIGITS[trimmed[tenIdx + 1]] : 0;
    if (tenIdx + 1 < trimmed.length && !ones) return null;
    return tens * 10 + ones;
  }
  if (trimmed.length !== 1) return null;
  return CN_DIGITS[trimmed[0]] ?? null;
}

export function parseTitle(name: string): { query: string; season: number | null } {
  let query = name.replace(/[\[【(（][^\]】)）]*[\]】)）]/g, ' ');
  let season: number | null = null;
  const patterns: RegExp[] = [
    /第\s*([0-9一二三四五六七八九十]+)\s*季/,
    /season\s*([0-9]+)/i,
    /\bS([0-9]{1,2})$/i,
  ];
  for (const regex of patterns) {
    const match = query.match(regex);
    if (match && match[1]) {
      const parsed = Number.parseInt(match[1], 10);
      season = Number.isFinite(parsed) ? parsed : chineseNumber(match[1]);
      query = query.replace(match[0], ' ');
      break;
    }
  }
  return { query: query.replace(/\s+/g, ' ').trim(), season };
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function isPlaceholderEpisodeName(name?: string): boolean {
  if (!name || !name.trim()) return true;
  return /^(第\s*\d+\s*[集話话]|Episode\s*\d+)$/i.test(name.trim());
}

function shiftDate(dateStr: string, days: number): string {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateStr;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function parseOverride(value: string): { type: TMDBMediaType; id: number } | null {
  const parts = value.split(':');
  if (parts.length !== 2) return null;
  const type = parts[0] === 'movie' || parts[0] === 'tv' ? parts[0] : null;
  const id = Number.parseInt(parts[1], 10);
  if (!type || !Number.isFinite(id)) return null;
  return { type, id };
}

// MARK: - EpisodeMatcher (对应 iOS EpisodeMatcher.swift)

const EXTRA_KEYWORD_RE =
  /还有加更|加更|彩蛋|先导|花絮|纯享|特辑|特别篇|超前|未播|衍生|陪看|抢先|抢鲜|番外|回顾|直播|路透|母带|送机|首映|加码|沉浸|尝鲜|vlog/i;
const SUB_PART_RE =
  /(?:^|[\s._·\-:：]|第\s*[0-9一二三四五六七八九十]+\s*[期集话話])([上中下])(?=$|[\s._·\-:：])/;
const STRICT_EXTRA_TAGS = [
  '纯享',
  '还有加更',
  '加更',
  '先导',
  '回顾',
  '直播',
  '番外',
  '陪看',
  '送机',
  '首映',
  '沉浸',
  '尝鲜',
  '加码',
  '抢先',
  '超前营业',
] as const;

function splitEpisodeFileAndFolder(name: string): { filePart: string; folderPath: string } {
  const trimmed = name.trim();
  if (!trimmed.endsWith('】')) {
    return { filePart: trimmed, folderPath: '' };
  }
  let depth = 0;
  let openIdx = -1;
  for (let i = trimmed.length - 1; i >= 0; i -= 1) {
    const ch = trimmed[i];
    if (ch === '】') {
      depth += 1;
    } else if (ch === '【') {
      depth -= 1;
      if (depth === 0) {
        openIdx = i;
        break;
      }
    }
  }
  if (openIdx <= 0) {
    return { filePart: trimmed, folderPath: '' };
  }
  return {
    filePart: trimmed.slice(0, openIdx).trim(),
    folderPath: trimmed.slice(openIdx + 1, -1).trim(),
  };
}

function parseSeasonToken(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d{1,2}$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n >= 0 && n <= 99 ? n : null;
  }
  return chineseNumber(trimmed);
}

function stripMultiSeasonRanges(text: string, isFolder: boolean): string {
  let out = text
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[全共]\s*[0-9一二三四五六七八九十两二]+\s*季/g, ' ')
    .replace(
      /第?\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*[-~～至到&+、/]\s*第?\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*季/g,
      ' ',
    )
    .replace(
      /第\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*季\s*[-~～至到&+、/]\s*第?\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*季/g,
      ' ',
    )
    .replace(/(?<![a-z0-9])s0*\d{1,2}\s*[-~～&+,/]\s*s0*\d{1,2}(?![a-z0-9])/gi, ' ')
    .replace(
      /(?<![a-z0-9])seasons?[\s._-]*0*\d{1,2}\s*[-~～&+,/]\s*(?:seasons?[\s._-]*)?0*\d{1,2}(?![a-z0-9])/gi,
      ' ',
    )
    .replace(/(?<![a-z0-9])(?:all\s+)?\d{1,2}\s*seasons(?![a-z0-9])/gi, ' ');
  if (isFolder) {
    out = out.replace(/(?<![a-z0-9])s0*\d{1,2}\s*[-~～&+,/]\s*0*\d{1,2}(?![a-z0-9])/gi, ' ');
  }
  return out;
}

function extractSeasonFromSegment(
  segment: string,
  allowStandaloneS: boolean,
  isFolder: boolean,
): number | null {
  if (!segment) return null;
  const cleaned = stripMultiSeasonRanges(segment, isFolder);
  const found = new Set<number>();

  const collect = (re: RegExp, input: string = cleaned) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
      const n = parseSeasonToken(m[1] ?? '');
      if (n !== null) found.add(n);
    }
  };

  collect(/(?<![a-z0-9])s0*(\d{1,2})[\s._-]*(?:ep?\s*\d{1,4}|第\s*\d{1,4}\s*[集期话話])(?!\d)/gi);
  if (found.size === 1) return [...found][0];
  if (found.size > 1) return null;

  collect(/(?<![全共\d])第\s*(\d{1,2}|[一二三四五六七八九十]+)\s*季/g);
  collect(/(?<![a-z0-9])season[\s._-]*0*(\d{1,2})(?![a-z0-9])/gi);
  collect(/(?<![a-z0-9])(\d{1,2})(?:st|nd|rd|th)[\s._-]+season(?![a-z0-9])/gi);
  if (found.size === 1) return [...found][0];
  if (found.size > 1) return null;

  if (allowStandaloneS) {
    const noDevice = cleaned.replace(
      /\b(?:galaxy|iphone|pixel|redmi|mate|nova|watch|tab|audi|bmw|benz|tesla|sony|canon|nikon|ps)\s+s0*\d{1,2}\b/gi,
      ' ',
    );
    collect(/(?<![a-z0-9])s0*(\d{1,2})(?![a-z0-9])/gi, noDevice);
    if (found.size === 1) return [...found][0];
  }

  return null;
}

export function extractEpisodeSeason(name: string): number | null {
  const { filePart, folderPath } = splitEpisodeFileAndFolder(name);

  const strongFromFile = extractSeasonFromSegment(filePart, false, false);
  if (strongFromFile !== null) return strongFromFile;

  if (folderPath) {
    const segments = folderPath
      .split(/[\\/]/)
      .map(s => s.trim())
      .filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const fromDir = extractSeasonFromSegment(segments[i], true, true);
      if (fromDir !== null) return fromDir;
    }
  }

  return extractSeasonFromSegment(filePart, true, false);
}

export function isEpisodeSeasonMismatch(
  episodeName: string,
  metadata: VodMetadata | null,
): boolean {
  if (!metadata || metadata.mediaType !== 'tv') return false;
  const targetSeason =
    typeof metadata.season === 'number' && metadata.season > 0 ? metadata.season : null;
  if (targetSeason === null) return false;
  const episodeSeason = extractEpisodeSeason(episodeName);
  return episodeSeason !== null && episodeSeason !== 0 && episodeSeason !== targetSeason;
}

function cleanEpisodeName(name: string): string {
  const { filePart } = splitEpisodeFileAndFolder(name);
  return filePart
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[()（）]/g, ' ')
    .replace(/\.(mkv|mp4|avi|ts|flv|rmvb|mov|m4v|webm|iso)\s*$/i, '')
    .replace(/_\d{8,14}$/, '')
    .replace(/(?<![a-z0-9])\d+(?:\.\d+)?\s*(?:TB|GB|MB)(?![a-z0-9])/gi, ' ')
    .replace(/(?:60帧|120帧|高码率|高码|极清|超清|高清|蓝光|标清|臻彩|原画|杜比视界|杜比)版?/g, ' ')
    .replace(
      /(?<![a-z0-9])(?:4k|2160p?|1080[pi]?|720p?|hdr10\+?|hdr|sdr|dv|hevc|h\.?265|h\.?264|x265|x264|web-?dl|remux|60fps|120fps|aac|dts|ddp|atmos)(?![a-z0-9])版?/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function varietyKey(name: string): {
  airDate: string | null;
  title: string;
  isPart: boolean;
  isExtra: boolean;
} {
  let title = cleanEpisodeName(name);
  let airDate: string | null = null;
  const dateMatch =
    title.match(
      /(?:第\s*)?(?<![0-9])(20\d{2})[._/-](0?[1-9]|1[0-2])[._/-](0?[1-9]|[12]\d|3[01])(?!\d)(?:\s*期)?/,
    ) ??
    title.match(
      /(?:第\s*)?(?<![0-9])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)(?:\s*期)?/,
    );
  if (dateMatch) {
    airDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
    title = title
      .replace(dateMatch[0], ' ')
      .replace(/^[\s._·-]+|[\s._·-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  title = title
    .replace(/(?:^|\s)(?:正片|完整版|未删减版?)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isExtra = EXTRA_KEYWORD_RE.test(title);
  const isPart = isExtra || SUB_PART_RE.test(title);
  return { airDate, title, isPart, isExtra };
}

function extractEpisodeNumber(name: string): number | null {
  const cleaned = cleanEpisodeName(name);
  const patterns: RegExp[] = [
    /第?\s*(\d{1,4})\s*[集话話]/,
    /episode\s*(\d{1,4})/i,
    /(?<![a-z])(?:s\d{1,2}[\s._-]*)?ep?\s*(\d{1,4})(?!\d)/i,
    /^\s*(\d{1,4})\s*$/,
    /^(\d{1,3})(?=[\s._-])/,
  ];
  for (const regex of patterns) {
    const m = cleaned.match(regex);
    if (m && m[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function normalizeVariety(text: string): string {
  return text
    .replace(/^第\s*[0-9一二三四五六七八九十]+\s*季\s*/g, '')
    .replace(/^20\d{2}\s+/, '')
    .replace(/第\s*([一二三四五六七八九十]+)\s*([期集话話])/g, (m, cn: string, unit: string) => {
      const n = chineseNumber(cn);
      return n !== null ? `第${n}${unit}` : m;
    })
    .toLowerCase()
    .replaceAll('期', '集')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

interface VarietySignature {
  norm: string;
  periodNum: number | null;
  subPart: string | null;
  extraTags: Set<string>;
  core: string;
}

function extractExtraTags(norm: string): Set<string> {
  const tags = new Set<string>();
  if (norm.includes('还有加更')) tags.add('还有加更');
  else if (norm.includes('加更')) tags.add('加更');
  if (norm.includes('纯享')) tags.add('纯享');
  if (norm.includes('先导')) tags.add('先导');
  if (norm.includes('超前营业')) tags.add('超前营业');
  else if (norm.includes('超前')) tags.add('超前');
  if (norm.includes('彩蛋')) tags.add('彩蛋');
  if (norm.includes('花絮')) tags.add('花絮');
  if (norm.includes('特辑')) tags.add('特辑');
  if (norm.includes('特别篇')) tags.add('特别篇');
  if (norm.includes('回顾')) tags.add('回顾');
  if (norm.includes('直播')) tags.add('直播');
  if (norm.includes('陪看')) tags.add('陪看');
  if (norm.includes('番外')) tags.add('番外');
  if (norm.includes('未播')) tags.add('未播');
  if (norm.includes('衍生')) tags.add('衍生');
  if (norm.includes('抢先') || norm.includes('抢鲜')) tags.add('抢先');
  if (norm.includes('送机')) tags.add('送机');
  if (norm.includes('首映')) tags.add('首映');
  if (norm.includes('加码')) tags.add('加码');
  if (norm.includes('沉浸')) tags.add('沉浸');
  if (norm.includes('尝鲜')) tags.add('尝鲜');
  if (norm.includes('母带')) tags.add('母带');
  if (norm.includes('vlog')) tags.add('vlog');
  return tags;
}

function parseVarietySignature(text: string): VarietySignature {
  const norm = normalizeVariety(text);
  const periodMatch = norm.match(/第0*(\d+)集([上中下])?/);
  const periodNum = periodMatch ? Number.parseInt(periodMatch[1], 10) : null;
  let subPart = periodMatch?.[2] ?? null;
  if (!subPart) {
    if (norm === '上' || norm === '中' || norm === '下') {
      subPart = norm;
    } else {
      const sp = norm.match(/(?:先导片?|正片|回顾|特辑)([上中下])$/);
      if (sp) subPart = sp[1];
    }
  }
  const extraTags = extractExtraTags(norm);
  let core = norm
    .replace(/第0*\d+集[上中下]?/g, '')
    .replace(
      /还有加更|加更版?|纯享版?|先导片?|超前营业|超前|彩蛋|花絮|特辑|特别篇|回顾|直播回放|直播|陪看记?|番外篇?|未播|衍生|抢先版?|抢鲜版?|送机篇?|首映篇?|正片加码|加码|沉浸版?|尝鲜篇?|母带大放送|母带|vlog/g,
      '',
    );
  if (subPart && core.endsWith(subPart)) {
    core = core.slice(0, -1);
  }
  return { norm, periodNum, subPart, extraTags, core };
}

function dateDiffDays(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.round(Math.abs(ta - tb) / 86_400_000);
}

function areExtraTagsCompatible(fileTags: Set<string>, epTags: Set<string>): boolean {
  let shared = 0;
  for (const t of fileTags) {
    if (epTags.has(t)) shared += 1;
  }
  if (shared === 0) return false;
  for (const t of STRICT_EXTRA_TAGS) {
    if (fileTags.has(t) !== epTags.has(t)) return false;
  }
  return true;
}

function scoreVarietyCandidate(
  fileSig: VarietySignature,
  fileDate: string | null,
  cand: { ep: TMDBEpisode; isSpecial: boolean },
): number | null {
  const epSig = parseVarietySignature(cand.ep.name ?? '');
  const fileIsExtra = fileSig.extraTags.size > 0;
  const epHasExtraTag = epSig.extraTags.size > 0;

  if (fileIsExtra) {
    if (!cand.isSpecial && !epHasExtraTag) return null;
    if (!areExtraTagsCompatible(fileSig.extraTags, epSig.extraTags)) return null;
  } else if (fileSig.norm.length > 0) {
    if (epHasExtraTag) return null;
  }

  const diff = fileDate ? dateDiffDays(fileDate, cand.ep.airDate) : null;
  if (fileDate && (diff === null || diff > 3)) {
    return null;
  }

  if (fileSig.periodNum !== null && epSig.periodNum !== null) {
    if (fileSig.periodNum !== epSig.periodNum) return null;
  } else if (fileSig.periodNum !== null && epSig.periodNum === null) {
    if (
      !fileSig.core ||
      !epSig.core ||
      (!epSig.core.includes(fileSig.core) && !fileSig.core.includes(epSig.core))
    ) {
      return null;
    }
  }

  if (fileSig.subPart !== null && epSig.subPart !== null) {
    if (fileSig.subPart !== epSig.subPart) return null;
  } else if (fileSig.subPart !== null && epSig.subPart === null) {
    return null;
  }

  let coreScore = 0;
  if (fileSig.core && epSig.core) {
    if (fileSig.core === epSig.core) {
      coreScore = 40;
    } else if (epSig.core.includes(fileSig.core) && fileSig.core.length >= 2) {
      coreScore = 30 + Math.min(fileSig.core.length, 10);
    } else if (fileSig.core.includes(epSig.core) && epSig.core.length >= 2) {
      coreScore = 25 + Math.min(epSig.core.length, 10);
    } else {
      return null;
    }
  } else if (fileSig.core && !epSig.core) {
    return null;
  }

  const hasPeriodMatch = fileSig.periodNum !== null && fileSig.periodNum === epSig.periodNum;
  const hasSubPartDateMatch =
    fileSig.subPart !== null && fileSig.subPart === epSig.subPart && diff === 0;
  const hasDirectSubstr =
    fileSig.norm.length > 0 &&
    epSig.norm.length > 0 &&
    (epSig.norm.includes(fileSig.norm) || (fileSig.norm.includes(epSig.norm) && /\d/.test(epSig.norm)));
  const hasTagOnlyMatch =
    fileIsExtra &&
    areExtraTagsCompatible(fileSig.extraTags, epSig.extraTags) &&
    (diff === 0 || (hasPeriodMatch && (!fileSig.subPart || fileSig.subPart === epSig.subPart)));

  if (!coreScore && !hasPeriodMatch && !hasDirectSubstr && !hasTagOnlyMatch && !hasSubPartDateMatch) {
    return null;
  }

  let score = 0;
  if (diff === 0) score += 30;
  else if (diff === 1) score += 15;
  else if (diff !== null && diff <= 3) score += 8;

  score += coreScore;
  if (hasPeriodMatch) score += 20;
  if (fileSig.subPart && fileSig.subPart === epSig.subPart) score += 10;
  if (hasDirectSubstr) score += 10;
  if (fileIsExtra && cand.isSpecial) score += 5;
  if (!fileIsExtra && !cand.isSpecial) score += 5;
  return score;
}

export function matchEpisodeForSite(
  episodeName: string,
  index: number,
  numberByOrder: boolean,
  metadata: VodMetadata,
): TMDBEpisode | null {
  const targetSeason =
    metadata.mediaType === 'tv' && typeof metadata.season === 'number' && metadata.season > 0
      ? metadata.season
      : null;
  const episodeSeason = targetSeason !== null ? extractEpisodeSeason(episodeName) : null;
  if (targetSeason !== null && episodeSeason !== null && episodeSeason !== 0 && episodeSeason !== targetSeason) {
    return null;
  }

  const parsedNumber = extractEpisodeNumber(episodeName);
  const variety = varietyKey(episodeName);

  if (episodeSeason === 0) {
    if (parsedNumber !== null) {
      const hit = metadata.specials.find(ep => ep.number === parsedNumber);
      if (hit) return hit;
    }
    const specialsOnly = metadata.specials.map(ep => ({ ep, isSpecial: true }));
    const fileSig = parseVarietySignature(variety.title);
    if (fileSig.norm.length > 0 && specialsOnly.length > 0) {
      let best: { ep: TMDBEpisode; score: number } | null = null;
      for (const cand of specialsOnly) {
        const score = scoreVarietyCandidate(fileSig, variety.airDate, cand);
        if (score !== null && (!best || score > best.score)) {
          best = { ep: cand.ep, score };
        }
      }
      if (best) return best.ep;
    }
    return null;
  }

  if (variety.isPart || variety.airDate !== null || parsedNumber === null) {
    const all = [
      ...metadata.episodes.map(ep => ({ ep, isSpecial: false })),
      ...metadata.specials.map(ep => ({ ep, isSpecial: true })),
    ];
    const fileSig = parseVarietySignature(variety.title);

    if (fileSig.norm.length > 0) {
      let best: { ep: TMDBEpisode; score: number } | null = null;
      for (const cand of all) {
        const score = scoreVarietyCandidate(fileSig, variety.airDate, cand);
        if (score !== null && (!best || score > best.score)) {
          best = { ep: cand.ep, score };
        }
      }
      if (best) return best.ep;
    }

    if (variety.airDate && fileSig.norm.length === 0 && !variety.isExtra) {
      const exact = all.filter(x => x.ep.airDate === variety.airDate);
      if (exact.length === 1) return exact[0].ep;
      const regular = exact.filter(c => !c.isSpecial);
      if (regular.length === 1) return regular[0].ep;
    }
  }

  const num = variety.isExtra
    ? null
    : (variety.isPart ? null : parsedNumber) ?? (numberByOrder ? index + 1 : null);
  if (num !== null) {
    return metadata.episodes.find(ep => ep.number === num) ?? null;
  }
  return null;
}

export function matchEpisodesBatch(
  episodeNames: string[],
  metadata: VodMetadata,
): Array<TMDBEpisode | null> {
  const mixedRefs = mixedVarietyRefs(episodeNames, metadata);
  if (mixedRefs) {
    return mixedRefs.map(ref => resolveEpisodeByRef(metadata, ref));
  }
  if (isAmbiguousMixedVariety(episodeNames, metadata)) {
    return episodeNames.map(() => null);
  }
  const numberByOrder = !episodeNames.some(n => /\d/.test(n));
  return episodeNames.map((name, idx) => matchEpisodeForSite(name, idx, numberByOrder, metadata));
}

// MARK: - TMDB Service

type RawMultiItem = {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string;
  vote_average?: number;
  vote_count?: number;
  genre_ids?: number[];
  known_for_department?: string;
  profile_path?: string | null;
  popularity?: number;
  known_for?: Array<{
    id?: number;
    media_type?: string;
    title?: string;
    name?: string;
    release_date?: string;
    first_air_date?: string;
    poster_path?: string | null;
    vote_average?: number;
  }>;
};

interface DetailMedia {
  original_language?: string;
  origin_country?: string[];
  production_countries?: Array<{ iso_3166_1?: string }>;
  images?: {
    logos?: Array<{ file_path: string; iso_639_1?: string | null }>;
    backdrops?: Array<{ file_path: string }>;
  };
  videos?: {
    results?: Array<{ site: string; key: string; type: string; official?: boolean; iso_639_1?: string }>;
  };
  similar?: { results?: RawMultiItem[] };
}

class TMDBService {
  private multiSearchCache = new Map<
    string,
    { expiresAt: number; task: Promise<{ results?: RawMultiItem[] }> }
  >();
  private memoryCache = new Map<string, CacheEntry>();
  private discoverCache = new Map<
    string,
    {
      items: TMDBSearchItem[];
      page: number;
      totalPages: number;
      totalResults: number;
      expiresAt: number;
      staleUntil: number;
    }
  >();
  private discoverInFlight = new Map<
    string,
    Promise<{ items: TMDBSearchItem[]; page: number; totalPages: number; totalResults: number }>
  >();
  private discoverDiskLoaded = false;
  private discoverSaveTimer: NodeJS.Timeout | null = null;
  private personCache = new Map<
    string,
    {
      detail: TMDBPersonDetail;
      expiresAt: number;
    }
  >();
  private detailInFlight = new Map<string, Promise<VodMetadata | null>>();
  private personInFlight = new Map<string, Promise<TMDBPersonDetail | null>>();
  private cacheDirReady = false;
  private readonly cacheDir: string;

  constructor() {
    this.cacheDir = path.join(store.dataDir, 'tmdb-cache');
  }

  getEffectiveSettings() {
    const s = store.getTmdbSettings();
    const proxy = s.proxy.replace(/\/+$/, '');
    return {
      enabled: s.enabled,
      hasCustomKey: Boolean(s.apiKey),
      apiKey: s.apiKey || BUILT_IN_API_KEY,
      proxy,
      language: s.language,
      apiBase: proxy || 'https://api.tmdb.org',
      imageBase: proxy || 'https://image.tmdb.org',
    };
  }

  isConfigured(): boolean {
    const s = this.getEffectiveSettings();
    return s.enabled && Boolean(s.apiKey);
  }

  cacheKey(siteKey: string, vodName: string): string {
    const user = profileId();
    return `${user ? user + '|' : ''}${siteKey}|${vodName}`;
  }

  private cacheFile(key: string): string {
    const encoded = Buffer.from(key, 'utf8')
      .toString('base64')
      .replaceAll('/', '_')
      .replaceAll('+', '-')
      .replaceAll('=', '');
    return path.join(this.cacheDir, `${encoded}.json`);
  }

  private readCache(key: string): CacheEntry | null {
    const mem = this.memoryCache.get(key);
    if (mem) return mem;
    const file = this.cacheFile(key);
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as CacheEntry;
      this.memoryCache.set(key, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  private writeCache(key: string, entry: CacheEntry): void {
    this.memoryCache.set(key, entry);
    const file = this.cacheFile(key);
    const payload = JSON.stringify(entry);
    void (async () => {
      try {
        if (!this.cacheDirReady) {
          await fs.promises.mkdir(this.cacheDir, { recursive: true });
          this.cacheDirReady = true;
        }
        await fs.promises.writeFile(file, payload, 'utf8');
      } catch {
        // ignore disk cache write failure
      }
    })();
  }

  private removeCache(key: string): void {
    this.memoryCache.delete(key);
    try {
      fs.unlinkSync(this.cacheFile(key));
    } catch {
      // ignore
    }
  }

  cachedCount(): number {
    try {
      if (!fs.existsSync(this.cacheDir)) return 0;
      return fs.readdirSync(this.cacheDir).filter(f => f.endsWith('.json')).length;
    } catch {
      return 0;
    }
  }

  clearCache(): void {
    this.memoryCache.clear();
    this.multiSearchCache.clear();
    this.discoverCache.clear();
    this.personCache.clear();
    this.cacheDirReady = false;
    try {
      fs.rmSync(this.cacheDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  private async getJson<T>(
    apiPath: string,
    query: Record<string, string> = {},
    languageOverride?: string,
  ): Promise<T> {
    const settings = this.getEffectiveSettings();
    if (!settings.apiKey) {
      throw new Error('未填写 TMDB API Key');
    }

    const url = new URL(`${settings.apiBase}/3${apiPath}`);
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v);
    }
    url.searchParams.set('language', languageOverride ?? settings.language);

    const isBearer = settings.apiKey.startsWith('eyJ');
    if (!isBearer) {
      url.searchParams.set('api_key', settings.apiKey);
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (isBearer) {
      headers.Authorization = `Bearer ${settings.apiKey}`;
    }

    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 401) {
      throw new Error('TMDB API Key 无效');
    }
    if (!res.ok) {
      throw new Error(`TMDB 接口返回错误 (${res.status})`);
    }
    return (await res.json()) as T;
  }

  async testConnection(): Promise<{ ok: boolean; imageBase: string }> {
    await this.getJson('/configuration');
    return { ok: true, imageBase: this.getEffectiveSettings().imageBase };
  }

  private get discoverCacheFile(): string {
    return path.join(store.dataDir, 'tmdb-discover-cache.json');
  }

  private ensureDiscoverDiskLoaded(): void {
    if (this.discoverDiskLoaded) return;
    this.discoverDiskLoaded = true;
    try {
      if (!fs.existsSync(this.discoverCacheFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.discoverCacheFile, 'utf8')) as Record<
        string,
        {
          items: TMDBSearchItem[];
          page: number;
          totalPages: number;
          totalResults: number;
          expiresAt: number;
          staleUntil: number;
        }
      >;
      const now = Date.now();
      for (const [k, v] of Object.entries(raw)) {
        if (!v || !Array.isArray(v.items) || v.items.length === 0) continue;
        if (typeof v.staleUntil === 'number' && v.staleUntil > now) {
          this.discoverCache.set(k, v);
        }
      }
    } catch {
      // ignore corrupted disk cache
    }
  }

  private scheduleDiscoverDiskSave(): void {
    if (this.discoverSaveTimer) return;
    this.discoverSaveTimer = setTimeout(() => {
      this.discoverSaveTimer = null;
      try {
        const now = Date.now();
        const persisted: Record<string, unknown> = {};
        let count = 0;
        for (const [k, v] of this.discoverCache.entries()) {
          if (v.page !== 1 || k.startsWith('filter|')) continue;
          if (v.staleUntil <= now) continue;
          persisted[k] = v;
          count += 1;
          if (count >= 24) break;
        }
        fs.mkdirSync(store.dataDir, { recursive: true });
        const tmp = `${this.discoverCacheFile}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(persisted), 'utf8');
        fs.renameSync(tmp, this.discoverCacheFile);
      } catch {
        // ignore save error
      }
    }, 1500);
    this.discoverSaveTimer.unref();
  }

  private setDiscoverCache(
    key: string,
    value: { items: TMDBSearchItem[]; page: number; totalPages: number; totalResults: number },
  ): void {
    if (this.discoverCache.size >= 200) {
      const oldestKey = this.discoverCache.keys().next().value;
      if (oldestKey) this.discoverCache.delete(oldestKey);
    }
    const now = Date.now();
    this.discoverCache.set(key, {
      ...value,
      expiresAt: now + 15 * 60 * 1000,
      staleUntil: now + 24 * 3600 * 1000,
    });
    if (value.page === 1 && !key.startsWith('filter|')) {
      this.scheduleDiscoverDiskSave();
    }
  }

  private mapDiscoverResults(
    results: Array<{
      id: number;
      media_type?: string;
      title?: string;
      name?: string;
      original_title?: string;
      original_name?: string;
      release_date?: string;
      first_air_date?: string;
      poster_path?: string | null;
      backdrop_path?: string | null;
      overview?: string;
      vote_average?: number;
      vote_count?: number;
      genre_ids?: number[];
    }>,
    forcedType: TMDBMediaType | undefined,
    imageBase: string,
  ): TMDBSearchItem[] {
    const items: TMDBSearchItem[] = [];
    for (const item of results) {
      const mediaType: TMDBMediaType | null =
        forcedType ?? (item.media_type === 'movie' || item.media_type === 'tv' ? item.media_type : null);
      if (!mediaType) continue;
      const title = item.title || item.name;
      if (!title) continue;
      const date = item.release_date || item.first_air_date || '';
      items.push({
        tmdbID: item.id,
        mediaType,
        title,
        originalTitle: item.original_title || item.original_name || undefined,
        year: date.length >= 4 ? date.slice(0, 4) : undefined,
        posterPath: item.poster_path || undefined,
        backdropPath: item.backdrop_path || undefined,
        overview: item.overview || undefined,
        rating: item.vote_average && item.vote_average > 0 ? Number(item.vote_average.toFixed(1)) : undefined,
        voteCount: typeof item.vote_count === 'number' && item.vote_count > 0 ? item.vote_count : undefined,
        genreIds: Array.isArray(item.genre_ids) && item.genre_ids.length > 0 ? item.genre_ids : undefined,
        imageBase,
      });
    }
    return items;
  }

  async discover(
    category: 'trending' | 'movie_popular' | 'tv_popular' | 'movie_top' | 'tv_top',
    page = 1,
  ): Promise<{ items: TMDBSearchItem[]; page: number; totalPages: number; totalResults: number }> {
    this.ensureDiscoverDiskLoaded();
    const settings = this.getEffectiveSettings();
    const safePage = Math.max(1, Math.min(50, Math.floor(page)));
    const cacheKey = `${category}|${safePage}|${settings.language}`;
    const now = Date.now();
    const hit = this.discoverCache.get(cacheKey);
    const toResponse = (entry: {
      items: TMDBSearchItem[];
      page: number;
      totalPages: number;
      totalResults: number;
    }) => ({
      items: entry.items.map(i => ({ ...i, imageBase: settings.imageBase })),
      page: entry.page,
      totalPages: entry.totalPages,
      totalResults: entry.totalResults,
    });

    if (hit && hit.expiresAt > now) {
      return toResponse(hit);
    }

    const fetchFresh = () => {
      const existing = this.discoverInFlight.get(cacheKey);
      if (existing) return existing;
      const endpointMap: Record<typeof category, { path: string; forcedType?: TMDBMediaType }> = {
        trending: { path: '/trending/all/week' },
        movie_popular: { path: '/movie/popular', forcedType: 'movie' },
        tv_popular: { path: '/tv/popular', forcedType: 'tv' },
        movie_top: { path: '/movie/top_rated', forcedType: 'movie' },
        tv_top: { path: '/tv/top_rated', forcedType: 'tv' },
      };
      const def = endpointMap[category] ?? endpointMap.trending;
      const work = this.getJson<{
        page?: number;
        total_pages?: number;
        total_results?: number;
        results?: Array<{
          id: number;
          media_type?: string;
          title?: string;
          name?: string;
          original_title?: string;
          original_name?: string;
          release_date?: string;
          first_air_date?: string;
          poster_path?: string | null;
          backdrop_path?: string | null;
          overview?: string;
          vote_average?: number;
          vote_count?: number;
          genre_ids?: number[];
        }>;
      }>(def.path, { page: String(safePage) })
        .then(res => {
          const items = this.mapDiscoverResults(res.results ?? [], def.forcedType, settings.imageBase);
          const result = {
            items,
            page: res.page ?? safePage,
            totalPages: Math.min(50, res.total_pages ?? 1),
            totalResults: res.total_results ?? items.length,
          };
          this.setDiscoverCache(cacheKey, result);
          return result;
        })
        .finally(() => {
          if (this.discoverInFlight.get(cacheKey) === work) {
            this.discoverInFlight.delete(cacheKey);
          }
        });
      this.discoverInFlight.set(cacheKey, work);
      return work;
    };

    // SWR：若磁盘/内存中有 24 小时内的旧榜单，0 延迟先返回旧数据并在后台静默刷新
    if (hit && hit.staleUntil > now) {
      void fetchFresh().catch(() => {});
      return toResponse(hit);
    }

    return fetchFresh();
  }

  async filterDiscover(
    params: TMDBFilterParams,
  ): Promise<{ items: TMDBSearchItem[]; page: number; totalPages: number; totalResults: number }> {
    const settings = this.getEffectiveSettings();
    const mediaType: TMDBMediaType = params.mediaType === 'tv' ? 'tv' : 'movie';
    const safePage = Math.max(1, Math.min(50, Math.floor(params.page || 1)));
    const genres = Array.from(
      new Set((params.genres ?? []).filter(n => Number.isInteger(n) && n > 0)),
    ).sort((a, b) => a - b);
    const region = (params.region ?? '').trim().toUpperCase();
    const year = (params.year ?? '').trim();
    const minRating =
      typeof params.minRating === 'number' && Number.isFinite(params.minRating)
        ? Math.max(0, Math.min(9.9, params.minRating))
        : 0;
    const allowedSorts: TMDBDiscoverSortBy[] = [
      'popularity.desc',
      'vote_average.desc',
      'vote_count.desc',
      'release_date.desc',
    ];
    const sortBy: TMDBDiscoverSortBy = allowedSorts.includes(params.sortBy as TMDBDiscoverSortBy)
      ? (params.sortBy as TMDBDiscoverSortBy)
      : 'popularity.desc';
    const maxVotes =
      typeof params.maxVotes === 'number' && Number.isFinite(params.maxVotes) && params.maxVotes > 0
        ? Math.floor(params.maxVotes)
        : 0;

    const query: Record<string, string> = {
      page: String(safePage),
      include_adult: 'false',
      sort_by:
        sortBy === 'release_date.desc'
          ? mediaType === 'movie'
            ? 'primary_release_date.desc'
            : 'first_air_date.desc'
          : sortBy,
    };

    if (genres.length > 0) {
      query.with_genres = genres.join(',');
    }

    if (region === 'ZH') {
      query.with_original_language = 'zh';
    } else if (/^[A-Z]{2}$/.test(region)) {
      query.with_origin_country = region;
    }

    const now = new Date();
    const currentYear = now.getFullYear();
    const todayStr = `${currentYear}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const gteKey = mediaType === 'movie' ? 'primary_release_date.gte' : 'first_air_date.gte';
    const lteKey = mediaType === 'movie' ? 'primary_release_date.lte' : 'first_air_date.lte';

    if (year === 'recent') {
      query[gteKey] = `${currentYear - 1}-01-01`;
      query[lteKey] = todayStr;
    } else if (/^\d{4}$/.test(year)) {
      const y = Number(year);
      query[gteKey] = `${y}-01-01`;
      query[lteKey] = y >= currentYear ? todayStr : `${y}-12-31`;
    } else {
      const rangeMatch = year.match(/^(\d{4})-(\d{4})$/);
      if (rangeMatch) {
        const y1 = Number(rangeMatch[1]);
        const y2 = Number(rangeMatch[2]);
        query[gteKey] = `${y1}-01-01`;
        query[lteKey] = y2 >= currentYear ? todayStr : `${y2}-12-31`;
      }
    }

    if (sortBy === 'release_date.desc' && !query[lteKey]) {
      query[lteKey] = todayStr;
    }

    if (minRating > 0) {
      query['vote_average.gte'] = String(minRating);
    }

    const smallerPool =
      mediaType === 'tv' ||
      ['ZH', 'CN', 'HK', 'TW', 'TH', 'IN'].includes(region) ||
      genres.length >= 2;

    if (maxVotes > 0) {
      query['vote_count.lte'] = String(maxVotes);
      query['vote_count.gte'] = String(smallerPool ? 25 : 50);
    } else if (sortBy === 'vote_average.desc') {
      query['vote_count.gte'] = String(smallerPool ? 40 : 200);
    } else if (minRating >= 7.5) {
      query['vote_count.gte'] = String(smallerPool ? 25 : 80);
    } else if (minRating > 0) {
      query['vote_count.gte'] = String(smallerPool ? 15 : 30);
    } else if (sortBy === 'release_date.desc') {
      query['vote_count.gte'] = '5';
    }

    const cacheKey = `filter|${mediaType}|${settings.language}|${Object.entries(query)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&')}`;
    const hit = this.discoverCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        items: hit.items.map(i => ({ ...i, imageBase: settings.imageBase })),
        page: hit.page,
        totalPages: hit.totalPages,
        totalResults: hit.totalResults,
      };
    }

    const res = await this.getJson<{
      page?: number;
      total_pages?: number;
      total_results?: number;
      results?: Array<{
        id: number;
        title?: string;
        name?: string;
        original_title?: string;
        original_name?: string;
        release_date?: string;
        first_air_date?: string;
        poster_path?: string | null;
        backdrop_path?: string | null;
        overview?: string;
        vote_average?: number;
        vote_count?: number;
        genre_ids?: number[];
      }>;
    }>(mediaType === 'movie' ? '/discover/movie' : '/discover/tv', query);

    const items = this.mapDiscoverResults(res.results ?? [], mediaType, settings.imageBase);
    const result = {
      items,
      page: res.page ?? safePage,
      totalPages: Math.min(50, res.total_pages ?? 1),
      totalResults: res.total_results ?? items.length,
    };
    this.setDiscoverCache(cacheKey, result);
    return result;
  }

  private mapKnownFor(
    knownFor:
      | Array<{
          id?: number;
          media_type?: string;
          title?: string;
          name?: string;
          release_date?: string;
          first_air_date?: string;
          poster_path?: string | null;
          vote_average?: number;
        }>
      | undefined,
  ): TMDBPersonKnownForItem[] {
    const out: TMDBPersonKnownForItem[] = [];
    const seen = new Set<string>();
    for (const k of knownFor ?? []) {
      if (!k.id || (k.media_type !== 'movie' && k.media_type !== 'tv')) continue;
      const title = k.title || k.name;
      if (!title) continue;
      const key = `${k.media_type}_${k.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const date = k.release_date || k.first_air_date || '';
      out.push({
        tmdbID: k.id,
        mediaType: k.media_type,
        title,
        year: date.length >= 4 ? date.slice(0, 4) : undefined,
        posterPath: k.poster_path || undefined,
        rating: k.vote_average && k.vote_average > 0 ? Number(k.vote_average.toFixed(1)) : undefined,
      });
      if (out.length >= 4) break;
    }
    return out;
  }

  private mapPersonSearchItem(
    item: {
      id: number;
      name?: string;
      original_name?: string;
      known_for_department?: string;
      profile_path?: string | null;
      popularity?: number;
      known_for?: Array<{
        id?: number;
        media_type?: string;
        title?: string;
        name?: string;
        release_date?: string;
        first_air_date?: string;
        poster_path?: string | null;
        vote_average?: number;
      }>;
    },
    imageBase: string,
    matchedAlias?: string,
  ): TMDBPersonSearchItem | null {
    const name = item.name?.trim();
    if (!item.id || !name) return null;
    const orig = item.original_name?.trim();
    return {
      id: item.id,
      name,
      originalName: orig && orig !== name ? orig : undefined,
      matchedAlias:
        matchedAlias && normalizeText(matchedAlias) !== normalizeText(name)
          ? matchedAlias
          : undefined,
      knownForDepartment: item.known_for_department || undefined,
      profilePath: item.profile_path || undefined,
      popularity: typeof item.popularity === 'number' ? item.popularity : undefined,
      knownFor: this.mapKnownFor(item.known_for),
      imageBase,
    };
  }

  // 联想、首批结果和完整检索共用一次 TMDB 请求。缓存仅在内存中短暂保留。
  private searchMulti(query: string) {
    const { apiBase, language, apiKey } = this.getEffectiveSettings();
    const key = JSON.stringify([apiBase, language, apiKey, query]);
    const hit = this.multiSearchCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.task;

    const task = this.getJson<{ results?: RawMultiItem[] }>('/search/multi', { query }).catch(err => {
      if (this.multiSearchCache.get(key)?.task === task) this.multiSearchCache.delete(key);
      throw err;
    });
    if (this.multiSearchCache.size >= 64) {
      const oldest = this.multiSearchCache.keys().next().value;
      if (oldest) this.multiSearchCache.delete(oldest);
    }
    this.multiSearchCache.set(key, { expiresAt: Date.now() + 60_000, task });
    return task;
  }

  async searchWithPeople(
    query: string,
    quick = false,
  ): Promise<{ items: TMDBSearchItem[]; people: TMDBPersonSearchItem[] }> {
    const settings = this.getEffectiveSettings();
    const [multiRes, personRes] = await Promise.allSettled([
      this.searchMulti(query),
      quick ? null : this.getJson<{ results?: RawMultiItem[] }>('/search/person', { query }),
    ]);

    if (multiRes.status === 'rejected' && (quick || personRes.status === 'rejected')) {
      throw multiRes.reason;
    }

    const items: TMDBSearchItem[] = [];
    const peopleMap = new Map<number, TMDBPersonSearchItem>();

    if (personRes.status === 'fulfilled') {
      for (const raw of personRes.value?.results ?? []) {
        const mapped = this.mapPersonSearchItem(raw, settings.imageBase);
        if (mapped && !peopleMap.has(mapped.id)) {
          peopleMap.set(mapped.id, mapped);
        }
      }
    }

    if (multiRes.status === 'fulfilled') {
      for (const item of multiRes.value.results ?? []) {
        if (item.media_type === 'movie' || item.media_type === 'tv') {
          const title = item.title || item.name;
          if (!title) continue;
          const date = item.release_date || item.first_air_date || '';
          items.push({
            tmdbID: item.id,
            mediaType: item.media_type,
            title,
            originalTitle: item.original_title || item.original_name || undefined,
            year: date.length >= 4 ? date.slice(0, 4) : undefined,
            posterPath: item.poster_path || undefined,
            backdropPath: item.backdrop_path || undefined,
            overview: item.overview || undefined,
            rating:
              item.vote_average && item.vote_average > 0
                ? Number(item.vote_average.toFixed(1))
                : undefined,
            voteCount:
              typeof item.vote_count === 'number' && item.vote_count > 0
                ? item.vote_count
                : undefined,
            popularity:
              typeof item.popularity === 'number' && item.popularity > 0
                ? Number(item.popularity.toFixed(2))
                : undefined,
            genreIds:
              Array.isArray(item.genre_ids) && item.genre_ids.length > 0
                ? item.genre_ids
                : undefined,
            imageBase: settings.imageBase,
          });
        } else if (item.media_type === 'person') {
          const mapped = this.mapPersonSearchItem(item, settings.imageBase);
          if (mapped && !peopleMap.has(mapped.id)) {
            peopleMap.set(mapped.id, mapped);
          }
        }
      }
    }

    // 中文别名/译名/昵称补充（如「赵茹真」「寡姐」「卷福」「小李子」等 TMDB 未收录别名）
    const trimmed = query.trim();
    if (!quick && peopleMap.size < 3 && /[\u4e00-\u9fff]/.test(trimmed) && trimmed.length <= 20) {
      const doubanCandidates = await searchDoubanPersonAliases(trimmed);
      if (doubanCandidates.length > 0) {
        const normQ = normalizeText(trimmed);
        const queryChars = Array.from(new Set(normQ));
        const relevantCandidates = doubanCandidates
          .filter((cand, idx) => {
            if (items.length === 0 && peopleMap.size === 0 && idx < 3) return true;
            const pool = [cand.title, ...cand.chineseAliases, ...cand.foreignNames].map(normalizeText);
            if (pool.some(p => p && (p.includes(normQ) || normQ.includes(p)))) return true;
            if (queryChars.length >= 2) {
              const threshold = Math.ceil(queryChars.length * 0.6);
              return pool.some(p => {
                if (!p) return false;
                let hits = 0;
                for (const ch of queryChars) {
                  if (p.includes(ch)) hits++;
                }
                return hits >= threshold;
              });
            }
            return false;
          })
          .slice(0, 3);

        const resolvedList = await Promise.allSettled(
          relevantCandidates.map(async cand => {
            const pickAlias = (tmdbName?: string): string | undefined => {
              const normName = normalizeText(tmdbName ?? '');
              if (cand.title && normalizeText(cand.title) !== normName) return cand.title;
              if (normQ !== normName) return trimmed;
              return undefined;
            };
            if (cand.imdbId) {
              const found = await this.getJson<{ person_results?: RawMultiItem[] }>(
                `/find/${cand.imdbId}`,
                { external_source: 'imdb_id' },
              );
              const first = found.person_results?.[0];
              if (first) {
                return this.mapPersonSearchItem(first, settings.imageBase, pickAlias(first.name));
              }
            }
            const fallbackQuery =
              cand.foreignNames[0] || (cand.title !== trimmed ? cand.title : '');
            if (fallbackQuery) {
              const found = await this.getJson<{ results?: RawMultiItem[] }>('/search/person', {
                query: fallbackQuery,
              });
              const first = found.results?.[0];
              if (first) {
                return this.mapPersonSearchItem(first, settings.imageBase, pickAlias(first.name));
              }
            }
            return null;
          }),
        );

        for (const r of resolvedList) {
          if (r.status === 'fulfilled' && r.value && !peopleMap.has(r.value.id)) {
            peopleMap.set(r.value.id, r.value);
          }
        }
      }
    }

    const normQ = normalizeText(trimmed);
    const people = Array.from(peopleMap.values()).sort((a, b) => {
      const aExact =
        normalizeText(a.name) === normQ ||
        (a.originalName ? normalizeText(a.originalName) === normQ : false) ||
        (a.matchedAlias ? normalizeText(a.matchedAlias) === normQ : false);
      const bExact =
        normalizeText(b.name) === normQ ||
        (b.originalName ? normalizeText(b.originalName) === normQ : false) ||
        (b.matchedAlias ? normalizeText(b.matchedAlias) === normQ : false);
      if (aExact !== bExact) return aExact ? -1 : 1;
      const aHasPhoto = a.profilePath ? 1 : 0;
      const bHasPhoto = b.profilePath ? 1 : 0;
      if (aHasPhoto !== bHasPhoto) return bHasPhoto - aHasPhoto;
      return (b.popularity ?? 0) - (a.popularity ?? 0);
    });

    return { items, people };
  }

  async search(query: string): Promise<TMDBSearchItem[]> {
    const settings = this.getEffectiveSettings();
    const res = await this.getJson<{
      results?: Array<{
        id: number;
        media_type?: string;
        title?: string;
        name?: string;
        original_title?: string;
        original_name?: string;
        release_date?: string;
        first_air_date?: string;
        poster_path?: string | null;
        overview?: string;
      }>;
    }>('/search/multi', { query });

    const out: TMDBSearchItem[] = [];
    for (const item of res.results ?? []) {
      if (item.media_type !== 'movie' && item.media_type !== 'tv') continue;
      const title = item.title || item.name;
      if (!title) continue;
      const date = item.release_date || item.first_air_date || '';
      out.push({
        tmdbID: item.id,
        mediaType: item.media_type,
        title,
        originalTitle: item.original_title || item.original_name || undefined,
        year: date.length >= 4 ? date.slice(0, 4) : undefined,
        posterPath: item.poster_path || undefined,
        overview: item.overview || undefined,
        imageBase: settings.imageBase,
      });
    }
    return out;
  }

  async loadPerson(id: number): Promise<TMDBPersonDetail | null> {
    if (!this.isConfigured()) return null;
    const settings = this.getEffectiveSettings();
    const cacheKey = `${id}|${settings.language}`;
    const hit = this.personCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        ...hit.detail,
        imageBase: settings.imageBase,
        castCredits: hit.detail.castCredits.map(c => ({ ...c, imageBase: settings.imageBase })),
        crewCredits: hit.detail.crewCredits.map(c => ({ ...c, imageBase: settings.imageBase })),
      };
    }

    const existingTask = this.personInFlight.get(cacheKey);
    if (existingTask) return existingTask;

    const task = this.loadPersonUncached(id, settings, cacheKey).finally(() => {
      if (this.personInFlight.get(cacheKey) === task) {
        this.personInFlight.delete(cacheKey);
      }
    });
    this.personInFlight.set(cacheKey, task);
    return task;
  }

  private async loadPersonUncached(
    id: number,
    settings: ReturnType<TMDBService['getEffectiveSettings']>,
    cacheKey: string,
  ): Promise<TMDBPersonDetail | null> {

    type RawCredit = {
      id?: number;
      media_type?: string;
      title?: string;
      name?: string;
      original_title?: string;
      original_name?: string;
      release_date?: string;
      first_air_date?: string;
      poster_path?: string | null;
      backdrop_path?: string | null;
      overview?: string;
      vote_average?: number;
      vote_count?: number;
      popularity?: number;
      genre_ids?: number[];
      character?: string;
      episode_count?: number;
      job?: string;
      department?: string;
    };

    const raw = await this.getJson<{
      id: number;
      name?: string;
      also_known_as?: string[];
      known_for_department?: string;
      gender?: number;
      birthday?: string | null;
      deathday?: string | null;
      place_of_birth?: string | null;
      biography?: string | null;
      profile_path?: string | null;
      imdb_id?: string | null;
      popularity?: number;
      external_ids?: { imdb_id?: string | null };
      combined_credits?: {
        cast?: RawCredit[];
        crew?: RawCredit[];
      };
    }>(`/person/${id}`, {
      append_to_response: 'combined_credits,external_ids',
    });

    if (!raw?.id || !raw.name) return null;

    let biography = raw.biography?.trim() || undefined;
    if (!biography && settings.language !== 'en-US') {
      try {
        const enDetail = await this.getJson<{ biography?: string | null }>(
          `/person/${id}`,
          {},
          'en-US',
        );
        biography = enDetail.biography?.trim() || undefined;
      } catch {
        // ignore fallback biography error
      }
    }

    const JOB_PRIORITY: Record<string, number> = {
      Director: 1,
      'Series Director': 2,
      Creator: 3,
      'Co-Director': 4,
      Writer: 5,
      Screenplay: 6,
      Story: 7,
      Producer: 8,
      'Executive Producer': 9,
    };

    const castMap = new Map<string, TMDBPersonCredit>();
    for (const c of raw.combined_credits?.cast ?? []) {
      if (!c.id || (c.media_type !== 'movie' && c.media_type !== 'tv')) continue;
      const title = (c.title || c.name || '').trim();
      if (!title) continue;
      const key = `${c.media_type}_${c.id}`;
      const date = c.release_date || c.first_air_date || '';
      const charText = c.character?.trim() || undefined;
      const existing = castMap.get(key);
      if (existing) {
        if (charText && existing.character && !existing.character.includes(charText)) {
          existing.character = `${existing.character} / ${charText}`;
        } else if (charText && !existing.character) {
          existing.character = charText;
        }
        if (typeof c.episode_count === 'number') {
          existing.episodeCount = Math.max(existing.episodeCount ?? 0, c.episode_count);
        }
        continue;
      }
      castMap.set(key, {
        tmdbID: c.id,
        mediaType: c.media_type,
        title,
        originalTitle: c.original_title || c.original_name || undefined,
        year: date.length >= 4 ? date.slice(0, 4) : undefined,
        releaseDate: date || undefined,
        posterPath: c.poster_path || undefined,
        backdropPath: c.backdrop_path || undefined,
        overview: c.overview?.trim() || undefined,
        rating:
          c.vote_average && c.vote_average > 0 ? Number(c.vote_average.toFixed(1)) : undefined,
        voteCount: typeof c.vote_count === 'number' && c.vote_count > 0 ? c.vote_count : undefined,
        popularity: typeof c.popularity === 'number' ? c.popularity : undefined,
        genreIds: Array.isArray(c.genre_ids) && c.genre_ids.length > 0 ? c.genre_ids : undefined,
        character: charText,
        episodeCount:
          typeof c.episode_count === 'number' && c.episode_count > 0 ? c.episode_count : undefined,
        imageBase: settings.imageBase,
      });
    }

    const crewMap = new Map<string, TMDBPersonCredit>();
    for (const c of raw.combined_credits?.crew ?? []) {
      if (!c.id || (c.media_type !== 'movie' && c.media_type !== 'tv')) continue;
      const title = (c.title || c.name || '').trim();
      if (!title) continue;
      const key = `${c.media_type}_${c.id}`;
      const date = c.release_date || c.first_air_date || '';
      const job = c.job?.trim();
      const dept = c.department?.trim();
      const existing = crewMap.get(key);
      if (existing) {
        if (job && !(existing.jobs ?? []).includes(job)) {
          existing.jobs = [...(existing.jobs ?? []), job];
        }
        if (dept && !(existing.departments ?? []).includes(dept)) {
          existing.departments = [...(existing.departments ?? []), dept];
        }
        continue;
      }
      crewMap.set(key, {
        tmdbID: c.id,
        mediaType: c.media_type,
        title,
        originalTitle: c.original_title || c.original_name || undefined,
        year: date.length >= 4 ? date.slice(0, 4) : undefined,
        releaseDate: date || undefined,
        posterPath: c.poster_path || undefined,
        backdropPath: c.backdrop_path || undefined,
        overview: c.overview?.trim() || undefined,
        rating:
          c.vote_average && c.vote_average > 0 ? Number(c.vote_average.toFixed(1)) : undefined,
        voteCount: typeof c.vote_count === 'number' && c.vote_count > 0 ? c.vote_count : undefined,
        popularity: typeof c.popularity === 'number' ? c.popularity : undefined,
        genreIds: Array.isArray(c.genre_ids) && c.genre_ids.length > 0 ? c.genre_ids : undefined,
        jobs: job ? [job] : [],
        departments: dept ? [dept] : [],
        imageBase: settings.imageBase,
      });
    }

    for (const credit of crewMap.values()) {
      if (credit.jobs && credit.jobs.length > 1) {
        credit.jobs.sort((a, b) => (JOB_PRIORITY[a] ?? 99) - (JOB_PRIORITY[b] ?? 99));
      }
    }

    const creditScore = (c: TMDBPersonCredit): number => {
      const votes = c.voteCount ?? 0;
      const pop = c.popularity ?? 0;
      const rating = c.rating ?? 0;
      const isSelf =
        Boolean(c.character) && /^(self|himself|herself|guest|host)\b/i.test(c.character!.trim());
      const isDocOrTalk =
        (c.genreIds ?? []).includes(99) ||
        (c.genreIds ?? []).includes(10767) ||
        (c.genreIds ?? []).includes(10763);
      const posterBonus = c.posterPath ? 1 : 0.4;
      const penalty = isSelf ? 0.12 : isDocOrTalk ? 0.45 : 1;
      return (Math.log10(votes + 1) * 18 + Math.min(pop, 80) * 0.6 + rating * 1.5) * posterBonus * penalty;
    };

    const castCredits = Array.from(castMap.values()).sort((a, b) => creditScore(b) - creditScore(a));
    const crewCredits = Array.from(crewMap.values()).sort((a, b) => creditScore(b) - creditScore(a));

    const alsoKnownAs = Array.from(
      new Set((raw.also_known_as ?? []).map(s => s.trim()).filter(Boolean)),
    );

    const detail: TMDBPersonDetail = {
      id: raw.id,
      name: raw.name.trim(),
      alsoKnownAs,
      knownForDepartment: raw.known_for_department || undefined,
      gender: typeof raw.gender === 'number' ? raw.gender : undefined,
      birthday: raw.birthday || undefined,
      deathday: raw.deathday || undefined,
      placeOfBirth: raw.place_of_birth || undefined,
      biography,
      profilePath: raw.profile_path || undefined,
      imdbId: raw.external_ids?.imdb_id || raw.imdb_id || undefined,
      popularity: typeof raw.popularity === 'number' ? raw.popularity : undefined,
      imageBase: settings.imageBase,
      castCredits,
      crewCredits,
    };

    if (this.personCache.size >= 200) {
      const oldestKey = this.personCache.keys().next().value;
      if (oldestKey) this.personCache.delete(oldestKey);
    }
    this.personCache.set(cacheKey, {
      detail,
      expiresAt: Date.now() + 30 * 60 * 1000,
    });

    return detail;
  }

  private async matchAuto(
    query: string,
    year: string | undefined,
    preferTV: boolean,
  ): Promise<{ type: TMDBMediaType; id: number } | null> {
    if (!query) return null;
    const items = await this.search(query);
    const normalizedQuery = normalizeText(query);
    const targetYear = year ? Number.parseInt(year.slice(0, 4), 10) : NaN;

    let best: { score: number; item: TMDBSearchItem } | null = null;
    for (const item of items) {
      const names = [item.title, item.originalTitle]
        .filter((x): x is string => Boolean(x))
        .map(normalizeText);
      const isExact = names.includes(normalizedQuery);
      const isPartial = names.some(
        n => n.length > 0 && (n.includes(normalizedQuery) || normalizedQuery.includes(n)),
      );
      if (!isExact && !isPartial) continue;

      let score = isExact ? 4 : 1;
      let yearMatches = false;
      const itemYear = item.year ? Number.parseInt(item.year, 10) : NaN;
      if (Number.isFinite(targetYear) && Number.isFinite(itemYear)) {
        const diff = Math.abs(itemYear - targetYear);
        score += diff === 0 ? 3 : diff === 1 ? 1 : -3;
        yearMatches = diff <= 1;
      }
      if (!isExact && !yearMatches) continue;
      if ((item.mediaType === 'tv') === preferTV) score += 2;
      if (!best || score > best.score) {
        best = { score, item };
      }
    }
    return best ? { type: best.item.mediaType, id: best.item.tmdbID } : null;
  }

  private pickLogo(
    logos: Array<{ file_path: string; iso_639_1?: string | null }> | undefined,
    originalLanguage?: string,
  ): string | undefined {
    if (!logos || logos.length === 0) return undefined;
    const langPrefix = this.getEffectiveSettings().language.slice(0, 2);
    const order: Array<string | null | undefined> = [langPrefix, 'en', originalLanguage, null];
    for (const target of order) {
      const found = logos.find(l => (l.iso_639_1 ?? null) === (target ?? null));
      if (found) return found.file_path;
    }
    return logos[0]?.file_path;
  }

  private detailMedia(detail: DetailMedia, type: TMDBMediaType, id: number) {
    const settings = this.getEffectiveSettings();
    const languages = [settings.language.slice(0, 2), detail.original_language, 'en'];
    const rank = (lang?: string) => {
      const i = lang ? languages.indexOf(lang) : -1;
      return i < 0 ? languages.length : i;
    };
    // 只接受片方预告与先导片，素材地址由官方播放器生成。
    const trailer = detail.videos?.results?.filter(v =>
      v.site === 'YouTube' && v.official === true && /^[a-zA-Z0-9_-]{11}$/.test(v.key) &&
      (v.type === 'Trailer' || v.type === 'Teaser'),
    ).sort((a, b) =>
      Number(a.type === 'Teaser') - Number(b.type === 'Teaser') || rank(a.iso_639_1) - rank(b.iso_639_1),
    )[0];
    const country = detail.origin_country?.[0] || detail.production_countries?.[0]?.iso_3166_1;
    const similar = this.mapDiscoverResults(
      detail.similar?.results?.filter(item => item.id !== id && (item.backdrop_path || item.poster_path)).slice(0, 10) ?? [],
      type, settings.imageBase,
    );
    return {
      logoPath: this.pickLogo(detail.images?.logos, detail.original_language),
      trailerKey: trailer?.key ?? null,
      country: country && /^[A-Z]{2}$/.test(country) ? new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(country) : undefined,
      backdropPaths: [...new Set(detail.images?.backdrops?.map(image => image.file_path).filter(Boolean))].slice(0, 10),
      similar: similar.map(item => ({ ...item, overview: undefined })),
    };
  }

  private pickCertification(ratings: Array<[string | undefined, string | undefined]>): string | undefined {
    const valid = ratings.filter(([, r]) => Boolean(r && r.trim()));
    for (const region of ['CN', 'US', 'JP']) {
      const hit = valid.find(([iso]) => iso === region);
      if (hit?.[1]) return hit[1];
    }
    return valid[0]?.[1];
  }

  private makeEpisode(raw: {
    episode_number: number;
    name?: string;
    overview?: string;
    still_path?: string | null;
    runtime?: number | null;
    air_date?: string | null;
  }): TMDBEpisode {
    return {
      number: raw.episode_number,
      name: isPlaceholderEpisodeName(raw.name) ? undefined : raw.name,
      overview: raw.overview?.trim() ? raw.overview : undefined,
      stillPath: raw.still_path || undefined,
      runtime: raw.runtime && raw.runtime > 0 ? raw.runtime : undefined,
      airDate: raw.air_date || undefined,
    };
  }

  private makeEpisodeBrief(raw?: {
    season_number?: number;
    episode_number?: number;
    name?: string;
    overview?: string;
    air_date?: string | null;
    still_path?: string | null;
    runtime?: number | null;
    episode_type?: string | null;
  } | null): TMDBEpisodeBrief | undefined {
    if (
      !raw ||
      typeof raw.season_number !== 'number' ||
      typeof raw.episode_number !== 'number'
    ) {
      return undefined;
    }
    return {
      seasonNumber: raw.season_number,
      episodeNumber: raw.episode_number,
      name: isPlaceholderEpisodeName(raw.name) ? undefined : raw.name?.trim() || undefined,
      overview: raw.overview?.trim() ? raw.overview.trim() : undefined,
      airDate: raw.air_date || undefined,
      stillPath: raw.still_path || undefined,
      runtime: raw.runtime && raw.runtime > 0 ? raw.runtime : undefined,
      episodeType: raw.episode_type || undefined,
    };
  }

  private isCacheFresh(entry: CacheEntry): boolean {
    const age = Date.now() - entry.date;
    if (!entry.metadata) {
      return age < UNMATCHED_TTL_MS;
    }
    if (entry.metadata.mediaType === 'tv') {
      // 旧版缓存缺少 status 字段时触发一次刷新以补齐连载状态与下集预告
      if (entry.metadata.status === undefined) {
        return false;
      }
      const nextAirDate = entry.metadata.nextEpisodeToAir?.airDate;
      if (nextAirDate) {
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        if (nextAirDate < today) {
          return false;
        }
      }
      const isOngoing =
        entry.metadata.inProduction === true ||
        Boolean(entry.metadata.nextEpisodeToAir) ||
        entry.metadata.status === 'Returning Series' ||
        entry.metadata.status === 'In Production' ||
        entry.metadata.status === 'Planned';
      return age < (isOngoing ? AIRING_TTL_MS : MATCHED_TTL_MS);
    }
    return age < MATCHED_TTL_MS;
  }

  private async loadTV(id: number, season: number): Promise<VodMetadata> {
    const settings = this.getEffectiveSettings();
    const imageLanguages = `${settings.language.slice(0, 2)},en,ja,null`;
    const seasonAppendKey = `season/${season}`;
    const appendParts = [
      'aggregate_credits',
      'content_ratings',
      'images',
      'videos',
      'similar',
      'external_ids',
      'alternative_titles',
      seasonAppendKey,
    ];
    if (season !== 0) {
      appendParts.push('season/0');
    }

    type RawEp = {
      episode_number: number;
      name?: string;
      overview?: string;
      still_path?: string | null;
      runtime?: number | null;
      air_date?: string | null;
    };

    const detail = await this.getJson<DetailMedia & {
      name: string;
      original_name?: string;
      overview?: string;
      backdrop_path?: string | null;
      poster_path?: string | null;
      vote_average?: number;
      vote_count?: number;
      genres?: Array<{ id?: number; name: string }>;
      first_air_date?: string;
      episode_run_time?: number[];
      number_of_episodes?: number;
      number_of_seasons?: number;
      status?: string;
      in_production?: boolean;
      last_episode_to_air?: {
        season_number?: number;
        episode_number?: number;
        name?: string;
        overview?: string;
        air_date?: string | null;
        still_path?: string | null;
        runtime?: number | null;
        episode_type?: string | null;
      } | null;
      next_episode_to_air?: {
        season_number?: number;
        episode_number?: number;
        name?: string;
        overview?: string;
        air_date?: string | null;
        still_path?: string | null;
        runtime?: number | null;
        episode_type?: string | null;
      } | null;
      networks?: Array<{ name?: string }>;
      external_ids?: {
        imdb_id?: string | null;
      };
      seasons?: Array<{
        season_number: number;
        name?: string;
        episode_count?: number;
        air_date?: string;
      }>;
      aggregate_credits?: {
        cast?: Array<{
          id?: number;
          name: string;
          profile_path?: string | null;
          roles?: Array<{ character?: string }>;
        }>;
        crew?: Array<{
          id?: number;
          name: string;
          profile_path?: string | null;
          jobs?: Array<{ job?: string }>;
        }>;
      };
      content_ratings?: {
        results?: Array<{ iso_3166_1?: string; rating?: string }>;
      };
      alternative_titles?: {
        results?: Array<{ iso_3166_1?: string; title?: string }>;
      };
      [key: `season/${number}`]: { episodes?: RawEp[] } | undefined;
    }>(`/tv/${id}`, {
      append_to_response: appendParts.join(','),
      include_image_language: imageLanguages,
      include_video_language: 'zh,en,ja,ko,null',
    });

    let episodes: TMDBEpisode[] = [];
    let episodeCount = detail.number_of_episodes;

    const allSeasons = detail.seasons ?? [];
    const hasTargetSeason = allSeasons.some(s => s.season_number === season);
    const hasSpecialsSeason =
      season !== 0 &&
      allSeasons.some(s => s.season_number === 0) &&
      Boolean(allSeasons.find(s => s.season_number === season)?.air_date);

    // 优先复用单次 append_to_response 已返回的 season 数据，仅在缺失时并行补拉
    const appendedSeason = detail[seasonAppendKey as `season/${number}`];
    const appendedSpecials = detail['season/0'];

    const [seasonDetail, specialSeason] = await Promise.all([
      hasTargetSeason
        ? appendedSeason
          ? Promise.resolve(appendedSeason)
          : this.getJson<{ episodes?: RawEp[] }>(`/tv/${id}/season/${season}`)
        : Promise.resolve(null),
      hasSpecialsSeason
        ? appendedSpecials
          ? Promise.resolve(appendedSpecials)
          : this.getJson<{ episodes?: RawEp[] }>(`/tv/${id}/season/0`).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (seasonDetail) {
      let rawEpisodes = seasonDetail.episodes ?? [];

      const origLang = detail.original_language || '';
      if (
        origLang &&
        !settings.language.startsWith(origLang) &&
        rawEpisodes.some(ep => !ep.overview || isPlaceholderEpisodeName(ep.name))
      ) {
        try {
          const origSeason = await this.getJson<{ episodes?: RawEp[] }>(
            `/tv/${id}/season/${season}`,
            {},
            origLang,
          );
          const fallbackMap = new Map<number, RawEp>();
          for (const ep of origSeason.episodes ?? []) {
            if (!fallbackMap.has(ep.episode_number)) fallbackMap.set(ep.episode_number, ep);
          }
          rawEpisodes = rawEpisodes.map(ep => {
            const other = fallbackMap.get(ep.episode_number);
            if (!other) return ep;
            return {
              ...ep,
              overview: ep.overview || other.overview,
              name:
                isPlaceholderEpisodeName(ep.name) && !isPlaceholderEpisodeName(other.name)
                  ? other.name
                  : ep.name,
            };
          });
        } catch {
          // ignore fallback error
        }
      }

      episodes = rawEpisodes.map(ep => this.makeEpisode(ep));
      episodeCount = rawEpisodes.length;
    }

    let specials: TMDBEpisode[] = [];
    if (hasSpecialsSeason && specialSeason) {
      const start = allSeasons.find(s => s.season_number === season)?.air_date;
      if (start) {
        const from = shiftDate(start, -30);
        const nextDates = allSeasons
          .filter(s => s.season_number > season && s.air_date)
          .map(s => s.air_date!)
          .sort();
        const end = nextDates[0];
        specials = (specialSeason.episodes ?? [])
          .filter(ep => {
            if (!ep.air_date) return false;
            return ep.air_date >= from && (!end || ep.air_date < end);
          })
          .map(ep => this.makeEpisode(ep));
      }
    }

    const directors: TMDBPerson[] = (detail.aggregate_credits?.crew ?? [])
      .filter(c => c.jobs?.some(j => j.job === 'Director' || j.job === 'Series Director'))
      .slice(0, 2)
      .map(c => ({
        id: typeof c.id === 'number' ? c.id : undefined,
        name: c.name,
        profilePath: c.profile_path || undefined,
        isDirector: true,
      }));

    const actors: TMDBPerson[] = (detail.aggregate_credits?.cast ?? []).slice(0, 20).map(c => ({
      id: typeof c.id === 'number' ? c.id : undefined,
      name: c.name,
      character: c.roles?.[0]?.character || undefined,
      profilePath: c.profile_path || undefined,
      isDirector: false,
    }));

    const seasons: TMDBSeason[] = allSeasons
      .filter(s => s.season_number > 0)
      .map(s => ({
        number: s.season_number,
        name: s.name || undefined,
        episodeCount: s.episode_count,
        airDate: s.air_date || undefined,
      }));

    const ratings: Array<[string | undefined, string | undefined]> = (
      detail.content_ratings?.results ?? []
    ).map(r => [r.iso_3166_1, r.rating]);

    const alternativeTitles = this.extractAlternativeTitles(
      detail.alternative_titles?.results,
      detail.name,
      detail.original_name,
    );

    return {
      tmdbID: id,
      mediaType: 'tv',
      title: detail.name,
      originalTitle: detail.original_name || undefined,
      alternativeTitles,
      overview: detail.overview?.trim() ? detail.overview : undefined,
      backdropPath: detail.backdrop_path || undefined,
      posterPath: detail.poster_path || undefined,
      ...this.detailMedia(detail, 'tv', id),
      rating: detail.vote_average && detail.vote_average > 0 ? detail.vote_average : undefined,
      voteCount: detail.vote_count && detail.vote_count > 0 ? detail.vote_count : undefined,
      imdbId: detail.external_ids?.imdb_id || undefined,
      originalLanguage: detail.original_language || undefined,
      certification: this.pickCertification(ratings),
      genres: (detail.genres ?? []).map(g => g.name),
      genreIds: (detail.genres ?? [])
        .map(g => g.id)
        .filter((id): id is number => typeof id === 'number' && Number.isFinite(id)),
      releaseDate: seasons.find(s => s.number === season)?.airDate || detail.first_air_date || undefined,
      runtime: detail.episode_run_time?.[0] ?? episodes[0]?.runtime,
      episodeCount,
      status: detail.status || undefined,
      inProduction: typeof detail.in_production === 'boolean' ? detail.in_production : undefined,
      numberOfSeasons:
        typeof detail.number_of_seasons === 'number' && detail.number_of_seasons > 0
          ? detail.number_of_seasons
          : seasons.length || undefined,
      numberOfEpisodes:
        typeof detail.number_of_episodes === 'number' && detail.number_of_episodes > 0
          ? detail.number_of_episodes
          : undefined,
      lastEpisodeToAir: this.makeEpisodeBrief(detail.last_episode_to_air),
      nextEpisodeToAir: this.makeEpisodeBrief(detail.next_episode_to_air),
      networks: (detail.networks ?? [])
        .map(n => n.name?.trim())
        .filter((n): n is string => Boolean(n)),
      episodes,
      specials,
      cast: [...directors, ...actors],
      seasons,
      season,
      imageBase: settings.imageBase,
    };
  }

  private async loadMovie(id: number): Promise<VodMetadata> {
    const settings = this.getEffectiveSettings();
    const imageLanguages = `${settings.language.slice(0, 2)},en,ja,null`;

    const detail = await this.getJson<DetailMedia & {
      title: string;
      original_title?: string;
      overview?: string;
      backdrop_path?: string | null;
      poster_path?: string | null;
      vote_average?: number;
      vote_count?: number;
      imdb_id?: string | null;
      genres?: Array<{ id?: number; name: string }>;
      release_date?: string;
      runtime?: number;
      external_ids?: {
        imdb_id?: string | null;
      };
      credits?: {
        cast?: Array<{ id?: number; name: string; character?: string; profile_path?: string | null }>;
        crew?: Array<{ id?: number; name: string; job?: string; profile_path?: string | null }>;
      };
      release_dates?: {
        results?: Array<{
          iso_3166_1?: string;
          release_dates?: Array<{ certification?: string }>;
        }>;
      };
      alternative_titles?: {
        titles?: Array<{ iso_3166_1?: string; title?: string }>;
      };
    }>(`/movie/${id}`, {
      append_to_response: 'credits,release_dates,images,external_ids,alternative_titles,videos,similar',
      include_image_language: imageLanguages,
      include_video_language: 'zh,en,ja,ko,null',
    });

    const directors: TMDBPerson[] = (detail.credits?.crew ?? [])
      .filter(c => c.job === 'Director')
      .slice(0, 2)
      .map(c => ({
        id: typeof c.id === 'number' ? c.id : undefined,
        name: c.name,
        profilePath: c.profile_path || undefined,
        isDirector: true,
      }));

    const actors: TMDBPerson[] = (detail.credits?.cast ?? []).slice(0, 20).map(c => ({
      id: typeof c.id === 'number' ? c.id : undefined,
      name: c.name,
      character: c.character || undefined,
      profilePath: c.profile_path || undefined,
      isDirector: false,
    }));

    const ratings: Array<[string | undefined, string | undefined]> = (
      detail.release_dates?.results ?? []
    ).map(r => [r.iso_3166_1, r.release_dates?.find(x => x.certification?.trim())?.certification]);

    const alternativeTitles = this.extractAlternativeTitles(
      detail.alternative_titles?.titles,
      detail.title,
      detail.original_title,
    );

    return {
      tmdbID: id,
      mediaType: 'movie',
      title: detail.title,
      originalTitle: detail.original_title || undefined,
      alternativeTitles,
      overview: detail.overview?.trim() ? detail.overview : undefined,
      backdropPath: detail.backdrop_path || undefined,
      posterPath: detail.poster_path || undefined,
      ...this.detailMedia(detail, 'movie', id),
      rating: detail.vote_average && detail.vote_average > 0 ? detail.vote_average : undefined,
      voteCount: detail.vote_count && detail.vote_count > 0 ? detail.vote_count : undefined,
      imdbId: detail.external_ids?.imdb_id || detail.imdb_id || undefined,
      originalLanguage: detail.original_language || undefined,
      certification: this.pickCertification(ratings),
      genres: (detail.genres ?? []).map(g => g.name),
      genreIds: (detail.genres ?? [])
        .map(g => g.id)
        .filter((id): id is number => typeof id === 'number' && Number.isFinite(id)),
      releaseDate: detail.release_date || undefined,
      runtime: detail.runtime && detail.runtime > 0 ? detail.runtime : undefined,
      episodes: [],
      specials: [],
      cast: [...directors, ...actors],
      seasons: [],
      imageBase: settings.imageBase,
    };
  }

  private extractAlternativeTitles(
    rawList: Array<{ iso_3166_1?: string; title?: string }> | undefined,
    primaryTitle?: string,
    originalTitle?: string,
  ): string[] {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];
    const preferredRegions = new Set(['CN', 'HK', 'TW', 'SG', 'MO', 'KR', 'JP', 'US', 'GB']);
    const seen = new Set<string>();
    if (primaryTitle?.trim()) seen.add(primaryTitle.trim().toLowerCase());
    if (originalTitle?.trim()) seen.add(originalTitle.trim().toLowerCase());

    // 优先中文/CJK 译名与华语区别名，其次常见原产国/英文别名
    const scored: Array<{ title: string; weight: number }> = [];
    for (const item of rawList) {
      const t = item?.title?.trim();
      if (!t || t.length > 60) continue;
      const lower = t.toLowerCase();
      if (seen.has(lower)) continue;
      const region = (item.iso_3166_1 || '').toUpperCase();
      const hasHan = /[\u4e00-\u9fff]/.test(t);
      if (!hasHan && !preferredRegions.has(region)) continue;
      seen.add(lower);
      const weight = hasHan
        ? region === 'CN'
          ? 100
          : region === 'TW' || region === 'HK'
            ? 90
            : 80
        : preferredRegions.has(region)
          ? 40
          : 10;
      scored.push({ title: t, weight });
    }
    scored.sort((a, b) => b.weight - a.weight);
    return scored.slice(0, 20).map(s => s.title);
  }

  async getExternalImdbId(type: TMDBMediaType, id: number): Promise<string | undefined> {
    if (!this.isConfigured()) return undefined;
    try {
      const res = await this.getJson<{ imdb_id?: string | null }>(`/${type}/${id}/external_ids`);
      return res.imdb_id || undefined;
    } catch {
      return undefined;
    }
  }

  private detailKey(type: TMDBMediaType, id: number, season: number): string {
    return `tmdb|${type}:${id}|${type === 'tv' ? season : 0}|${this.getEffectiveSettings().language}`;
  }

  getCachedDetail(type: TMDBMediaType, id: number, season = 1): VodMetadata | null {
    return this.readCache(this.detailKey(type, id, season))?.metadata ?? null;
  }

  async loadById(type: TMDBMediaType, id: number, season = 1): Promise<VodMetadata | null> {
    if (!this.isConfigured()) return null;
    const key = this.detailKey(type, id, season);
    const imageBase = this.getEffectiveSettings().imageBase;
    const cached = this.readCache(key);
    const hasCompleteCached = Boolean(
      cached?.metadata && cached.metadata.alternativeTitles !== undefined && cached.metadata.trailerKey !== undefined,
    );

    if (hasCompleteCached && cached && this.isCacheFresh(cached)) {
      return { ...cached.metadata!, imageBase };
    }

    const runFetch = (): Promise<VodMetadata | null> => {
      const existing = this.detailInFlight.get(key);
      if (existing) return existing;
      const task = (async () => {
        try {
          const metadata =
            type === 'tv' ? await this.loadTV(id, season) : await this.loadMovie(id);
          this.writeCache(key, { metadata, date: Date.now() });
          return metadata;
        } catch {
          return cached?.metadata ?? null;
        }
      })().finally(() => {
        if (this.detailInFlight.get(key) === task) {
          this.detailInFlight.delete(key);
        }
      });
      this.detailInFlight.set(key, task);
      return task;
    };

    // SWR：若已有完整旧缓存（30天内），立即返回给前端秒开，后台静默刷新最新分集/连载状态
    if (hasCompleteCached && cached && Date.now() - cached.date < 30 * 24 * 3600_000) {
      void runFetch();
      return { ...cached.metadata!, imageBase };
    }

    return runFetch();
  }

  async metadataForSite(input: {
    siteKey: string;
    vodName: string;
    year?: string;
    episodeCount: number;
    seasonOverride?: number;
  }): Promise<VodMetadata | null> {
    if (!this.isConfigured()) return null;

    const baseKey = this.cacheKey(input.siteKey, input.vodName);
    const cacheKeyWithSeason =
      input.seasonOverride != null
        ? `${baseKey}|S${input.seasonOverride}|${this.getEffectiveSettings().language}`
        : `${baseKey}|${this.getEffectiveSettings().language}`;

    const cached = this.readCache(cacheKeyWithSeason);
    if (cached && this.isCacheFresh(cached)) {
      return cached.metadata
        ? { ...cached.metadata, imageBase: this.getEffectiveSettings().imageBase }
        : null;
    }

    const parsed = parseTitle(input.vodName);
    const override = store.getTmdbSettings().overrides[baseKey];

    try {
      let target: { type: TMDBMediaType; id: number } | null = null;
      if (override === 'none') {
        target = null;
      } else if (override) {
        target = parseOverride(override);
      } else {
        target = await this.matchAuto(
          parsed.query,
          input.year,
          input.episodeCount > 1 || parsed.season !== null,
        );
      }

      let metadata: VodMetadata | null = null;
      if (target) {
        const season = input.seasonOverride ?? parsed.season ?? 1;
        metadata = target.type === 'tv' ? await this.loadTV(target.id, season) : await this.loadMovie(target.id);
      }

      this.writeCache(cacheKeyWithSeason, { metadata, date: Date.now() });
      return metadata;
    } catch (err) {
      console.warn(`[tmdb] 刮削失败 (${input.vodName}):`, err);
      return cached?.metadata ?? null;
    }
  }

  setOverride(siteKey: string, vodName: string, type: TMDBMediaType | null, id: number | null): void {
    const baseKey = this.cacheKey(siteKey, vodName);
    const value = type && id ? `${type}:${id}` : 'none';
    store.setTmdbOverride(baseKey, value);
    // 清除当前语言下的缓存
    for (const lang of ['zh-CN', 'zh-TW', 'en-US']) {
      this.removeCache(`${baseKey}|${lang}`);
    }
  }
}

export const tmdbService = new TMDBService();
