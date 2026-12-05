import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Cpu,
  Loader2,
  Play,
  RefreshCw,
  Smartphone,
  Square,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';

function formatCountdown(sec: number | null): string {
  if (sec == null) return '-';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}

export function JarBridgeSection() {
  const queryClient = useQueryClient();
  const { data: status, refetch, isFetching } = useQuery({
    queryKey: ['jar-bridge', 'status'],
    queryFn: api.getJarBridgeStatus,
    refetchInterval: query => {
      const st = query.state.data?.state;
      return st === 'starting' || st === 'running' ? 5000 : 15_000;
    },
  });

  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<'emulator' | 'external'>('emulator');
  const [externalUrl, setExternalUrl] = useState('');
  const [avdName, setAvdName] = useState('tvbox_bridge');
  const [memoryMb, setMemoryMb] = useState(1024);
  const [idleMinutes, setIdleMinutes] = useState(20);
  const [autoStart, setAutoStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState<'start' | 'stop' | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!status) return;
    setEnabled(status.enabled);
    setMode(status.mode);
    setExternalUrl(status.mode === 'external' ? status.bridgeUrl ?? '' : '');
    setAvdName(status.avdName);
    setMemoryMb(status.memoryMb);
    setIdleMinutes(status.idleShutdownMinutes);
    setAutoStart(status.autoStart);
  }, [status]);

  const handleSave = async (nextEnabled = enabled) => {
    setBusy(true);
    setMsg(null);
    try {
      await api.updateJarBridgeSettings({
        enabled: nextEnabled,
        mode,
        externalUrl: mode === 'external' ? externalUrl.trim() : undefined,
        avdName: avdName.trim() || 'tvbox_bridge',
        memoryMb,
        idleShutdownMinutes: idleMinutes,
        autoStart,
      });
      await queryClient.invalidateQueries({ queryKey: ['jar-bridge', 'status'] });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      setMsg({
        type: 'ok',
        text: nextEnabled
          ? 'Android JAR 桥接设置已保存，仅安卓 JAR 站点已解锁'
          : 'Android JAR 桥接已关闭（已恢复 0 内存占用）',
      });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setBusy(false);
    }
  };

  const handleStart = async () => {
    setActionBusy('start');
    setMsg(null);
    try {
      if (!enabled) {
        await api.updateJarBridgeSettings({
          enabled: true,
          mode,
          externalUrl: mode === 'external' ? externalUrl.trim() : undefined,
          avdName: avdName.trim() || 'tvbox_bridge',
          memoryMb,
          idleShutdownMinutes: idleMinutes,
          autoStart,
        });
        setEnabled(true);
      }
      const next = await api.startJarBridge();
      await queryClient.invalidateQueries({ queryKey: ['jar-bridge', 'status'] });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      setMsg({
        type: 'ok',
        text: `桥接已就绪（Android ${next.androidVersion || '?'} / ${next.abi || '?'}，地址 ${next.bridgeUrl}）`,
      });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : '启动失败' });
    } finally {
      setActionBusy(null);
    }
  };

  const handleStop = async () => {
    setActionBusy('stop');
    setMsg(null);
    try {
      await api.stopJarBridge();
      await queryClient.invalidateQueries({ queryKey: ['jar-bridge', 'status'] });
      setMsg({ type: 'ok', text: '无头安卓模拟器已关闭，内存已释放' });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : '关闭失败' });
    } finally {
      setActionBusy(null);
    }
  };

  const stateBadge = (() => {
    if (!status) return { label: '读取中', cls: 'bg-white/10 text-zinc-300' };
    if (status.state === 'running') {
      return { label: '运行中', cls: 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30' };
    }
    if (status.state === 'starting' || actionBusy === 'start') {
      return { label: '启动中...', cls: 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/30' };
    }
    if (status.state === 'error') {
      return { label: '异常', cls: 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/30' };
    }
    return { label: '已关闭 (0 MB)', cls: 'bg-zinc-700/60 text-zinc-300' };
  })();

  return (
    <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/25">
            <Smartphone className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-medium text-white">Android JAR 爬虫桥接（无头模拟器）</h2>
              <span className={`rounded-lg px-2 py-0.5 text-[11px] font-medium ${stateBadge.cls}`}>
                {stateBadge.label}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">
              用于运行饭太硬、肥猫、王二小等安卓 DEX/`.so` 加壳 `.jar` 源；支持本机无头 ARM64 模拟器按需唤醒与空闲自动关机。
            </p>
          </div>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
          <input
            type="checkbox"
            disabled={busy}
            checked={enabled}
            onChange={e => {
              const next = e.target.checked;
              setEnabled(next);
              void handleSave(next);
            }}
            className="h-4 w-4 accent-amber-400"
          />
          启用 JAR 桥接
        </label>
      </div>

      {/* 运行状态概览 */}
      <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="min-w-0 rounded-xl border border-white/6 bg-black/25 px-3 py-2.5">
          <div className="text-[11px] text-zinc-500">运行环境</div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs font-medium text-zinc-100">
            {status?.state === 'running' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : status?.state === 'error' ? (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            ) : (
              <Cpu className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            )}
            <span className="truncate">
              {status?.state === 'running'
                ? `Android ${status.androidVersion ?? '?'} (${status.abi ?? 'arm64'})`
                : mode === 'emulator'
                  ? `AVD: ${status?.avdName ?? avdName}`
                  : '外部局域网设备'}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-white/6 bg-black/25 px-3 py-2.5">
          <div className="text-[11px] text-zinc-500">已加载 JAR / 爬虫</div>
          <div className="mt-0.5 text-xs font-medium text-zinc-100 tabular-nums">
            {status?.loadedJars ?? 0} 个 JAR · {status?.loadedSpiders ?? 0} 个站点
          </div>
        </div>

        <div className="rounded-xl border border-white/6 bg-black/25 px-3 py-2.5">
          <div className="text-[11px] text-zinc-500">本机依赖就绪</div>
          <div className="mt-0.5 text-xs font-medium text-zinc-100">
            {status?.emulatorAvailable ? 'SDK✓' : '缺SDK'} · {status?.avdExists ? 'AVD✓' : '缺AVD'} ·{' '}
            {status?.apkBuilt ? 'APK✓' : '缺APK'}
          </div>
        </div>

        <div className="rounded-xl border border-white/6 bg-black/25 px-3 py-2.5">
          <div className="text-[11px] text-zinc-500">空闲自动关机倒计时</div>
          <div className="mt-0.5 text-xs font-medium text-zinc-100 tabular-nums">
            {status?.state === 'running' && mode === 'emulator'
              ? status.idleShutdownMinutes > 0
                ? formatCountdown(status.idleRemainingSec)
                : '常驻（不自动关）'
              : '未运行'}
          </div>
        </div>
      </div>

      {/* 模式与参数 */}
      <div className="space-y-3 rounded-xl border border-white/6 bg-black/20 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-400">运行模式：</span>
          <button
            type="button"
            onClick={() => setMode('emulator')}
            className={`rounded-lg px-3 py-1 text-xs transition ${
              mode === 'emulator'
                ? 'bg-amber-400/20 font-medium text-amber-300 ring-1 ring-amber-400/30'
                : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
            }`}
          >
            本机无头 ARM64 模拟器
          </button>
          <button
            type="button"
            onClick={() => setMode('external')}
            className={`rounded-lg px-3 py-1 text-xs transition ${
              mode === 'external'
                ? 'bg-amber-400/20 font-medium text-amber-300 ring-1 ring-amber-400/30'
                : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
            }`}
          >
            外部局域网安卓设备
          </button>
        </div>

        {mode === 'emulator' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-[11px] text-zinc-400">AVD 名称</span>
              <input
                type="text"
                value={avdName}
                onChange={e => setAvdName(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-xs text-white focus:border-amber-400/60 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-zinc-400">内存上限 (MB)</span>
              <input
                type="number"
                min={768}
                max={4096}
                step={256}
                value={memoryMb}
                onChange={e => setMemoryMb(Number(e.target.value) || 1024)}
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-xs text-white focus:border-amber-400/60 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-zinc-400">空闲自动关机 (分钟，0=不关)</span>
              <input
                type="number"
                min={0}
                max={240}
                value={idleMinutes}
                onChange={e => setIdleMinutes(Math.max(0, Number(e.target.value) || 0))}
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-xs text-white focus:border-amber-400/60 focus:outline-none"
              />
            </label>
          </div>
        ) : (
          <label className="block">
            <span className="mb-1 block text-[11px] text-zinc-400">
              外部安卓设备 Bridge 地址（安装本仓库 APK 后默认端口 9978）
            </span>
            <input
              type="text"
              value={externalUrl}
              onChange={e => setExternalUrl(e.target.value)}
              placeholder="http://192.168.1.50:9978"
              className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
            />
          </label>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {mode === 'emulator' ? (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={e => setAutoStart(e.target.checked)}
                className="h-3.5 w-3.5 accent-amber-400"
              />
              访问 JAR 站点时自动无头唤醒模拟器
            </label>
          ) : (
            <span className="text-[11px] text-zinc-500">局域网设备零占用 Mac mini 内存</span>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10"
            >
              <RefreshCw className={`h-3 w-3 ${isFetching ? 'animate-spin' : ''}`} />
              刷新状态
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave()}
              className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-white/12 disabled:opacity-50"
            >
              {busy ? '保存中...' : '保存配置'}
            </button>

            {status?.state === 'running' && mode === 'emulator' ? (
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
              >
                {actionBusy === 'stop' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Square className="h-3 w-3 fill-current" />
                )}
                立即关闭释放内存
              </button>
            ) : (
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() => void handleStart()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {actionBusy === 'start' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3 w-3 fill-current" />
                )}
                {mode === 'emulator' ? '启动无头模拟器' : '测试连接'}
              </button>
            )}
          </div>
        </div>
      </div>

      {status?.lastError && !msg && (
        <div className="mt-3 rounded-xl border border-rose-400/30 bg-rose-400/10 px-3.5 py-2 text-xs text-rose-200">
          最近异常：{status.lastError}
        </div>
      )}

      {msg && (
        <div
          className={`mt-3 rounded-xl border px-3.5 py-2 text-xs ${
            msg.type === 'ok'
              ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
              : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
          }`}
        >
          {msg.text}
        </div>
      )}
    </section>
  );
}
