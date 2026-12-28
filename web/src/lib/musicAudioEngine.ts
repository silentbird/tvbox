import {
  MUSIC_EQ_BANDS,
  MUSIC_REVERB_PRESETS,
  computeEffectiveBands,
  computeEffectivePeqFilters,
  computeEffectivePreampDb,
  volumeToPerceptualGain,
} from './musicDspConfig';
import { MAX_PEQ_BANDS } from './musicHeadphonePeq';
import type {
  MusicDspConfig,
  MusicHeadphoneProfile,
  MusicReverbPresetId,
} from './musicTypes';

export interface MusicAudioEngineCallbacks {
  onTimeUpdate: (positionSec: number, durationSec: number) => void;
  onPlaying: () => void;
  onPause: () => void;
  onEnded: () => void;
  onError: () => void;
  onCrossfadeTrigger?: (remainingSec: number) => void;
}

interface DspDeck {
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  fadeGain: GainNode;
}

const FADE_CLICK_SEC = 0.032;

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/** 构造极温和的偶次谐波软饱和曲线（模拟黑胶/电子管温暖感，零削波毛刺） */
function buildTubeWarmthCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const drive = 1 + amount * 2.4;
  const bias = amount * 0.06; // 轻微非对称引入偶次谐波
  const norm = Math.tanh(drive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const shaped = (Math.tanh(drive * (x + bias)) - Math.tanh(drive * bias)) / Math.max(0.001, norm);
    curve[i] = Math.max(-1, Math.min(1, shaped));
  }
  return curve;
}

/** 生成轻量化程序化立体声房间脉冲响应（无需外部音频资源，纯客户端毫秒级生成并缓存） */
function buildImpulseResponse(
  ctx: AudioContext,
  presetId: Exclude<MusicReverbPresetId, 'off'>,
): AudioBuffer {
  const def = MUSIC_REVERB_PRESETS.find(r => r.id === presetId) ?? MUSIC_REVERB_PRESETS[1];
  const sr = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sr * def.decaySec));
  const predelaySamples = Math.floor((def.predelayMs / 1000) * sr);
  const buffer = ctx.createBuffer(2, length, sr);

  // 高频阻尼一阶低通系数
  const rc = 1 / (2 * Math.PI * def.dampingHz);
  const dt = 1 / sr;
  const alpha = dt / (rc + dt);

  // 使用可复现伪随机序列，避免每次生成听感漂移
  let seed = presetId.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 1337) >>> 0;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      if (i < predelaySamples) {
        data[i] = 0;
        continue;
      }
      const t = (i - predelaySamples) / Math.max(1, length - predelaySamples);
      // 早期反射微脉冲 + 指数衰减扩散尾音
      const env = Math.pow(1 - t, 2.7);
      const raw = nextRand() * env;
      lp += alpha * (raw - lp);
      data[i] = lp * 0.65;
    }
    // 添加几条清晰早期反射，让房间空间更真实自然
    const earlyMs = ch === 0 ? [9, 17, 29, 43] : [11, 21, 33, 47];
    for (let e = 0; e < earlyMs.length; e++) {
      const idx = predelaySamples + Math.floor((earlyMs[e] / 1000) * sr);
      if (idx < length) {
        data[idx] += (e % 2 === 0 ? 1 : -1) * (0.28 / (e + 1));
      }
    }
  }
  return buffer;
}

/**
 * CineBox 双路 Web 音频引擎：
 * - Bypass 通道：独立干净 `<audio>`，永不绑定 `MediaElementAudioSourceNode`，无 CORS 限制、零重采样干预、零额外代理流量；
 * - DSP 通道：双 Deck（A/B）永久挂载在单一 `AudioContext`，支持 10 段参量 EQ、自动净空 Preamp、黑胶温暖度、
 *   Mid-Side 声场拓宽、耳机 Binaural Crossfeed、程序化卷积空间混响、智能响度均衡、防削波真峰值限幅、
 *   对数音量曲线、32ms 防爆音淡入淡出、0~6s 切歌交叉淡化（Crossfade）及实时频谱采样。
 */
