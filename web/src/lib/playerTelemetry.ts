import type { PlayerEngineKind } from '../components/UnifiedPlayerView';

export type TelemetrySpeedSource =
  | 'hls'
  | 'mpegts'
  | 'wasm'
  | 'mpv'
  | 'ios-native'
  | 'decoded'
  | 'buffered'
  | 'none';

export type TelemetryHealthTone = 'ok' | 'warn' | 'bad';

export interface PlayerTelemetrySnapshot {
  engine: PlayerEngineKind;
  /** 实时拉流速率（字节/秒），null 表示尚未测得或缓冲已满待机 */
  speedBps: number | null;
  /** 速率采集来源 */
  speedSource: TelemetrySpeedSource;
  /** 是否由缓冲增量/解码字节估算（原生直连视频场景） */
  speedEstimated: boolean;
  /** 浏览器是否处于缓冲已满暂停拉流状态 */
  bufferIdleFull: boolean;
  /** 当前播放点前方的连续已缓冲时长（秒） */
  bufferAheadSec: number;
  /** 片源估算平均码率（字节/秒） */
  avgBitrateBps: number | null;
  /** 实时渲染帧率 */
  currentFps: number | null;
  /** 片源标称帧率（如 60 / 24） */
  sourceFps: number | null;
  /** 累计渲染视频帧数 */
  totalFrames: number;
  /** 累计丢帧数 */
  droppedFrames: number;
  /** 近期窗口丢帧率（0..1） */
  recentDropRate: number;
  /** 是否正在缓冲/加载 */
  loading: boolean;
  paused: boolean;
  /** 连续缓冲卡顿秒数 */
  stallDurationSec: number;
  /** 网络/拉流状态短文案 */
  networkStateLabel: string;
  /** 解码方式说明 */
  decodeLabel: string;
  /** 转码状态标签（如 未转码 / 前端软拆封装 / 解码吃力） */
  transcodeTag: string;
  transcodeTone: TelemetryHealthTone;
  /** 最近最多 15 个速率采样点（字节/秒） */
  speedHistoryBps: number[];
  /** 综合健康等级 */
  tone: TelemetryHealthTone;
  /** 诊断详情文案 */
  diagnosis: string;
  /** 缓冲转圈下方副文案 */
  loadingHint: string;
}

