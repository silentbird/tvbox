import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type Hls from 'hls.js';
import type mpegts from 'mpegts.js';
import type AVPlayer from '@libmedia/avplayer';
import { loadHls, loadMpegts } from '../lib/loadMediaEngines';
import { takeVodPlaylist } from '../lib/vodPlaylist';
import { isTvShell } from '../lib/tvRemote';
import {
  Activity,
  ArrowLeft,
  FastForward,
  Loader2,
  Maximize,
  MessageSquareText,
  Minimize,
  Monitor,
  MoreHorizontal,
  Pause,
  PictureInPicture2,
  Play,
  Rewind,
  RotateCcw,
  RotateCw,
  SkipForward,
  Sun,
  Tv,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { PipMiniHud, PipStagePlaceholder } from './PipMiniHud';
import { loadAVPlayer } from '../lib/loadAvPlayer';
import { isMobileDevice } from '../lib/mobile';
import {
  getDesktopMiniWindow,
  getEmbeddedNativePlayer,
  getNativeSystemBrightness,
  getNativeSystemVolume,
  hasNativeSystemBrightness,
  hasNativeSystemVolume,
  setNativeSystemBrightness,
  setNativeSystemVolume,
  type EmbeddedNativePlayerBounds,
} from '../lib/nativeShellBridge';
import { formatDuration } from '../lib/player';
import {
  evaluateTelemetry,
  formatBufferSec,
  formatSpeedBps,
  type PlayerTelemetrySnapshot,
  type TelemetrySpeedSource,
} from '../lib/playerTelemetry';
import { DANMAKU_LAYER_STYLE, DanmakuSprites, danmakuIndexAt, orderedDanmaku } from '../lib/danmakuCanvas';
import { useDanmakuPip } from '../lib/useDanmakuPip';
import {
  useMobileLandscapeFullscreen,
  type LandscapeRotationDeg,
} from '../lib/useMobileLandscapeFullscreen';
import type { DanmakuItem, DanmakuSettings, SubtitleTrack } from '../lib/types';

export type { PlayerTelemetrySnapshot };

export type PlayerEngineKind = 'native' | 'wasm' | 'mpv' | 'ios-native';

function isEmbeddedNativeEngine(engine: PlayerEngineKind): boolean {
  return engine === 'mpv' || engine === 'ios-native';
}

const IOS_EXTERNAL_SUB_ID_BASE = 10000;
const ONLINE_SUB_ID_BASE = 200000;

export interface PlayerMediaInfo {
  width: number;
  height: number;
  duration: number;
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: string;
  fps?: number;
}

export interface PlayerSubtitleTrackInfo {
  id: number;
  label: string;
  lang?: string;
  external?: boolean;
  externalUrl?: string;
  isAss?: boolean;
}

export interface UnifiedPlayerViewProps {
  url: string;
  /** 原始直链地址（供桌面端 libmpv 直连拉流，绕过本地代理转发） */
  rawUrl?: string;
  /** 播放流自定义请求头（供桌面端 libmpv 直接注入 User-Agent / Referer / Cookie） */
  headers?: Record<string, string>;
  streamKind: 'auto' | 'hls' | 'flv' | 'dash' | 'native';
  /** 源文件名扩展名提示（如 mkv / mp4 / flv / ts），供前端 WASM 解封装器识别无后缀网盘直链 */
  fileExtHint?: string;
  /** 片源文件体积（字节），用于原生直连播放时估算实时码率与拉流速率 */
  fileSizeBytes?: number;
  /** 片源标称帧率（如 60 / 24），用于判断是否掉帧 */
  sourceFps?: number;
  /** 传输链路展示文案（如 "扩展直连 · 0 流量"） */
  routeLabel?: string;
  qualityControl?: React.ReactNode;
  quarkCloud?: boolean;
  /** 外部受控：是否展开右上角「实时播放状态」浮层 */
  showStatsPanel?: boolean;
  /** 外部受控：切换「实时播放状态」浮层开关 */
  onToggleStatsPanel?: () => void;
  /** 每秒上报一次实时播放状态（网速、缓冲、解码/转码与掉帧诊断） */
  onTelemetry?: (snapshot: PlayerTelemetrySnapshot) => void;
  title?: string;
  poster?: string;
  initialTime?: number;
  introSkipSec?: number;
  subs?: SubtitleTrack[];
  /** 运行时动态挂载的在线/本地外挂字幕（变更不会触发播放器重启） */
  extraSubs?: SubtitleTrack[];
  /** 请求立即选中某条已挂载的在线外挂字幕（按 proxyUrl || url 匹配） */
  preferredExtraSubUrl?: string | null;
  /** 外部请求直接切换指定字幕轨道（id <= -1 表示关闭字幕） */
  subSelectRequest?: { id: number; nonce: number } | null;
  /** 当播放器可用字幕轨道列表或当前选中轨道变化时通知父页面 */
  onSubtitleTracksChange?: (tracks: PlayerSubtitleTrackInfo[], selectedId: number) => void;
  /** 打开在线字幕搜索与挂载弹窗回调 */
  onOpenSubtitleSearch?: () => void;
  danmaku?: DanmakuItem[];
  danmakuSettings?: DanmakuSettings;
  /** 播放器内部弹幕开关切换（移动端/全屏下无需退出即可开关弹幕） */
  onToggleDanmaku?: () => void;
  /** 移动客户端壳（Android / iOS）环境下的一键唤起原生硬解播放器回调 */
  onLaunchNativePlayer?: () => void;
  onEngineChange?: (engine: PlayerEngineKind, reason?: string) => void;
  onMediaInfo?: (info: PlayerMediaInfo) => void;
  onReady?: () => void;
  onTimeTick?: (currentTime: number, duration: number) => void;
  onProgress?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  onFatalError?: (reason: string) => void;
  /** 竖屏短剧模式：移动端全屏保持正向竖屏不强转横屏 */
  portraitMode?: boolean;
  /** 撑满父级高度（用于红果同款全视口高度竖屏剧场，不强制 16:9） */
  fillHeight?: boolean;
  /** 竖屏剧场两侧开启柔和海报氛围背光（默认纯黑） */
  ambientBackdrop?: boolean;
}

interface InternalAudioTrack {
  id: number;
  label: string;
}

interface InternalSubTrack {
  id: number;
  label: string;
  lang?: string;
  external?: boolean;
  externalUrl?: string;
  isAss?: boolean;
}

interface ParsedCue {
  start: number;
  end: number;
  text: string;
}

interface ActiveDanmaku {
  text: string;
  color: string;
  track: number;
  x: number;
  width: number;
  speedPx: number;
  sprite?: HTMLCanvasElement | null;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

type VideoFitMode = 'contain' | 'cover' | 'fill';

const FIT_OPTIONS: { value: VideoFitMode; label: string; desc: string }[] = [
  { value: 'contain', label: '适应', desc: '保持原比例' },
  { value: 'cover', label: '平铺', desc: '铺满去黑边' },
  { value: 'fill', label: '拉伸', desc: '铺满画面' },
];

function formatPlaybackRate(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded.toFixed(1)}x` : `${rounded}x`;
}

function getVideoActiveBufferEnd(video: HTMLVideoElement): number {
  const cur = video.currentTime || 0;
  const ranges = video.buffered;
  for (let i = 0; i < ranges.length; i += 1) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (cur >= start - 0.5 && cur <= end + 0.5) {
      return end;
    }
  }
  if (ranges.length > 0) {
    const lastEnd = ranges.end(ranges.length - 1);
    if (lastEnd >= cur) return lastEnd;
  }
  return cur;
}

function TelemetrySparkline({
  series,
  avgBitrateBps,
  tone,
}: {
  series: number[];
  avgBitrateBps: number | null;
  tone: 'ok' | 'warn' | 'bad';
}) {
  const stroke = tone === 'bad' ? '#f87171' : tone === 'warn' ? '#fbbf24' : '#34d399';
  if (series.length < 2) {
    return (
      <div className="flex h-9 items-center justify-center text-[10px] text-zinc-500">
        正在采样拉流速率…
      </div>
    );
  }
  const w = 260;
  const h = 36;
  const pad = 3;
  const maxVal = Math.max(
    ...series,
    avgBitrateBps ? avgBitrateBps * 1.25 : 0,
    256 * 1024,
  );
  const pts = series.map((v, idx) => {
    const x = (idx / (series.length - 1)) * w;
    const y = h - pad - Math.min(1, Math.max(0, v) / maxVal) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPts = `0,${h} ${pts.join(' ')} ${w},${h}`;
  const needY =
    avgBitrateBps && avgBitrateBps > 0
      ? h - pad - Math.min(1, avgBitrateBps / maxVal) * (h - pad * 2)
      : null;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="block h-9 w-full" preserveAspectRatio="none">
      {needY !== null && (
        <line
          x1="0"
          y1={needY.toFixed(1)}
          x2={w}
          y2={needY.toFixed(1)}
          stroke="rgba(252,211,77,0.55)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
      )}
      <polygon points={areaPts} fill={stroke} fillOpacity="0.14" />
      <polyline
        points={pts.join(' ')}
        fill="none"
        stroke={stroke}
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

const VIDEO_CODEC_NAME_MAP: Record<number, string> = {
  2: 'MPEG2',
  27: 'H.264',
  167: 'VP9',
  173: 'HEVC',
  226: 'AV1',
};

const CODEC_NAME_MAP: Record<number, string> = {
  86018: 'AAC',
  86019: 'AC-3',
  86056: 'E-AC-3',
  86020: 'DTS',
  86060: 'TrueHD',
  86028: 'FLAC',
  86017: 'MP3',
  86076: 'Opus',
  86021: 'Vorbis',
};

function normalizeHlsCodec(raw?: string): string | undefined {
  if (!raw) return undefined;
  const low = raw.toLowerCase();
  if (low.startsWith('hvc') || low.startsWith('hev')) return 'HEVC';
  if (low.startsWith('avc')) return 'H.264';
  if (low.startsWith('av01')) return 'AV1';
  if (low.startsWith('vp09') || low.startsWith('vp9')) return 'VP9';
  if (low.startsWith('mp4a')) return 'AAC';
  if (low.startsWith('ec-3')) return 'E-AC-3';
  if (low.startsWith('ac-3')) return 'AC-3';
  if (low.startsWith('opus')) return 'Opus';
  if (low.startsWith('flac')) return 'FLAC';
  return undefined;
}

/**
 * 轻量级 HLS M3U8 插播广告切片过滤：
 * 仅在存在 #EXT-X-DISCONTINUITY 且正片主导明显时，剔除短时长（<=45s）且域名/目录前缀异构的广告段，
 * 同时保留各正片段的 #EXT-X-KEY 密钥声明，避免误伤正片或破坏 AES-128 解密。
 */
function stripHlsAds(m3u8Text: string, baseUrl: string): { text: string; removedSeconds: number } {
  if (
    !m3u8Text ||
    /#EXT-X-STREAM-INF/i.test(m3u8Text) ||
    !/#EXT-X-DISCONTINUITY\b/i.test(m3u8Text) ||
    !/#EXTINF:/i.test(m3u8Text)
  ) {
    return { text: m3u8Text, removedSeconds: 0 };
  }

  const lines = m3u8Text.split(/\r?\n/);
  const headerLines: string[] = [];
  const footerLines: string[] = [];

  interface HlsSeg {
    tags: string[];
    uri: string;
    duration: number;
    sig: string;
  }
  interface HlsBlock {
    keyLine: string;
    segs: HlsSeg[];
    duration: number;
    dominantSig: string;
  }

  const getUrlSig = (rawUri: string): string => {
    try {
      const u = new URL(rawUri, baseUrl);
      const dir = u.pathname.replace(/\/[^/]*$/, '');
      return `${u.host}${dir}`;
    } catch {
      return rawUri.replace(/\/[^/]*$/, '');
    }
  };

  const blocks: HlsBlock[] = [];
  let currentBlock: HlsBlock | null = null;
  let pendingTags: string[] = [];
  let currentKeyLine = '';
  let seenSegment = false;
  let pendingDuration = 0;

  const ensureBlock = (): HlsBlock => {
    if (!currentBlock) {
      currentBlock = { keyLine: currentKeyLine, segs: [], duration: 0, dominantSig: '' };
      blocks.push(currentBlock);
    }
    return currentBlock;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^#EXT-X-ENDLIST$/i.test(line)) {
      footerLines.push(rawLine);
      continue;
    }

    if (/^#EXT-X-KEY:/i.test(line)) {
      currentKeyLine = rawLine;
      if (!seenSegment) {
        headerLines.push(rawLine);
      } else {
        pendingTags.push(rawLine);
      }
      continue;
    }

    if (/^#EXT-X-DISCONTINUITY$/i.test(line)) {
      if (blocks.length > 0 && blocks[blocks.length - 1].segs.length > 0) {
        currentBlock = null;
      }
      pendingTags = [];
      pendingDuration = 0;
      continue;
    }

    if (line.startsWith('#')) {
      if (/^#EXTINF:\s*([0-9.]+)/i.test(line)) {
        const m = /^#EXTINF:\s*([0-9.]+)/i.exec(line);
        pendingDuration = m ? Number.parseFloat(m[1]) || 0 : 0;
        seenSegment = true;
        pendingTags.push(rawLine);
      } else if (!seenSegment) {
        headerLines.push(rawLine);
      } else {
        pendingTags.push(rawLine);
      }
      continue;
    }

    // 分片 URI 行
    seenSegment = true;
    const blk = ensureBlock();
    if (blk.segs.length === 0) {
      blk.keyLine = currentKeyLine;
    }
    const sig = getUrlSig(line);
    blk.segs.push({
      tags: pendingTags,
      uri: rawLine,
      duration: pendingDuration,
      sig,
    });
    blk.duration += pendingDuration;
    pendingTags = [];
    pendingDuration = 0;
  }

  if (blocks.length < 2) {
    return { text: m3u8Text, removedSeconds: 0 };
  }

  // 计算每块的主要域名/路径签名与总时长
  const sigDuration = new Map<string, number>();
  let totalDuration = 0;
  for (const blk of blocks) {
    const counts = new Map<string, number>();
    for (const s of blk.segs) {
      counts.set(s.sig, (counts.get(s.sig) ?? 0) + s.duration);
    }
    let bestSig = '';
    let bestDur = -1;
    for (const [sig, d] of counts.entries()) {
      if (d > bestDur) {
        bestDur = d;
        bestSig = sig;
      }
    }
    blk.dominantSig = bestSig;
    sigDuration.set(bestSig, (sigDuration.get(bestSig) ?? 0) + blk.duration);
    totalDuration += blk.duration;
  }

  let mainSig = '';
  let mainDur = 0;
  for (const [sig, d] of sigDuration.entries()) {
    if (d > mainDur) {
      mainDur = d;
      mainSig = sig;
    }
  }

  // 主体正片必须占绝对优势，否则不贸然裁剪
  if (!mainSig || mainDur < 120 || mainDur < totalDuration * 0.7) {
    return { text: m3u8Text, removedSeconds: 0 };
  }

  const mainKeyLine =
    blocks.find(b => b.dominantSig === mainSig && b.duration >= 60)?.keyLine ?? '';

  const keptBlocks: HlsBlock[] = [];
  let removedSeconds = 0;
  for (const blk of blocks) {
    const isForeignSig = blk.dominantSig !== mainSig;
    const isUnencryptedInEncryptedMain =
      Boolean(mainKeyLine && !/METHOD=NONE/i.test(mainKeyLine)) &&
      (!blk.keyLine || /METHOD=NONE/i.test(blk.keyLine));
    const isShortAdBlock = blk.duration > 0 && blk.duration <= 45 && (isForeignSig || isUnencryptedInEncryptedMain);
    if (isShortAdBlock) {
      removedSeconds += blk.duration;
    } else {
      keptBlocks.push(blk);
    }
  }

  if (removedSeconds <= 0 || keptBlocks.length === 0) {
    return { text: m3u8Text, removedSeconds: 0 };
  }

  const out: string[] = [...headerLines];
  let emittedKey = headerLines.some(l => /^#EXT-X-KEY:/i.test(l.trim()))
    ? [...headerLines].reverse().find(l => /^#EXT-X-KEY:/i.test(l.trim())) ?? ''
    : '';

  keptBlocks.forEach((blk, idx) => {
    if (idx > 0) {
      out.push('#EXT-X-DISCONTINUITY');
    }
    if (blk.keyLine && blk.keyLine !== emittedKey) {
      out.push(blk.keyLine);
      emittedKey = blk.keyLine;
    }
    for (const seg of blk.segs) {
      for (const tag of seg.tags) {
        if (/^#EXT-X-KEY:/i.test(tag.trim())) {
          if (tag !== emittedKey) {
            out.push(tag);
            emittedKey = tag;
          }
        } else {
          out.push(tag);
        }
      }
      out.push(seg.uri);
    }
  });
  out.push(...footerLines);

  return { text: out.join('\n'), removedSeconds };
}

function guessExtFromUrlOrHint(url: string, hint?: string): string | undefined {
  if (hint) {
    const clean = hint.replace(/^\./, '').toLowerCase();
    if (/^(mkv|mp4|m4v|webm|mov|ts|flv|avi|m3u8|mpd)$/.test(clean)) return clean;
  }
  const cleanUrl = url.split('?')[0].toLowerCase();
  const m = cleanUrl.match(/\.(mkv|mp4|m4v|webm|mov|ts|flv|avi|m3u8|mpd)$/);
  return m?.[1];
}

function isAssSubtitle(sub: SubtitleTrack): boolean {
  const probe = `${sub.format || ''} ${sub.url} ${sub.name}`.toLowerCase();
  return probe.includes('.ass') || probe.includes('.ssa') || probe === 'ass' || probe === 'ssa';
}

function parseSrtOrVttTime(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function parseSubtitleText(text: string): ParsedCue[] {
  const cues: ParsedCue[] = [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/^\[Script Info\]/im.test(normalized) || /^Dialogue:/im.test(normalized)) {
    for (const rawLine of normalized.split('\n')) {
      const line = rawLine.trim();
      if (!line.startsWith('Dialogue:')) continue;
      const body = line.slice('Dialogue:'.length);
      const parts = body.split(',');
      if (parts.length < 10) continue;
      const start = parseSrtOrVttTime(parts[1]);
      const end = parseSrtOrVttTime(parts[2]);
      const rawText = parts.slice(9).join(',');
      const content = rawText
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N|\\n/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (content && end > start) {
        cues.push({ start, end, text: content });
      }
    }
    return cues;
  }
  const blocks = normalized.split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex(l => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [startStr, endPart] = lines[timeIdx].split('-->');
    if (!startStr || !endPart) continue;
    const endStr = endPart.trim().split(/\s+/)[0];
    const start = parseSrtOrVttTime(startStr);
    const end = parseSrtOrVttTime(endStr);
    const content = lines
      .slice(timeIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (content && end > start) {
      cues.push({ start, end, text: content });
    }
  }
  return cues;
}

let cjkFontAvailablePromise: Promise<boolean> | null = null;
function hasServerCjkFont(): Promise<boolean> {
  if (!cjkFontAvailablePromise) {
    cjkFontAvailablePromise = fetch('/api/fonts/cjk', { method: 'HEAD' })
      .then(res => res.ok)
      .catch(() => false);
  }
  return cjkFontAvailablePromise;
}

async function mountJassub(video: HTMLVideoElement, subUrl: string): Promise<{ destroy?: () => void }> {
  const [mod, hasCjk] = await Promise.all([import('jassub'), hasServerCjkFont()]);
  const JASSUB = mod.default;
  return new JASSUB({
    video,
    subUrl,
    queryFonts: 'localandremote',
    ...(hasCjk
      ? {
          availableFonts: { 'cjk-fallback': '/api/fonts/cjk' },
          defaultFont: 'cjk-fallback',
        }
      : {}),
  });
}

function extractMpvNumber(payload: unknown, keys: string[]): number | null {
  if (typeof payload === 'number' && Number.isFinite(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
  }
  return null;
}

function extractMpvBoolean(payload: unknown, keys: string[]): boolean | null {
  if (typeof payload === 'boolean') return payload;
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === 'boolean') return v;
    }
  }
  return null;
}

function extractMpvString(payload: unknown, keys: string[]): string | null {
  if (typeof payload === 'string' && payload.trim()) return payload.trim();
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  return null;
}

interface RawMpvTrackItem {
  id?: number;
  type?: string;
  label?: string;
  title?: string;
  lang?: string;
  codec?: string;
  external?: boolean;
  selected?: boolean;
}

function formatMpvTrackLabel(item: RawMpvTrackItem, fallbackPrefix: string, index: number): string {
  if (item.label && item.label.trim()) return item.label.trim();
  const base =
    [item.title, item.lang].filter((v): v is string => Boolean(v && v.trim())).join(' · ') ||
    `${fallbackPrefix} ${index + 1}`;
  return item.codec ? `${base} (${item.codec})` : base;
}

function parseMpvTracksPayload(payload: unknown): {
  audio: InternalAudioTrack[];
  sub: InternalSubTrack[];
  selectedAudioId?: number;
  selectedSubId?: number;
} {
  const audio: InternalAudioTrack[] = [];
  const sub: InternalSubTrack[] = [];
  let selectedAudioId: number | undefined;
  let selectedSubId: number | undefined;

  if (Array.isArray(payload)) {
    for (const entry of payload as RawMpvTrackItem[]) {
      if (!entry || typeof entry.id !== 'number') continue;
      if (entry.type === 'audio') {
        audio.push({ id: entry.id, label: formatMpvTrackLabel(entry, '音轨', audio.length) });
        if (entry.selected) selectedAudioId = entry.id;
      } else if (entry.type === 'sub' || entry.type === 'subtitle') {
        sub.push({
          id: entry.id,
          label: formatMpvTrackLabel(entry, '字幕', sub.length),
          lang: entry.lang,
          external: Boolean(entry.external),
        });
        if (entry.selected) selectedSubId = entry.id;
      }
    }
    return { audio, sub, selectedAudioId, selectedSubId };
  }

  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    if (Array.isArray(rec.tracks)) {
      return parseMpvTracksPayload(rec.tracks);
    }
    const rawAudio = (rec.audio ?? rec.audioTracks) as RawMpvTrackItem[] | undefined;
    const rawSub = (rec.sub ?? rec.subs ?? rec.subTracks ?? rec.subtitle) as
      | RawMpvTrackItem[]
      | undefined;

    if (Array.isArray(rawAudio)) {
      rawAudio.forEach((entry, idx) => {
        if (!entry || typeof entry.id !== 'number') return;
        audio.push({ id: entry.id, label: formatMpvTrackLabel(entry, '音轨', idx) });
        if (entry.selected) selectedAudioId = entry.id;
      });
    }
    if (Array.isArray(rawSub)) {
      rawSub.forEach((entry, idx) => {
        if (!entry || typeof entry.id !== 'number') return;
        sub.push({
          id: entry.id,
          label: formatMpvTrackLabel(entry, '字幕', idx),
          lang: entry.lang,
          external: Boolean(entry.external),
        });
        if (entry.selected) selectedSubId = entry.id;
      });
    }
    if (typeof rec.selectedAudioId === 'number') selectedAudioId = rec.selectedAudioId;
    if (typeof rec.selectedSubId === 'number') selectedSubId = rec.selectedSubId;
  }

  return { audio, sub, selectedAudioId, selectedSubId };
}

function parseMpvMediaInfoPayload(payload: unknown, fallbackDuration: number): PlayerMediaInfo | null {
  if (!payload || typeof payload !== 'object') return null;
  const rec = payload as Record<string, unknown>;
  const width = extractMpvNumber(rec, ['width', 'videoWidth']) ?? 0;
  const height = extractMpvNumber(rec, ['height', 'videoHeight']) ?? 0;
  const duration = extractMpvNumber(rec, ['duration']) ?? fallbackDuration;
  const container = extractMpvString(rec, ['container', 'format']) ?? undefined;
  const videoCodec = extractMpvString(rec, ['videoCodec', 'video_codec']) ?? undefined;
  const audioCodec = extractMpvString(rec, ['audioCodec', 'audio_codec']) ?? undefined;
  const audioChannels = extractMpvString(rec, ['audioChannels', 'audio_channels']) ?? undefined;
  const rawFps = extractMpvNumber(rec, ['fps', 'containerFps']);
  const fps =
    rawFps !== null && rawFps >= 10 && rawFps <= 240
      ? Math.abs(rawFps - Math.round(rawFps)) < 0.08
        ? Math.round(rawFps)
        : Math.round(rawFps * 100) / 100
      : undefined;

  return {
    width,
    height,
    duration,
    ...(container ? { container } : {}),
    ...(videoCodec ? { videoCodec } : {}),
    ...(audioCodec ? { audioCodec } : {}),
    ...(audioChannels ? { audioChannels } : {}),
    ...(fps ? { fps } : {}),
  };
}

const EMPTY_SUBS: SubtitleTrack[] = [];
const EMPTY_DANMAKU: DanmakuItem[] = [];

/**
 * 统一前端播放壳（Unslop 影院风格 + 多内核静默自动切换）：
 * - Windows 桌面端自动接入原生 `libmpv`（透明 WebView2 顶层叠加统一 OSD / 快捷键 / Canvas 弹幕）
 * - 浏览器默认优先原生 `<video>`（GPU 硬解、零额外开销）
 * - 遇到 MKV 报错 / DASH 流 / 杜比 DTS 有画无声时，静默切至前端 `@libmedia/avplayer`（WebCodecs GPU 硬解 + WASM 拆封装与音频软解）
 * - 所有内核共享完全一致的控制栏、弹幕层、字幕、快捷键与进度记录，全程 0 VPS 媒体流量
 */
export function UnifiedPlayerView({
  url,
  rawUrl,
  headers,
  streamKind,
  fileExtHint,
  fileSizeBytes,
  sourceFps,
  routeLabel,
  qualityControl,
  quarkCloud,
  showStatsPanel,
  onToggleStatsPanel,
  onTelemetry,
  title,
  poster,
  initialTime = 0,
  introSkipSec = 0,
  subs = EMPTY_SUBS,
  extraSubs = EMPTY_SUBS,
  preferredExtraSubUrl = null,
  subSelectRequest = null,
  onSubtitleTracksChange,
  onOpenSubtitleSearch,
  danmaku = EMPTY_DANMAKU,
  danmakuSettings,
  onToggleDanmaku,
  onLaunchNativePlayer,
  onEngineChange,
  onMediaInfo,
  onReady,
  onTimeTick,
  onProgress,
  onEnded,
  onNextEpisode,
  onPrevEpisode,
  onFatalError,
  portraitMode = false,
  fillHeight = false,
  ambientBackdrop = false,
}: UnifiedPlayerViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mediaSlotRef = useRef<HTMLDivElement | null>(null);
  const mediaHostRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wasmHostRef = useRef<HTMLDivElement | null>(null);
  const avPlayerRef = useRef<AVPlayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);
  const jassubRef = useRef<{ destroy?: () => void } | null>(null);
  const danmakuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const danmakuTimeRef = useRef<((sec: number, seeking?: boolean) => void) | null>(null);
  const danmakuVisibleRef = useRef(false);
  const danmakuStepRef = useRef<(() => void) | null>(null);
  const danmakuResyncRef = useRef<(() => void) | null>(null);
  const activeCueTextRef = useRef('');
  const mountedOnlineSubUrlsRef = useRef<Set<string>>(new Set());
  const onlineSubSeqRef = useRef(0);

  const [engine, setEngine] = useState<PlayerEngineKind>(() => {
    const embedded = getEmbeddedNativePlayer();
    if (embedded) return embedded.platform === 'ios' ? 'ios-native' : 'mpv';
    return streamKind === 'dash' ? 'wasm' : 'native';
  });
  const engineRef = useRef<PlayerEngineKind>(engine);
  engineRef.current = engine;

  const [loading, setLoading] = useState(true);
  const [hasStartedPlayback, setHasStartedPlayback] = useState(false);
  const [paused, setPaused] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);
  const [brightness, setBrightness] = useState(1);
  const brightnessRef = useRef(1);
  brightnessRef.current = brightness;
  const nativeHardwareBrightnessRef = useRef(0.6);
  const nativeHardwareVolumeRef = useRef(0.6);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [fitMode, setFitMode] = useState<VideoFitMode>('contain');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hoverTime, setHoverTime] = useState<{ ratio: number; sec: number } | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [gestureSeek, setGestureSeek] = useState<{ targetSec: number; deltaSec: number } | null>(null);
  const [gestureAdjust, setGestureAdjust] = useState<{
    kind: 'brightness' | 'volume';
    value: number;
    hint?: string;
  } | null>(null);
  const gestureAdjustTimerRef = useRef<number | null>(null);
  const [doubleTapFeedback, setDoubleTapFeedback] = useState<{
    dir: 'back' | 'fwd';
    totalSec: number;
    seq: number;
  } | null>(null);
  const doubleTapFeedbackTimerRef = useRef<number | null>(null);
  const [portraitSwipeHint, setPortraitSwipeHint] = useState<{
    dir: 'next' | 'prev';
    dy: number;
    ready: boolean;
    available: boolean;
  } | null>(null);
  const portraitModeRef = useRef(portraitMode);
  portraitModeRef.current = portraitMode;
  const [openMenu, setOpenMenu] = useState<'none' | 'fit' | 'speed' | 'audio' | 'sub' | 'more'>('none');
  const [toastText, setToastText] = useState<string | null>(null);
  const [longPress2x, setLongPress2x] = useState(false);
  const [internalStatsOpen, setInternalStatsOpen] = useState(false);
  const [telemetry, setTelemetry] = useState<PlayerTelemetrySnapshot | null>(null);
  // #7 播放器微反馈：中心播停脉冲 + ±10s 图标回弹
  const [centerFlash, setCenterFlash] = useState<{
    kind: 'play' | 'pause' | 'back' | 'fwd';
    seq: number;
  } | null>(null);
  const [spinBtn, setSpinBtn] = useState<{ dir: 'back' | 'fwd'; seq: number } | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const triggerCenterFlash = useCallback((kind: 'play' | 'pause' | 'back' | 'fwd') => {
    setCenterFlash(prev => ({ kind, seq: (prev?.seq ?? 0) + 1 }));
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      setCenterFlash(null);
      flashTimerRef.current = null;
    }, 460);
  }, []);
  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    },
    [],
  );
  const touchGestureRef = useRef<{
    pointerId: number | null;
    startX: number;
    startY: number;
    startAt: number;
    lastDy: number;
    startTimeSec: number;
    startBrightness: number;
    startVolume: number;
    mode: 'none' | 'pending' | 'seek' | 'vswipe' | 'brightness' | 'volume' | 'longpress';
    longPressTimer: number | null;
    savedRate: number;
    lastTapAt: number;
    lastTapZone: 'left' | 'center' | 'right' | null;
    comboDir: 'back' | 'fwd' | null;
    comboTotalSec: number;
    comboExpiresAt: number;
    singleTapTimer: number | null;
    targetSec: number;
    lastTouchAt: number;
    lastPointerType: string;
    cleanupWindowListeners: (() => void) | null;
  }>({
    pointerId: null,
    startX: 0,
    startY: 0,
    startAt: 0,
    lastDy: 0,
    startTimeSec: 0,
    startBrightness: 1,
    startVolume: 0.9,
    mode: 'none',
    longPressTimer: null,
    savedRate: 1,
    lastTapAt: 0,
    lastTapZone: null,
    comboDir: null,
    comboTotalSec: 0,
    comboExpiresAt: 0,
    singleTapTimer: null,
    targetSec: 0,
    lastTouchAt: 0,
    lastPointerType: '',
    cleanupWindowListeners: null,
  });
  const scrubTrackRef = useRef<HTMLDivElement | null>(null);
  const scrubDraggingRef = useRef(false);
  const scrubPointerIdRef = useRef<number | null>(null);
  const scrubCleanupRef = useRef<(() => void) | null>(null);

  const statsPanelOpen = showStatsPanel ?? internalStatsOpen;
  const toggleStatsPanel = useCallback(() => {
    if (callbacksRef.current.onToggleStatsPanel) {
      callbacksRef.current.onToggleStatsPanel();
    } else {
      setInternalStatsOpen(v => !v);
    }
  }, []);

  const [audioTracks, setAudioTracks] = useState<InternalAudioTrack[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState<number>(-1);
  const [subTracks, setSubTracks] = useState<InternalSubTrack[]>([]);
  const [selectedSubId, setSelectedSubId] = useState<number>(-1);
  const [parsedCues, setParsedCues] = useState<ParsedCue[]>([]);
  const [nativeSubText, setNativeSubText] = useState<string>('');
  const iosNativeStatsRef = useRef<{
    speedBps?: number;
    displayFps?: number;
    droppedFrames?: number;
    bufferAheadSec?: number;
    videoBitrateBps?: number;
    audioBitrateBps?: number;
    cacheIdle?: boolean;
    engineLabel?: string;
    hardwareDecode?: boolean;
  } | null>(null);

  const initialTimeRef = useRef<number>(initialTime);
  initialTimeRef.current = initialTime;
  const introSkipRef = useRef(introSkipSec);
  introSkipRef.current = introSkipSec;
  const resumeTimeRef = useRef<number>(initialTime);
  const soughtInitialRef = useRef(false);
  const triedWasmFallbackRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastTickAtRef = useRef(0);
  const lastReportAtRef = useRef(0);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const pausedRef = useRef(false);
  const controlsVisibleRef = useRef(true);
  const openMenuRef = useRef<'none' | 'fit' | 'speed' | 'audio' | 'sub' | 'more'>('none');
  const playbackRateRef = useRef(1);
  const fitModeRef = useRef<VideoFitMode>('contain');
  const volumeRef = useRef(0.9);
  const mutedRef = useRef(false);
  const loadingRef = useRef(true);
  const hasStartedPlaybackRef = useRef(false);
  const bufferedEndRef = useRef(0);
  const fileSizeBytesRef = useRef<number | undefined>(fileSizeBytes);
  const sourceFpsRef = useRef<number | undefined>(sourceFps);
  const hlsSpeedSampleRef = useRef<{ bps: number; at: number } | null>(null);
  const mpegtsSpeedSampleRef = useRef<{ bps: number; at: number } | null>(null);
  const hlsBitrateBpsRef = useRef<number | null>(null);

  currentTimeRef.current = currentTime;
  durationRef.current = duration;
  pausedRef.current = paused;
  controlsVisibleRef.current = controlsVisible;
  openMenuRef.current = openMenu;
  playbackRateRef.current = playbackRate;
  fitModeRef.current = fitMode;
  volumeRef.current = volume;
  mutedRef.current = muted;
  loadingRef.current = loading;
  hasStartedPlaybackRef.current = hasStartedPlayback;
  bufferedEndRef.current = bufferedEnd;
  fileSizeBytesRef.current = fileSizeBytes;
  sourceFpsRef.current = sourceFps;

  const callbacksRef = useRef({
    onToggleStatsPanel,
    onEngineChange,
    onMediaInfo,
    onSubtitleTracksChange,
    onTelemetry,
    onReady,
    onTimeTick,
    onProgress,
    onEnded,
    onNextEpisode,
    onPrevEpisode,
    onFatalError,
  });
  callbacksRef.current = {
    onToggleStatsPanel,
    onEngineChange,
    onMediaInfo,
    onSubtitleTracksChange,
    onTelemetry,
    onReady,
    onTimeTick,
    onProgress,
    onEnded,
    onNextEpisode,
    onPrevEpisode,
    onFatalError,
  };

  const showToast = useCallback((text: string, ms = 4200) => {
    setToastText(text);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastText(null);
      toastTimerRef.current = null;
    }, ms);
  }, []);

  const {
    isPip,
    pipMode,
    canPip,
    pipWindow,
    pipHudContainer,
    togglePip,
    exitPip,
  } = useDanmakuPip({
    mediaHostRef,
    mediaSlotRef,
    getVideo: () => videoRef.current,
    getVideoCanvas: () =>
      engineRef.current === 'wasm'
        ? (wasmHostRef.current?.querySelector('canvas') ?? null)
        : null,
    getDanmakuCanvas: () => danmakuVisibleRef.current ? danmakuCanvasRef.current : null,
    getSubtitleText: () => activeCueTextRef.current,
    onCompositeTick: () => danmakuStepRef.current?.(),
    onRemotePlay: () => {
      if (engineRef.current === 'wasm') {
        const p = avPlayerRef.current;
        if (p) {
          void p.resume().catch(() => {});
          void p.play({ audio: true, video: true, subtitle: true }).catch(() => {});
          setPaused(false);
        }
      } else if (videoRef.current?.paused) {
        void videoRef.current.play().catch(() => {});
      }
    },
    onRemotePause: () => {
      if (engineRef.current === 'wasm') {
        void avPlayerRef.current?.pause().catch(() => {});
        setPaused(true);
      } else if (videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause();
      }
    },
    title,
    transparentBackdrop: engine === 'mpv',
    disabled:
      isEmbeddedNativeEngine(engine) &&
      !(engine === 'mpv' && Boolean(getDesktopMiniWindow())),
    onNotice: msg => showToast(msg, 3000),
  });

  const pipActiveRef = useRef(isPip);
  const pipWindowRef = useRef<Window | null>(pipWindow);
  pipActiveRef.current = isPip;
  pipWindowRef.current = pipWindow;

  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (!pausedRef.current) {
        setControlsVisible(false);
        setOpenMenu('none');
      }
    }, 3000);
  }, []);

  const webFs = useMobileLandscapeFullscreen({
    onEnter: bumpControls,
    onExit: bumpControls,
    preferPortrait: portraitMode,
  });
  const isWebFullscreen = webFs.active;
  const simRotationDegRef = useRef<LandscapeRotationDeg>(0);
  simRotationDegRef.current = webFs.rotationDeg;

  // 重置新视频状态（仅当播放地址或流类型变化时重置，不随外部传入的 initialTime 刷新而误触发）
  useEffect(() => {
    const embedded = getEmbeddedNativePlayer();
    const startEngine: PlayerEngineKind = embedded
      ? embedded.platform === 'ios'
        ? 'ios-native'
        : 'mpv'
      : streamKind === 'dash'
        ? 'wasm'
        : 'native';
    triedWasmFallbackRef.current = startEngine !== 'native';
    soughtInitialRef.current = false;
    resumeTimeRef.current = initialTimeRef.current;
    iosNativeStatsRef.current = null;
    lastTickAtRef.current = 0;
    lastReportAtRef.current = 0;
    setTelemetry(null);
    setSubTracks([]);
    setSelectedSubId(-1);
    setEngine(startEngine);
    setLoading(true);
    setHasStartedPlayback(false);
    setPaused(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setAudioTracks([]);
    setSelectedAudioId(-1);
    setParsedCues([]);
    setNativeSubText('');
    setOpenMenu('none');
    callbacksRef.current.onEngineChange?.(startEngine);
  }, [url, rawUrl, streamKind]);

  const switchToWasmEngine = useCallback(
    (reason: string) => {
      if (triedWasmFallbackRef.current || engineRef.current === 'wasm') return false;
      triedWasmFallbackRef.current = true;
      resumeTimeRef.current =
        currentTimeRef.current > 1 ? currentTimeRef.current : resumeTimeRef.current;
      soughtInitialRef.current = false;
      setLoading(true);
      setEngine('wasm');
      showToast(reason, 5000);
      callbacksRef.current.onEngineChange?.('wasm', reason);
      return true;
    },
    [showToast],
  );

  // 统一时间进度上报
  const reportTime = useCallback((sec: number, dur: number) => {
    setCurrentTime(sec);
    danmakuTimeRef.current?.(sec);
    if (dur > 0) setDuration(dur);
    const now = Date.now();
    if (dur > 0 && sec > 0 && now - lastTickAtRef.current >= 1000) {
      lastTickAtRef.current = now;
      callbacksRef.current.onTimeTick?.(sec, dur);
    }
    if (dur > 0 && sec > 0 && now - lastReportAtRef.current >= 5000) {
      lastReportAtRef.current = now;
      callbacksRef.current.onProgress?.(sec, dur);
    }
  }, []);

  const skipIntro = useCallback((video: HTMLVideoElement) => {
    const skip = introSkipRef.current;
    if (skip <= 3 || (Number.isFinite(video.duration) && skip >= video.duration - 10)) return;
    if (Math.abs(video.currentTime - skip) > 1.5) video.currentTime = skip;
    showToast(`已自动跳过片头 (${formatDuration(skip)})`, 2600);
  }, [showToast]);

  // 设置可能比首帧晚到；只在仍处于片头且没有续播进度时补跳，不能重建播放连接。
  useEffect(() => {
    const video = videoRef.current;
    if (engine === 'native' && video && soughtInitialRef.current && resumeTimeRef.current <= 0.5 &&
        video.currentTime < 3 && !video.seeking) skipIntro(video);
  }, [engine, introSkipSec, skipIntro]);

  // 引擎 1：原生 <video> + hls.js + mpegts.js
  useEffect(() => {
    if (engine !== 'native' || !url) return;
    const video = videoRef.current;
    if (!video) return;

    let disposed = false;
    let unmutedPlayStart = 0;
    let audioCheckDone = false;
    let waitingTimer: number | null = null;
    let waitingAnchorTime = -1;
    let loadingAnchorTime = -1;

    const clearWaitingTimer = () => {
      if (waitingTimer !== null) {
        window.clearTimeout(waitingTimer);
        waitingTimer = null;
      }
      waitingAnchorTime = -1;
    };

    const clearLoadingState = () => {
      clearWaitingTimer();
      loadingAnchorTime = -1;
      if (loadingRef.current) {
        setLoading(false);
      }
    };

    const cleanup = () => {
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // ignore
        }
        hlsRef.current = null;
      }
      if (mpegtsRef.current) {
        try {
          mpegtsRef.current.pause();
          mpegtsRef.current.unload();
          mpegtsRef.current.detachMediaElement();
          mpegtsRef.current.destroy();
        } catch {
          // ignore
        }
        mpegtsRef.current = null;
      }
      if (jassubRef.current) {
        try {
          jassubRef.current.destroy?.();
        } catch {
          // ignore
        }
        jassubRef.current = null;
      }
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    cleanup();
    setLoading(true);
    video.volume = volumeRef.current;
    video.muted = mutedRef.current;
    video.playbackRate = playbackRateRef.current;

    // 整理外挂字幕列表
    const extSubList: InternalSubTrack[] = subs.map((s, idx) => ({
      id: idx,
      label: s.name || `字幕 ${idx + 1}`,
      lang: s.lang,
      external: true,
      externalUrl: s.proxyUrl || s.url,
      isAss: isAssSubtitle(s),
    }));
    setSubTracks(extSubList);
    setSelectedSubId(extSubList.length > 0 ? 0 : -1);

    const handleNativeFailure = (msg: string, allowWasmFallback: boolean) => {
      if (disposed) return;
      if (allowWasmFallback && switchToWasmEngine('原生播放器不支持该封装/编码，已自动切至前端兼容解码')) {
        return;
      }
      setLoading(false);
      callbacksRef.current.onFatalError?.(msg);
    };

    const onLoadedMetadata = () => {
      if (disposed) return;
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      if (dur > 0) setDuration(dur);
      callbacksRef.current.onMediaInfo?.({ width, height, duration: dur });

      if (!soughtInitialRef.current) {
        soughtInitialRef.current = true;
        if (resumeTimeRef.current > 0.5 && (dur === 0 || resumeTimeRef.current < dur - 5)) {
          if (Math.abs((video.currentTime || 0) - resumeTimeRef.current) > 0.5) {
            video.currentTime = resumeTimeRef.current;
          }
        } else {
          skipIntro(video);
        }
      }
    };

    const onCanPlay = () => {
      if (disposed) return;
      clearLoadingState();
      callbacksRef.current.onReady?.();
      void video.play().catch(() => {
        if (!disposed) setPaused(true);
      });
    };

    const onCanPlayThrough = () => {
      if (disposed) return;
      clearLoadingState();
    };

    const onSeeked = () => {
      if (disposed) return;
      clearWaitingTimer();
      if (video.readyState >= 3 || !video.paused) {
        clearLoadingState();
      }
    };

    const onPlaying = () => {
      if (disposed) return;
      clearLoadingState();
      if (!hasStartedPlaybackRef.current) setHasStartedPlayback(true);
      setPaused(false);
      if (!video.muted && video.volume > 0 && unmutedPlayStart === 0) {
        unmutedPlayStart = performance.now();
      }
    };

    const onPause = () => {
      if (disposed) return;
      clearWaitingTimer();
      setPaused(true);
    };

    const onWaiting = () => {
      if (disposed || video.ended || video.paused) return;
      const curSec = video.currentTime || 0;
      if (loadingRef.current) {
        loadingAnchorTime = curSec;
        return;
      }
      // 已经开始播放时，对浏览器瞬时 waiting 做 700ms 防抖确认：
      // 仅当画面进度确实停滞超过 700ms 才标记为缓冲，避免正常播放期间频繁弹出遮挡观看
      if (!hasStartedPlaybackRef.current) {
        loadingAnchorTime = curSec;
        setLoading(true);
        return;
      }
      if (waitingTimer !== null) return;
      waitingAnchorTime = curSec;
      waitingTimer = window.setTimeout(() => {
        waitingTimer = null;
        if (disposed || video.paused || video.ended) return;
        const nowSec = video.currentTime || 0;
        if (nowSec <= waitingAnchorTime + 0.05) {
          loadingAnchorTime = nowSec;
          setLoading(true);
        }
      }, 700);
    };

    const onBufferProgress = () => {
      if (disposed) return;
      if (video.buffered.length > 0) {
        setBufferedEnd(getVideoActiveBufferEnd(video));
      }
    };

    const onTimeUpdate = () => {
      if (disposed) return;
      const sec = video.currentTime || 0;
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      reportTime(sec, dur);

      if (!video.paused && !video.ended) {
        if (!hasStartedPlaybackRef.current && sec > 0.1) {
          setHasStartedPlayback(true);
        }
        if (waitingTimer !== null && waitingAnchorTime >= 0 && sec > waitingAnchorTime + 0.05) {
          clearWaitingTimer();
        }
        // 兜底：只要进度相对进入缓冲时的锚点持续推进，说明画面已在播放（不依赖 readyState>=3），立即清除缓冲态
        if (loadingRef.current) {
          if (loadingAnchorTime < 0) {
            loadingAnchorTime = sec;
          } else if (sec > loadingAnchorTime + 0.08) {
            clearLoadingState();
          }
        }
      }

      if (video.buffered.length > 0) {
        setBufferedEnd(getVideoActiveBufferEnd(video));
      }

      // 静默检测「有画无声」（如 MKV 内 AC-3 / E-AC-3 / DTS / TrueHD 音轨导致 Chrome 解出 0 音频字节）
      if (
        !audioCheckDone &&
        !triedWasmFallbackRef.current &&
        unmutedPlayStart > 0 &&
        !video.paused &&
        !video.muted &&
        video.volume > 0 &&
        video.videoWidth > 0 &&
        performance.now() - unmutedPlayStart >= 2200
      ) {
        audioCheckDone = true;
        const decodedAudioBytes = (video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number })
          .webkitAudioDecodedByteCount;
        if (typeof decodedAudioBytes === 'number' && decodedAudioBytes === 0) {
          switchToWasmEngine('检测到音轨不支持原生解码，已自动切至前端兼容解码');
        }
      }
    };

    const onEndedEvent = () => {
      if (disposed) return;
      clearLoadingState();
      setPaused(true);
      callbacksRef.current.onEnded?.();
    };

    const onErrorEvent = () => {
      if (disposed) return;
      const code = video.error?.code;
      const isFormatOrDecode = code === 3 || code === 4;
      const detail =
        code === 2
          ? '视频网络加载中断，请检查网络或直连扩展'
          : code === 3
            ? '浏览器原生解码失败'
            : code === 4
              ? '浏览器不支持当前视频封装或编码格式'
              : '视频加载失败';
      handleNativeFailure(detail, isFormatOrDecode || streamKind === 'auto');
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('canplaythrough', onCanPlayThrough);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('progress', onBufferProgress);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('ended', onEndedEvent);
    video.addEventListener('error', onErrorEvent);

    const ext = guessExtFromUrlOrHint(url, fileExtHint);
    const effectiveKind =
      streamKind === 'hls' || ext === 'm3u8'
        ? 'hls'
        : streamKind === 'flv' || ext === 'flv'
          ? 'flv'
          : ext === 'ts'
            ? 'ts'
            : 'native';

    try {
      if (effectiveKind === 'hls') {
        void loadHls()
          .then(Hls => {
            if (disposed) return;
            if (Hls.isSupported()) {
              let netRetries = 0;
              let mediaRetries = 0;
              let adToastShown = false;
              const mobile = isMobileDevice();
              const hlsStartPosition =
                !soughtInitialRef.current && resumeTimeRef.current > 0.5
                  ? resumeTimeRef.current
                  : !soughtInitialRef.current && introSkipRef.current > 3
                    ? introSkipRef.current
                    : -1;

              const BaseLoader = Hls.DefaultConfig.loader;
              class AdFilterPlaylistLoader extends BaseLoader {
                override load(
                  context: Parameters<InstanceType<typeof BaseLoader>['load']>[0],
                  config: Parameters<InstanceType<typeof BaseLoader>['load']>[1],
                  callbacks: Parameters<InstanceType<typeof BaseLoader>['load']>[2],
                ) {
                  const origOnSuccess = callbacks.onSuccess;
                  callbacks.onSuccess = (response, stats, ctx, networkDetails) => {
                    if (typeof response.data === 'string') {
                      const cleaned = stripHlsAds(response.data, response.url || ctx.url || url);
                      if (cleaned.removedSeconds > 0) {
                        response.data = cleaned.text;
                        if (!adToastShown && !disposed) {
                          adToastShown = true;
                          showToast(`已跳过 ${Math.round(cleaned.removedSeconds)}s 插播广告`, 2200);
                        }
                      }
                    }
                    origOnSuccess(response, stats, ctx, networkDetails);
                  };
                  const prepared = context.url === url ? takeVodPlaylist(url) : undefined;
                  if (!prepared) return super.load(context, config, callbacks);
                  this.context = context;
                  void prepared.then(playlist => {
                    if (disposed || this.context !== context) return;
                    if (!playlist) return super.load(context, config, callbacks);
                    const stats = this.stats;
                    stats.loading.start = stats.loading.first = stats.loading.end = performance.now();
                    stats.loaded = stats.total = playlist.size;
                    callbacks.onSuccess({ data: playlist.data, url: playlist.url, code: 200 }, stats, context, null);
                  });
                }
              }

              const hls = new Hls({
                enableWorker: true,
                lowLatencyMode: false,
                // 支持流式读取的浏览器可以边收首个分片边解码。
                progressive: true,
                startPosition: hlsStartPosition,
                startFragPrefetch: true,
                backBufferLength: mobile ? 20 : 60,
                maxBufferLength: mobile ? 30 : 60,
                manifestLoadingMaxRetry: 2,
                levelLoadingMaxRetry: 2,
                fragLoadingMaxRetry: 4,
                pLoader: AdFilterPlaylistLoader as unknown as typeof Hls.DefaultConfig.pLoader,
              });
              hlsRef.current = hls;
              hls.loadSource(url);
              hls.attachMedia(video);
              hls.on(Hls.Events.MANIFEST_PARSED, () => {
                if (disposed) return;
                void video.play().catch(() => {});
              });
              hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
                if (disposed) return;
                const lvl = hls.levels[data.level];
                if (!lvl) return;
                if (lvl.bitrate && lvl.bitrate > 0) {
                  hlsBitrateBpsRef.current = lvl.bitrate / 8;
                }
                callbacksRef.current.onMediaInfo?.({
                  width: lvl.width || video.videoWidth || 0,
                  height: lvl.height || video.videoHeight || 0,
                  duration: Number.isFinite(video.duration) ? video.duration : durationRef.current,
                  container: 'HLS',
                  videoCodec: normalizeHlsCodec(lvl.videoCodec),
                  audioCodec: normalizeHlsCodec(lvl.audioCodec),
                  fps: lvl.frameRate && lvl.frameRate > 0 ? Math.round(lvl.frameRate) : undefined,
                });
              });
              hls.on(Hls.Events.FRAG_LOADED, (_ev, data) => {
                if (disposed) return;
                const stats = data.frag?.stats;
                if (stats && stats.loaded > 0) {
                  const durMs = Math.max(1, (stats.loading?.end || 0) - (stats.loading?.start || 0));
                  const bps = (stats.loaded * 1000) / durMs;
                  if (Number.isFinite(bps) && bps > 0) {
                    hlsSpeedSampleRef.current = { bps, at: performance.now() };
                  }
                }
              });
              hls.on(Hls.Events.ERROR, (_ev, data) => {
                // 云端直链已失效时，重复请求同一分片只会延长黑屏。
                if (!disposed && quarkCloud && data.type === Hls.ErrorTypes.NETWORK_ERROR &&
                    [401, 403, 404, 410].includes(data.response?.code ?? 0)) {
                  hls.stopLoad();
                  handleNativeFailure('夸克云端画质暂不可用', false);
                  return;
                }
                if (!data.fatal || disposed) return;
                if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 1 && !quarkCloud) {
                  netRetries += 1;
                  hls.startLoad();
                  return;
                }
                if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
                  mediaRetries += 1;
                  hls.recoverMediaError();
                  return;
                }
                handleNativeFailure(
                  `HLS 流加载失败 (${data.response?.code ? `HTTP ${data.response.code}` : data.details})`,
                  data.type === Hls.ErrorTypes.MEDIA_ERROR,
                );
              });
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
              video.src = url;
            } else {
              handleNativeFailure('当前浏览器不支持 HLS 播放', true);
            }
          })
          .catch(err => {
            if (!disposed) {
              handleNativeFailure(err instanceof Error ? err.message : 'HLS 引擎加载失败', true);
            }
          });
      } else if (effectiveKind === 'flv' || effectiveKind === 'ts') {
        void loadMpegts()
          .then(mpegts => {
            if (disposed) return;
            if (mpegts.getFeatureList().mseLivePlayback) {
              const player = mpegts.createPlayer({
                type: effectiveKind === 'flv' ? 'flv' : 'mpegts',
                url,
                isLive: false,
              });
              mpegtsRef.current = player;
              player.on(mpegts.Events.STATISTICS_INFO, info => {
                if (disposed) return;
                const kbPerSec = Number((info as { speed?: number } | null)?.speed ?? 0);
                if (Number.isFinite(kbPerSec) && kbPerSec >= 0) {
                  mpegtsSpeedSampleRef.current = { bps: kbPerSec * 1024, at: performance.now() };
                }
              });
              player.on(mpegts.Events.ERROR, (_type, detail) => {
                handleNativeFailure(`流加载失败 (${String(detail)})`, true);
              });
              player.attachMediaElement(video);
              player.load();
              void Promise.resolve(player.play()).catch(() => {});
            } else {
              handleNativeFailure('当前浏览器不支持 FLV/TS 播放', true);
            }
          })
          .catch(err => {
            if (!disposed) {
              handleNativeFailure(err instanceof Error ? err.message : 'FLV/TS 引擎加载失败', true);
            }
          });
      } else {
        video.src = url;
      }
    } catch (err) {
      handleNativeFailure(err instanceof Error ? err.message : '原生播放器初始化失败', true);
    }

    return () => {
      disposed = true;
      clearWaitingTimer();
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('canplaythrough', onCanPlayThrough);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('progress', onBufferProgress);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('ended', onEndedEvent);
      video.removeEventListener('error', onErrorEvent);
      cleanup();
    };
  }, [engine, url, streamKind, fileExtHint, subs, skipIntro, reportTime, showToast, switchToWasmEngine, quarkCloud]);

  // 引擎 1 外挂字幕挂载（VTT/SRT 与 ASS）
  useEffect(() => {
    if (engine !== 'native') return;
    let cancelled = false;
    setParsedCues([]);
    if (jassubRef.current) {
      try {
        jassubRef.current.destroy?.();
      } catch {
        // ignore
      }
      jassubRef.current = null;
    }

    const activeSub = subTracks.find(s => s.id === selectedSubId);
    if (!activeSub?.externalUrl) return;

    if (activeSub.isAss && videoRef.current) {
      void mountJassub(videoRef.current, activeSub.externalUrl)
        .then(inst => {
          if (cancelled) inst.destroy?.();
          else jassubRef.current = inst;
        })
        .catch(() => {
          // ignore
        });
    } else {
      void fetch(activeSub.externalUrl)
        .then(r => (r.ok ? r.text() : ''))
        .then(text => {
          if (!cancelled && text) setParsedCues(parseSubtitleText(text));
        })
        .catch(() => {
          // ignore
        });
    }

    return () => {
      cancelled = true;
    };
  }, [engine, selectedSubId, subTracks]);

  // 引擎 2：前端 WASM 全能引擎（@libmedia/avplayer：WebCodecs 视频硬解 + WASM 拆封装 + WASM 杜比/DTS 音频软解）
  useEffect(() => {
    if (engine !== 'wasm' || !url) return;
    const host = wasmHostRef.current;
    if (!host) return;

    let disposed = false;
    let player: AVPlayer | null = null;
    let wasmLoadingAnchor = -1;

    const startWasm = async () => {
      setLoading(true);
      try {
        const AVPlayerCtor = await loadAVPlayer();
        if (disposed) return;

        host.innerHTML = '';
        player = new AVPlayerCtor({
          container: host,
          enableHardware: true,
          enableWebCodecs: true,
          enableWebGPU: false,
          enableWorker: true,
          enableAudioWorklet: true,
          preLoadTime: 12,
          // 进入 WASM 引擎说明原生硬解已受限，禁用 MSE 改走 WebCodecs GPU 视频硬解 + WASM 音频软解
          checkUseMSE: () => false,
        });
        avPlayerRef.current = player;

        player.on(AVPlayerCtor.Events.TIME, (pts: bigint) => {
          if (disposed || !player) return;
          const sec = Number(pts) / 1000;
          const durMs = Number(player.getDuration());
          const dur = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : durationRef.current;
          reportTime(sec, dur);
          if (!pausedRef.current) {
            if (!hasStartedPlaybackRef.current && sec > 0.1) {
              setHasStartedPlayback(true);
            }
            if (loadingRef.current) {
              if (wasmLoadingAnchor < 0) {
                wasmLoadingAnchor = sec;
              } else if (sec > wasmLoadingAnchor + 0.12) {
                wasmLoadingAnchor = -1;
                setLoading(false);
              }
            }
          }
        });

        player.on(AVPlayerCtor.Events.PLAYED, () => {
          if (disposed) return;
          wasmLoadingAnchor = -1;
          setLoading(false);
          setHasStartedPlayback(true);
          setPaused(false);
          callbacksRef.current.onReady?.();
        });

        player.on(AVPlayerCtor.Events.PAUSED, () => {
          if (!disposed) setPaused(true);
        });

        player.on(AVPlayerCtor.Events.SEEKING, () => {
          if (!disposed) {
            wasmLoadingAnchor = currentTimeRef.current;
            setLoading(true);
          }
        });

        player.on(AVPlayerCtor.Events.SEEKED, () => {
          if (!disposed) {
            wasmLoadingAnchor = -1;
            setLoading(false);
          }
        });

        player.on(AVPlayerCtor.Events.ENDED, () => {
          if (disposed) return;
          setPaused(true);
          callbacksRef.current.onEnded?.();
        });

        player.on(AVPlayerCtor.Events.ERROR, (err: Error) => {
          if (disposed) return;
          setLoading(false);
          callbacksRef.current.onFatalError?.(
            `前端兼容解码失败：${err?.message || '不支持该视频编码或连接中断'}`,
          );
        });

        const ext = guessExtFromUrlOrHint(url, fileExtHint);
        await player.load(url, {
          ...(ext ? { ext } : {}),
          http: { credentials: 'omit' },
        });
        if (disposed) return;

        // 读取内封流信息（分辨率、时长、音轨、内封字幕）
        const streams = player.getStreams();
        const videoStream = streams.find(s => String(s.mediaType).toLowerCase().includes('video'));
        const primaryAudioStream = streams.find(s => String(s.mediaType).toLowerCase().includes('audio'));
        const durMs = Number(player.getDuration());
        const durSec = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : 0;
        const vWidth = Number(videoStream?.codecparProxy?.width ?? 0);
        const vHeight = Number(videoStream?.codecparProxy?.height ?? 0);
        const vCodecId = Number(videoStream?.codecparProxy?.codecId ?? 0);
        const aCodecId = Number(primaryAudioStream?.codecparProxy?.codecId ?? 0);
        const aCh = Number(primaryAudioStream?.codecparProxy?.chLayout?.nbChannels ?? 0);
        const fpsNum = Number(videoStream?.codecparProxy?.framerate?.num ?? 0);
        const fpsDen = Number(videoStream?.codecparProxy?.framerate?.den ?? 0);
        const fpsVal =
          fpsNum > 0 && fpsDen > 0 && fpsNum / fpsDen >= 10 && fpsNum / fpsDen <= 240
            ? Math.round(fpsNum / fpsDen)
            : undefined;
        if (durSec > 0) setDuration(durSec);
        callbacksRef.current.onMediaInfo?.({
          width: vWidth,
          height: vHeight,
          duration: durSec,
          container: ext ? ext.toUpperCase() : undefined,
          videoCodec: VIDEO_CODEC_NAME_MAP[vCodecId],
          audioCodec: CODEC_NAME_MAP[aCodecId],
          audioChannels:
            aCh === 6 ? '5.1' : aCh === 8 ? '7.1' : aCh === 2 ? '2.0' : aCh === 1 ? '1.0' : undefined,
          fps: fpsVal,
        });

        const aList: InternalAudioTrack[] = streams
          .filter(s => String(s.mediaType).toLowerCase().includes('audio'))
          .map((s, i) => {
            const codecId = Number(s.codecparProxy?.codecId ?? 0);
            const codecLabel = CODEC_NAME_MAP[codecId] || '';
            const meta = (s.metadata ?? {}) as Record<string, string>;
            const titlePart = meta.title || meta.language || `音轨 ${i + 1}`;
            const label = codecLabel ? `${titlePart} (${codecLabel})` : titlePart;
            return { id: Number(s.id), label };
          });
        setAudioTracks(aList);
        setSelectedAudioId(Number(player.getSelectedAudioStreamId()));

        const sList: InternalSubTrack[] = streams
          .filter(s => String(s.mediaType).toLowerCase().includes('subtitle'))
          .map((s, i) => {
            const meta = (s.metadata ?? {}) as Record<string, string>;
            return { id: Number(s.id), label: meta.title || meta.language || `内封字幕 ${i + 1}` };
          });
        for (const extSub of subs) {
          const srcUrl = extSub.proxyUrl || extSub.url;
          if (!srcUrl) continue;
          try {
            const extId = await player.loadExternalSubtitle({
              source: srcUrl,
              title: extSub.name,
            });
            sList.push({ id: extId, label: extSub.name || '外挂字幕', externalUrl: srcUrl });
          } catch {
            // ignore external sub load error
          }
        }
        setSubTracks(sList);
        setSelectedSubId(Number(player.getSelectedSubtitleStreamId()));

        player.setVolume(mutedRef.current ? 0 : volumeRef.current);
        player.setPlaybackRate(playbackRateRef.current);
        player.setRenderMode(fitModeRef.current === 'contain' ? 0 : 1);

        await player.play({ audio: true, video: true, subtitle: sList.length > 0 });
        if (disposed) return;

        if (!soughtInitialRef.current) {
          soughtInitialRef.current = true;
          const targetSec =
            resumeTimeRef.current > 3
              ? resumeTimeRef.current
              : introSkipRef.current > 3
                ? introSkipRef.current
                : 0;
          if (targetSec > 3 && (durSec === 0 || targetSec < durSec - 5)) {
            await player.seek(BigInt(Math.floor(targetSec * 1000))).catch(() => {});
          }
        }
      } catch (err) {
        if (!disposed) {
          setLoading(false);
          callbacksRef.current.onFatalError?.(
            `前端兼容解码启动失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    };

    void startWasm();

    return () => {
      disposed = true;
      const inst = player;
      avPlayerRef.current = null;
      if (inst) {
        void inst.destroy().catch(() => {});
      }
      host.innerHTML = '';
    };
  }, [engine, url, fileExtHint, subs, reportTime]);

  // Windows 桌面端 libmpv / iOS 端内嵌双内核激活时启用文档透明穿透（离开播放页或切回非内嵌引擎时立即恢复）
  useEffect(() => {
    if (!isEmbeddedNativeEngine(engine) || typeof document === 'undefined') return;
    document.documentElement.dataset.cineboxEmbeddedNative = 'true';
    if (engine === 'mpv') {
      document.documentElement.dataset.cineboxMpvActive = 'true';
    } else if (engine === 'ios-native') {
      document.documentElement.dataset.cineboxIosEmbedded = 'true';
    }
    return () => {
      delete document.documentElement.dataset.cineboxEmbeddedNative;
      delete document.documentElement.dataset.cineboxMpvActive;
      delete document.documentElement.dataset.cineboxIosEmbedded;
    };
  }, [engine]);

  // 引擎 3：内嵌原生硬解引擎（Windows 桌面端 libmpv / iOS 端透明内嵌 KSPlayer+AVPlayer 双内核无感切换）
  useEffect(() => {
    const targetUrl = rawUrl || url;
    if (!isEmbeddedNativeEngine(engine) || !targetUrl) return;
    const embedded = getEmbeddedNativePlayer();
    if (!embedded) return;

    let disposed = false;
    const isIosEmbedded = engine === 'ios-native';
    const nativePlayer = embedded.api;
    iosNativeStatsRef.current = null;
    setLoading(true);
    setPaused(false);
    setNativeSubText('');

    const externalSubList: InternalSubTrack[] = isIosEmbedded
      ? subs
          .map((s, idx) => ({
            id: IOS_EXTERNAL_SUB_ID_BASE + idx,
            label: s.name || `外挂字幕 ${idx + 1}`,
            externalUrl: s.proxyUrl || s.url,
            isAss: isAssSubtitle(s),
          }))
          .filter(s => Boolean(s.externalUrl))
      : [];

    if (isIosEmbedded && externalSubList.length > 0) {
      setSubTracks(externalSubList);
      setSelectedSubId(externalSubList[0].id);
    }

    const unsub = nativePlayer.onEvent(ev => {
      if (disposed || !ev) return;
      switch (ev.type) {
        case 'time': {
          const sec = extractMpvNumber(ev.payload, ['currentTime', 'time', 'sec', 'value']);
          const payloadDur =
            ev.payload && typeof ev.payload === 'object'
              ? extractMpvNumber(ev.payload, ['duration'])
              : null;
          const dur =
            payloadDur !== null && payloadDur > 0 ? payloadDur : durationRef.current;
          if (sec !== null) {
            reportTime(sec, dur);
            if (!pausedRef.current && !hasStartedPlaybackRef.current && sec > 0.1) {
              setHasStartedPlayback(true);
            }
          }
          break;
        }
        case 'duration': {
          const dur = extractMpvNumber(ev.payload, ['duration', 'value']);
          if (dur !== null && dur > 0) setDuration(dur);
          break;
        }
        case 'buffered': {
          const buf = extractMpvNumber(ev.payload, ['buffered', 'end', 'value']);
          if (buf !== null && buf >= 0) setBufferedEnd(buf);
          break;
        }
        case 'paused': {
          const p = extractMpvBoolean(ev.payload, ['paused', 'value']);
          if (p !== null) setPaused(p);
          break;
        }
        case 'loading': {
          const l = extractMpvBoolean(ev.payload, ['loading', 'buffering', 'value']);
          if (l !== null) setLoading(l);
          break;
        }
        case 'ready': {
          const readyDur =
            ev.payload && typeof ev.payload === 'object'
              ? extractMpvNumber(ev.payload, ['duration'])
              : null;
          if (readyDur !== null && readyDur > 0) setDuration(readyDur);
          setLoading(false);
          setHasStartedPlayback(true);
          callbacksRef.current.onReady?.();
          break;
        }
        case 'ended': {
          setPaused(true);
          callbacksRef.current.onEnded?.();
          break;
        }
        case 'error': {
          setLoading(false);
          const msg =
            extractMpvString(ev.payload, ['message', 'error', 'reason']) ||
            (isIosEmbedded ? '视频解码失败，请尝试切换线路' : 'libmpv 播放失败，请尝试切换线路');
          callbacksRef.current.onFatalError?.(msg);
          break;
        }
        case 'mediaInfo': {
          const parsed = parseMpvMediaInfoPayload(ev.payload, durationRef.current);
          if (parsed) {
            if (parsed.duration > 0) setDuration(parsed.duration);
            callbacksRef.current.onMediaInfo?.(parsed);
          }
          break;
        }
        case 'tracks': {
          const parsed = parseMpvTracksPayload(ev.payload);
          setAudioTracks(parsed.audio);
          if (parsed.selectedAudioId !== undefined) {
            setSelectedAudioId(parsed.selectedAudioId);
          }
          if (isIosEmbedded) {
            setSubTracks(prev => {
              const onlineTracks = prev.filter(t => t.id >= ONLINE_SUB_ID_BASE);
              return [...parsed.sub, ...externalSubList, ...onlineTracks];
            });
            setSelectedSubId(prev => {
              // 若用户已选中外挂字幕，保持不变
              if (prev >= ONLINE_SUB_ID_BASE) return prev;
              if (prev >= IOS_EXTERNAL_SUB_ID_BASE && externalSubList.some(s => s.id === prev)) {
                return prev;
              }
              if (parsed.selectedSubId !== undefined) return parsed.selectedSubId;
              if (prev >= 0 && parsed.sub.some(s => s.id === prev)) return prev;
              return externalSubList.length > 0 ? externalSubList[0].id : -1;
            });
          } else {
            setSubTracks(prev => {
              const onlineFallbackTracks = prev.filter(t => t.id >= ONLINE_SUB_ID_BASE);
              return [...parsed.sub, ...onlineFallbackTracks];
            });
            setSelectedSubId(prev => {
              if (prev >= ONLINE_SUB_ID_BASE) return prev;
              if (parsed.selectedSubId !== undefined) return parsed.selectedSubId;
              return prev;
            });
          }
          break;
        }
        case 'subtitle': {
          const text = extractMpvString(ev.payload, ['text', 'value']) ?? '';
          setNativeSubText(text);
          break;
        }
        case 'stats': {
          if (ev.payload && typeof ev.payload === 'object') {
            const rec = ev.payload as Record<string, unknown>;
            iosNativeStatsRef.current = {
              speedBps: extractMpvNumber(rec, ['speedBps']) ?? undefined,
              displayFps: extractMpvNumber(rec, ['displayFps']) ?? undefined,
              droppedFrames: extractMpvNumber(rec, ['droppedFrames']) ?? undefined,
              bufferAheadSec: extractMpvNumber(rec, ['bufferAheadSec']) ?? undefined,
              videoBitrateBps: extractMpvNumber(rec, ['videoBitrateBps']) ?? undefined,
              audioBitrateBps: extractMpvNumber(rec, ['audioBitrateBps']) ?? undefined,
              cacheIdle: extractMpvBoolean(rec, ['cacheIdle']) ?? undefined,
              engineLabel: extractMpvString(rec, ['engineLabel']) ?? undefined,
              hardwareDecode: extractMpvBoolean(rec, ['hardwareDecode']) ?? undefined,
            };
          }
          break;
        }
      }
    });

    const startEmbedded = async () => {
      try {
        const useIntroSkip = resumeTimeRef.current <= 3 && introSkipSec > 3;
        const startSec =
          resumeTimeRef.current > 3
            ? resumeTimeRef.current
            : useIntroSkip
              ? introSkipSec
              : undefined;
        soughtInitialRef.current = true;

        const subList = subs
          .map(s => ({ name: s.name || '字幕', url: s.url || s.proxyUrl }))
          .filter(s => Boolean(s.url));

        await nativePlayer.load({
          url: targetUrl,
          ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
          ...(startSec !== undefined ? { startSec } : {}),
          ...(title ? { title } : {}),
          ...(!isIosEmbedded && subList.length > 0 ? { subs: subList } : {}),
        });
        if (disposed) return;

        if (useIntroSkip) {
          showToast(`已自动跳过片头 (${formatDuration(introSkipSec)})`, 2600);
        }

        await Promise.allSettled([
          nativePlayer.setVolume(volumeRef.current),
          nativePlayer.setMuted(mutedRef.current),
          nativePlayer.setRate(playbackRateRef.current),
          nativePlayer.setFitMode(fitModeRef.current),
        ]);
      } catch (err) {
        if (!disposed) {
          setLoading(false);
          callbacksRef.current.onFatalError?.(
            `${isIosEmbedded ? '视频播放' : 'libmpv '}启动失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    };

    void startEmbedded();

    return () => {
      disposed = true;
      try {
        unsub();
      } catch {
        // ignore
      }
      void nativePlayer.stop().catch(() => {});
    };
  }, [engine, url, rawUrl, headers, title, subs, introSkipSec, reportTime, showToast]);

  // 非 native 引擎（iOS 内嵌、WASM、以及桌面端 libmpv 网页层兜底/本地 blob 字幕）的外挂字幕加载与解析
  useEffect(() => {
    if (engine === 'native') return;
    let cancelled = false;
    const activeSub = subTracks.find(s => s.id === selectedSubId);
    const shouldLoadWebOverlay =
      Boolean(activeSub?.externalUrl) &&
      (engine === 'ios-native' ||
        (engine === 'wasm' && selectedSubId >= ONLINE_SUB_ID_BASE) ||
        (engine === 'mpv' && selectedSubId >= ONLINE_SUB_ID_BASE));
    if (!shouldLoadWebOverlay || !activeSub?.externalUrl) {
      setParsedCues([]);
      return;
    }
    void fetch(activeSub.externalUrl)
      .then(r => (r.ok ? r.text() : ''))
      .then(text => {
        if (!cancelled) {
          setParsedCues(text ? parseSubtitleText(text) : []);
        }
      })
      .catch(() => {
        if (!cancelled) setParsedCues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [engine, selectedSubId, subTracks]);

  // 切源/切引擎时重置动态挂载记录
  useEffect(() => {
    mountedOnlineSubUrlsRef.current.clear();
  }, [engine, url]);

  // 运行时动态挂载在线/本地搜索到的外挂字幕（零断流、不重启播放器）
  useEffect(() => {
    if (!extraSubs.length) return;
    const mounted = mountedOnlineSubUrlsRef.current;

    const mountOne = (sub: SubtitleTrack) => {
      const subUrl = (sub.proxyUrl || sub.url || '').trim();
      if (!subUrl || mounted.has(subUrl)) return;
      mounted.add(subUrl);

      const label = sub.name || '在线字幕';
      const assFlag = isAssSubtitle(sub);

      if (engine === 'mpv') {
        const embedded = getEmbeddedNativePlayer();
        const isBlob = /^blob:/i.test(subUrl);
        if (embedded && typeof embedded.api.addSub === 'function' && !isBlob) {
          const absUrl = new URL(subUrl, window.location.origin).toString();
          setParsedCues([]);
          void embedded.api
            .addSub(absUrl, label)
            .then(() => {
              showToast(`已挂载字幕：${label}`, 2400);
            })
            .catch(() => {
              // 若旧版桌面壳尚未支持 mpv_add_sub，静默回退到透明 WebView 网页字幕层渲染
              const fallbackId = ONLINE_SUB_ID_BASE + ++onlineSubSeqRef.current;
              setSubTracks(prev =>
                prev.some(t => t.externalUrl === subUrl)
                  ? prev
                  : [...prev, { id: fallbackId, label, lang: sub.lang, external: true, externalUrl: subUrl, isAss: assFlag }],
              );
              setSelectedSubId(fallbackId);
              void embedded.api.selectSub(-1).catch(() => {});
              showToast(`已挂载字幕：${label}`, 2400);
            });
          return;
        }
        // 本地 blob 文件或旧版桌面端：走透明 WebView2 顶层字幕叠加，关闭 libmpv 内封字幕避免重影
        const fallbackId = ONLINE_SUB_ID_BASE + ++onlineSubSeqRef.current;
        setSubTracks(prev =>
          prev.some(t => t.externalUrl === subUrl)
            ? prev
            : [...prev, { id: fallbackId, label, lang: sub.lang, external: true, externalUrl: subUrl, isAss: assFlag }],
        );
        setSelectedSubId(fallbackId);
        void embedded?.api.selectSub(-1).catch(() => {});
        showToast(`已挂载字幕：${label}`, 2400);
        return;
      }

      const nextId = ONLINE_SUB_ID_BASE + ++onlineSubSeqRef.current;
      setSubTracks(prev =>
        prev.some(t => t.externalUrl === subUrl)
          ? prev
          : [...prev, { id: nextId, label, lang: sub.lang, external: true, externalUrl: subUrl, isAss: assFlag }],
      );
      setSelectedSubId(nextId);
      if (engine === 'ios-native') {
        setNativeSubText('');
        void getEmbeddedNativePlayer()?.api.selectSub(-1).catch(() => {});
      } else if (engine === 'wasm') {
        avPlayerRef.current?.setSubtitleEnable(false);
      }
      showToast(`已挂载字幕：${label}`, 2400);
    };

    for (const sub of extraSubs) {
      mountOne(sub);
    }
  }, [extraSubs, engine, url, showToast]);

  // 将当前可用字幕轨道（含影片内封轨道与外挂轨道）实时同步给父页面（PlayPage / 字幕弹窗）
  useEffect(() => {
    callbacksRef.current.onSubtitleTracksChange?.(subTracks, selectedSubId);
  }, [subTracks, selectedSubId]);

  const applySubTrackSelection = useCallback(
    (trackId: number) => {
      if (trackId < 0) {
        setSelectedSubId(-1);
        setParsedCues([]);
        if (isEmbeddedNativeEngine(engine)) {
          setNativeSubText('');
          void getEmbeddedNativePlayer()?.api.selectSub(-1).catch(() => {});
        } else if (engine === 'wasm') {
          avPlayerRef.current?.setSubtitleEnable(false);
        }
        return;
      }
      setSelectedSubId(trackId);
      if (engine === 'ios-native') {
        if (trackId >= IOS_EXTERNAL_SUB_ID_BASE) {
          setNativeSubText('');
          void getEmbeddedNativePlayer()?.api.selectSub(-1).catch(() => {});
        } else {
          void getEmbeddedNativePlayer()?.api.selectSub(trackId).catch(() => {});
        }
      } else if (engine === 'mpv') {
        if (trackId >= ONLINE_SUB_ID_BASE) {
          void getEmbeddedNativePlayer()?.api.selectSub(-1).catch(() => {});
        } else {
          setParsedCues([]);
          void getEmbeddedNativePlayer()?.api.selectSub(trackId).catch(() => {});
        }
      } else if (engine === 'wasm') {
        if (trackId >= ONLINE_SUB_ID_BASE) {
          avPlayerRef.current?.setSubtitleEnable(false);
        } else {
          setParsedCues([]);
          avPlayerRef.current?.setSubtitleEnable(true);
          void avPlayerRef.current?.selectSubtitle(trackId).catch(() => {});
        }
      }
    },
    [engine],
  );

  // 响应父页面（如字幕管理弹窗）直接切换内封/外挂轨道请求
  useEffect(() => {
    if (!subSelectRequest) return;
    applySubTrackSelection(subSelectRequest.id);
  }, [subSelectRequest, applySubTrackSelection]);

  // 当用户在字幕弹窗中切换已挂载的在线字幕时同步选中
  useEffect(() => {
    if (!preferredExtraSubUrl) return;
    const hit = subTracks.find(t => t.externalUrl === preferredExtraSubUrl);
    if (hit && hit.id !== selectedSubId) {
      applySubTrackSelection(hit.id);
    }
  }, [preferredExtraSubUrl, subTracks, selectedSubId, applySubTrackSelection]);

  // 实时播放状态采样器（每秒采集拉流速度、前方缓冲、帧率与丢帧，并生成瓶颈诊断）
  useEffect(() => {
    if (!url) return;
    hlsSpeedSampleRef.current = null;
    mpegtsSpeedSampleRef.current = null;
    hlsBitrateBpsRef.current = null;
    setTelemetry(null);

    let lastTickMs = performance.now();
    let prevBufEnd: number | null = null;
    let prevCurTime: number | null = null;
    let prevDecodedBytes: number | null = null;
    let prevTotalFrames: number | null = null;
    let prevDroppedFrames: number | null = null;
    let prevWasmReceiveBytes: number | null = null;
    let smoothedSpeedBps: number | null = null;
    let inferredAvgBitrateBps: number | null = null;
    let stallStartMs: number | null = null;
    let history: number[] = [];

    const sampleOnce = () => {
      const now = performance.now();
      const dt = Math.max(0.25, (now - lastTickMs) / 1000);
      lastTickMs = now;

      let isLoading = loadingRef.current;
      const isPaused = pausedRef.current;
      if (engine === 'native') {
        const video = videoRef.current;
        if (
          video &&
          isLoading &&
          !video.paused &&
          !video.ended &&
          prevCurTime !== null &&
          (video.currentTime || 0) > prevCurTime + 0.15
        ) {
          isLoading = false;
          setLoading(false);
        }
      }
      if (isLoading) {
        if (stallStartMs === null) stallStartMs = now;
      } else {
        stallStartMs = null;
      }
      const stallDurationSec = stallStartMs !== null ? (now - stallStartMs) / 1000 : 0;

      const durSec = durationRef.current;
      const fSize = fileSizeBytesRef.current;
      const srcFps = sourceFpsRef.current && sourceFpsRef.current > 0 ? sourceFpsRef.current : null;

      const rawFileBitrateBps =
        fSize && fSize > 0 && durSec > 10 ? fSize / durSec : null;
      // 防御 MKV/分片流在 duration 尚未完整探测时（如 2.4GB 文件暂时读出 44s 时长）把均码率算爆到几十 MB/s
      const saneFileBitrateBps =
        rawFileBitrateBps !== null && rawFileBitrateBps <= 40 * 1024 * 1024
          ? rawFileBitrateBps
          : null;
      let avgBitrateBps: number | null =
        saneFileBitrateBps ?? (hlsBitrateBpsRef.current || inferredAvgBitrateBps);

      let rawSpeedBps: number | null = null;
      let speedSource: TelemetrySpeedSource = 'none';
      let speedEstimated = false;
      let bufferIdleFull = false;
      let bufferAheadSec = 0;
      let currentFps: number | null = null;
      let totalFrames = prevTotalFrames ?? 0;
      let droppedFrames = prevDroppedFrames ?? 0;
      let recentDropRate = 0;
      let networkStateLabel = isLoading ? '拉流等待中' : '播放中';

      if (engine === 'native') {
        const video = videoRef.current;
        if (video) {
          const curTime = video.currentTime || 0;
          const activeBufEnd = getVideoActiveBufferEnd(video);
          bufferAheadSec = Math.max(0, activeBufEnd - curTime);
          if (video.buffered.length > 0 && Math.abs(activeBufEnd - bufferedEndRef.current) > 0.25) {
            setBufferedEnd(activeBufEnd);
          }

          if (video.networkState === 0) {
            networkStateLabel = '初始化连接';
          } else if (video.networkState === 1) {
            networkStateLabel = bufferAheadSec >= 12 ? '缓冲充足' : '连接空闲';
          } else if (video.networkState === 2) {
            networkStateLabel = isLoading ? '网络拉流等待' : '正在缓冲';
          } else if (video.networkState === 3) {
            networkStateLabel = '无可用媒体源';
          }

          bufferIdleFull = video.networkState === 1 && bufferAheadSec >= 12 && !isLoading;

          const extVideo = video as HTMLVideoElement & {
            webkitVideoDecodedByteCount?: number;
            webkitAudioDecodedByteCount?: number;
          };
          const vBytes = extVideo.webkitVideoDecodedByteCount;
          const aBytes = extVideo.webkitAudioDecodedByteCount;
          let decodedRateBps: number | null = null;
          if (typeof vBytes === 'number' || typeof aBytes === 'number') {
            const totalDec = (vBytes || 0) + (aBytes || 0);
            if (prevDecodedBytes !== null && totalDec >= prevDecodedBytes) {
              const dDec = totalDec - prevDecodedBytes;
              decodedRateBps = dDec / dt;
              if (
                prevCurTime !== null &&
                !isPaused &&
                !isLoading &&
                curTime - prevCurTime >= 0.35 &&
                curTime - prevCurTime <= 3.0 &&
                dDec > 0
              ) {
                const instAvg = dDec / (curTime - prevCurTime);
                inferredAvgBitrateBps =
                  inferredAvgBitrateBps === null
                    ? instAvg
                    : inferredAvgBitrateBps * 0.75 + instAvg * 0.25;
                if (!avgBitrateBps) avgBitrateBps = inferredAvgBitrateBps;
              }
            }
            prevDecodedBytes = totalDec;
          }

          if (hlsRef.current) {
            const hlsSample = hlsSpeedSampleRef.current;
            if (hlsSample && now - hlsSample.at <= 6000) {
              rawSpeedBps = hlsSample.bps;
              speedSource = 'hls';
              speedEstimated = false;
            } else if (!bufferIdleFull && hlsRef.current.bandwidthEstimate > 0) {
              rawSpeedBps = hlsRef.current.bandwidthEstimate / 8;
              speedSource = 'hls';
              speedEstimated = false;
            }
          } else if (mpegtsRef.current) {
            const tsSample = mpegtsSpeedSampleRef.current;
            if (tsSample && now - tsSample.at <= 5000) {
              rawSpeedBps = tsSample.bps;
              speedSource = 'mpegts';
              speedEstimated = false;
            }
          } else {
            const seekJumped = prevCurTime !== null && Math.abs(curTime - prevCurTime) > 3.5;
            if (!seekJumped && prevBufEnd !== null) {
              const dBufEnd = activeBufEnd - prevBufEnd;
              if (dBufEnd > 0.02 && dBufEnd < 180 && avgBitrateBps && avgBitrateBps > 0) {
                rawSpeedBps = (dBufEnd / dt) * avgBitrateBps;
                speedSource = 'buffered';
                speedEstimated = true;
              } else if (
                dBufEnd <= 0.02 &&
                !bufferIdleFull &&
                (isLoading || video.networkState === 2)
              ) {
                rawSpeedBps = 0;
                speedSource = 'buffered';
                speedEstimated = true;
              }
            }
            if (
              rawSpeedBps === null &&
              decodedRateBps !== null &&
              !isPaused &&
              !isLoading &&
              !bufferIdleFull
            ) {
              rawSpeedBps = decodedRateBps;
              speedSource = 'decoded';
              speedEstimated = true;
            }
          }

          prevBufEnd = activeBufEnd;
          prevCurTime = curTime;

          const quality = video.getVideoPlaybackQuality?.();
          if (quality) {
            totalFrames = quality.totalVideoFrames;
            droppedFrames = quality.droppedVideoFrames;
            if (prevTotalFrames !== null && totalFrames >= prevTotalFrames) {
              const dTotal = totalFrames - prevTotalFrames;
              const dDrop = Math.max(0, droppedFrames - (prevDroppedFrames ?? droppedFrames));
              if (!isPaused && !isLoading && dTotal > 0) {
                currentFps = Math.max(0, dTotal - dDrop) / dt;
                recentDropRate = dDrop / dTotal;
              }
            }
            prevTotalFrames = totalFrames;
            prevDroppedFrames = droppedFrames;
          }
        }
      } else if (engine === 'wasm') {
        networkStateLabel = isLoading ? 'AVPlayer 拉流缓冲' : 'AVPlayer 播放中';
        try {
          const stats = avPlayerRef.current?.getStats();
          if (stats) {
            const recv = Number(stats.bufferReceiveBytes ?? 0);
            if (prevWasmReceiveBytes !== null && recv >= prevWasmReceiveBytes) {
              rawSpeedBps = (recv - prevWasmReceiveBytes) / dt;
              speedSource = 'wasm';
              speedEstimated = false;
            } else if (Number(stats.bandwidth ?? 0) > 0) {
              rawSpeedBps = Number(stats.bandwidth);
              speedSource = 'wasm';
              speedEstimated = false;
            }
            prevWasmReceiveBytes = recv;

            const vRate = Number(stats.videoBitrate ?? 0);
            const aRate = Number(stats.audioBitrate ?? 0);
            if (!avgBitrateBps && vRate + aRate > 0) {
              avgBitrateBps = (vRate + aRate) / 8;
            }

            const renderFps = Number(stats.videoRenderFramerate ?? 0);
            if (renderFps > 0) currentFps = renderFps;
            const rendered = Number(stats.videoFrameRenderCount ?? 0);
            const dropped = Number(stats.videoFrameDropCount ?? 0);
            totalFrames = rendered + dropped;
            droppedFrames = dropped;
            if (prevTotalFrames !== null && totalFrames >= prevTotalFrames) {
              const dTotal = totalFrames - prevTotalFrames;
              const dDrop = Math.max(0, droppedFrames - (prevDroppedFrames ?? droppedFrames));
              if (dTotal > 0) recentDropRate = dDrop / dTotal;
            }
            prevTotalFrames = totalFrames;
            prevDroppedFrames = droppedFrames;

            const lastDts = Number(stats.lastVideoMuxDts ?? 0);
            const curPts = Number(stats.videoCurrentTime ?? 0);
            if (lastDts > curPts && lastDts - curPts < 300_000) {
              bufferAheadSec = (lastDts - curPts) / 1000;
            } else if (Number(stats.videoPacketQueueLength ?? 0) > 0) {
              bufferAheadSec = Number(stats.videoPacketQueueLength) / (srcFps || 30);
            }
          }
        } catch {
          // ignore transient avplayer stats read errors during teardown
        }
      }
      let decodeLabelOverride: string | undefined;
      if (engine === 'mpv') {
        const curTime = currentTimeRef.current;
        const bufEnd = bufferedEndRef.current;
        const st = iosNativeStatsRef.current;
        bufferAheadSec =
          st?.bufferAheadSec !== undefined ? Math.max(0, st.bufferAheadSec) : Math.max(0, bufEnd - curTime);
        if (st?.displayFps !== undefined && st.displayFps >= 1) {
          currentFps = st.displayFps;
        }
        if (st?.droppedFrames !== undefined && st.droppedFrames >= 0) {
          droppedFrames = st.droppedFrames;
        }
        if (!avgBitrateBps && st && ((st.videoBitrateBps ?? 0) > 0 || (st.audioBitrateBps ?? 0) > 0)) {
          avgBitrateBps = (st.videoBitrateBps ?? 0) + (st.audioBitrateBps ?? 0);
        }
        if (st?.speedBps !== undefined && st.speedBps >= 0) {
          rawSpeedBps = st.speedBps;
          speedSource = 'mpv';
          speedEstimated = false;
          if ((st.cacheIdle || st.speedBps === 0) && !isLoading && bufferAheadSec >= 12) {
            bufferIdleFull = true;
          }
        } else {
          const seekJumped = prevCurTime !== null && Math.abs(curTime - prevCurTime) > 3.5;
          if (!seekJumped && prevBufEnd !== null && avgBitrateBps && avgBitrateBps > 0) {
            const dBufEnd = bufEnd - prevBufEnd;
            if (dBufEnd > 0.02 && dBufEnd < 180) {
              rawSpeedBps = (dBufEnd / dt) * avgBitrateBps;
              speedSource = 'mpv';
              speedEstimated = true;
            } else if (dBufEnd <= 0.02 && isLoading) {
              rawSpeedBps = 0;
              speedSource = 'mpv';
              speedEstimated = true;
            }
          }
        }
        networkStateLabel = isLoading
          ? 'libmpv 缓冲中'
          : bufferIdleFull || bufferAheadSec >= 12
            ? '缓冲充足'
            : 'libmpv 直连中';
        prevBufEnd = bufEnd;
        prevCurTime = curTime;
      } else if (engine === 'ios-native') {
        const curTime = currentTimeRef.current;
        const bufEnd = bufferedEndRef.current;
        const st = iosNativeStatsRef.current;
        bufferAheadSec =
          st?.bufferAheadSec !== undefined ? Math.max(0, st.bufferAheadSec) : Math.max(0, bufEnd - curTime);
        decodeLabelOverride = st?.engineLabel;
        if (st?.displayFps !== undefined && st.displayFps >= 1) {
          currentFps = st.displayFps;
        }
        if (st?.droppedFrames !== undefined && st.droppedFrames >= 0) {
          droppedFrames = st.droppedFrames;
        }
        if (st?.speedBps !== undefined && st.speedBps >= 0) {
          rawSpeedBps = st.speedBps;
          speedSource = 'ios-native';
          speedEstimated = false;
          if (st.speedBps === 0 && !isLoading && bufferAheadSec >= 12) {
            bufferIdleFull = true;
          }
        }
        networkStateLabel = isLoading ? '缓冲中' : bufferAheadSec >= 12 ? '缓冲充足' : '硬解直连中';
        prevBufEnd = bufEnd;
        prevCurTime = curTime;
      }

      if (bufferIdleFull) {
        smoothedSpeedBps = null;
      } else if (rawSpeedBps !== null && Number.isFinite(rawSpeedBps)) {
        smoothedSpeedBps =
          smoothedSpeedBps === null ? rawSpeedBps : smoothedSpeedBps * 0.45 + rawSpeedBps * 0.55;
        history = [...history.slice(-14), smoothedSpeedBps];
      }

      const snapshot = evaluateTelemetry({
        engine,
        quark: quarkCloud ? 'cloud' : qualityControl ? 'original' : undefined,
        speedBps: smoothedSpeedBps,
        speedSource,
        speedEstimated,
        bufferIdleFull,
        bufferAheadSec,
        avgBitrateBps,
        currentFps,
        sourceFps: srcFps,
        totalFrames,
        droppedFrames,
        recentDropRate,
        loading: isLoading,
        paused: isPaused,
        stallDurationSec,
        networkStateLabel,
        decodeLabelOverride,
        speedHistoryBps: history,
      });

      setTelemetry(snapshot);
      callbacksRef.current.onTelemetry?.(snapshot);
    };

    const timer = window.setInterval(sampleOnce, 1000);
    return () => window.clearInterval(timer);
  }, [engine, url]);

  // 内嵌原生引擎（Windows libmpv / iOS 双内核）窗口几何位置与可见性同步
  // 将「离开引擎/卸载时隐藏底层窗口」与「布局模式/尺寸变化时同步坐标」拆开，
  // 避免窗口内全屏拖动窗口宽高或切换全屏/小窗时触发 cleanup -> visible:false 造成剧烈闪屏。
  const embeddedNativeActive = isEmbeddedNativeEngine(engine);
  const embeddedBoundsMetaRef = useRef({
    isWebFullscreen,
    isFullscreen,
    pipMode,
    rotationDeg: webFs.rotationDeg,
  });
  embeddedBoundsMetaRef.current = {
    isWebFullscreen,
    isFullscreen,
    pipMode,
    rotationDeg: webFs.rotationDeg,
  };
  const embeddedLastBoundsRef = useRef<EmbeddedNativePlayerBounds | null>(null);
  const embeddedPushBoundsRef = useRef<((forceHide?: boolean) => void) | null>(null);

  // 仅当离开内嵌原生引擎或组件卸载时隐藏底层原生视频窗口
  useEffect(() => {
    if (!embeddedNativeActive) return;
    return () => {
      embeddedLastBoundsRef.current = null;
      const embedded = getEmbeddedNativePlayer();
      if (!embedded) return;
      void embedded.api
        .setBounds({
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          dpr: window.devicePixelRatio || 1,
          visible: false,
          isFixed: false,
          rotationDeg: 0,
        })
        .catch(() => {});
    };
  }, [embeddedNativeActive]);

  // 常驻 ResizeObserver / resize / scroll / visibility 监听，不随窗口尺寸状态重建
  useEffect(() => {
    if (!embeddedNativeActive) return;
    const embedded = getEmbeddedNativePlayer();
    const targetEl =
      pipMode === 'desktop-mini' ? (mediaHostRef.current ?? stageRef.current) : stageRef.current;
    if (!embedded || !targetEl) return;

    let rafId = 0;

    const pushBounds = (forceHide = false) => {
      const dpr = window.devicePixelRatio || 1;
      const rect = targetEl.getBoundingClientRect();
      const visible = !forceHide && !document.hidden && rect.width > 0 && rect.height > 0;
      const meta = embeddedBoundsMetaRef.current;
      const isFixed =
        (meta.isWebFullscreen && !meta.isFullscreen) || meta.pipMode === 'desktop-mini';
      const rotationDeg = meta.isWebFullscreen && !meta.isFullscreen ? meta.rotationDeg : 0;
      const next: EmbeddedNativePlayerBounds = visible
        ? {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            dpr,
            visible: true,
            isFixed,
            rotationDeg,
          }
        : {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            dpr,
            visible: false,
            isFixed: false,
            rotationDeg: 0,
          };

      const prev = embeddedLastBoundsRef.current;
      if (
        prev &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.width === next.width &&
        prev.height === next.height &&
        prev.dpr === next.dpr &&
        prev.visible === next.visible &&
        prev.isFixed === next.isFixed &&
        prev.rotationDeg === next.rotationDeg
      ) {
        return;
      }
      embeddedLastBoundsRef.current = next;
      void embedded.api.setBounds(next).catch(() => {});
    };

    embeddedPushBoundsRef.current = pushBounds;

    const scheduleSync = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        pushBounds(false);
      });
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleSync) : null;
    ro?.observe(targetEl);
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('orientationchange', scheduleSync, { passive: true });
    window.visualViewport?.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('scroll', scheduleSync, { passive: true, capture: true });
    const onVisibility = () => pushBounds(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);

    pushBounds(false);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (embeddedPushBoundsRef.current === pushBounds) {
        embeddedPushBoundsRef.current = null;
      }
      ro?.disconnect();
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('orientationchange', scheduleSync);
      window.visualViewport?.removeEventListener('resize', scheduleSync);
      window.removeEventListener('scroll', scheduleSync, true);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [embeddedNativeActive, pipMode]);

  // 全屏/旋转/桌面小窗模式切换时立即对齐并在过渡动画结束后补一次精准对齐（不触发隐藏闪烁）
  useEffect(() => {
    if (!embeddedNativeActive) return;
    embeddedPushBoundsRef.current?.(false);
    const settleTimer = window.setTimeout(() => {
      embeddedPushBoundsRef.current?.(false);
    }, 260);
    return () => {
      window.clearTimeout(settleTimer);
    };
  }, [
    embeddedNativeActive,
    pipMode,
    isWebFullscreen,
    isFullscreen,
    webFs.rotationDeg,
    webFs.entered,
  ]);

  // 统一弹幕 Canvas 渲染层（原生、WASM 与内嵌播放器共用）
  const danmakuEnabled = danmakuSettings?.enabled ?? true;
  const sortedDanmaku = useMemo(
    () => danmakuEnabled ? orderedDanmaku(danmaku) : EMPTY_DANMAKU,
    [danmaku, danmakuEnabled],
  );
  const danmakuSettingsRef = useRef(danmakuSettings);
  danmakuSettingsRef.current = danmakuSettings;

  useEffect(() => {
    const canvas = danmakuCanvasRef.current;
    if (!canvas) return;
    if (!sortedDanmaku.length) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const sprites = new DanmakuSprites(canvas.ownerDocument);
    const active: ActiveDanmaku[] = [];
    const occupied: boolean[] = [];
    const video = videoRef.current;
    let nextIdx = 0;
    let lastSec = -1;
    let reportedSec = currentTimeRef.current;
    let waiting = false;
    let rafId = 0;
    let rafOwnerWin: Window = window;
    let lastFrameAt = performance.now();
    let width = 0;
    let height = 0;
    let dpr = 1;
    let fontSize = 0;
    let lineHeight = 0;
    let topOffset = 0;
    let maxTracks = 0;
    let durationSec = 0;
    let opacity = 0;
    let paintedHeight = 0;

    const getHostWindow = () => {
      const pipWin = pipWindowRef.current;
      return pipWin && !pipWin.closed ? pipWin : canvas.ownerDocument.defaultView || window;
    };
    const getTime = () =>
      engineRef.current === 'native' && video && Number.isFinite(video.currentTime)
        ? video.currentTime
        : reportedSec;

    const clearPaint = () => {
      if (paintedHeight) ctx.clearRect(0, 0, width, paintedHeight);
      paintedHeight = 0;
      danmakuVisibleRef.current = false;
    };

    const resetAt = (sec: number) => {
      clearPaint();
      active.length = 0;
      sprites.clear();
      nextIdx = danmakuIndexAt(sortedDanmaku, sec);
      lastSec = sec;
    };

    const syncSize = () => {
      const oldWidth = width;
      const oldFontSize = fontSize;
      const oldDpr = dpr;
      const oldOpacity = opacity;
      // CSS 横屏旋转时优先取未旋转的局部尺寸。
      width = canvas.clientWidth || canvas.getBoundingClientRect().width;
      height = canvas.clientHeight || canvas.getBoundingClientRect().height;
      dpr = Math.min(getHostWindow().devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(width * dpr));
      const h = Math.max(1, Math.floor(height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        paintedHeight = 0;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const s = danmakuSettingsRef.current;
      const baseSize = width < 420 ? 12 : width < 560 ? 14 : width < 640 ? 15 : 20;
      fontSize = Math.max(11, Math.min(28, Math.round(((s?.fontSize ?? 22) / 22) * baseSize)));
      lineHeight = fontSize + (width < 560 ? 5 : 7);
      topOffset = width < 560 ? 8 : width < 640 ? 24 : 38;
      const area = s?.area ?? 50;
      const effectiveArea = width < 560 ? Math.min(area, 65) : area;
      maxTracks = Math.max(2, Math.floor(((height * effectiveArea) / 100 - topOffset) / lineHeight));
      durationSec = Math.max(4.5, 13 - (s?.speed ?? 7) * 0.7);
      opacity = s?.opacity ?? 0.85;
      ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';

      const repaint = oldFontSize !== fontSize || oldDpr !== dpr || oldOpacity !== opacity;
      if (repaint) sprites.clear();
      for (const d of active) {
        if (repaint) d.sprite = undefined;
        if (oldWidth !== width || oldFontSize !== fontSize) {
          const progress = (oldWidth + 8 - d.x) / (oldWidth + d.width + 16);
          if (oldFontSize !== fontSize) d.width = ctx.measureText(d.text).width;
          d.x = width + 8 - progress * (width + d.width + 16);
        }
        d.speedPx = (width + d.width + 16) / durationSec;
      }
    };

    const dispatch = (sec: number) => {
      if (nextIdx >= sortedDanmaku.length || sortedDanmaku[nextIdx].time > sec) return;
      occupied.length = maxTracks;
      occupied.fill(false);
      for (const d of active) {
        if (d.track < maxTracks && d.x + d.width > width - 24) occupied[d.track] = true;
      }
      let track = 0;
      while (nextIdx < sortedDanmaku.length && sortedDanmaku[nextIdx].time <= sec) {
        while (track < maxTracks && occupied[track]) track++;
        if (track >= maxTracks) {
          nextIdx = danmakuIndexAt(sortedDanmaku, sec, true);
          break;
        }
        const item = sortedDanmaku[nextIdx++];
        if (item.time < sec - 1.2) {
          nextIdx = danmakuIndexAt(sortedDanmaku, sec - 1.2);
          continue;
        }
        const textW = ctx.measureText(item.text).width;
        active.push({
          text: item.text,
          color: item.color || '#ffffff',
          track: track++,
          x: width + 8,
          width: textW,
          speedPx: (width + textW + 16) / durationSec,
        });
      }
    };

    const paintText = (target: CanvasRenderingContext2D, d: ActiveDanmaku, x: number, y: number) => {
      target.globalAlpha = opacity;
      target.strokeText(d.text, x, y);
      target.fillStyle = d.color;
      target.fillText(d.text, x, y);
      target.globalAlpha = 1;
    };

    const drawFrame = (dt: number) => {
      if (width <= 80 || height <= 60) return;
      const sec = getTime();
      if (lastSec < 0 || sec < lastSec - 0.5 || sec > lastSec + 2.5) resetAt(sec);
      lastSec = sec;
      if (!pausedRef.current && !loadingRef.current) dispatch(sec);
      clearPaint();
      if (!active.length) return;
      let count = 0;
      for (const d of active) {
        d.x -= d.speedPx * dt * playbackRateRef.current;
        if (d.x + d.width < -16 || d.track >= maxTracks) {
          sprites.release(d.sprite);
          continue;
        }
        const y = topOffset + d.track * lineHeight;
        if (d.sprite === undefined) {
          const target = sprites.take(d.width, fontSize, dpr);
          if (target) {
            target.font = ctx.font;
            target.textBaseline = 'top';
            target.lineJoin = 'round';
            target.lineWidth = ctx.lineWidth;
            target.strokeStyle = ctx.strokeStyle;
            paintText(target, d, 0, 0);
          }
          d.sprite = target?.canvas ?? null;
        }
        if (d.sprite) sprites.draw(ctx, d.sprite, d.x, y, dpr);
        else paintText(ctx, d, d.x, y);
        paintedHeight = Math.max(paintedHeight, y + fontSize + 12);
        active[count++] = d;
      }
      active.length = count;
      danmakuVisibleRef.current = count > 0;
      if (!count) sprites.clear();
    };

    const stop = () => {
      if (rafId && !rafOwnerWin.closed) rafOwnerWin.cancelAnimationFrame(rafId);
      rafId = 0;
    };
    const blocked = () =>
      pausedRef.current || loadingRef.current || (waiting && engineRef.current === 'native') ||
      (!pipActiveRef.current && document.hidden) || width <= 80 || height <= 60;

    // 空档期由播放器已有的进度事件唤醒。原生 video 在下一条到来前短暂切回逐帧对时。
    const needsFrame = (sec: number) => active.length > 0 || (
      nextIdx < sortedDanmaku.length &&
      sortedDanmaku[nextIdx].time <= sec + (engineRef.current === 'native' ? 0.35 * playbackRateRef.current : 0)
    );
    const tick = () => {
      rafId = 0;
      if (blocked()) return;
      const now = performance.now();
      const previous = lastSec;
      drawFrame(Math.min(0.05, Math.max(0, (now - lastFrameAt) / 1000)));
      lastFrameAt = now;
      if (active.length || (lastSec !== previous && needsFrame(lastSec))) {
        rafId = rafOwnerWin.requestAnimationFrame(tick);
      }
    };
    const start = (sec: number) => {
      if (rafId || blocked() || !needsFrame(sec)) return;
      lastFrameAt = performance.now();
      rafOwnerWin = getHostWindow();
      rafId = rafOwnerWin.requestAnimationFrame(tick);
    };
    danmakuTimeRef.current = (sec, seeking) => {
      reportedSec = sec;
      if (seeking || lastSec < 0 || sec < lastSec - 0.5 || sec > lastSec + 2.5) resetAt(sec);
      if (!active.length) lastSec = sec;
      start(sec);
    };
    danmakuStepRef.current = () => {
      if (blocked() || (rafId && !document.hidden) || !needsFrame(getTime())) return;
      const now = performance.now();
      drawFrame(Math.min(0.06, Math.max(0, (now - lastFrameAt) / 1000)));
      lastFrameAt = now;
    };

    const resync = () => {
      stop();
      syncSize();
      drawFrame(0);
      start(getTime());
    };
    danmakuResyncRef.current = resync;
    const onWaiting = () => {
      if (engineRef.current !== 'native') return;
      waiting = true;
      stop();
    };
    const onPlaying = () => {
      waiting = false;
      start(getTime());
    };
    const onSeeking = () => {
      if (engineRef.current !== 'native') return;
      danmakuTimeRef.current?.(getTime(), true);
    };
    const onVisibility = () => {
      if (document.hidden && !pipActiveRef.current) stop();
      else resync();
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resync) : null;
    ro?.observe(canvas);
    video?.addEventListener('waiting', onWaiting);
    video?.addEventListener('playing', onPlaying);
    video?.addEventListener('seeking', onSeeking);
    document.addEventListener('visibilitychange', onVisibility);
    resync();
    return () => {
      stop();
      clearPaint();
      sprites.clear();
      danmakuStepRef.current = null;
      danmakuResyncRef.current = null;
      danmakuTimeRef.current = null;
      ro?.disconnect();
      video?.removeEventListener('waiting', onWaiting);
      video?.removeEventListener('playing', onPlaying);
      video?.removeEventListener('seeking', onSeeking);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [sortedDanmaku, url]);

  useEffect(() => {
    danmakuResyncRef.current?.();
  }, [
    paused,
    loading,
    danmakuSettings?.fontSize,
    danmakuSettings?.opacity,
    danmakuSettings?.area,
    danmakuSettings?.speed,
  ]);

  // 进出画中画或调整小窗大小时同步弹幕尺寸并切换 rAF 时钟源
  useEffect(() => {
    danmakuResyncRef.current?.();
    if (!pipWindow || pipWindow.closed) return;
    const onPipResize = () => danmakuResyncRef.current?.();
    pipWindow.addEventListener('resize', onPipResize);
    return () => {
      try {
        pipWindow.removeEventListener('resize', onPipResize);
      } catch {
        // ignore
      }
    };
  }, [isPip, pipWindow]);

  // 统一播放控制方法（透明代理给 Native、WASM、桌面端 libmpv 或 iOS 内嵌硬解内核）
  const togglePlay = useCallback(() => {
    bumpControls();
    if (isEmbeddedNativeEngine(engineRef.current)) {
      const nativeApi = getEmbeddedNativePlayer()?.api;
      if (!nativeApi) return;
      if (pausedRef.current) {
        void nativeApi.play().catch(() => {});
        setPaused(false);
        triggerCenterFlash('play');
      } else {
        void nativeApi.pause().catch(() => {});
        setPaused(true);
        triggerCenterFlash('pause');
      }
      return;
    }
    if (engineRef.current === 'wasm') {
      const p = avPlayerRef.current;
      if (!p) return;
      if (pausedRef.current) {
        void p.resume().catch(() => {});
        void p.play({ audio: true, video: true, subtitle: selectedSubId >= 0 }).catch(() => {});
        setPaused(false);
        triggerCenterFlash('play');
      } else {
        void p.pause().catch(() => {});
        setPaused(true);
        triggerCenterFlash('pause');
      }
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
      triggerCenterFlash('play');
    } else {
      v.pause();
      triggerCenterFlash('pause');
    }
  }, [bumpControls, selectedSubId, triggerCenterFlash]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(0, durationRef.current > 0 ? Math.min(durationRef.current, targetSec) : targetSec);
      setCurrentTime(clamped);
      if (engineRef.current !== 'native') danmakuTimeRef.current?.(clamped, true);
      if (isEmbeddedNativeEngine(engineRef.current)) {
        void getEmbeddedNativePlayer()?.api.seek(clamped).catch(() => {});
        return;
      }
      if (engineRef.current === 'wasm') {
        const p = avPlayerRef.current;
        if (p) {
          void p.seek(BigInt(Math.floor(clamped * 1000))).catch(() => {});
        }
        return;
      }
      const v = videoRef.current;
      if (v) v.currentTime = clamped;
    },
    [],
  );

  const applyVolume = useCallback((nextVol: number) => {
    const v = Math.round(Math.max(0, Math.min(1, nextVol)) * 100) / 100;
    volumeRef.current = v;
    mutedRef.current = v === 0;
    setVolume(v);
    setMuted(v === 0);
    if (isEmbeddedNativeEngine(engineRef.current)) {
      const nativeApi = getEmbeddedNativePlayer()?.api;
      void nativeApi?.setVolume(v).catch(() => {});
      void nativeApi?.setMuted(v === 0).catch(() => {});
    } else if (engineRef.current === 'wasm') {
      avPlayerRef.current?.setVolume(v);
    } else if (videoRef.current) {
      videoRef.current.volume = v;
      videoRef.current.muted = v === 0;
    }
    return v;
  }, []);

  const toggleMute = useCallback(() => {
    const nextMuted = !mutedRef.current;
    setMuted(nextMuted);
    if (isEmbeddedNativeEngine(engineRef.current)) {
      void getEmbeddedNativePlayer()?.api.setMuted(nextMuted).catch(() => {});
    } else if (engineRef.current === 'wasm') {
      avPlayerRef.current?.setVolume(nextMuted ? 0 : volumeRef.current);
    } else if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
  }, []);

  const applyRate = useCallback((rate: number) => {
    const r = Math.max(0.5, Math.min(3, rate));
    playbackRateRef.current = r;
    setPlaybackRate(r);
    if (isEmbeddedNativeEngine(engineRef.current)) {
      void getEmbeddedNativePlayer()?.api.setRate(r).catch(() => {});
    } else if (engineRef.current === 'wasm') {
      avPlayerRef.current?.setPlaybackRate(r);
    } else if (videoRef.current) {
      videoRef.current.playbackRate = r;
    }
  }, []);

  const applyFitMode = useCallback(
    (mode: VideoFitMode) => {
      setFitMode(mode);
      if (isEmbeddedNativeEngine(engineRef.current)) {
        void getEmbeddedNativePlayer()?.api.setFitMode(mode).catch(() => {});
      } else if (engineRef.current === 'wasm') {
        avPlayerRef.current?.setRenderMode(mode === 'contain' ? 0 : 1);
      }
      const label = FIT_OPTIONS.find(o => o.value === mode)?.label ?? mode;
      showToast(`画面：${label}`, 1200);
    },
    [showToast],
  );

  const toggleWebFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      if (!webFs.active) {
        webFs.enter();
      }
      return;
    }
    webFs.toggle();
  }, [webFs]);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const orientation = (
      screen as Screen & {
        orientation?: { lock?: (mode: string) => Promise<void>; unlock?: () => void };
      }
    ).orientation;

    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      try {
        orientation?.unlock?.();
      } catch {
        // ignore
      }
      return;
    }

    // 移动端全屏：竖屏短剧优先原生竖屏全屏（不转横屏，安卓可隐藏地址栏）并平滑回退正向 100dvh 模拟全屏；横屏剧走模拟横屏全屏
    if (isMobileDevice()) {
      if (webFs.active) {
        webFs.exit();
        return;
      }
      if (portraitMode && typeof el.requestFullscreen === 'function') {
        void el
          .requestFullscreen()
          .then(() => {
            try {
              void orientation?.lock?.('portrait')?.catch?.(() => {});
            } catch {
              // ignore
            }
          })
          .catch(() => {
            webFs.enter();
          });
        return;
      }
      webFs.enter();
      return;
    }

    if (typeof el.requestFullscreen === 'function') {
      if (webFs.active) {
        webFs.exit();
      }
      void el.requestFullscreen().catch(() => {
        webFs.enter();
      });
      return;
    }
    if (webFs.active) {
      webFs.exit();
      return;
    }
    webFs.enter();
  }, [webFs, portraitMode]);

  useEffect(() => {
    const orientation = (
      screen as Screen & {
        orientation?: { unlock?: () => void };
      }
    ).orientation;
    const onFs = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (active) {
        document.documentElement.dataset.cineboxNativeFullscreen = 'true';
      } else {
        delete document.documentElement.dataset.cineboxNativeFullscreen;
      }
      if (!active) {
        try {
          orientation?.unlock?.();
        } catch {
          // ignore
        }
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      delete document.documentElement.dataset.cineboxNativeFullscreen;
    };
  }, []);

  // 模拟横屏进入/退出/重力旋转时平滑同步弹幕 Canvas 尺寸（不清空当前飞行弹幕）
  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      danmakuResyncRef.current?.();
    });
    return () => window.cancelAnimationFrame(id);
  }, [isWebFullscreen, isFullscreen, webFs.rotationDeg, webFs.viewport.width, webFs.viewport.height]);

  // Media Session API：支持锁屏/通知栏/耳机切集与快进退
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      if (typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({
          title: title || 'CineBox',
          artist: 'CineBox',
          ...(poster ? { artwork: [{ src: poster, sizes: '512x512', type: 'image/jpeg' }] } : {}),
        });
      }
      ms.setActionHandler('play', () => {
        if (pausedRef.current) togglePlay();
      });
      ms.setActionHandler('pause', () => {
        if (!pausedRef.current) togglePlay();
      });
      ms.setActionHandler('seekbackward', details => {
        seekTo(currentTimeRef.current - (details.seekOffset || 10));
      });
      ms.setActionHandler('seekforward', details => {
        seekTo(currentTimeRef.current + (details.seekOffset || 10));
      });
      ms.setActionHandler('seekto', details => {
        if (typeof details.seekTime === 'number') seekTo(details.seekTime);
      });
      ms.setActionHandler('previoustrack', callbacksRef.current.onPrevEpisode ? () => callbacksRef.current.onPrevEpisode?.() : null);
      ms.setActionHandler('nexttrack', callbacksRef.current.onNextEpisode ? () => callbacksRef.current.onNextEpisode?.() : null);
    } catch {
      // ignore unsupported mediaSession actions
    }
    return () => {
      try {
        ms.setActionHandler('play', null);
        ms.setActionHandler('pause', null);
        ms.setActionHandler('seekbackward', null);
        ms.setActionHandler('seekforward', null);
        ms.setActionHandler('seekto', null);
        ms.setActionHandler('previoustrack', null);
        ms.setActionHandler('nexttrack', null);
      } catch {
        // ignore
      }
    };
  }, [title, poster, togglePlay, seekTo]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = paused ? 'paused' : 'playing';
    } catch {
      // ignore
    }
  }, [paused]);

  // Screen Wake Lock API：WASM 画布播放时防止移动设备自动熄屏锁屏
  useEffect(() => {
    if (engine !== 'wasm' || paused) return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!nav.wakeLock) return;
    let sentinel: { release: () => Promise<void> } | null = null;
    let cancelled = false;

    const acquire = async () => {
      try {
        const lock = await nav.wakeLock!.request('screen');
        if (cancelled) {
          void lock.release().catch(() => {});
        } else {
          sentinel = lock;
        }
      } catch {
        // ignore wakeLock permission/battery errors
      }
    };

    void acquire();
    const onVisibility = () => {
      if (!document.hidden && !sentinel) void acquire();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [engine, paused]);

  // 清理触控手势定时器与全局指针监听
  useEffect(() => {
    return () => {
      const g = touchGestureRef.current;
      if (g.longPressTimer !== null) window.clearTimeout(g.longPressTimer);
      if (g.singleTapTimer !== null) window.clearTimeout(g.singleTapTimer);
      if (gestureAdjustTimerRef.current !== null) window.clearTimeout(gestureAdjustTimerRef.current);
      if (doubleTapFeedbackTimerRef.current !== null) {
        window.clearTimeout(doubleTapFeedbackTimerRef.current);
      }
      g.cleanupWindowListeners?.();
      g.cleanupWindowListeners = null;
      scrubCleanupRef.current?.();
      scrubCleanupRef.current = null;
    };
  }, []);

  // 取消当前未完成的触控手势（不触发点击也不提交寻址）
  const cancelActiveStageTouchGesture = useCallback(() => {
    const g = touchGestureRef.current;
    if (g.longPressTimer !== null) {
      window.clearTimeout(g.longPressTimer);
      g.longPressTimer = null;
    }
    g.cleanupWindowListeners?.();
    g.cleanupWindowListeners = null;
    const prevMode = g.mode;
    g.mode = 'none';
    g.pointerId = null;
    if (prevMode === 'longpress') {
      applyRate(g.savedRate);
      setLongPress2x(false);
    }
    if (prevMode === 'seek') {
      setGestureSeek(null);
    }
    if (prevMode === 'vswipe') {
      setPortraitSwipeHint(null);
    }
    if (prevMode === 'brightness' || prevMode === 'volume') {
      setGestureAdjust(null);
    }
  }, [applyRate]);

  const showDoubleTapRipple = useCallback((dir: 'back' | 'fwd', totalSec: number) => {
    setDoubleTapFeedback(prev => ({
      dir,
      totalSec,
      seq: (prev?.seq ?? 0) + 1,
    }));
    if (doubleTapFeedbackTimerRef.current !== null) {
      window.clearTimeout(doubleTapFeedbackTimerRef.current);
    }
    doubleTapFeedbackTimerRef.current = window.setTimeout(() => {
      setDoubleTapFeedback(null);
      doubleTapFeedbackTimerRef.current = null;
    }, 650);
  }, []);

  // 触控舞台手势：
  // - 左侧上下滑动调节亮度，右侧上下滑动调节音量（竖屏短剧模式保留中部上下滑切集）
  // - 左右滑动寻址、长按 2x 倍速
  // - 双击左侧快退 10s / 双击右侧快进 10s（支持连续点击累加）/ 双击中间播停 / 单击显隐控制栏
  // 避开在 <video> 上调用 setPointerCapture，改用 window 级监听以兼容 iOS WKWebView / Safari
  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const g = touchGestureRef.current;
      g.lastPointerType = e.pointerType || '';
      if (e.pointerType === 'mouse') return;

      g.lastTouchAt = Date.now();
      // 多指触控时直接中止手势，避免双指缩放/误触触发寻址或点击
      if (!e.isPrimary || g.pointerId !== null) {
        cancelActiveStageTouchGesture();
        return;
      }

      if (g.longPressTimer !== null) {
        window.clearTimeout(g.longPressTimer);
        g.longPressTimer = null;
      }
      g.pointerId = e.pointerId;
      g.startX = e.clientX;
      g.startY = e.clientY;
      g.startAt = Date.now();
      g.lastDy = 0;
      g.startTimeSec = currentTimeRef.current;
      g.targetSec = currentTimeRef.current;
      const useNativeB = hasNativeSystemBrightness();
      const useNativeV = hasNativeSystemVolume();
      g.startBrightness = useNativeB ? nativeHardwareBrightnessRef.current : brightnessRef.current;
      g.startVolume = useNativeV
        ? nativeHardwareVolumeRef.current
        : mutedRef.current
          ? 0
          : volumeRef.current;
      if (useNativeB) {
        void getNativeSystemBrightness().then(val => {
          if (val !== null) {
            nativeHardwareBrightnessRef.current = val;
            if (g.pointerId === e.pointerId && g.mode === 'pending') {
              g.startBrightness = val;
            }
          }
        });
      }
      if (useNativeV) {
        void getNativeSystemVolume().then(val => {
          if (val !== null) {
            nativeHardwareVolumeRef.current = val;
            if (g.pointerId === e.pointerId && g.mode === 'pending') {
              g.startVolume = val;
            }
          }
        });
      }
      g.mode = 'pending';

      const getStageMetrics = (clientX: number, clientY: number) => {
        const rect = stageRef.current?.getBoundingClientRect();
        const rot = simRotationDegRef.current;
        let relX = 0.5;
        let visualW = rect?.width || stageRef.current?.clientWidth || 360;
        let visualH = rect?.height || stageRef.current?.clientHeight || 220;
        if (rect) {
          if (rot === 90 && rect.height > 0) {
            relX = (clientY - rect.top) / rect.height;
            visualW = rect.height;
            visualH = rect.width || visualH;
          } else if (rot === -90 && rect.height > 0) {
            relX = (rect.bottom - clientY) / rect.height;
            visualW = rect.height;
            visualH = rect.width || visualH;
          } else if (rect.width > 0) {
            relX = (clientX - rect.left) / rect.width;
          }
        }
        return {
          relX: Math.max(0, Math.min(1, relX)),
          visualW: Math.max(200, visualW),
          visualH: Math.max(150, visualH),
          rot,
        };
      };

      const onWindowMove = (ev: PointerEvent) => {
        if (ev.pointerId !== g.pointerId) return;
        const rawDx = ev.clientX - g.startX;
        const rawDy = ev.clientY - g.startY;
        const rot = simRotationDegRef.current;
        // 模拟横屏旋转 90°/-90° 时将物理触控位移映射到播放器视觉水平/垂直轴
        const dx = rot === 90 ? rawDy : rot === -90 ? -rawDy : rawDx;
        const dy = rot === 90 ? -rawDx : rot === -90 ? rawDx : rawDy;
        if (g.mode === 'pending') {
          if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.35 && durationRef.current > 0) {
            if (g.longPressTimer !== null) {
              window.clearTimeout(g.longPressTimer);
              g.longPressTimer = null;
            }
            g.mode = 'seek';
          } else if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx) * 1.35) {
            if (g.longPressTimer !== null) {
              window.clearTimeout(g.longPressTimer);
              g.longPressTimer = null;
            }
            const startMetrics = getStageMetrics(g.startX, g.startY);
            if (
              portraitModeRef.current &&
              rot === 0 &&
              startMetrics.relX >= 0.28 &&
              startMetrics.relX <= 0.72 &&
              (callbacksRef.current.onNextEpisode || callbacksRef.current.onPrevEpisode)
            ) {
              g.mode = 'vswipe';
            } else if (startMetrics.relX < 0.5) {
              g.mode = 'brightness';
            } else {
              g.mode = 'volume';
            }
          }
        }
        if (g.mode === 'vswipe') {
          g.lastDy = dy;
          const dir: 'next' | 'prev' = dy < 0 ? 'next' : 'prev';
          const available =
            dir === 'next'
              ? Boolean(callbacksRef.current.onNextEpisode)
              : Boolean(callbacksRef.current.onPrevEpisode);
          const ready = Math.abs(dy) >= 60;
          setPortraitSwipeHint({ dir, dy, ready, available });
          return;
        }
        if (g.mode === 'brightness') {
          const { visualH } = getStageMetrics(ev.clientX, ev.clientY);
          const spanH = Math.min(340, Math.max(150, visualH * 0.68));
          if (hasNativeSystemBrightness()) {
            const nextB =
              Math.round(Math.max(0.02, Math.min(1, g.startBrightness - dy / spanH)) * 100) / 100;
            nativeHardwareBrightnessRef.current = nextB;
            setNativeSystemBrightness(nextB);
            if (gestureAdjustTimerRef.current !== null) {
              window.clearTimeout(gestureAdjustTimerRef.current);
              gestureAdjustTimerRef.current = null;
            }
            setGestureAdjust({ kind: 'brightness', value: nextB });
            return;
          }
          const nextB = Math.round(Math.max(0.12, Math.min(1, g.startBrightness - dy / spanH)) * 100) / 100;
          brightnessRef.current = nextB;
          setBrightness(nextB);
          if (gestureAdjustTimerRef.current !== null) {
            window.clearTimeout(gestureAdjustTimerRef.current);
            gestureAdjustTimerRef.current = null;
          }
          setGestureAdjust({ kind: 'brightness', value: nextB });
          return;
        }
        if (g.mode === 'volume') {
          const { visualH } = getStageMetrics(ev.clientX, ev.clientY);
          const spanH = Math.min(340, Math.max(150, visualH * 0.68));
          const nextV = Math.round(Math.max(0, Math.min(1, g.startVolume - dy / spanH)) * 100) / 100;
          if (hasNativeSystemVolume()) {
            nativeHardwareVolumeRef.current = nextV;
            setNativeSystemVolume(nextV);
            if (gestureAdjustTimerRef.current !== null) {
              window.clearTimeout(gestureAdjustTimerRef.current);
              gestureAdjustTimerRef.current = null;
            }
            setGestureAdjust({ kind: 'volume', value: nextV });
            return;
          }
          applyVolume(nextV);
          const iosWebVolumeLocked =
            engineRef.current === 'native' &&
            Boolean(videoRef.current) &&
            nextV > 0 &&
            nextV < 0.95 &&
            Math.abs((videoRef.current?.volume ?? 1) - 1) < 0.01;
          if (gestureAdjustTimerRef.current !== null) {
            window.clearTimeout(gestureAdjustTimerRef.current);
            gestureAdjustTimerRef.current = null;
          }
          setGestureAdjust({
            kind: 'volume',
            value: nextV,
            hint: iosWebVolumeLocked ? 'iOS 网页版请使用侧键调音量' : undefined,
          });
          return;
        }
        if (g.mode === 'seek' && durationRef.current > 0) {
          const { visualW } = getStageMetrics(ev.clientX, ev.clientY);
          const stageW = Math.max(240, visualW);
          const maxSpan = Math.min(180, Math.max(60, durationRef.current * 0.25));
          const deltaSec = (dx / stageW) * maxSpan;
          const targetSec = Math.max(0, Math.min(durationRef.current, g.startTimeSec + deltaSec));
          g.targetSec = targetSec;
          setGestureSeek({ targetSec, deltaSec: targetSec - g.startTimeSec });
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
        window.removeEventListener('blur', onWindowBlur);
      };

      const onWindowUp = (ev: PointerEvent) => {
        if (ev.pointerId !== g.pointerId) return;
        g.lastTouchAt = Date.now();
        cleanup();
        g.cleanupWindowListeners = null;
        if (g.longPressTimer !== null) {
          window.clearTimeout(g.longPressTimer);
          g.longPressTimer = null;
        }
        const mode = g.mode;
        g.mode = 'none';
        g.pointerId = null;

        if (mode === 'longpress') {
          applyRate(g.savedRate);
          setLongPress2x(false);
          return;
        }
        if (mode === 'brightness' || mode === 'volume') {
          if (gestureAdjustTimerRef.current !== null) {
            window.clearTimeout(gestureAdjustTimerRef.current);
          }
          gestureAdjustTimerRef.current = window.setTimeout(() => {
            setGestureAdjust(null);
            gestureAdjustTimerRef.current = null;
          }, 550);
          return;
        }
        if (mode === 'seek') {
          setGestureSeek(null);
          seekTo(g.targetSec);
          bumpControls();
          return;
        }
        if (mode === 'vswipe') {
          setPortraitSwipeHint(null);
          const elapsed = Math.max(1, Date.now() - g.startAt);
          const velocity = Math.abs(g.lastDy) / elapsed;
          const triggered =
            Math.abs(g.lastDy) >= 60 || (Math.abs(g.lastDy) >= 32 && velocity >= 0.42);
          if (triggered) {
            if (g.lastDy < 0) {
              if (callbacksRef.current.onNextEpisode) {
                callbacksRef.current.onNextEpisode();
              } else {
                showToast('已是最后一集', 1100);
              }
            } else if (callbacksRef.current.onPrevEpisode) {
              callbacksRef.current.onPrevEpisode();
            } else {
              showToast('已是第 1 集', 1100);
            }
          }
          return;
        }
        if (mode !== 'pending') return;

        const { relX } = getStageMetrics(ev.clientX, ev.clientY);
        const zone: 'left' | 'center' | 'right' =
          relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'center';
        const now = Date.now();

        // 连续多击快进/快退累加（触发双击后 580ms 内再点同侧立即继续 ±10s，不误切控制栏）
        if (
          zone !== 'center' &&
          now < g.comboExpiresAt &&
          g.comboDir === (zone === 'left' ? 'back' : 'fwd')
        ) {
          if (g.singleTapTimer !== null) {
            window.clearTimeout(g.singleTapTimer);
            g.singleTapTimer = null;
          }
          g.lastTapAt = 0;
          g.lastTapZone = null;
          const dir: 'back' | 'fwd' = zone === 'left' ? 'back' : 'fwd';
          g.comboTotalSec += 10;
          g.comboExpiresAt = now + 580;
          seekTo(currentTimeRef.current + (dir === 'back' ? -10 : 10));
          showDoubleTapRipple(dir, g.comboTotalSec);
          return;
        }

        if (now - g.lastTapAt < 320 && g.lastTapZone === zone) {
          if (g.singleTapTimer !== null) {
            window.clearTimeout(g.singleTapTimer);
            g.singleTapTimer = null;
          }
          g.lastTapAt = 0;
          g.lastTapZone = null;
          if (zone === 'left' || zone === 'right') {
            const dir: 'back' | 'fwd' = zone === 'left' ? 'back' : 'fwd';
            g.comboDir = dir;
            g.comboTotalSec = 10;
            g.comboExpiresAt = now + 580;
            seekTo(currentTimeRef.current + (dir === 'back' ? -10 : 10));
            showDoubleTapRipple(dir, 10);
          } else {
            g.comboDir = null;
            g.comboTotalSec = 0;
            g.comboExpiresAt = 0;
            togglePlay();
          }
          return;
        }

        g.lastTapAt = now;
        g.lastTapZone = zone;
        if (g.singleTapTimer !== null) window.clearTimeout(g.singleTapTimer);
        g.singleTapTimer = window.setTimeout(() => {
          g.singleTapTimer = null;
          if (openMenuRef.current !== 'none') {
            setOpenMenu('none');
            return;
          }
          if (controlsVisibleRef.current && !pausedRef.current) {
            setControlsVisible(false);
            setOpenMenu('none');
          } else {
            bumpControls();
          }
        }, 260);
      };

      const onWindowCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== g.pointerId) return;
        g.lastTouchAt = Date.now();
        cancelActiveStageTouchGesture();
      };

      const onWindowBlur = () => {
        cancelActiveStageTouchGesture();
      };

      g.cleanupWindowListeners = cleanup;
      window.addEventListener('pointermove', onWindowMove, { passive: true });
      window.addEventListener('pointerup', onWindowUp, { passive: true });
      window.addEventListener('pointercancel', onWindowCancel, { passive: true });
      window.addEventListener('blur', onWindowBlur);

      g.longPressTimer = window.setTimeout(() => {
        if (g.mode !== 'pending' || pausedRef.current) return;
        g.mode = 'longpress';
        g.savedRate = playbackRateRef.current;
        applyRate(2);
        setLongPress2x(true);
      }, 400);
    },
    [
      applyRate,
      applyVolume,
      seekTo,
      bumpControls,
      showToast,
      showDoubleTapRipple,
      togglePlay,
      cancelActiveStageTouchGesture,
    ],
  );

  const markTouchInteraction = useCallback(() => {
    touchGestureRef.current.lastTouchAt = Date.now();
  }, []);

  const isTouchSynthesizedMouseEvent = useCallback((e: React.MouseEvent<HTMLElement>) => {
    const g = touchGestureRef.current;
    const nativePtrType = (e.nativeEvent as PointerEvent).pointerType;
    if (nativePtrType === 'touch' || nativePtrType === 'pen') return true;
    if (g.lastTouchAt > 0 && Date.now() - g.lastTouchAt < 1000) return true;
    if (g.lastPointerType && g.lastPointerType !== 'mouse') return true;
    return false;
  }, []);

  const handleMouseStageClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      // 触控/手写笔与 iOS WKWebView 合成的延迟 click 全部忽略，避免轻触误暂停
      if (e.detail === 0 || isTouchSynthesizedMouseEvent(e)) return;
      if (openMenuRef.current !== 'none') {
        setOpenMenu('none');
        return;
      }
      togglePlay();
    },
    [togglePlay, isTouchSynthesizedMouseEvent],
  );

  const handleMouseStageDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (isTouchSynthesizedMouseEvent(e)) return;
      if (isWebFullscreen && !isFullscreen) {
        webFs.exit();
        return;
      }
      toggleFullscreen();
    },
    [isFullscreen, isWebFullscreen, isTouchSynthesizedMouseEvent, toggleFullscreen, webFs],
  );

  const computeScrubFromClientPoint = useCallback((clientX: number, clientY: number) => {
    const track = scrubTrackRef.current;
    if (!track || durationRef.current <= 0) return null;
    const rect = track.getBoundingClientRect();
    const rot = simRotationDegRef.current;
    let rawRatio = 0;
    if (rot === 90) {
      if (rect.height <= 0) return null;
      rawRatio = (clientY - rect.top) / rect.height;
    } else if (rot === -90) {
      if (rect.height <= 0) return null;
      rawRatio = (rect.bottom - clientY) / rect.height;
    } else {
      if (rect.width <= 0) return null;
      rawRatio = (clientX - rect.left) / rect.width;
    }
    const ratio = Math.max(0, Math.min(1, rawRatio));
    return { ratio, sec: ratio * durationRef.current };
  }, []);

  const handleScrubPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (durationRef.current <= 0) return;
      if (!controlsVisibleRef.current && !pausedRef.current && !scrubDraggingRef.current) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();

      if (e.pointerType !== 'mouse') {
        touchGestureRef.current.lastTouchAt = Date.now();
        touchGestureRef.current.lastPointerType = e.pointerType || 'touch';
      } else {
        touchGestureRef.current.lastPointerType = 'mouse';
      }

      scrubCleanupRef.current?.();
      scrubCleanupRef.current = null;

      scrubDraggingRef.current = true;
      scrubPointerIdRef.current = e.pointerId;
      setIsScrubbing(true);

      const initial = computeScrubFromClientPoint(e.clientX, e.clientY);
      if (initial) setHoverTime(initial);
      bumpControls();

      const finishScrub = (commit: boolean, clientX?: number, clientY?: number) => {
        if (!scrubDraggingRef.current) return;
        scrubDraggingRef.current = false;
        scrubPointerIdRef.current = null;
        scrubCleanupRef.current?.();
        scrubCleanupRef.current = null;
        setIsScrubbing(false);
        setHoverTime(null);
        if (commit && typeof clientX === 'number' && typeof clientY === 'number') {
          const next = computeScrubFromClientPoint(clientX, clientY);
          if (next) seekTo(next.sec);
        }
        bumpControls();
      };

      const onWindowMove = (ev: PointerEvent) => {
        if (ev.pointerId !== scrubPointerIdRef.current) return;
        const next = computeScrubFromClientPoint(ev.clientX, ev.clientY);
        if (next) setHoverTime(next);
      };

      const onWindowUp = (ev: PointerEvent) => {
        if (ev.pointerId !== scrubPointerIdRef.current) return;
        if (ev.pointerType !== 'mouse') touchGestureRef.current.lastTouchAt = Date.now();
        finishScrub(true, ev.clientX, ev.clientY);
      };

      const onWindowCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== scrubPointerIdRef.current) return;
        if (ev.pointerType !== 'mouse') touchGestureRef.current.lastTouchAt = Date.now();
        finishScrub(false);
      };

      const onWindowBlur = () => {
        finishScrub(false);
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
        window.removeEventListener('blur', onWindowBlur);
      };

      scrubCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onWindowMove, { passive: true });
      window.addEventListener('pointerup', onWindowUp, { passive: true });
      window.addEventListener('pointercancel', onWindowCancel, { passive: true });
      window.addEventListener('blur', onWindowBlur);
    },
    [computeScrubFromClientPoint, seekTo, bumpControls],
  );

  const handleScrubPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (scrubDraggingRef.current || durationRef.current <= 0) return;
      // 仅桌面端真实鼠标悬停时显示时间气泡，忽略触控及 iOS 合成的鼠标移动事件
      if (e.pointerType !== 'mouse') return;
      if (
        touchGestureRef.current.lastTouchAt > 0 &&
        Date.now() - touchGestureRef.current.lastTouchAt < 1000
      ) {
        return;
      }
      const next = computeScrubFromClientPoint(e.clientX, e.clientY);
      if (next) setHoverTime(next);
    },
    [computeScrubFromClientPoint],
  );

  // WASM 模式下容器尺寸变化（网页全屏 / 全屏 / 窗口缩放 / 模拟旋转）时同步画布尺寸与填充模式
  useEffect(() => {
    if (engine !== 'wasm') return;
    const host = wasmHostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const syncSize = () => {
      const rect = host.getBoundingClientRect();
      const logicalW = host.clientWidth || rect.width;
      const logicalH = host.clientHeight || rect.height;
      if (logicalW > 0 && logicalH > 0) {
        avPlayerRef.current?.resize(Math.floor(logicalW), Math.floor(logicalH));
      }
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(host);
    syncSize();
    return () => ro.disconnect();
  }, [engine, isWebFullscreen, isFullscreen, webFs.rotationDeg]);

  // 统一快捷键（空格、左右步进/长按 2x、[ / ] 倍速、F 全屏、M 静音、P / N 上下集）
  useEffect(() => {
    let rightHoldTimer: number | null = null;
    let rightHolding = false;
    let savedRate = 1;

    const releaseRightHold = () => {
      if (rightHoldTimer !== null) {
        window.clearTimeout(rightHoldTimer);
        rightHoldTimer = null;
      }
      if (rightHolding) {
        rightHolding = false;
        applyRate(savedRate);
        setLongPress2x(false);
      }
    };

    const isEditable = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditable(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTvShell() && e.key === 'Escape' && openMenuRef.current !== 'none') {
        setOpenMenu('none');
        return;
      }
      if (isTvShell() && e.target === stageRef.current) {
        if (e.key === 'Enter' || e.keyCode === 23) {
          e.preventDefault();
          if (!e.repeat) togglePlay();
          bumpControls();
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          seekTo(currentTimeRef.current + (e.key === 'ArrowRight' ? 10 : -10));
          bumpControls();
          return;
        }
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowUp' || e.key === 'ArrowUp') {
        e.preventDefault();
        const base = mutedRef.current ? 0 : volumeRef.current;
        const next = applyVolume(base + 0.05);
        showToast(`音量 ${Math.round(next * 100)}%`, 1200);
        bumpControls();
      } else if (e.code === 'ArrowDown' || e.key === 'ArrowDown') {
        e.preventDefault();
        const base = mutedRef.current ? 0 : volumeRef.current;
        const next = applyVolume(base - 0.05);
        showToast(next === 0 ? '已静音' : `音量 ${Math.round(next * 100)}%`, 1200);
        bumpControls();
      } else if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft') {
        e.preventDefault();
        seekTo(currentTimeRef.current - 5);
        bumpControls();
      } else if (e.code === 'ArrowRight' || e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.repeat || rightHoldTimer !== null || rightHolding) return;
        rightHoldTimer = window.setTimeout(() => {
          rightHoldTimer = null;
          rightHolding = true;
          savedRate = playbackRateRef.current;
          applyRate(2);
          setLongPress2x(true);
        }, 280);
      } else if (e.key === '[') {
        const idx = SPEED_OPTIONS.findIndex(s => s >= playbackRateRef.current);
        applyRate(SPEED_OPTIONS[Math.max(0, (idx < 0 ? 1 : idx) - 1)]);
      } else if (e.key === ']') {
        const idx = SPEED_OPTIONS.findIndex(s => s >= playbackRateRef.current);
        applyRate(SPEED_OPTIONS[Math.min(SPEED_OPTIONS.length - 1, (idx < 0 ? 1 : idx) + 1)]);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        toggleWebFullscreen();
      } else if (e.key === 'Escape' && isWebFullscreen) {
        e.preventDefault();
        webFs.exit();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        toggleStatsPanel();
      } else if (e.key === 'p' || e.key === 'P') {
        callbacksRef.current.onPrevEpisode?.();
      } else if (e.key === 'n' || e.key === 'N') {
        callbacksRef.current.onNextEpisode?.();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'ArrowRight' && e.key !== 'ArrowRight') return;
      if (rightHoldTimer !== null) {
        window.clearTimeout(rightHoldTimer);
        rightHoldTimer = null;
      }
      if (rightHolding) {
        rightHolding = false;
        applyRate(savedRate);
        setLongPress2x(false);
      } else if (!isEditable(e.target)) {
        seekTo(currentTimeRef.current + 5);
        bumpControls();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseRightHold);
    return () => {
      releaseRightHold();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseRightHold);
    };
  }, [
    togglePlay,
    seekTo,
    applyVolume,
    applyRate,
    toggleFullscreen,
    toggleWebFullscreen,
    isWebFullscreen,
    webFs.exit,
    toggleMute,
    toggleStatsPanel,
    bumpControls,
    showToast,
  ]);

  const activeCueText = useMemo(() => {
    if (engine === 'ios-native') {
      if (selectedSubId >= IOS_EXTERNAL_SUB_ID_BASE && parsedCues.length > 0) {
        const hit = parsedCues.find(c => currentTime >= c.start && currentTime <= c.end);
        return hit?.text ?? '';
      }
      if (selectedSubId >= 0) {
        return nativeSubText;
      }
      return '';
    }
    if (engine === 'mpv' || engine === 'wasm') {
      if (selectedSubId >= ONLINE_SUB_ID_BASE && parsedCues.length > 0) {
        const hit = parsedCues.find(c => currentTime >= c.start && currentTime <= c.end);
        return hit?.text ?? '';
      }
      return '';
    }
    if (engine !== 'native' || parsedCues.length === 0) return '';
    const hit = parsedCues.find(c => currentTime >= c.start && currentTime <= c.end);
    return hit?.text ?? '';
  }, [engine, parsedCues, currentTime, selectedSubId, nativeSubText]);
  activeCueTextRef.current = activeCueText;

  const isEmbeddedNative = isEmbeddedNativeEngine(engine);
  const canIosNativePip =
    engine === 'ios-native' && typeof getEmbeddedNativePlayer()?.api.togglePiP === 'function';
  const effectiveCanPip = canPip || canIosNativePip;
  const handleTogglePip = useCallback(() => {
    if (canIosNativePip) {
      void getEmbeddedNativePlayer()?.api.togglePiP?.().catch(() => {});
      return;
    }
    if (!isPip && webFs.active) {
      webFs.exit();
    }
    void togglePip();
  }, [canIosNativePip, isPip, togglePip, webFs]);

  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / duration) * 100)) : 0;
  const videoFitClass =
    fitMode === 'cover' ? 'object-cover' : fitMode === 'fill' ? 'object-fill' : 'object-contain';
  const wasmCanvasFitClass =
    fitMode === 'cover'
      ? '[&_canvas]:object-cover'
      : fitMode === 'fill'
        ? '[&_canvas]:object-fill'
        : '[&_canvas]:object-contain';
  const currentFitLabel =
    fitMode === 'contain' ? '画面' : fitMode === 'cover' ? '平铺' : '拉伸';

  const displayProgressPct =
    isScrubbing && hoverTime
      ? hoverTime.ratio * 100
      : gestureSeek && duration > 0
        ? Math.min(100, Math.max(0, (gestureSeek.targetSec / duration) * 100))
        : progressPct;
  const isExpandedStage = isWebFullscreen || isFullscreen;
  const x5VideoAttrs = {
    'webkit-playsinline': 'true',
    'x5-playsinline': 'true',
    'x5-video-player-type': 'h5-page',
    'x5-video-player-fullscreen': 'true',
  } as Record<string, string>;

  return (
    <>
      {/* 模拟/网页横屏全屏时的沉浸黑底幕（内嵌原生引擎模式下由底层宿主视图承接，避免黑幕遮住底层视频） */}
      {isWebFullscreen && !isFullscreen && !isEmbeddedNative && (
        <div
          aria-hidden="true"
          className={`fixed inset-0 z-[58] bg-black transition-opacity duration-200 ${
            webFs.entered && !webFs.leaving ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
      <div
        ref={stageRef}
        data-cinebox-player-stage="true"
        tabIndex={isTvShell() ? 0 : undefined}
        data-tv-player={isTvShell() ? '' : undefined}
        data-tv-default={isTvShell() ? '' : undefined}
        onFocus={isTvShell() ? bumpControls : undefined}
        style={isWebFullscreen && !isFullscreen ? webFs.stageStyle : undefined}
        onMouseMove={e => {
          const ptrType = (e.nativeEvent as PointerEvent).pointerType;
          if (ptrType === 'touch' || ptrType === 'pen') return;
          if (
            touchGestureRef.current.lastTouchAt > 0 &&
            Date.now() - touchGestureRef.current.lastTouchAt < 1000
          ) {
            return;
          }
          bumpControls();
        }}
        onMouseLeave={() => {
          if (!paused) {
            setControlsVisible(false);
            setOpenMenu('none');
          }
        }}
        className={
          isWebFullscreen && !isFullscreen
            ? `overflow-hidden ${isEmbeddedNative ? 'bg-transparent' : 'bg-[#07080a]'} select-none`
            : fillHeight
              ? `relative h-full w-full overflow-hidden ${isEmbeddedNative ? 'bg-transparent' : 'bg-black'} select-none`
              : `relative aspect-video max-h-[calc(100dvh-3.5rem)] w-full overflow-hidden ${isEmbeddedNative ? 'bg-transparent' : 'bg-[#07080a]'} select-none sm:max-h-[calc(100dvh-14.5rem)] sm:rounded-xl sm:border sm:border-white/8`
        }
      >
      {/* 竖屏剧场可选柔和氛围背光（默认纯黑，不遮挡视频、不触发跨域 Canvas 污染） */}
      {portraitMode && ambientBackdrop && poster && !isEmbeddedNative && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <img
            src={poster}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-full w-full scale-125 object-cover opacity-35 blur-[56px] saturate-125"
          />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_28%,rgba(0,0,0,0.82)_100%)]" />
        </div>
      )}
      {/* 持久化媒体层容器（供 Document PiP 零断流物理搬移至置顶小窗，包含视频与弹幕 Canvas） */}
      <div
        ref={mediaSlotRef}
        className="pointer-events-none h-full w-full"
      >
        <div
          ref={mediaHostRef}
          className="pointer-events-none relative h-full w-full overflow-hidden"
        >
          {/* 原生硬解视图 */}
          <video
            ref={videoRef}
            poster={poster}
            preload="auto"
            playsInline
            {...x5VideoAttrs}
            className={`pointer-events-none h-full w-full ${videoFitClass} ${engine === 'native' ? 'block' : 'hidden'}`}
          />

          {/* 前端 WASM 全能解码视图（WebCodecs GPU 视频 + WASM 音轨） */}
          <div
            ref={wasmHostRef}
            className={`pointer-events-none h-full w-full [&_canvas]:h-full [&_canvas]:w-full ${wasmCanvasFitClass} ${
              engine === 'wasm' ? 'block' : 'hidden'
            }`}
          />

          {/* 统一前端弹幕层 */}
          <canvas
            ref={danmakuCanvasRef}
            style={DANMAKU_LAYER_STYLE}
            className="z-10"
          />
        </div>
      </div>

      {/* 移动端亮度调节遮罩（覆盖视频与弹幕，位于交互舞台与控制栏之下，兼容原生/WASM/iOS壳） */}
      {brightness < 0.999 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[4] bg-black transition-opacity duration-75"
          style={{ opacity: Math.max(0, Math.min(0.88, 1 - brightness)) }}
        />
      )}

      {/* 统一透明交互舞台层：位于媒体层之上、控制栏与居中播放按钮之下，规避 iOS WKWebView 在 <video> 上捕获指针异常 */}
      <div
        onClick={handleMouseStageClick}
        onDoubleClick={handleMouseStageDoubleClick}
        onPointerDown={handleStagePointerDown}
        onTouchStart={markTouchInteraction}
        onTouchEnd={markTouchInteraction}
        className="absolute inset-0 z-[5] cursor-pointer touch-none overscroll-none bg-transparent"
      />

      {/* Document PiP 开启时在主窗口展示置顶小窗占位引导 */}
      {pipMode === 'document' && (
        <PipStagePlaceholder
          danmakuEnabled={danmakuEnabled && sortedDanmaku.length > 0}
          onReturnToMain={() => void exitPip()}
        />
      )}

      {/* Document PiP / CineBox Desktop 原生置顶小窗内的迷你播控与字幕（通过 Portal 挂载，React 事件完整可用） */}
      {(pipMode === 'document' || pipMode === 'desktop-mini') &&
        pipHudContainer &&
        createPortal(
          <PipMiniHud
            kind="vod"
            title={title}
            subtitleText={activeCueText}
            paused={paused}
            muted={muted}
            volume={volume}
            danmakuEnabled={danmakuEnabled}
            hasDanmaku={sortedDanmaku.length > 0}
            pipWindow={pipWindow}
            desktopMini={pipMode === 'desktop-mini'}
            onTogglePlay={togglePlay}
            onToggleMute={toggleMute}
            onVolumeChange={v => {
              applyVolume(v);
            }}
            onToggleDanmaku={onToggleDanmaku}
            onExitPip={() => void exitPip()}
            currentTime={currentTime}
            duration={duration}
            onSeek={seekTo}
            onPrevEpisode={onPrevEpisode}
            onNextEpisode={onNextEpisode}
          />,
          pipHudContainer,
        )}

      {/* 原生外挂文本字幕层 */}
      {activeCueText && pipMode !== 'document' && pipMode !== 'desktop-mini' && (
        <div
          className={`pointer-events-none absolute inset-x-4 z-10 flex justify-center text-center transition-[bottom] duration-200 sm:inset-x-6 ${
            controlsVisible || paused ? 'bottom-16 sm:bottom-16' : 'bottom-4 sm:bottom-8'
          }`}
        >
          <span className="whitespace-pre-line rounded bg-black/60 px-3 py-1 text-xs font-normal text-zinc-50 sm:text-base">
            {activeCueText}
          </span>
        </div>
      )}

      {/* 滑动寻址中央时间提示 */}
      {gestureSeek && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-xl border border-white/15 bg-[#0d0e11]/90 px-4 py-2.5 text-center backdrop-blur-md tabular-nums">
          <div className="font-mono text-sm font-semibold text-white">
            {formatDuration(gestureSeek.targetSec)}
            <span className="text-zinc-500"> / {formatDuration(duration)}</span>
          </div>
          <div className="mt-0.5 text-[11px] font-medium text-amber-300">
            {gestureSeek.deltaSec >= 0 ? '+' : ''}
            {Math.round(gestureSeek.deltaSec)} 秒
          </div>
        </div>
      )}

      {/* 左侧滑亮度 / 右侧滑音量中央进度胶囊 */}
      {gestureAdjust && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 flex min-w-[168px] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5 rounded-xl border border-white/15 bg-[#0d0e11]/90 px-4 py-2.5 backdrop-blur-md tabular-nums">
          <div className="flex w-full items-center gap-2.5">
            {gestureAdjust.kind === 'brightness' ? (
              <Sun className="h-4 w-4 shrink-0 text-amber-300" strokeWidth={2} />
            ) : gestureAdjust.value <= 0.001 ? (
              <VolumeX className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={2} />
            ) : gestureAdjust.value < 0.5 ? (
              <Volume1 className="h-4 w-4 shrink-0 text-sky-300" strokeWidth={2} />
            ) : (
              <Volume2 className="h-4 w-4 shrink-0 text-sky-300" strokeWidth={2} />
            )}
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
              <div
                className={`h-full rounded-full transition-[width] duration-75 ${
                  gestureAdjust.kind === 'brightness' ? 'bg-amber-400' : 'bg-sky-400'
                }`}
                style={{ width: `${Math.round(gestureAdjust.value * 100)}%` }}
              />
            </div>
            <span className="w-8 text-right font-mono text-xs font-semibold text-white">
              {Math.round(gestureAdjust.value * 100)}%
            </span>
          </div>
          {gestureAdjust.hint && (
            <span className="text-[10px] text-zinc-400">{gestureAdjust.hint}</span>
          )}
        </div>
      )}

      {/* 双击左/右侧快退快进视觉反馈层（支持连击累加） */}
      {doubleTapFeedback && (
        <div
          key={doubleTapFeedback.seq}
          className={`pointer-events-none absolute inset-y-0 z-30 flex w-[38%] items-center justify-center bg-white/[0.08] backdrop-blur-[1px] ${
            doubleTapFeedback.dir === 'back'
              ? 'left-0 rounded-r-full'
              : 'right-0 rounded-l-full'
          }`}
        >
          <div className="flex flex-col items-center gap-1 rounded-2xl bg-[#0d0e11]/75 px-3.5 py-2 text-white shadow-lg backdrop-blur-sm tabular-nums">
            {doubleTapFeedback.dir === 'back' ? (
              <Rewind className="h-5 w-5 text-amber-300" strokeWidth={2} />
            ) : (
              <FastForward className="h-5 w-5 text-amber-300" strokeWidth={2} />
            )}
            <span className="text-xs font-semibold">
              {doubleTapFeedback.dir === 'back' ? '快退' : '快进'} {doubleTapFeedback.totalSec} 秒
            </span>
          </div>
        </div>
      )}

      {/* 长按 2x 倍速轻提示 */}
      {longPress2x && (
        <div className="pointer-events-none absolute left-1/2 top-4 z-20 -translate-x-1/2 rounded-lg border border-white/12 bg-[#0d0e11]/85 px-3 py-1.5 text-xs font-medium text-amber-200 backdrop-blur-sm tabular-nums">
          2.0x 倍速播放中
        </div>
      )}

      {/* 内核静默切换 / 跳过片头轻提示 */}
      {toastText && (
        <div className="pointer-events-none absolute left-3 top-3 z-20 inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#0d0e11]/85 px-3 py-1.5 text-xs text-zinc-200 backdrop-blur-sm">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              engine === 'wasm' ? 'bg-amber-400' : 'bg-emerald-400'
            }`}
          />
          <span>{toastText}</span>
        </div>
      )}

      {/* 缓冲加载指示：起播前居中展示；播放过程中若发生真实卡顿，仅在右上角以轻胶囊提示，不遮挡画面中央 */}
      {loading && !hasStartedPlayback && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-black/28 px-4">
          <Loader2 className="h-7 w-7 animate-spin text-amber-400" strokeWidth={1.75} />
          <div className="flex max-w-[92%] flex-col items-center gap-1 rounded-xl border border-white/12 bg-[#0d0e11]/84 px-3.5 py-2 backdrop-blur-md tabular-nums">
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 font-mono text-xs text-zinc-100">
              <span>
                {!url ? '正在解析视频直链…' : engine === 'wasm'
                  ? '前端拆封装缓冲'
                  : engine === 'mpv'
                    ? 'libmpv 缓冲中'
                    : '缓冲中'}
              </span>
              {telemetry && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span
                    className={`font-semibold ${
                      telemetry.tone === 'bad'
                        ? 'text-rose-300'
                        : telemetry.tone === 'ok'
                          ? 'text-emerald-300'
                          : 'text-amber-300'
                    }`}
                  >
                    {telemetry.bufferIdleFull
                      ? '缓冲充足'
                      : telemetry.speedBps !== null
                        ? `↓ ${formatSpeedBps(telemetry.speedBps)}`
                        : '测速中…'}
                  </span>
                  <span className="text-zinc-600">·</span>
                  <span className="text-zinc-200">
                    已缓冲 {formatBufferSec(telemetry.bufferAheadSec)}
                  </span>
                </>
              )}
            </div>
            <p className="text-center text-[11px] text-zinc-400">
              {telemetry
                ? telemetry.loadingHint
                : engine === 'wasm'
                  ? '前端兼容解码（无服务端转码）'
                  : engine === 'mpv'
                    ? 'libmpv 硬解（未转码）'
                    : engine === 'ios-native'
                      ? 'VideoToolbox 硬解（未转码）'
                      : '原生直解（未转码）'}
            </p>
          </div>
        </div>
      )}

      {centerFlash && (
        <div
          key={centerFlash.seq}
          aria-hidden="true"
          className="cb-play-flash pointer-events-none absolute left-1/2 top-1/2 z-25 -ml-8 -mt-8 flex h-16 w-16 items-center justify-center rounded-full bg-black/62 text-white backdrop-blur-md"
        >
          {centerFlash.kind === 'play' ? (
            <Play className="ml-0.5 h-7 w-7 fill-current" />
          ) : centerFlash.kind === 'pause' ? (
            <Pause className="h-7 w-7 fill-current" />
          ) : centerFlash.kind === 'back' ? (
            <span className="inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums">
              <RotateCcw className="h-4 w-4" />
              10s
            </span>
          ) : (
            <span className="inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums">
              10s
              <RotateCw className="h-4 w-4" />
            </span>
          )}
        </div>
      )}

      {loading && hasStartedPlayback && !statsPanelOpen && (
        <div className="pointer-events-none absolute right-3 top-3 z-20 inline-flex max-w-[calc(100%-24px)] items-center gap-1.5 rounded-full border border-white/12 bg-[#0d0e11]/78 px-3 py-1 font-mono text-[11px] text-zinc-100 backdrop-blur-md tabular-nums">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" strokeWidth={2} />
          <span className="shrink-0">
            {engine === 'wasm'
              ? '拆封装缓冲'
              : engine === 'mpv'
                ? 'libmpv 缓冲'
                : '缓冲中'}
          </span>
          {telemetry && (
            <>
              <span className="text-zinc-600">·</span>
              <span
                className={`shrink-0 font-semibold ${
                  telemetry.tone === 'bad'
                    ? 'text-rose-300'
                    : telemetry.tone === 'ok'
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                }`}
              >
                {telemetry.bufferIdleFull
                  ? '缓冲充足'
                  : telemetry.speedBps !== null
                    ? `↓ ${formatSpeedBps(telemetry.speedBps)}`
                    : '测速中…'}
              </span>
              <span className="hidden text-zinc-600 sm:inline">·</span>
              <span className="hidden shrink-0 text-zinc-300 sm:inline">
                {formatBufferSec(telemetry.bufferAheadSec)}
              </span>
            </>
          )}
        </div>
      )}

      {/* 右上角可折叠「实时播放状态」浮层（快捷键 I 或点击顶部状态胶囊/状态按钮开关） */}
      {statsPanelOpen && (
        <div
          data-tv-layer=""
          onClick={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()}
          className="absolute right-3 top-3 z-30 max-h-[calc(100%-24px)] w-[276px] max-w-[calc(100%-24px)] overflow-y-auto overscroll-contain rounded-xl border border-white/12 bg-[#0e1015]/92 p-3 text-zinc-200 shadow-2xl backdrop-blur-md tabular-nums sm:w-[292px]"
        >
          <div className="mb-2 flex items-center justify-between border-b border-white/8 pb-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-50">
              <Activity className="h-3.5 w-3.5 text-amber-400" strokeWidth={2} />
              <span>实时播放状态</span>
            </div>
            <button
              type="button"
              onClick={toggleStatsPanel}
              aria-label="收起实时播放状态"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-white/10 hover:text-white sm:h-5 sm:w-5"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {qualityControl && <div className="mb-2 border-b border-white/8 pb-2">{qualityControl}</div>}
          <div className="grid grid-cols-[68px_1fr] items-center gap-x-2 gap-y-1.5 text-[11px]">
            <span className="text-zinc-500">传输链路</span>
            <span className="truncate font-mono text-zinc-100">
              {routeLabel ||
                (engine === 'mpv'
                  ? 'libmpv 直连 · 0 流量'
                  : engine === 'ios-native'
                    ? 'iOS 硬解直连 · 0 流量'
                    : engine === 'wasm'
                      ? '前端兼容解码 · 0 流量'
                      : '前端直连 · 0 流量')}
            </span>

            <span className="text-zinc-500">转码/解码</span>
            <span className="flex items-center justify-between gap-1.5 font-mono text-zinc-100">
              <span className="truncate">
                {telemetry?.decodeLabel ||
                  (engine === 'mpv'
                    ? 'libmpv 硬解'
                    : engine === 'ios-native'
                      ? 'VideoToolbox 硬解'
                      : engine === 'wasm'
                        ? 'WebCodecs + WASM'
                        : '浏览器原生直解')}
              </span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                  telemetry?.transcodeTone === 'bad'
                    ? 'border border-rose-400/30 bg-rose-400/15 text-rose-300'
                    : telemetry?.transcodeTone === 'warn'
                      ? 'border border-amber-400/30 bg-amber-400/15 text-amber-300'
                      : 'border border-emerald-400/30 bg-emerald-400/15 text-emerald-300'
                }`}
              >
                {telemetry?.transcodeTag || (quarkCloud ? '夸克云端' : engine === 'wasm' ? '前端软拆封装' : '未转码')}
              </span>
            </span>

            <span className="text-zinc-500">实时网速</span>
            <span className="flex items-center justify-between gap-1.5 font-mono">
              <span
                className={`font-semibold ${
                  telemetry?.bufferIdleFull
                    ? 'text-emerald-300'
                    : telemetry?.tone === 'bad'
                      ? 'text-rose-300'
                      : telemetry?.tone === 'ok'
                        ? 'text-emerald-300'
                        : 'text-amber-300'
                }`}
              >
                {telemetry
                  ? telemetry.bufferIdleFull
                    ? '缓冲已满'
                    : formatSpeedBps(telemetry.speedBps)
                  : '测速中…'}
              </span>
              {telemetry?.avgBitrateBps && (
                <span className="text-[10px] text-zinc-500">
                  需 ≥{formatSpeedBps(telemetry.avgBitrateBps)}
                </span>
              )}
            </span>

            <span className="text-zinc-500">缓冲余量</span>
            <div className="flex flex-col gap-1 font-mono">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-zinc-100">
                  {telemetry ? formatBufferSec(telemetry.bufferAheadSec) : '0.0s'}
                </span>
                <span className="text-[10px] text-zinc-500">
                  {telemetry?.networkStateLabel || '初始化中'}
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-white/12">
                <div
                  className={`h-full rounded-full transition-[width] duration-300 ${
                    (telemetry?.bufferAheadSec ?? 0) < 2.5
                      ? 'bg-rose-400'
                      : (telemetry?.bufferAheadSec ?? 0) < 8
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                  style={{
                    width: `${Math.min(100, Math.max(3, ((telemetry?.bufferAheadSec ?? 0) / 20) * 100))}%`,
                  }}
                />
              </div>
            </div>

            <span className="text-zinc-500">解码帧率</span>
            <span className="flex items-center justify-between gap-1.5 font-mono text-zinc-100">
              <span>
                {telemetry?.currentFps !== null && telemetry?.currentFps !== undefined
                  ? `${telemetry.currentFps.toFixed(1)}${telemetry.sourceFps ? ` / ${telemetry.sourceFps}` : ''} fps`
                  : telemetry?.sourceFps
                    ? `— / ${telemetry.sourceFps} fps`
                    : '—'}
              </span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                  (telemetry?.recentDropRate ?? 0) >= 0.12
                    ? 'border border-rose-400/30 bg-rose-400/15 text-rose-300'
                    : (telemetry?.droppedFrames ?? 0) > 10
                      ? 'border border-amber-400/30 bg-amber-400/15 text-amber-300'
                      : 'border border-emerald-400/30 bg-emerald-400/15 text-emerald-300'
                }`}
              >
                掉帧 {telemetry?.droppedFrames ?? 0}
              </span>
            </span>
          </div>

          <div className="mt-2.5 rounded-lg border border-white/8 bg-white/[0.03] px-2 py-1.5">
            <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-400">
              <span>
                近 15 秒拉流速率{telemetry?.speedEstimated ? '（估算）' : ''}
              </span>
              {telemetry?.avgBitrateBps && (
                <span className="text-amber-300/90">
                  虚线 = 均码率 {formatSpeedBps(telemetry.avgBitrateBps)}
                </span>
              )}
            </div>
            <TelemetrySparkline
              series={telemetry?.speedHistoryBps ?? []}
              avgBitrateBps={telemetry?.avgBitrateBps ?? null}
              tone={telemetry?.tone ?? 'ok'}
            />
          </div>

          {telemetry?.diagnosis && (
            <div
              className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed ${
                telemetry.tone === 'bad'
                  ? 'border-rose-400/28 bg-rose-400/12 text-rose-200'
                  : telemetry.tone === 'warn'
                    ? 'border-amber-400/28 bg-amber-400/12 text-amber-200'
                    : 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200'
              }`}
            >
              {telemetry.diagnosis}
            </div>
          )}
        </div>
      )}

      {/* 竖屏短剧上下滑动切换上下集反馈胶囊 */}
      {portraitSwipeHint && (
        <div
          className={`pointer-events-none absolute left-1/2 z-[26] -translate-x-1/2 rounded-full border px-4 py-1.5 text-xs font-medium backdrop-blur-md transition-colors ${
            portraitSwipeHint.dir === 'next' ? 'bottom-28' : 'top-24'
          } ${
            portraitSwipeHint.ready && portraitSwipeHint.available
              ? 'border-amber-400/55 bg-amber-400/22 text-amber-100 shadow-lg shadow-black/50'
              : 'border-white/15 bg-black/70 text-zinc-200'
          }`}
        >
          {portraitSwipeHint.dir === 'next'
            ? !portraitSwipeHint.available
              ? '已是最后一集'
              : portraitSwipeHint.ready
                ? '↑ 松手切换下一集'
                : '↑ 上滑切换下一集'
            : !portraitSwipeHint.available
              ? '已是第 1 集'
              : portraitSwipeHint.ready
                ? '↓ 松手切换上一集'
                : '↓ 下滑切换上一集'}
        </div>
      )}

      {/* 暂停时居中的克制播放图标（层级高于底部渐变遮罩，避免竖屏小窗下被底栏遮挡） */}
      {paused && !loading && (
        <button
          type="button"
          onPointerDown={e => {
            if (e.pointerType !== 'mouse') touchGestureRef.current.lastTouchAt = Date.now();
            e.stopPropagation();
          }}
          onClick={e => {
            e.stopPropagation();
            togglePlay();
          }}
          aria-label="继续播放"
          className="absolute left-1/2 top-1/2 z-[25] flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#0d0e11]/75 text-white backdrop-blur-xs transition-colors hover:bg-[#0d0e11]/90"
        >
          <Play className="ml-0.5 h-5 w-5 fill-current" strokeWidth={1.5} />
        </button>
      )}

      {/* 顶部标题与全屏返回/旋转轻浮层（仅随控制栏显示，模拟旋转横屏自动避让刘海与安全区） */}
      {(title || isExpandedStage) && (
        <div
          style={isWebFullscreen && !isFullscreen ? webFs.safePaddingStyle.topBar : undefined}
          className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/72 via-black/32 to-transparent pb-6 transition-opacity duration-200 ${
            isExpandedStage
              ? isWebFullscreen && !isFullscreen
                ? ''
                : 'pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[max(0.75rem,env(safe-area-inset-top))]'
              : portraitMode && fillHeight
                ? 'pl-24 pr-24 pt-[max(1rem,calc(env(safe-area-inset-top)+0.25rem))] lg:px-4 lg:pt-3'
                : 'px-4 pt-3'
          } ${controlsVisible || paused ? 'opacity-100' : 'opacity-0'}`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {isExpandedStage && (
              <button
                type="button"
                onPointerDown={e => {
                  if (e.pointerType !== 'mouse') touchGestureRef.current.lastTouchAt = Date.now();
                  e.stopPropagation();
                }}
                onClick={e => {
                  e.stopPropagation();
                  if (isWebFullscreen && !isFullscreen) {
                    webFs.exit();
                  } else {
                    toggleFullscreen();
                  }
                }}
                aria-label={isWebFullscreen && !isFullscreen ? '退出窗口内全屏' : '退出全屏'}
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/35 text-zinc-100 backdrop-blur-xs transition-colors hover:bg-white/15 ${
                  controlsVisible || paused ? 'pointer-events-auto' : 'pointer-events-none'
                }`}
              >
                <ArrowLeft className="h-4 w-4" strokeWidth={2} />
              </button>
            )}
            {title && (
              <p className="truncate text-xs font-medium text-zinc-100/92 drop-shadow-xs">
                {title}
              </p>
            )}
          </div>

          {webFs.isRotated && (
            <button
              type="button"
              onPointerDown={e => {
                if (e.pointerType !== 'mouse') touchGestureRef.current.lastTouchAt = Date.now();
                e.stopPropagation();
              }}
              onClick={e => {
                e.stopPropagation();
                webFs.flipOrientation();
                bumpControls();
              }}
              title="翻转横屏方向"
              aria-label="翻转横屏方向"
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-white/14 bg-black/45 px-2.5 text-[11px] font-medium text-zinc-100 backdrop-blur-xs transition-colors hover:bg-white/15 ${
                controlsVisible || paused ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              <RotateCw className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>翻转</span>
            </button>
          )}
        </div>
      )}

      {/* 音轨 / 字幕 / 画面 / 倍速 / 移动端更多菜单（自动限高可滚动，防窄屏竖屏截断） */}
      {openMenu === 'more' && (
        <div
          data-tv-layer=""
          className="absolute bottom-14 right-2 z-30 max-h-[calc(100%-64px)] w-52 overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 shadow-2xl backdrop-blur-md"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[11px] text-zinc-500">播放选项</div>
          <button
            type="button"
            onClick={() => {
              toggleMute();
              setOpenMenu('none');
            }}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-white/8"
          >
            <span>{muted || volume === 0 ? '取消静音' : '静音'}</span>
            <span className="text-[11px] text-zinc-400">{muted || volume === 0 ? '已静音' : '开启'}</span>
          </button>
          <button
            type="button"
            onClick={() => setOpenMenu('fit')}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-white/8"
          >
            <span>画面比例</span>
            <span className="text-[11px] text-amber-300">{currentFitLabel} ›</span>
          </button>
          {audioTracks.length > 0 && (
            <button
              type="button"
              onClick={() => setOpenMenu('audio')}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-white/8"
            >
              <span>音频轨道</span>
              <span className="text-[11px] text-amber-300">{audioTracks.length} 轨 ›</span>
            </button>
          )}
          {(subTracks.length > 0 || Boolean(onOpenSubtitleSearch)) && (
            <button
              type="button"
              onClick={() => {
                if (subTracks.length > 0) {
                  setOpenMenu('sub');
                } else {
                  setOpenMenu('none');
                  onOpenSubtitleSearch?.();
                }
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-white/8"
            >
              <span>{subTracks.length > 0 ? '字幕轨道' : '在线字幕搜索'}</span>
              <span className="text-[11px] text-amber-300">
                {subTracks.length > 0 ? (selectedSubId >= 0 ? '已开 ›' : '关闭 ›') : '搜索 ›'}
              </span>
            </button>
          )}
          {effectiveCanPip && (
            <button
              type="button"
              onClick={() => {
                setOpenMenu('none');
                handleTogglePip();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-white/8"
            >
              <span>{isPip ? '退出画中画' : '画中画置顶'}</span>
              <PictureInPicture2 className={`h-3.5 w-3.5 ${isPip ? 'text-amber-300' : 'text-zinc-400'}`} />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              toggleStatsPanel();
              setOpenMenu('none');
            }}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs text-zinc-200 hover:bg-white/8"
          >
            <span>实时播放状态</span>
            <span className="text-[11px] text-zinc-400">{statsPanelOpen ? '已开' : '关闭'}</span>
          </button>
          {onLaunchNativePlayer && (
            <button
              type="button"
              onClick={() => {
                setOpenMenu('none');
                onLaunchNativePlayer();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium text-amber-200 hover:bg-amber-400/12"
            >
              <span>原生播放器硬解</span>
              <Tv className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {openMenu === 'audio' && audioTracks.length > 0 && (
        <div
          data-tv-layer=""
          className="absolute bottom-14 right-3 z-30 max-h-[calc(100%-64px)] w-56 overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 shadow-2xl backdrop-blur-md"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[11px] text-zinc-500">音频轨道</div>
          {audioTracks.map(track => (
            <button
              key={track.id}
              type="button"
              onClick={() => {
                setSelectedAudioId(track.id);
                setOpenMenu('none');
                if (isEmbeddedNative) {
                  void getEmbeddedNativePlayer()?.api.selectAudio(track.id).catch(() => {});
                } else {
                  void avPlayerRef.current?.selectAudio(track.id).catch(() => {});
                }
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors sm:py-1.5 ${
                selectedAudioId === track.id
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span className="truncate">{track.label}</span>
              {selectedAudioId === track.id && <span className="text-[11px]">✓</span>}
            </button>
          ))}
        </div>
      )}

      {openMenu === 'sub' && (subTracks.length > 0 || Boolean(onOpenSubtitleSearch)) && (
        <div
          data-tv-layer=""
          className="absolute bottom-14 right-3 z-30 max-h-[calc(100%-64px)] w-60 overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 shadow-2xl backdrop-blur-md"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[11px] text-zinc-500">字幕轨道</div>
          {subTracks.length > 0 && (
            <button
              type="button"
              onClick={() => {
                applySubTrackSelection(-1);
                setOpenMenu('none');
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors sm:py-1.5 ${
                selectedSubId < 0
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span>关闭字幕</span>
              {selectedSubId < 0 && <span className="text-[11px]">✓</span>}
            </button>
          )}
          {subTracks.map(track => (
            <button
              key={track.id}
              type="button"
              onClick={() => {
                applySubTrackSelection(track.id);
                setOpenMenu('none');
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors sm:py-1.5 ${
                selectedSubId === track.id
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span className="truncate">{track.label}</span>
              {selectedSubId === track.id && <span className="text-[11px]">✓</span>}
            </button>
          ))}
          {onOpenSubtitleSearch && (
            <button
              type="button"
              onClick={() => {
                setOpenMenu('none');
                onOpenSubtitleSearch();
              }}
              className="mt-1 flex w-full items-center justify-between border-t border-white/8 px-2.5 pb-1.5 pt-2 text-left text-xs font-medium text-amber-300 transition-colors hover:text-amber-200"
            >
              <span>在线搜索 / 挂载字幕…</span>
              <span className="text-[11px]">›</span>
            </button>
          )}
        </div>
      )}

      {openMenu === 'fit' && (
        <div
          data-tv-layer=""
          className="absolute bottom-14 right-3 z-30 max-h-[calc(100%-64px)] w-44 overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 shadow-2xl backdrop-blur-md sm:right-24"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[11px] text-zinc-500">画面比例</div>
          {FIT_OPTIONS.map(opt => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                applyFitMode(opt.value);
                setOpenMenu('none');
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors sm:py-1.5 ${
                fitMode === opt.value
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span className="flex flex-col">
                <span className="font-medium">{opt.label}</span>
                <span className="text-[10.5px] text-zinc-500">{opt.desc}</span>
              </span>
              {fitMode === opt.value && <span className="text-[11px]">✓</span>}
            </button>
          ))}
        </div>
      )}

      {openMenu === 'speed' && (
        <div
          data-tv-layer=""
          className="absolute bottom-14 right-3 z-30 max-h-[calc(100%-64px)] w-28 overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 shadow-2xl backdrop-blur-md sm:right-16"
          onClick={e => e.stopPropagation()}
        >
          {SPEED_OPTIONS.map(r => (
            <button
              key={r}
              type="button"
              onClick={() => {
                applyRate(r);
                setOpenMenu('none');
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs tabular-nums transition-colors sm:py-1.5 ${
                playbackRate === r
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span>{formatPlaybackRate(r)}</span>
              {playbackRate === r && <span className="text-[11px]">✓</span>}
            </button>
          ))}
        </div>
      )}

      {/* 统一底部 OSD 控制栏（外层渐变不拦截触控，仅进度条与控件行响应交互） */}
      <div
        data-tv-transport=""
        data-scrubbing={isScrubbing || undefined}
        style={isWebFullscreen && !isFullscreen ? webFs.safePaddingStyle.bottomBar : undefined}
        className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col gap-1 bg-gradient-to-t from-black/90 via-black/48 to-transparent pt-6 transition-opacity duration-200 ${
          isExpandedStage
            ? isWebFullscreen && !isFullscreen
              ? ''
              : 'pl-[max(0.875rem,env(safe-area-inset-left))] pr-[max(0.875rem,env(safe-area-inset-right))] pb-[max(0.625rem,env(safe-area-inset-bottom))]'
            : portraitMode && fillHeight
              ? 'px-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-3.5 sm:pb-2.5'
              : 'px-3 pb-2 sm:px-3.5 sm:pb-2.5'
        } ${controlsVisible || paused || isScrubbing ? 'opacity-100' : 'opacity-0'}`}
      >
        {/* 可触控拖拽大热区进度条 */}
        <div
          ref={scrubTrackRef}
          className={`group relative flex h-6 cursor-pointer touch-none items-center sm:h-5 ${
            controlsVisible || paused || isScrubbing ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
          onClick={e => e.stopPropagation()}
          onPointerDown={handleScrubPointerDown}
          onPointerMove={handleScrubPointerMove}
          onMouseLeave={() => {
            if (!scrubDraggingRef.current) setHoverTime(null);
          }}
        >
          {hoverTime && (
            <span
              style={{ left: `${Math.min(92, Math.max(8, hoverTime.ratio * 100))}%` }}
              className="pointer-events-none absolute -top-6 -translate-x-1/2 rounded bg-[#0d0e11]/92 px-1.5 py-0.5 font-mono text-[11px] text-zinc-100 tabular-nums"
            >
              {formatDuration(hoverTime.sec)}
            </span>
          )}
          <div
            className={`relative w-full overflow-hidden rounded-full bg-white/22 transition-[height] duration-150 ${
              isScrubbing ? 'h-[6px]' : 'h-[3.5px] group-hover:h-[6px]'
            }`}
          >
            <div
              className="absolute inset-y-0 left-0 bg-white/28"
              style={{ width: `${bufferedPct}%` }}
            />
            {hoverTime && !isScrubbing && (
              <div
                className="pointer-events-none absolute inset-y-0 bg-amber-400/45"
                style={{
                  left: `${Math.min(displayProgressPct, hoverTime.ratio * 100)}%`,
                  width: `${Math.abs(hoverTime.ratio * 100 - displayProgressPct)}%`,
                }}
              />
            )}
            <div
              className="absolute inset-y-0 left-0 bg-white"
              style={{ width: `${displayProgressPct}%` }}
            />
          </div>
          <span
            style={{ left: `${displayProgressPct}%` }}
            className={`pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-zinc-100 shadow transition-opacity sm:h-2.5 sm:w-2.5 ${
              isScrubbing ? 'opacity-100' : 'opacity-90 sm:opacity-0 sm:group-hover:opacity-100'
            }`}
          />
        </div>

        {/* 控件行 */}
        <div
          onClick={e => e.stopPropagation()}
          onPointerDown={e => {
            if (e.pointerType !== 'mouse') touchGestureRef.current.lastTouchAt = Date.now();
            e.stopPropagation();
          }}
          className={`flex items-center justify-between gap-1.5 sm:gap-3 ${
            controlsVisible || paused || isScrubbing ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          <div className="flex min-w-0 items-center gap-1 sm:gap-2.5">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={paused ? '播放' : '暂停'}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-zinc-100 transition-colors hover:bg-white/10 sm:h-7 sm:w-7"
            >
              {paused ? (
                <Play className="h-4 w-4 fill-current" strokeWidth={1.5} />
              ) : (
                <Pause className="h-4 w-4 fill-current" strokeWidth={1.5} />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                seekTo(currentTimeRef.current - 10);
                setSpinBtn(prev => ({ dir: 'back', seq: (prev?.seq ?? 0) + 1 }));
                triggerCenterFlash('back');
              }}
              title="快退 10 秒"
              aria-label="快退 10 秒"
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:inline-flex"
            >
              <span
                key={spinBtn?.dir === 'back' ? spinBtn.seq : 0}
                className={spinBtn?.dir === 'back' ? 'cb-spin-back inline-flex' : 'inline-flex'}
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                seekTo(currentTimeRef.current + 10);
                setSpinBtn(prev => ({ dir: 'fwd', seq: (prev?.seq ?? 0) + 1 }));
                triggerCenterFlash('fwd');
              }}
              title="快进 10 秒"
              aria-label="快进 10 秒"
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:inline-flex"
            >
              <span
                key={spinBtn?.dir === 'fwd' ? spinBtn.seq : 0}
                className={spinBtn?.dir === 'fwd' ? 'cb-spin-fwd inline-flex' : 'inline-flex'}
              >
                <RotateCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              </span>
            </button>

            {onNextEpisode && (
              <button
                type="button"
                onClick={onNextEpisode}
                title="下一集 (N)"
                aria-label="下一集"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/10 hover:text-white sm:h-7 sm:w-7"
              >
                <SkipForward className="h-4 w-4" strokeWidth={1.5} />
              </button>
            )}

            <div className="group/vol hidden items-center gap-1.5 sm:flex">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? '取消静音' : '静音'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
              >
                {muted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <Volume2 className="h-4 w-4" strokeWidth={1.5} />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={e => applyVolume(Number(e.target.value))}
                aria-label="音量"
                className="h-1 w-16 cursor-pointer accent-white"
              />
            </div>

            <span className="truncate whitespace-nowrap font-mono text-[11px] text-zinc-200 tabular-nums sm:text-[11.5px]">
              {formatDuration(isScrubbing && hoverTime ? hoverTime.sec : currentTime)}
              <span className="text-zinc-500"> / {formatDuration(duration)}</span>
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5">
            {onLaunchNativePlayer && (
              <button
                type="button"
                onClick={onLaunchNativePlayer}
                title="使用客户端原生播放器全屏硬解播放"
                className="hidden h-7 shrink-0 items-center gap-1 rounded-md bg-amber-400/15 px-2 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/25 sm:inline-flex"
              >
                <Tv className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>原生播放</span>
              </button>
            )}

            {onToggleDanmaku && (
              <button
                type="button"
                onClick={onToggleDanmaku}
                title={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
                aria-label={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors sm:h-7 sm:w-auto sm:gap-1 sm:px-2 sm:text-xs sm:font-medium ${
                  danmakuEnabled && sortedDanmaku.length > 0
                    ? 'text-amber-300 hover:bg-white/10'
                    : 'text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                }`}
              >
                <MessageSquareText className="h-4 w-4 sm:h-3.5 sm:w-3.5" strokeWidth={1.75} />
                <span className="hidden md:inline">弹幕</span>
              </button>
            )}

            {audioTracks.length > 0 && (
              <button
                type="button"
                onClick={() => setOpenMenu(m => (m === 'audio' ? 'none' : 'audio'))}
                className={`hidden h-7 shrink-0 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors sm:inline-flex sm:items-center ${
                  openMenu === 'audio'
                    ? 'bg-white/12 text-amber-300'
                    : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                音轨
              </button>
            )}

            {(subTracks.length > 0 || Boolean(onOpenSubtitleSearch)) && (
              <button
                type="button"
                onClick={() => {
                  if (subTracks.length > 0) {
                    setOpenMenu(m => (m === 'sub' ? 'none' : 'sub'));
                  } else {
                    onOpenSubtitleSearch?.();
                  }
                }}
                className={`hidden h-7 shrink-0 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors sm:inline-flex sm:items-center ${
                  openMenu === 'sub'
                    ? 'bg-white/12 text-amber-300'
                    : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                字幕
              </button>
            )}

            <button
              type="button"
              onClick={toggleStatsPanel}
              title="实时网速与解码状态 (快捷键 I)"
              className={`hidden h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors sm:inline-flex ${
                statsPanelOpen
                  ? 'bg-amber-400/16 text-amber-300'
                  : telemetry?.tone === 'bad'
                    ? 'text-rose-300 hover:bg-white/10'
                    : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Activity className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>状态</span>
            </button>

            <button
              type="button"
              onClick={() => setOpenMenu(m => (m === 'fit' ? 'none' : 'fit'))}
              title="画面填充模式（适应 / 平铺 / 拉伸）"
              className={`hidden h-7 shrink-0 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors sm:inline-flex sm:items-center ${
                openMenu === 'fit' || fitMode !== 'contain'
                  ? 'text-amber-300 hover:bg-white/10'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {currentFitLabel}
            </button>

            <button
              type="button"
              onClick={() => setOpenMenu(m => (m === 'speed' ? 'none' : 'speed'))}
              className={`inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-xs font-medium tabular-nums transition-colors sm:h-7 ${
                openMenu === 'speed' || playbackRate !== 1
                  ? 'text-amber-300 hover:bg-white/10'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {formatPlaybackRate(playbackRate)}
            </button>

            {/* 手机竖屏收纳入口：静音、画面比例、音轨、字幕、状态、原生硬解 */}
            <button
              type="button"
              onClick={() => setOpenMenu(m => (m === 'more' ? 'none' : 'more'))}
              aria-label="更多播放选项"
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors sm:hidden ${
                openMenu === 'more' || statsPanelOpen || muted || fitMode !== 'contain'
                  ? 'bg-white/12 text-amber-300'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} />
            </button>

            {effectiveCanPip && (
              <button
                type="button"
                onClick={handleTogglePip}
                title={isPip ? '退出画中画' : '画中画小窗置顶'}
                aria-label={isPip ? '退出画中画' : '画中画'}
                className={`hidden h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors sm:inline-flex ${
                  isPip
                    ? 'bg-amber-400/16 text-amber-300'
                    : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                <PictureInPicture2 className="h-4 w-4" strokeWidth={1.6} />
              </button>
            )}

            <button
              type="button"
              onClick={toggleWebFullscreen}
              title={isWebFullscreen ? '退出窗口内全屏 (W / Esc)' : '窗口内全屏 (W)'}
              aria-label={isWebFullscreen ? '退出窗口内全屏' : '窗口内全屏'}
              className={`hidden h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors sm:inline-flex ${
                isWebFullscreen
                  ? 'bg-white/12 text-amber-300'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Monitor className="h-4 w-4" strokeWidth={1.5} />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen || (isMobileDevice() && isWebFullscreen) ? '退出全屏 (F)' : '全屏 (F)'}
              aria-label="全屏"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/10 hover:text-white sm:h-7 sm:w-7"
            >
              {isFullscreen || (isMobileDevice() && isWebFullscreen) ? (
                <Minimize className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <Maximize className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}