export class MusicAudioEngine {
  private callbacks: MusicAudioEngineCallbacks;
  private mode: 'bypass' | 'dsp' = 'bypass';
  private volume = 0.85;
  private muted = false;
  private dspConfig: MusicDspConfig | null = null;
  private customHeadphones: readonly MusicHeadphoneProfile[] = [];
  private crossfadeNotifiedForSrc = '';

  // 干净直出通道
  private bypassEl: HTMLAudioElement | null = null;

  // Web Audio DSP 通道
  private ctx: AudioContext | null = null;
  private decks: [DspDeck, DspDeck] | null = null;
  private activeDeckIdx: 0 | 1 = 0;

  // DSP 节点引用
  private preampGain: GainNode | null = null;
  private peqFilters: BiquadFilterNode[] = [];
  private eqFilters: BiquadFilterNode[] = [];
  private tubeDryGain: GainNode | null = null;
  private tubeWetGain: GainNode | null = null;
  private tubeShaper: WaveShaperNode | null = null;
  private msMidGain: GainNode | null = null;
  private msSideGain: GainNode | null = null;
  private msNormGain: GainNode | null = null;
  private cfDirectL: GainNode | null = null;
  private cfDirectR: GainNode | null = null;
  private cfCrossLtoR: GainNode | null = null;
  private cfCrossRtoL: GainNode | null = null;
  private reverbDryGain: GainNode | null = null;
  private reverbWetGain: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbPresetLoaded: MusicReverbPresetId = 'off';
  private irCache = new Map<string, AudioBuffer>();
  private loudDryGain: GainNode | null = null;
  private loudWetGain: GainNode | null = null;
  private limiterDryGain: GainNode | null = null;
  private limiterWetGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  private activeCrossfadeTimer: number | null = null;

  constructor(callbacks: MusicAudioEngineCallbacks) {
    this.callbacks = callbacks;
  }

  updateCallbacks(callbacks: MusicAudioEngineCallbacks): void {
    this.callbacks = callbacks;
  }

  getActiveMode(): 'bypass' | 'dsp' {
    return this.mode;
  }

  getContextSampleRate(): number | null {
    return this.ctx?.sampleRate ?? null;
  }

  getActiveElement(): HTMLAudioElement | null {
    if (this.mode === 'dsp' && this.decks) {
      return this.decks[this.activeDeckIdx].el;
    }
    return this.bypassEl;
  }

  hasSource(): boolean {
    return Boolean(this.getActiveElement()?.src);
  }

  isPaused(): boolean {
    const el = this.getActiveElement();
    return !el || el.paused;
  }

  getCurrentTime(): number {
    return this.getActiveElement()?.currentTime || 0;
  }

  getDuration(): number {
    const d = this.getActiveElement()?.duration;
    return d && Number.isFinite(d) && d > 0 ? d : 0;
  }

  private bindElementEvents(el: HTMLAudioElement, isCurrent: () => boolean): void {
    el.addEventListener('timeupdate', () => {
      if (!isCurrent()) return;
      const pos = el.currentTime || 0;
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
      this.callbacks.onTimeUpdate(pos, dur);

      // 交叉淡化触发检测（仅在 DSP 模式下且设置了 crossfadeSec > 0）
      const cfSec = this.dspConfig?.enabled ? this.dspConfig.crossfadeSec : 0;
      if (
        this.mode === 'dsp' &&
        cfSec > 0 &&
        dur > cfSec + 4 &&
        !el.paused &&
        el.src &&
        this.crossfadeNotifiedForSrc !== el.src
      ) {
        const remaining = dur - pos;
        if (remaining > 0.25 && remaining <= cfSec + 0.15) {
          this.crossfadeNotifiedForSrc = el.src;
          this.callbacks.onCrossfadeTrigger?.(remaining);
        }
      }
    });
    el.addEventListener('durationchange', () => {
      if (!isCurrent()) return;
      const pos = el.currentTime || 0;
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
      this.callbacks.onTimeUpdate(pos, dur);
    });
    el.addEventListener('playing', () => {
      if (!isCurrent()) return;
      this.callbacks.onPlaying();
    });
    el.addEventListener('pause', () => {
      if (!isCurrent()) return;
      this.callbacks.onPause();
    });
    el.addEventListener('ended', () => {
      if (!isCurrent()) return;
      this.callbacks.onEnded();
    });
    el.addEventListener('error', () => {
      if (!isCurrent()) return;
      // 忽略清空 src 时触发的空错
      if (!el.getAttribute('src')) return;
      this.callbacks.onError();
    });
  }

