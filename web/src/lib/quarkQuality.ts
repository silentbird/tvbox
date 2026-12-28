import { useEffect, useRef, useState, type RefObject } from 'react';
import { selectQuarkStream, type QuarkPlayback, type QuarkStream } from '../../server/shared/quark';
import { api } from './api';
import { warmVodPlaylist } from './vodPlaylist';
import type { PlayerTelemetrySnapshot } from './playerTelemetry';

type Mode = 'auto' | 'smooth' | 'original';
type Sample = Pick<PlayerTelemetrySnapshot, 'bufferAheadSec' | 'speedBps' | 'avgBitrateBps' | 'loading'>;

export function quarkBudget(speed: number | null, rate: number) {
  // 预留四分之一余量给分片波动和倍速播放。停流时没有可靠估计，优先尝试中等码率。
  return (speed && speed > 0 ? speed * 0.75 : 200 * 1024) / Math.max(1, rate);
}

export function quarkPressure(sample: Sample, rate: number) {
  if (sample.bufferAheadSec >= 3) return 0;
  if (sample.loading) return 2;
  return sample.avgBitrateBps && sample.speedBps !== null &&
    sample.speedBps < sample.avgBitrateBps * rate * 0.75 ? 1 : 0;
}

export function useQuarkQuality({
  source, player, position, duration, casting, onNotice,
}: {
  source?: QuarkPlayback;
  player: RefObject<HTMLDivElement | null>;
  position: RefObject<number>;
  duration: RefObject<number>;
  casting: boolean;
  onNotice: (message: string) => void;
}) {
  const [mode, setMode] = useState<Mode>('auto');
  const [choice, setChoice] = useState<{ key: string; stream: QuarkStream } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = source?.key;
  const stream = choice?.key === key ? choice?.stream : undefined;
  const pending = useRef<AbortController | null>(null);
  const cached = useRef<{ streams: QuarkStream[]; expires: number } | null>(null);
  const pressure = useRef(0);
  const stopAuto = useRef(false);
  const lastSpeed = useRef<number | null>(null);
  const previous = useRef<typeof choice>(null);

  useEffect(() => {
    setChoice(null);
    setMode('auto');
    setBusy(false);
    pressure.current = 0;
    stopAuto.current = false;
    lastSpeed.current = null;
    previous.current = null;
    cached.current = null;
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [key]);

  useEffect(() => {
    if (casting) pending.current?.abort();
  }, [casting]);

  const video = () => player.current?.querySelector('video');

  function change(next: typeof choice) {
    position.current = video()?.currentTime || position.current;
    pressure.current = 0;
    previous.current = choice;
    setChoice(next);
  }

  function recover() {
    if (!stream) return false;
    cached.current = null;
    stopAuto.current = true;
    setMode('auto');
    change(previous.current);
    previous.current = null;
    onNotice('夸克备用画质无法播放，已恢复之前的画质');
    return true;
  }

  async function lower(automatic: boolean, currentRate: number) {
    if (!key || pending.current || casting) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      let options = cached.current;
      if (!options || options.expires < Date.now()) {
        const { streams } = await api.quarkStreams(key, controller.signal);
        if (controller.signal.aborted) return;
        options = { streams, expires: Date.now() + 4 * 60_000 };
        if (streams.length) cached.current = options;
      }
      const element = video();
      const interrupted = () => controller.signal.aborted ||
        (automatic && (document.hidden || element?.paused || element?.seeking || element?.ended || !pressure.current));
      if (interrupted()) return;
      const rate = element?.playbackRate || 1;
      const budget = quarkBudget(lastSpeed.current, rate);
      const next = selectQuarkStream(options.streams, automatic ? budget : Math.min(budget, 200 * 1024),
        currentRate, duration.current);
      if (!next || next.url === stream?.url) {
        stopAuto.current = true;
        onNotice('夸克暂时没有更低码率的可用画质，已保留当前播放');
        return;
      }
      // 清单确认可读取再替换当前连接，hls.js 会直接复用这份清单。
      const playlist = next.format.includes('mpegurl') && warmVodPlaylist(next.url);
      if (playlist && !await playlist) {
        if (controller.signal.aborted) return;
        cached.current = null;
        stopAuto.current = true;
        onNotice('夸克备用地址暂不可用，已保留当前播放');
        return;
      }
      if (interrupted()) return;
      change({ key, stream: next });
      if (!automatic) setMode('smooth');
      onNotice(`${automatic ? '网络缓冲不足，已自动切换' : '已切换'}至夸克${next.height ? ' ' + next.height + 'p' : '流畅画质'}，继续播放当前集`);
    } catch {
      if (!controller.signal.aborted) {
        stopAuto.current = true;
        onNotice('获取夸克画质失败，已保留当前播放');
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function choose(next: Mode) {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    pressure.current = 0;
    stopAuto.current = false;
    if (next === 'smooth') {
      if (stream) setMode(next);
      else void lower(false, source?.bytesPerSecond ?? 0);
      return;
    }
    setMode(next);
    if (next === 'original' && stream) {
      change(null);
      onNotice(source?.original ? '已切回夸克原画' : '已恢复线路默认画质');
    }
  }

  function sample(status: PlayerTelemetrySnapshot) {
    if (!key) return;
    const element = video();
    if (stream && element?.readyState === 0 && !document.hidden && !casting) {
      if (status.loading && status.stallDurationSec >= 8) recover();
      return;
    }
    if (casting || document.hidden || status.paused || status.bufferIdleFull || element?.paused ||
        element?.seeking || element?.ended || (duration.current && duration.current - position.current < 10)) {
      pressure.current = 0;
      return;
    }
    if (status.speedBps && status.speedBps > 0) lastSpeed.current = status.speedBps;
    if (mode !== 'auto' || stopAuto.current) return;
    const value = quarkPressure(status, element?.playbackRate || 1);
    pressure.current = value ? pressure.current + value : 0;
    // 每秒采样一次。连续 3 秒等待或 6 秒低速且缓冲不足才切档。
    if (pressure.current >= 6) {
      void lower(true, stream?.bytesPerSecond || source?.bytesPerSecond || status.avgBitrateBps || 0);
    }
  }

  return { stream, mode, busy, choose, sample, recover };
}
