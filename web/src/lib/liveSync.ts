/**
 * 双直播间时间轴同步引擎（移植自 FreeCast ui/sync.js）
 * 核心原理：
 * - 两路各留基础缓冲 base (3 / 5 / 8 秒)，通过 offset ∈ [-60, +60] 计算每路的目标延迟 delays(offset, base)
 * - 维护单调播放时钟 playoutState，避免跟随突发下载边缘抖动
 * - 误差 <0.08s 维持 1.0x，0.08~1.5s 用 playbackRate ∈ [0.97, 1.03] 平滑追帧，持续 >1.5s 才 seek
 * - 弹幕经 ChatDelayQueue 绑定收到时的直播边缘时间，跟随视频当前播放位置精准出队
 */

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeDelays(offset: number, base = 3): { a: number; b: number } {
  return {
    a: base + Math.max(0, offset),
    b: base + Math.max(0, -offset),
  };
}

export type BufferedRange = [number, number];

export function targetTime(
  ranges: BufferedRange[],
  edge: number,
  delay: number,
): number | null {
  const target = edge - delay;
  for (const [start, end] of ranges) {
    if (target >= start + 0.05 && target <= end - 0.05) {
      return target;
    }
  }
  return null;
}

export interface PlayoutState {
  started?: boolean;
  at?: number;
  target?: number;
  delay?: number;
  adjusting?: boolean;
  driftAt?: number | null;
  manualShift?: number;
  settleUntil?: number;
}

export function shiftPlayout(state: PlayoutState, seconds: number): void {
  if (!state.started || !Number.isFinite(seconds)) return;
  state.manualShift = (state.manualShift || 0) + seconds;
  if (Math.abs(state.manualShift) < 0.000001) {
    state.manualShift = 0;
  }
}

export interface PlayoutStepInput {
  now: number;
  current: number;
  ranges: BufferedRange[];
  edge: number | null;
  delay: number;
  ready: number;
  seeking?: boolean;
}

export interface PlayoutAction {
  wait: boolean;
  seek: number | null;
  rate: number;
}

export function playoutStep(state: PlayoutState, input: PlayoutStepInput): PlayoutAction {
  const { now, current, ranges, edge, delay, ready, seeking = false } = input;
  const contains = (time: number) =>
    ranges.some(([start, end]) => time >= start + 0.03 && time <= end - 0.03);

  if (state.delay !== delay) {
    if (state.started && state.target !== undefined && state.delay !== undefined) {
      state.target -= delay - state.delay;
      state.adjusting = true;
    }
    state.delay = delay;
    state.driftAt = null;
  }

  if (!state.started) {
    const t = edge === null ? null : targetTime(ranges, edge, delay);
    if (t === null) return { wait: true, seek: null, rate: 1 };
    state.started = true;
    state.at = now;
    state.target = t;
    return {
      wait: false,
      seek: Math.abs(current - t) > 0.18 ? t : null,
      rate: 1,
    };
  }

  let target = (state.target ?? current) + (now - (state.at ?? now)) / 1000;

  if (state.manualShift) {
    if (seeking) return { wait: false, seek: null, rate: 1 };
    if (!((state.settleUntil ?? 0) > now)) {
      state.target = target = current - state.manualShift;
      state.at = now;
    }
    state.settleUntil = now + 3000;
    state.manualShift = 0;
    state.adjusting = true;
  }

  if (state.adjusting) {
    if (seeking) return { wait: false, seek: null, rate: 1 };
    if (contains(target)) {
      state.adjusting = false;
      const tolerance = (state.settleUntil ?? 0) > now ? 0.002 : 0.08;
      state.settleUntil = now + 3000;
      return {
        wait: false,
        seek: Math.abs(current - target) > tolerance ? target : null,
        rate: 1,
      };
    }
    return { wait: true, seek: null, rate: 1 };
  }

  if (ranges.length && target < ranges[0][0] + 0.03) {
    const available = edge === null ? null : targetTime(ranges, edge, delay);
    if (available !== null) {
      state.at = now;
      state.target = target = available;
      state.driftAt = null;
    }
  }

  const delta = target - current;
  if (ready < 3) {
    state.driftAt = null;
    return { wait: false, seek: null, rate: 1 };
  }

  if ((state.settleUntil ?? 0) > now) {
    if (Math.abs(delta) > 0.002) {
      return { wait: false, seek: null, rate: clamp(1 + delta * 2, 0.9, 1.1) };
    }
    state.settleUntil = 0;
  }

  if (Math.abs(delta) > 1.5 && contains(target)) {
    state.driftAt ??= now;
    if (now - state.driftAt > 2000) {
      state.driftAt = null;
      return { wait: false, seek: target, rate: 1 };
    }
  } else {
    state.driftAt = null;
  }

  return {
    wait: false,
    seek: null,
    rate: Math.abs(delta) < 0.08 ? 1 : clamp(1 + delta * 0.04, 0.98, 1.02),
  };
}

export class ChatDelayQueue<T extends object> {
  private items: Array<T & { at: number }> = [];

  push(message: T, at: number): void {
    this.items.push({ ...message, at });
    if (this.items.length > 2000) {
      this.items.shift();
    }
  }

  take(mediaTime: number, adjustment = 0): Array<T & { at: number }> {
    const ready: Array<T & { at: number }> = [];
    const pending: Array<T & { at: number }> = [];
    for (const item of this.items) {
      if (item.at + adjustment <= mediaTime) ready.push(item);
      else pending.push(item);
    }
    this.items = pending;
    return ready;
  }

  clear(): void {
    this.items = [];
  }
}
