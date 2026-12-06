import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cast,
  Check,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Square,
  Tv,
  Volume1,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import {
  castToDlnaDevice,
  discoverDlnaDevices,
  dlnaGetState,
  dlnaPause,
  dlnaPlay,
  dlnaSeek,
  dlnaSetVolume,
  isDlnaSupported,
  type DlnaDevice,
  type DlnaPlaybackState,
} from '../lib/nativeShellBridge';
import { formatDuration } from '../lib/player';

interface DlnaCastModalProps {
  open: boolean;
  streamUrl: string;
  headers?: Record<string, string>;
  title: string;
  positionSec: number;
  activeDevice: DlnaDevice | null;
  forceProxy: boolean;
  onChangeForceProxy: (next: boolean) => void;
  onClose: () => void;
  onCastSuccess: (device: DlnaDevice, proxyMode: 'direct' | 'lan_proxy') => void;
  onStopCast: () => Promise<void> | void;
}

export function DlnaCastModal({
  open,
  streamUrl,
  headers,
  title,
  positionSec,
  activeDevice,
  forceProxy,
  onChangeForceProxy,
  onClose,
  onCastSuccess,
  onStopCast,
}: DlnaCastModalProps) {
  const supported = isDlnaSupported();
  const hasCustomHeaders = Boolean(headers && Object.keys(headers).length > 0);
  const [devices, setDevices] = useState<DlnaDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const [castingDeviceId, setCastingDeviceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useBodyScrollLock(open);
  useEscapeKey(open, onClose);

  const runScan = useCallback(async () => {
    if (!supported) return;
    setScanning(true);
    setError(null);
    const res = await discoverDlnaDevices(3000);
    setScanning(false);
    if (res.devices.length > 0) {
      setDevices(res.devices);
    } else if (!res.ok && res.error) {
      setError(res.error);
    }
  }, [supported]);

  useEffect(() => {
    if (!open || !supported) return;
    void runScan();
  }, [open, supported, runScan]);

  if (!open) return null;

  const handlePickDevice = async (device: DlnaDevice) => {
    if (!streamUrl) {
      setError('当前视频直链尚未解析完成，请稍后再试');
      return;
    }
    setCastingDeviceId(device.id);
    setError(null);
    const res = await castToDlnaDevice({
      deviceId: device.id,
      url: streamUrl,
      headers: headers ?? {},
      title,
      positionSec,
      forceProxy: forceProxy || hasCustomHeaders,
    });
    setCastingDeviceId(null);
    if (res.ok) {
      onCastSuccess(device, res.proxyMode ?? (forceProxy || hasCustomHeaders ? 'lan_proxy' : 'direct'));
      onClose();
    } else {
      setError(res.error || '投屏失败，请确认电视与手机在同一 Wi-Fi 并重试');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="safe-bottom flex max-h-[86dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()}
      >
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-white/15 sm:hidden" />

        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Cast className="h-4 w-4 text-amber-400" strokeWidth={1.75} />
              <span>DLNA 局域网投屏</span>
            </h2>
            <p className="mt-0.5 truncate text-xs text-zinc-400">
              {title || '选择同一 Wi-Fi 下的电视、盒子或投影设备'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {supported && (
              <button
                type="button"
                disabled={scanning}
                onClick={() => void runScan()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin text-amber-400' : ''}`} />
                <span>{scanning ? '扫描中' : '重新扫描'}</span>
              </button>
            )}
            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto overscroll-contain p-4">
          {!supported ? (
            <div className="rounded-xl border border-amber-400/25 bg-amber-400/8 p-4 text-xs leading-relaxed text-amber-100">
              <p className="font-medium text-amber-200">当前客户端版本暂不支持 DLNA 投屏</p>
              <p className="mt-1.5 text-amber-100/80">
                DLNA 局域网发现需要原生 UDP 组播权限，请安装或更新到最新版 CineBox iOS / Android 客户端后再使用投屏功能（Safari 网页端可直接使用播放器自带的 AirPlay）。
              </p>
            </div>
          ) : (
            <>
              {/* 传输模式说明与兼容开关 */}
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.025] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                    <Wifi className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span>
                      {hasCustomHeaders || forceProxy
                        ? '本机局域网中继模式（0 VPS 流量）'
                        : '电视直连源站模式'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                    {hasCustomHeaders
                      ? '当前网盘/防盗链直链需要请求头，已自动启用手机局域网中继，投屏期间请保持 App 在前台'
                      : forceProxy
                        ? '已强制走手机局域网中继，适合电视无法直接访问 HTTPS/外网源站时使用'
                        : '电视直接拉流，手机锁屏也可继续播放；若电视黑屏可开启右侧「走本机中继」'}
                  </p>
                </div>
                {!hasCustomHeaders && (
                  <button
                    type="button"
                    onClick={() => onChangeForceProxy(!forceProxy)}
                    className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                      forceProxy
                        ? 'border-amber-400/45 bg-amber-400/15 text-amber-200'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10'
                    }`}
                  >
                    {forceProxy ? '本机中继：开' : '走本机中继'}
                  </button>
                )}
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <div className="space-y-1">
                    <p>{error}</p>
                    {!hasCustomHeaders && !forceProxy && (
                      <button
                        type="button"
                        onClick={() => onChangeForceProxy(true)}
                        className="text-[11px] font-medium text-amber-300 underline underline-offset-2 hover:text-amber-200"
                      >
                        开启「本机局域网中继」后再试
                      </button>
                    )}
                  </div>
                </div>
              )}

              {scanning && devices.length === 0 ? (
                <div className="flex min-h-[160px] flex-col items-center justify-center gap-2.5 text-xs text-zinc-400">
                  <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
                  <p>正在扫描局域网内的 DLNA 电视与盒子…</p>
                  <p className="text-[11px] text-zinc-500">请确保电视已开机且与手机连接同一 Wi-Fi</p>
                </div>
              ) : devices.length === 0 ? (
                <div className="flex min-h-[160px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/10 px-4 py-6 text-center">
                  <Tv className="h-7 w-7 text-zinc-600" strokeWidth={1.5} />
                  <p className="text-sm font-medium text-zinc-300">未发现可用投屏设备</p>
                  <p className="max-w-xs text-xs leading-relaxed text-zinc-500">
                    请确认电视/投影仪已开启 DLNA（或打开乐播投屏 / 当贝投屏 / Kodi）、与手机在同一 Wi-Fi，且系统已授予本 App「本地网络」权限。
                  </p>
                  <button
                    type="button"
                    onClick={() => void runScan()}
                    className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重新扫描
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {devices.map(dev => {
                    const isCurrent = activeDevice?.id === dev.id;
                    const isBusy = castingDeviceId === dev.id;
                    const subtitle = [dev.manufacturer, dev.modelName, dev.ip].filter(Boolean).join(' · ');
                    return (
                      <button
                        key={dev.id}
                        type="button"
                        disabled={Boolean(castingDeviceId)}
                        onClick={() => void handlePickDevice(dev)}
                        className={`flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors disabled:opacity-65 ${
                          isCurrent
                            ? 'border-amber-400/50 bg-amber-400/12'
                            : 'border-white/8 bg-white/[0.03] hover:border-amber-400/35 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                            isCurrent
                              ? 'bg-amber-400/20 text-amber-300'
                              : 'bg-white/[0.06] text-zinc-300'
                          }`}
                        >
                          {isBusy ? (
                            <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
                          ) : (
                            <Tv className="h-5 w-5" strokeWidth={1.75} />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-white">{dev.name}</span>
                            {isCurrent && (
                              <span className="shrink-0 rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                                当前设备
                              </span>
                            )}
                          </div>
                          {subtitle && (
                            <p className="mt-0.5 truncate text-xs text-zinc-400 tabular-nums">{subtitle}</p>
                          )}
                        </div>
                        {isCurrent ? (
                          <Check className="h-4 w-4 shrink-0 text-amber-400" />
                        ) : (
                          <span className="shrink-0 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-zinc-200">
                            {isBusy ? '投屏中…' : '投屏'}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {activeDevice && (
          <div className="flex items-center justify-between gap-2 border-t border-white/8 bg-[#101218] px-4 py-3">
            <span className="truncate text-xs text-zinc-400">
              正在投屏：<strong className="text-zinc-200">{activeDevice.name}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                void Promise.resolve(onStopCast()).finally(onClose);
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-rose-400/35 bg-rose-500/12 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/20"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>退出投屏</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

interface DlnaRemoteBarProps {
  device: DlnaDevice;
  proxyMode: 'direct' | 'lan_proxy';
  episodeTitle: string;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onSwitchDevice: () => void;
  onStopCast: () => Promise<void> | void;
  onProgressSync?: (positionSec: number, durationSec: number) => void;
}

export function DlnaRemoteBar({
  device,
  proxyMode,
  episodeTitle,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onSwitchDevice,
  onStopCast,
  onProgressSync,
}: DlnaRemoteBarProps) {
  const [state, setState] = useState<DlnaPlaybackState | null>(null);
  const [draggingSec, setDraggingSec] = useState<number | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const onProgressSyncRef = useRef(onProgressSync);
  onProgressSyncRef.current = onProgressSync;

  const refreshState = useCallback(async () => {
    const snap = await dlnaGetState(device.id);
    if (!snap) return;
    setState(snap);
    if (snap.positionSec > 0 && snap.durationSec > 0) {
      onProgressSyncRef.current?.(snap.positionSec, snap.durationSec);
    }
  }, [device.id]);

  useEffect(() => {
    void refreshState();
    const timer = window.setInterval(() => {
      void refreshState();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refreshState]);

  const isPlaying = state?.transportState === 'PLAYING';
  const isTransitioning = state?.transportState === 'TRANSITIONING';
  const durationSec = state?.durationSec ?? 0;
  const currentSec = draggingSec ?? (state?.positionSec ?? 0);
  const volume = state?.volume;

  const statusLabel =
    state?.transportState === 'PLAYING'
      ? '播放中'
      : state?.transportState === 'PAUSED_PLAYBACK'
        ? '已暂停'
        : state?.transportState === 'TRANSITIONING'
          ? '缓冲中'
          : state?.transportState === 'STOPPED'
            ? '已停止'
            : '已连接';

  const handleTogglePlay = async () => {
    setBusyAction(true);
    try {
      if (isPlaying) {
        await dlnaPause(device.id);
      } else {
        await dlnaPlay(device.id);
      }
      await refreshState();
    } finally {
      setBusyAction(false);
    }
  };

  const handleSeekRelative = async (deltaSec: number) => {
    const target = Math.max(0, Math.min(durationSec > 0 ? durationSec : 999999, currentSec + deltaSec));
    setDraggingSec(target);
    await dlnaSeek(device.id, target);
    setDraggingSec(null);
    await refreshState();
  };

  const handleSeekCommit = async (targetSec: number) => {
    await dlnaSeek(device.id, targetSec);
    setDraggingSec(null);
    await refreshState();
  };

  const handleVolumeDelta = async (delta: number) => {
    const base = volume ?? 50;
    const next = Math.max(0, Math.min(100, base + delta));
    setState(prev => (prev ? { ...prev, volume: next } : prev));
    await dlnaSetVolume(device.id, next);
  };

  return (
    <div className="rounded-xl border border-amber-400/35 bg-gradient-to-b from-amber-400/[0.11] to-[#14161b] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-400/20 text-amber-300">
            <Cast className="h-4 w-4" strokeWidth={1.75} />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-white">
                正在投屏：{device.name}
              </span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                  isPlaying
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : isTransitioning
                      ? 'bg-amber-400/20 text-amber-200'
                      : 'bg-white/10 text-zinc-300'
                }`}
              >
                {statusLabel}
              </span>
              <span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">
                {proxyMode === 'lan_proxy' ? '本机局域网中继' : '电视直连'}
              </span>
            </div>
            {episodeTitle && (
              <p className="mt-0.5 truncate text-[11px] text-zinc-400">{episodeTitle}</p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onSwitchDevice}
            className="h-7 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
          >
            换设备
          </button>
          <button
            type="button"
            onClick={() => void onStopCast()}
            className="h-7 rounded-lg border border-rose-400/35 bg-rose-500/12 px-2.5 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20"
          >
            退出投屏
          </button>
        </div>
      </div>

      {/* 电视进度条 */}
      {durationSec > 0 && (
        <div className="mt-3 flex items-center gap-2.5">
          <span className="w-11 shrink-0 text-right font-mono text-[11px] text-zinc-300 tabular-nums">
            {formatDuration(currentSec)}
          </span>
          <input
            type="range"
            min={0}
            max={durationSec}
            value={Math.min(currentSec, durationSec)}
            onChange={e => setDraggingSec(Number(e.target.value))}
            onMouseUp={e => void handleSeekCommit(Number((e.target as HTMLInputElement).value))}
            onTouchEnd={e => void handleSeekCommit(Number((e.target as HTMLInputElement).value))}
            aria-label="投屏播放进度"
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-amber-400"
          />
          <span className="w-11 shrink-0 font-mono text-[11px] text-zinc-400 tabular-nums">
            {formatDuration(durationSec)}
          </span>
        </div>
      )}

      {/* 遥控按钮条 */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {hasPrev && (
            <button
              type="button"
              onClick={onPrev}
              title="上一集"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/10"
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSeekRelative(-15)}
            title="快退 15 秒"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>15s</span>
          </button>
          <button
            type="button"
            disabled={busyAction}
            onClick={() => void handleTogglePlay()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60"
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5 fill-current" />
                <span>暂停</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>播放</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => void handleSeekRelative(15)}
            title="快进 15 秒"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
          >
            <RotateCw className="h-3.5 w-3.5" />
            <span>15s</span>
          </button>
          {hasNext && (
            <button
              type="button"
              onClick={onNext}
              title="下一集"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/10"
            >
              <SkipForward className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {device.renderingControlUrl && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void handleVolumeDelta(-8)}
              aria-label="降低电视音量"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white"
            >
              <Volume1 className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[34px] text-center font-mono text-[11px] text-zinc-300 tabular-nums">
              {volume !== undefined ? `${volume}%` : '--'}
            </span>
            <button
              type="button"
              onClick={() => void handleVolumeDelta(8)}
              aria-label="提高电视音量"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