export function formatSpeedBps(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps) || bps < 0) return '测速中…';
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  const kb = bps / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(kb >= 10 ? 0 : 1)} KB/s`;
  const mb = kb / 1024;
  return `${mb >= 10 ? mb.toFixed(1) : mb.toFixed(2)} MB/s`;
}

export function formatBufferSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0.0s';
  if (sec >= 60) return `${Math.round(sec)}s`;
  return `${sec >= 10 ? sec.toFixed(1) : sec.toFixed(1)}s`;
}

export interface EvaluateTelemetryInput {
  engine: PlayerEngineKind;
  quark?: 'original' | 'cloud';
  speedBps: number | null;
  speedSource: TelemetrySpeedSource;
  speedEstimated: boolean;
  bufferIdleFull: boolean;
  bufferAheadSec: number;
  avgBitrateBps: number | null;
  currentFps: number | null;
  sourceFps: number | null;
  totalFrames: number;
  droppedFrames: number;
  recentDropRate: number;
  loading: boolean;
  paused: boolean;
  stallDurationSec: number;
  networkStateLabel: string;
  decodeLabelOverride?: string;
  speedHistoryBps: number[];
}

export function evaluateTelemetry(input: EvaluateTelemetryInput): PlayerTelemetrySnapshot {
  const {
    engine,
    speedBps,
    speedSource,
    speedEstimated,
    bufferIdleFull,
    bufferAheadSec,
    avgBitrateBps,
    currentFps,
    sourceFps,
    totalFrames,
    droppedFrames,
    recentDropRate,
    loading,
    paused,
    stallDurationSec,
    networkStateLabel,
    decodeLabelOverride,
    speedHistoryBps,
  } = input;

  const isWasm = engine === 'wasm';
  const isMpv = engine === 'mpv';
  const isIosNative = engine === 'ios-native';

  const decodeLabel =
    decodeLabelOverride ||
    (isMpv
      ? 'libmpv 硬解'
      : isIosNative
        ? 'VideoToolbox 硬解'
        : isWasm
          ? 'WebCodecs + WASM'
          : '浏览器原生直解');

  const hasDecodeDrop =
    !loading &&
    !paused &&
    ((recentDropRate >= 0.12 && droppedFrames >= 12) ||
      (sourceFps !== null &&
        sourceFps >= 20 &&
        currentFps !== null &&
        currentFps > 1 &&
        currentFps < sourceFps * 0.72 &&
        droppedFrames >= 15));

  const speedBelowBitrate =
    speedBps !== null &&
    avgBitrateBps !== null &&
    avgBitrateBps > 0 &&
    !bufferIdleFull &&
    speedBps < avgBitrateBps * 0.85;

  const isSevereNetworkStall =
    (loading && stallDurationSec >= 2 && bufferAheadSec < 3) ||
    (loading && speedBelowBitrate) ||
    (!bufferIdleFull && speedBps !== null && speedBps < 120 * 1024 && bufferAheadSec < 2.5 && !paused);

  const isMildNetworkSlow =
    !isSevereNetworkStall &&
    !bufferIdleFull &&
    ((loading && bufferAheadSec < 5) ||
      (speedBelowBitrate && bufferAheadSec < 12) ||
      (bufferAheadSec < 3 && !paused && speedBps !== null));

  let tone: TelemetryHealthTone = 'ok';
  if (isSevereNetworkStall) {
    tone = 'bad';
  } else if (hasDecodeDrop || isMildNetworkSlow || isWasm) {
    tone = hasDecodeDrop && recentDropRate >= 0.25 ? 'bad' : 'warn';
  }

  let transcodeTag = '未转码';
  let transcodeTone: TelemetryHealthTone = 'ok';
  if (hasDecodeDrop) {
    transcodeTag = '解码吃力';
    transcodeTone = 'bad';
  } else if (isWasm) {
    transcodeTag = '前端软拆封装';
    transcodeTone = 'warn';
  }

  const avgNeedText = avgBitrateBps ? formatSpeedBps(avgBitrateBps) : null;
  const speedText = bufferIdleFull ? '缓冲已满' : formatSpeedBps(speedBps);

  let diagnosis = '';
  let loadingHint = '';

  if (input.quark && !hasDecodeDrop) {
    const source = input.quark === 'cloud' ? '夸克云端画质' : '夸克原画';
    if (input.quark === 'cloud') transcodeTag = '夸克云端';
    const need = avgNeedText ? `，当前画质约需 ${avgNeedText}` : '';
    loadingHint = `${source}直连${need}`;
    if (paused) {
      diagnosis = `播放已暂停，已缓冲 ${formatBufferSec(bufferAheadSec)}。`;
    } else if (isSevereNetworkStall || isMildNetworkSlow) {
      const suggestion = input.quark === 'cloud' ? '若持续卡顿，可尝试换线。' : '可选择流畅画质，或让自动模式按网速切换。';
      diagnosis = `${source}缓冲偏低，剩余 ${formatBufferSec(bufferAheadSec)}${need}。${suggestion}`;
    } else {
      diagnosis = `${source}直连，已缓冲 ${formatBufferSec(bufferAheadSec)}，视频由本机直接接收。`;
    }
  } else if (isSevereNetworkStall) {
    const needPart = avgNeedText ? `低于片源均码率 ${avgNeedText}` : '拉流速度偏低';
    diagnosis = isWasm
      ? `瓶颈诊断：当前为前端兼容解码（无服务端转码），拉流速率 ${speedText}，${needPart}，属于源站/网盘限速，建议换线路或换站。`
      : `瓶颈诊断：当前未转码（0 VPS 流量直连），拉流仅 ${speedText}，${needPart}，属于源站/网盘限速，建议切换线路或换站。`;
    loadingHint = isWasm
      ? `前端兼容解码（未服务端转码）· ${needPart}`
      : `原生直解（未转码）· ${needPart}`;
  } else if (hasDecodeDrop) {
    const fpsPart =
      currentFps !== null && sourceFps !== null
        ? `当前仅 ${currentFps.toFixed(1)}/${sourceFps} fps`
        : `已丢帧 ${droppedFrames}`;
    diagnosis = `瓶颈诊断：网速和缓冲正常，卡顿来自浏览器解码吃力（${fpsPart}，未服务端转码）。建议检查浏览器硬件加速或切换更低码率线路。`;
    loadingHint = `解码负载较高（${fpsPart}）`;
  } else if (isWasm) {
    diagnosis =
      '当前已自动切至前端兼容解码（MKV 拆封装 + WASM 音频软解，无服务端转码）。高码率 4K 负载较高，桌面端使用 libmpv 会更流畅。';
    loadingHint = 'WASM 拆封装 + 音频软解（无服务端转码）';
  } else if (isMildNetworkSlow) {
    const needPart = avgNeedText ? `片源均码率约 ${avgNeedText}` : '正在持续拉流缓冲';
    diagnosis = `当前未转码直连，拉流速率偏紧（${speedText}，${needPart}），已缓冲 ${formatBufferSec(bufferAheadSec)}，若频繁卡顿可尝试换线路。`;
    loadingHint = `原生直解（未转码）· ${needPart}`;
  } else if (bufferIdleFull) {
    diagnosis = `运行良好：${decodeLabel}（未转码），前方缓冲已达 ${formatBufferSec(bufferAheadSec)}，浏览器已暂停预下载以节省带宽。`;
    loadingHint = `${decodeLabel}（未转码）`;
  } else {
    const ratioNote =
      speedBps !== null && avgBitrateBps && avgBitrateBps > 0 && speedBps >= avgBitrateBps * 1.5
        ? `，拉流速率约为片源均码率的 ${(speedBps / avgBitrateBps).toFixed(1)} 倍`
        : '';
    diagnosis = `运行良好：${decodeLabel}（未转码）${ratioNote}，缓冲 ${formatBufferSec(bufferAheadSec)}，播放流畅。`;
    loadingHint = `${decodeLabel}（未转码）`;
  }

  return {
    engine,
    speedBps,
    speedSource,
    speedEstimated,
    bufferIdleFull,
    bufferAheadSec,
    avgBitrateBps,
    currentFps,
    sourceFps,
    totalFrames,
    droppedFrames,
    recentDropRate,
    loading,
    paused,
    stallDurationSec,
    networkStateLabel,
    decodeLabel,
    transcodeTag,
    transcodeTone,
    speedHistoryBps,
    tone,
    diagnosis,
    loadingHint,
  };
}