  private ensureBypassElement(): HTMLAudioElement {
    if (this.bypassEl) return this.bypassEl;
    const el = document.createElement('audio');
    el.preload = 'auto';
    el.volume = volumeToPerceptualGain(this.volume);
    el.muted = this.muted;
    this.bindElementEvents(el, () => this.mode === 'bypass');
    this.bypassEl = el;
    return el;
  }

  private ensureDspGraph(): boolean {
    if (this.ctx && this.decks) return true;
    const AudioCtxCtor =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtxCtor) return false;

    try {
      const ctx = new AudioCtxCtor({ latencyHint: 'playback' });
      const createDeck = (idx: 0 | 1): DspDeck => {
        const el = document.createElement('audio');
        el.preload = 'auto';
        el.crossOrigin = 'anonymous';
        el.volume = 1; // 音量交由 DSP 末级对数 MasterGain 控制
        el.muted = false;
        this.bindElementEvents(el, () => this.mode === 'dsp' && this.activeDeckIdx === idx);
        const source = ctx.createMediaElementSource(el);
        const fadeGain = ctx.createGain();
        fadeGain.gain.value = idx === 0 ? 1 : 0;
        source.connect(fadeGain);
        return { el, source, fadeGain };
      };

      const deckA = createDeck(0);
      const deckB = createDeck(1);

      // 1. 汇流总输入 -> Preamp 净空衰减
      const busIn = ctx.createGain();
      deckA.fadeGain.connect(busIn);
      deckB.fadeGain.connect(busIn);

      const preampGain = ctx.createGain();
      busIn.connect(preampGain);

      // 2a. 10 槽自由频率/自由 Q 值真 PEQ 耳机校准链路（与场景 EQ 独立叠加）
      let lastNode: AudioNode = preampGain;
      const peqFilters: BiquadFilterNode[] = Array.from({ length: MAX_PEQ_BANDS }, () => {
        const filter = ctx.createBiquadFilter();
        filter.type = 'peaking';
        filter.frequency.value = 1000;
        filter.Q.value = 1.41;
        filter.gain.value = 0;
        lastNode.connect(filter);
        lastNode = filter;
        return filter;
      });

      // 2b. 10 段参量均衡器链路
      const eqFilters: BiquadFilterNode[] = MUSIC_EQ_BANDS.map((freq, i) => {
        const filter = ctx.createBiquadFilter();
        filter.type = i === 0 ? 'lowshelf' : i === MUSIC_EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
        filter.frequency.value = freq;
        filter.Q.value = filter.type === 'peaking' ? 1.41 : 0.707;
        filter.gain.value = 0;
        lastNode.connect(filter);
        lastNode = filter;
        return filter;
      });

      // 3. 黑胶/胆机温暖度（干湿并联 WaveShaper）
      const tubeDryGain = ctx.createGain();
      const tubeWetGain = ctx.createGain();
      const tubeShaper = ctx.createWaveShaper();
      tubeShaper.oversample = '2x';
      tubeShaper.curve = buildTubeWarmthCurve(0.35);
      const tubeOut = ctx.createGain();
      tubeDryGain.gain.value = 1;
      tubeWetGain.gain.value = 0;
      lastNode.connect(tubeDryGain);
      tubeDryGain.connect(tubeOut);
      lastNode.connect(tubeShaper);
      tubeShaper.connect(tubeWetGain);
      tubeWetGain.connect(tubeOut);

      // 4. Mid-Side 立体声声场拓宽矩阵
      const msSplit = ctx.createChannelSplitter(2);
      const msMerge = ctx.createChannelMerger(2);
      const lToMid = ctx.createGain();
      const rToMid = ctx.createGain();
      lToMid.gain.value = 0.5;
      rToMid.gain.value = 0.5;
      const lToSide = ctx.createGain();
      const rToSide = ctx.createGain();
      lToSide.gain.value = 0.5;
      rToSide.gain.value = -0.5;

      const msMidGain = ctx.createGain();
      const msSideGain = ctx.createGain();
      const sideInv = ctx.createGain();
      sideInv.gain.value = -1;
      const msNormGain = ctx.createGain();

      tubeOut.connect(msSplit);
      msSplit.connect(lToMid, 0);
      msSplit.connect(rToMid, 1);
      msSplit.connect(lToSide, 0);
      msSplit.connect(rToSide, 1);
      lToMid.connect(msMidGain);
      rToMid.connect(msMidGain);
      lToSide.connect(msSideGain);
      rToSide.connect(msSideGain);
      msSideGain.connect(sideInv);
      msMidGain.connect(msMerge, 0, 0);
      msSideGain.connect(msMerge, 0, 0);
      msMidGain.connect(msMerge, 0, 1);
      sideInv.connect(msMerge, 0, 1);
      msMerge.connect(msNormGain);

      // 5. 耳机 Binaural Crossfeed（700Hz 低通 + 0.28ms 耳间延迟交叉串音）
      const cfSplit = ctx.createChannelSplitter(2);
      const cfMerge = ctx.createChannelMerger(2);
      const cfDirectL = ctx.createGain();
      const cfDirectR = ctx.createGain();
      const cfLpL = ctx.createBiquadFilter();
      const cfLpR = ctx.createBiquadFilter();
      cfLpL.type = 'lowpass';
      cfLpR.type = 'lowpass';
      cfLpL.frequency.value = 700;
      cfLpR.frequency.value = 700;
      const cfDelayL = ctx.createDelay(0.01);
      const cfDelayR = ctx.createDelay(0.01);
      cfDelayL.delayTime.value = 0.00028;
      cfDelayR.delayTime.value = 0.00028;
      const cfCrossLtoR = ctx.createGain();
      const cfCrossRtoL = ctx.createGain();
      cfDirectL.gain.value = 1;
      cfDirectR.gain.value = 1;
      cfCrossLtoR.gain.value = 0;
      cfCrossRtoL.gain.value = 0;

      msNormGain.connect(cfSplit);
      cfSplit.connect(cfDirectL, 0);
      cfSplit.connect(cfDirectR, 1);
      cfDirectL.connect(cfMerge, 0, 0);
      cfDirectR.connect(cfMerge, 0, 1);
      cfSplit.connect(cfLpL, 0);
      cfLpL.connect(cfDelayL);
      cfDelayL.connect(cfCrossLtoR);
      cfCrossLtoR.connect(cfMerge, 0, 1);
      cfSplit.connect(cfLpR, 1);
      cfLpR.connect(cfDelayR);
      cfDelayR.connect(cfCrossRtoL);
      cfCrossRtoL.connect(cfMerge, 0, 0);

      // 6. 卷积空间混响（干湿并联）
      const reverbDryGain = ctx.createGain();
      const reverbWetGain = ctx.createGain();
      const reverbConvolver = ctx.createConvolver();
      reverbConvolver.normalize = true;
      const reverbOut = ctx.createGain();
      reverbDryGain.gain.value = 1;
      reverbWetGain.gain.value = 0;
      cfMerge.connect(reverbDryGain);
      reverbDryGain.connect(reverbOut);
      cfMerge.connect(reverbConvolver);
      reverbConvolver.connect(reverbWetGain);
      reverbWetGain.connect(reverbOut);

      // 7. 智能响度均衡（温柔动态压缩 + 补偿增益，干湿可切）
      const loudDryGain = ctx.createGain();
      const loudWetGain = ctx.createGain();
      const loudComp = ctx.createDynamicsCompressor();
      loudComp.threshold.value = -24;
      loudComp.knee.value = 18;
      loudComp.ratio.value = 3.2;
      loudComp.attack.value = 0.015;
      loudComp.release.value = 0.28;
      const loudMakeup = ctx.createGain();
      loudMakeup.gain.value = dbToLinear(3.2);
      const loudOut = ctx.createGain();
      loudDryGain.gain.value = 1;
      loudWetGain.gain.value = 0;
      reverbOut.connect(loudDryGain);
      loudDryGain.connect(loudOut);
      reverbOut.connect(loudComp);
      loudComp.connect(loudMakeup);
      loudMakeup.connect(loudWetGain);
      loudWetGain.connect(loudOut);

      // 8. 防削波真峰值限幅器（True-Peak Limiter）
      const limiterDryGain = ctx.createGain();
      const limiterWetGain = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.0;
      limiter.knee.value = 3;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;
      const limiterOut = ctx.createGain();
      limiterDryGain.gain.value = 0;
      limiterWetGain.gain.value = 1;
      loudOut.connect(limiterDryGain);
      limiterDryGain.connect(limiterOut);
      loudOut.connect(limiter);
      limiter.connect(limiterWetGain);
      limiterWetGain.connect(limiterOut);

      // 9. 主对数音量控制 + 实时频谱分析仪
      const masterGain = ctx.createGain();
      masterGain.gain.value = this.muted ? 0 : volumeToPerceptualGain(this.volume);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.78;

      limiterOut.connect(masterGain);
      masterGain.connect(analyser);
      analyser.connect(ctx.destination);

      this.ctx = ctx;
      this.decks = [deckA, deckB];
      this.preampGain = preampGain;
      this.peqFilters = peqFilters;
      this.eqFilters = eqFilters;
      this.tubeDryGain = tubeDryGain;
      this.tubeWetGain = tubeWetGain;
      this.tubeShaper = tubeShaper;
      this.msMidGain = msMidGain;
      this.msSideGain = msSideGain;
      this.msNormGain = msNormGain;
      this.cfDirectL = cfDirectL;
      this.cfDirectR = cfDirectR;
      this.cfCrossLtoR = cfCrossLtoR;
      this.cfCrossRtoL = cfCrossRtoL;
      this.reverbDryGain = reverbDryGain;
      this.reverbWetGain = reverbWetGain;
      this.reverbConvolver = reverbConvolver;
      this.loudDryGain = loudDryGain;
      this.loudWetGain = loudWetGain;
      this.limiterDryGain = limiterDryGain;
      this.limiterWetGain = limiterWetGain;
      this.masterGain = masterGain;
      this.analyser = analyser;

      if (this.dspConfig) {
        this.applyDspConfig(this.dspConfig, this.customHeadphones);
      }
      return true;
    } catch {
      return false;
    }
  }

  private cancelCrossfadeTimer(): void {
    if (this.activeCrossfadeTimer !== null) {
      window.clearTimeout(this.activeCrossfadeTimer);
      this.activeCrossfadeTimer = null;
    }
  }

  /** 实时平滑更新所有 DSP 参数（含自由频点/Q 值耳机 PEQ 校准，无爆音） */
  applyDspConfig(
    config: MusicDspConfig,
    customHeadphones: readonly MusicHeadphoneProfile[] = this.customHeadphones,
  ): void {
    this.dspConfig = config;
    this.customHeadphones = customHeadphones;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const tau = 0.025;

    const effectiveBands = computeEffectiveBands(config);
    const activePeq = computeEffectivePeqFilters(config, customHeadphones);
    const effectivePreampDb = computeEffectivePreampDb(config, effectiveBands, activePeq);

    if (this.preampGain) {
      this.preampGain.gain.setTargetAtTime(dbToLinear(effectivePreampDb), now, tau);
    }

    for (let i = 0; i < this.peqFilters.length; i++) {
      const node = this.peqFilters[i];
      const band = activePeq[i];
      if (band && Math.abs(band.gainDb) >= 0.01) {
        if (node.type !== band.type) node.type = band.type;
        const maxFreq = Math.min(band.freq, this.ctx.sampleRate * 0.45);
        node.frequency.setTargetAtTime(maxFreq, now, tau);
        node.Q.setTargetAtTime(band.q, now, tau);
        node.gain.setTargetAtTime(band.gainDb, now, tau);
      } else {
        node.gain.setTargetAtTime(0, now, tau);
      }
    }

    for (let i = 0; i < this.eqFilters.length; i++) {
      this.eqFilters[i].gain.setTargetAtTime(effectiveBands[i] ?? 0, now, tau);
    }

    // 黑胶/胆机温暖度
    const warmth = config.tubeWarmth;
    if (this.tubeShaper && warmth > 0.01) {
      this.tubeShaper.curve = buildTubeWarmthCurve(warmth);
    }
    this.tubeDryGain?.gain.setTargetAtTime(1 - warmth * 0.45, now, tau);
    this.tubeWetGain?.gain.setTargetAtTime(warmth * 0.45, now, tau);

    // Mid-Side 立体声声场宽度
    const w = config.stereoWidth;
    const norm = 1 / (1 + Math.max(0, w - 1) * 0.25);
    this.msMidGain?.gain.setTargetAtTime(1, now, tau);
    this.msSideGain?.gain.setTargetAtTime(w, now, tau);
    this.msNormGain?.gain.setTargetAtTime(norm, now, tau);

    // 耳机交叉馈送
    const cf = config.crossfeed;
    this.cfDirectL?.gain.setTargetAtTime(1 - cf * 0.22, now, tau);
    this.cfDirectR?.gain.setTargetAtTime(1 - cf * 0.22, now, tau);
    this.cfCrossLtoR?.gain.setTargetAtTime(cf * 0.28, now, tau);
    this.cfCrossRtoL?.gain.setTargetAtTime(cf * 0.28, now, tau);

    // 卷积空间混响
    if (config.reverbPreset !== 'off' && config.reverbWet > 0.005) {
      if (this.reverbConvolver && this.reverbPresetLoaded !== config.reverbPreset) {
        const key = `${config.reverbPreset}:${this.ctx.sampleRate}`;
        let buf = this.irCache.get(key);
        if (!buf) {
          buf = buildImpulseResponse(this.ctx, config.reverbPreset);
          this.irCache.set(key, buf);
        }
        this.reverbConvolver.buffer = buf;
        this.reverbPresetLoaded = config.reverbPreset;
      }
      const wet = config.reverbWet;
      this.reverbDryGain?.gain.setTargetAtTime(1 - wet * 0.25, now, tau);
      this.reverbWetGain?.gain.setTargetAtTime(wet, now, tau);
    } else {
      this.reverbDryGain?.gain.setTargetAtTime(1, now, tau);
      this.reverbWetGain?.gain.setTargetAtTime(0, now, tau);
    }

    // 智能响度均衡
    this.loudDryGain?.gain.setTargetAtTime(config.loudnessNormalize ? 0 : 1, now, tau);
    this.loudWetGain?.gain.setTargetAtTime(config.loudnessNormalize ? 1 : 0, now, tau);

    // 真峰值防削波限幅器
    this.limiterDryGain?.gain.setTargetAtTime(config.limiterEnabled ? 0 : 1, now, tau);
    this.limiterWetGain?.gain.setTargetAtTime(config.limiterEnabled ? 1 : 0, now, tau);
  }

  setVolume(v: number, muted?: boolean): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (typeof muted === 'boolean') this.muted = muted;
    const gain = this.muted ? 0 : volumeToPerceptualGain(this.volume);
    if (this.bypassEl) {
      this.bypassEl.volume = volumeToPerceptualGain(this.volume);
      this.bypassEl.muted = this.muted;
    }
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.015);
    }
  }

  /** 加载并播放音轨，支持指定走直出 Bypass 还是 Web Audio DSP（含可选交叉淡化） */
  async loadAndPlay(opts: {
    url: string;
    useDsp: boolean;
    crossOriginAnonymous: boolean;
    seekSec?: number;
    autoplay?: boolean;
    crossfadeSec?: number;
  }): Promise<void> {
    this.cancelCrossfadeTimer();
    this.crossfadeNotifiedForSrc = '';
    const autoplay = opts.autoplay !== false;
    const wantDsp = opts.useDsp && this.ensureDspGraph();

    if (!wantDsp) {
      // 停掉可能仍在播放的 DSP Deck
      if (this.decks) {
        for (const d of this.decks) {
          d.el.pause();
          if (this.ctx) d.fadeGain.gain.setValueAtTime(0, this.ctx.currentTime);
        }
      }
      this.mode = 'bypass';
      const el = this.ensureBypassElement();
      el.pause();
      if (opts.crossOriginAnonymous) el.crossOrigin = 'anonymous';
      else el.removeAttribute('crossorigin');
      el.src = opts.url;
      el.load();
      el.volume = volumeToPerceptualGain(this.volume);
      el.muted = this.muted;

      if (opts.seekSec && opts.seekSec > 0) {
        this.applySeekWhenReady(el, opts.seekSec);
      }
      if (autoplay) {
        await el.play();
      }
      return;
    }

    // DSP 模式：先停掉直出通道
    if (this.bypassEl) {
      this.bypassEl.pause();
    }

    const ctx = this.ctx!;
    const decks = this.decks!;
    const cfSec = Math.max(0, Math.min(6, opts.crossfadeSec ?? 0));
    const prevIdx = this.activeDeckIdx;
    const prevDeck = decks[prevIdx];
    const shouldCrossfade =
      this.mode === 'dsp' && cfSec > 0.1 && autoplay && !prevDeck.el.paused && Boolean(prevDeck.el.src);

    const nextIdx: 0 | 1 = shouldCrossfade ? (prevIdx === 0 ? 1 : 0) : prevIdx;
    const nextDeck = decks[nextIdx];

    if (!shouldCrossfade) {
      for (const d of decks) {
        d.el.pause();
      }
    }

    this.mode = 'dsp';
    this.activeDeckIdx = nextIdx;

    nextDeck.el.crossOrigin = 'anonymous';
    nextDeck.el.src = opts.url;
    nextDeck.el.load();

    if (opts.seekSec && opts.seekSec > 0) {
      this.applySeekWhenReady(nextDeck.el, opts.seekSec);
    }

    if (this.dspConfig) {
      this.applyDspConfig(this.dspConfig, this.customHeadphones);
    }

    const now = ctx.currentTime;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    if (shouldCrossfade) {
      // 等功率（Equal-power近似）平滑交叉淡化：旧轨淡出、新轨淡入
      prevDeck.fadeGain.gain.cancelScheduledValues(now);
      prevDeck.fadeGain.gain.setValueAtTime(prevDeck.fadeGain.gain.value, now);
      prevDeck.fadeGain.gain.linearRampToValueAtTime(0, now + cfSec);

      nextDeck.fadeGain.gain.cancelScheduledValues(now);
      nextDeck.fadeGain.gain.setValueAtTime(0.0001, now);
      nextDeck.fadeGain.gain.linearRampToValueAtTime(1, now + cfSec);

      await nextDeck.el.play();

      this.activeCrossfadeTimer = window.setTimeout(() => {
        prevDeck.el.pause();
        prevDeck.el.removeAttribute('src');
        prevDeck.el.load();
        this.activeCrossfadeTimer = null;
      }, Math.ceil(cfSec * 1000) + 120);
    } else {
      const otherDeck = decks[nextIdx === 0 ? 1 : 0];
      otherDeck.fadeGain.gain.setValueAtTime(0, now);
      nextDeck.fadeGain.gain.cancelScheduledValues(now);
      nextDeck.fadeGain.gain.setValueAtTime(0.001, now);
      nextDeck.fadeGain.gain.linearRampToValueAtTime(1, now + FADE_CLICK_SEC);
      if (autoplay) {
        await nextDeck.el.play();
      }
    }
  }

  private applySeekWhenReady(el: HTMLAudioElement, targetSec: number): void {
    const apply = () => {
      const maxDur =
        Number.isFinite(el.duration) && el.duration > 0 ? el.duration - 0.5 : targetSec;
      el.currentTime = Math.min(targetSec, Math.max(0, maxDur));
    };
    if (el.readyState >= 1) {
      apply();
    } else {
      el.addEventListener('loadedmetadata', apply, { once: true });
    }
  }

  async play(): Promise<void> {
    const el = this.getActiveElement();
    if (!el?.src) return;
    if (this.mode === 'dsp' && this.ctx && this.decks) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => {});
      }
      const deck = this.decks[this.activeDeckIdx];
      const now = this.ctx.currentTime;
      deck.fadeGain.gain.cancelScheduledValues(now);
      deck.fadeGain.gain.setValueAtTime(0.001, now);
      deck.fadeGain.gain.linearRampToValueAtTime(1, now + FADE_CLICK_SEC);
    }
    await el.play();
  }

  pause(): void {
    this.cancelCrossfadeTimer();
    const el = this.getActiveElement();
    if (!el) return;
    if (this.mode === 'dsp' && this.ctx && this.decks && !el.paused) {
      const deck = this.decks[this.activeDeckIdx];
      const now = this.ctx.currentTime;
      deck.fadeGain.gain.cancelScheduledValues(now);
      deck.fadeGain.gain.setValueAtTime(deck.fadeGain.gain.value, now);
      deck.fadeGain.gain.linearRampToValueAtTime(0.0001, now + FADE_CLICK_SEC);
      // 极短延时后真正暂停，彻底消除暂停瞬间的「噗」爆音
      window.setTimeout(() => {
        if (this.getActiveElement() === el) {
          el.pause();
        }
      }, Math.round(FADE_CLICK_SEC * 1000));
      return;
    }
    el.pause();
  }

  seek(sec: number): void {
    const el = this.getActiveElement();
    if (!el?.src) return;
    const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : sec;
    const clamped = Math.max(0, Math.min(sec, max || sec));
    if (this.mode === 'dsp' && this.ctx && this.decks && !el.paused) {
      const deck = this.decks[this.activeDeckIdx];
      const now = this.ctx.currentTime;
      deck.fadeGain.gain.cancelScheduledValues(now);
      deck.fadeGain.gain.setValueAtTime(0.05, now);
      el.currentTime = clamped;
      deck.fadeGain.gain.linearRampToValueAtTime(1, now + FADE_CLICK_SEC);
    } else {
      el.currentTime = clamped;
    }
  }

  stopAndClear(): void {
    this.cancelCrossfadeTimer();
    this.crossfadeNotifiedForSrc = '';
    if (this.bypassEl) {
      this.bypassEl.pause();
      this.bypassEl.removeAttribute('src');
      this.bypassEl.load();
    }
    if (this.decks) {
      for (const d of this.decks) {
        d.el.pause();
        d.el.removeAttribute('src');
        d.el.load();
      }
    }
  }

  /** 读取当前 DSP 频谱快照（供音效工作台轻量律动条展示），直出模式返回 false */
  getSpectrumBins(target: Uint8Array<ArrayBuffer>): boolean {
    if (this.mode !== 'dsp' || !this.analyser || !this.ctx || this.ctx.state !== 'running') {
      return false;
    }
    this.analyser.getByteFrequencyData(target);
    return true;
  }
}
