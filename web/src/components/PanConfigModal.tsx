import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  HardDrive,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { isMobileDevice, useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import { PAN_CONFIG_LIST, PAN_CONFIG_MAP, type PanConfigMeta } from '../lib/panConfig';
import type { PanProvider } from '../lib/sourceRanking';

interface CatNodeProviderStatus {
  configured: boolean;
  login: boolean;
  state: string;
  label?: string;
}

interface CatNodeStatusResponse {
  code?: number;
  data?: {
    providers?: Record<string, CatNodeProviderStatus>;
  };
  error?: string;
}

interface QrLoginTaskState {
  taskId: string;
  loginProvider: string;
  qrImage: string;
  status: 'waiting' | 'success' | 'expired' | 'error';
  msg: string;
}

export interface PanConfigModalProps {
  open: boolean;
  initialProvider: PanProvider | null;
  currentFlag?: string;
  isAndroidJarSite?: boolean;
  catNodeRunning?: boolean;
  onClose: () => void;
  onConfigured: () => void;
}

function resolveInitialProvider(provider: PanProvider | null): PanProvider {
  if (provider && provider !== 'other_pan' && PAN_CONFIG_MAP[provider]) {
    return provider;
  }
  return 'baidu';
}

export function PanConfigModal({
  open,
  initialProvider,
  currentFlag,
  isAndroidJarSite = false,
  catNodeRunning = true,
  onClose,
  onConfigured,
}: PanConfigModalProps) {
  const [selectedProvider, setSelectedProvider] = useState<PanProvider>(() =>
    resolveInitialProvider(initialProvider),
  );
  const [activeTab, setActiveTab] = useState<'qr' | 'manual'>('qr');
  const [selectedQrId, setSelectedQrId] = useState<string>('');

  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [providerStatuses, setProviderStatuses] = useState<Record<string, CatNodeProviderStatus>>({});

  const [qrLoading, setQrLoading] = useState(false);
  const [qrTask, setQrTask] = useState<QrLoginTaskState | null>(null);

  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [pan123Account, setPan123Account] = useState('');
  const [pan123Password, setPan123Password] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncingJar, setSyncingJar] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  const activeTaskIdRef = useRef<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const pollingRef = useRef(false);

  const meta: PanConfigMeta = PAN_CONFIG_MAP[selectedProvider] ?? PAN_CONFIG_LIST[0];
  const currentStatus = meta.catNodeKey ? providerStatuses[meta.catNodeKey] ?? null : null;

  const stopPolling = useCallback((cancelRemote = true) => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    const taskId = activeTaskIdRef.current;
    activeTaskIdRef.current = null;
    if (cancelRemote && taskId) {
      void fetch('/website/api/login/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId }),
        credentials: 'same-origin',
      }).catch(() => {});
    }
  }, []);

  const fetchStatuses = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const res = await fetch('/website/api/status', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const text = await res.text();
      let data: CatNodeStatusResponse = {};
      try {
        data = text ? (JSON.parse(text) as CatNodeStatusResponse) : {};
      } catch {
        // ignore
      }
      if (!res.ok) {
        throw new Error(data.error || `配置中心暂不可用 (HTTP ${res.status})`);
      }
      setProviderStatuses(data.data?.providers ?? {});
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : '无法读取网盘配置状态');
    } finally {
      setStatusLoading(false);
    }
  }, []);

  // 打开弹窗时初始化选中网盘并拉取最新状态
  useEffect(() => {
    if (!open) {
      stopPolling(true);
      setQrTask(null);
      setFeedback(null);
      return;
    }
    const nextProvider = resolveInitialProvider(initialProvider);
    setSelectedProvider(nextProvider);
    setFeedback(null);
    setManualValues({});
    setPan123Account('');
    setPan123Password('');
    void fetchStatuses();
  }, [open, initialProvider, fetchStatuses, stopPolling]);

  // 切换网盘时同步默认 Tab 和 QR 选项
  useEffect(() => {
    stopPolling(true);
    setQrTask(null);
    setFeedback(null);
    const nextMeta = PAN_CONFIG_MAP[selectedProvider] ?? PAN_CONFIG_LIST[0];
    if (nextMeta.qrOptions.length > 0) {
      setActiveTab('qr');
      setSelectedQrId(nextMeta.qrOptions[0].id);
    } else if (nextMeta.manualFields.length > 0) {
      setActiveTab('manual');
      setSelectedQrId('');
    } else {
      setActiveTab('qr');
      setSelectedQrId('');
    }
  }, [selectedProvider, stopPolling]);

  useEffect(() => () => stopPolling(true), [stopPolling]);

  const syncJarIfNeeded = useCallback(async (): Promise<string | null> => {
    try {
      const res = await api.syncJarBridgePanCookies();
      if (res.synced) {
        return `并已同步到 Android JAR 桥接（${res.providers.join(' / ')}）`;
      }
    } catch {
      // ignore if jar bridge is disabled or not running
    }
    return null;
  }, []);

  const handleStartQr = useCallback(
    async (loginProviderId?: string) => {
      const targetId = loginProviderId || selectedQrId || meta.qrOptions[0]?.id;
      if (!targetId) return;
      stopPolling(true);
      setQrLoading(true);
      setFeedback(null);
      setQrTask(null);
      try {
        const res = await fetch('/website/api/login/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: targetId }),
          credentials: 'same-origin',
        });
        const data = (await res.json()) as {
          code?: number;
          taskId?: string;
          qrImage?: string;
          msg?: string;
          error?: string;
        };
        if (!res.ok || data.code !== 0 || !data.taskId || !data.qrImage) {
          throw new Error(data.error || data.msg || '获取登录二维码失败');
        }
        const taskId = data.taskId;
        activeTaskIdRef.current = taskId;
        setQrTask({
          taskId,
          loginProvider: targetId,
          qrImage: data.qrImage,
          status: 'waiting',
          msg: data.msg || '请使用对应网盘 App 扫描二维码',
        });

        pollTimerRef.current = window.setInterval(async () => {
          if (pollingRef.current || activeTaskIdRef.current !== taskId) return;
          pollingRef.current = true;
          try {
            const pollRes = await fetch('/website/api/login/poll', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ provider: targetId, taskId }),
              credentials: 'same-origin',
            });
            const pollData = (await pollRes.json()) as {
              code?: number;
              terminal?: boolean;
              status?: 'waiting' | 'success' | 'expired' | 'error';
              msg?: string;
            };
            if (activeTaskIdRef.current !== taskId) return;
            const nextStatus = pollData.status || (pollData.terminal ? 'error' : 'waiting');
            setQrTask(prev =>
              prev && prev.taskId === taskId
                ? { ...prev, status: nextStatus, msg: pollData.msg || prev.msg }
                : prev,
            );
            if (pollData.terminal || nextStatus === 'success' || nextStatus === 'expired' || nextStatus === 'error') {
              stopPolling(false);
              if (nextStatus === 'success') {
                const syncNote = await syncJarIfNeeded();
                await fetchStatuses();
                setFeedback({
                  type: 'ok',
                  text: `${meta.name}扫码登录成功${syncNote ? `，${syncNote}` : ''}，正在重新尝试播放…`,
                });
                window.setTimeout(() => {
                  onConfigured();
                }, 700);
              }
            }
          } catch {
            // 单次轮询网络波动忽略，等待下次轮询
          } finally {
            pollingRef.current = false;
          }
        }, 2000);
      } catch (err) {
        setFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : '生成二维码失败',
        });
      } finally {
        setQrLoading(false);
      }
    },
    [selectedQrId, meta, stopPolling, syncJarIfNeeded, fetchStatuses, onConfigured],
  );

  const handleSaveManual = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const hasPan123 = meta.manualFields.some(f => f.kind === 'pan123-account');
      if (hasPan123) {
        const account = pan123Account.trim();
        const password = pan123Password.trim();
        if (!account || !password) {
          throw new Error('请输入 123 云盘账号和密码');
        }
        const res = await fetch('/website/api/pan123/account', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account, password }),
          credentials: 'same-origin',
        });
        const data = (await res.json().catch(() => ({}))) as { msg?: string; error?: string };
        if (!res.ok) throw new Error(data.error || data.msg || '保存失败');
      } else {
        const entries = meta.manualFields
          .map(field => ({ field, value: (manualValues[field.key] ?? '').trim() }))
          .filter(item => item.value.length > 0);
        if (entries.length === 0) {
          throw new Error(`请先粘贴 ${meta.name} 的 Cookie / Token`);
        }
        for (const { field, value } of entries) {
          const res = await fetch(field.endpoint, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value }),
            credentials: 'same-origin',
          });
          const data = (await res.json().catch(() => ({}))) as { msg?: string; error?: string };
          if (!res.ok) throw new Error(data.error || data.msg || `保存 ${field.label} 失败`);
        }
      }

      const syncNote = await syncJarIfNeeded();
      await fetchStatuses();
      setFeedback({
        type: 'ok',
        text: `${meta.name}配置已保存${syncNote ? `，${syncNote}` : ''}，正在重新尝试播放…`,
      });
      window.setTimeout(() => {
        onConfigured();
      }, 600);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '保存配置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSyncJarNow = async () => {
    setSyncingJar(true);
    setFeedback(null);
    try {
      const res = await api.syncJarBridgePanCookies();
      if (res.synced) {
        setFeedback({
          type: 'ok',
          text: `已将 CatNode 网盘 Cookie（${res.providers.join(' / ')}）同步到 Android JAR 桥接，正在重试播放…`,
        });
        window.setTimeout(() => {
          onConfigured();
        }, 600);
      } else {
        setFeedback({
          type: 'info',
          text: '未检测到可同步的网盘 Cookie，或 Android JAR 模拟器当前未运行。',
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '同步到 Android JAR 桥接失败',
      });
    } finally {
      setSyncingJar(false);
    }
  };

  const openFullWebsite = () => {
    try {
      window.localStorage.setItem('cfgTab', 'pan');
    } catch {
      // ignore
    }
    window.open('/website', '_blank', 'noopener,noreferrer');
  };

  useBodyScrollLock(open);
  useEscapeKey(open, onClose);

  if (!open) return null;

  const hasQr = meta.qrOptions.length > 0;
  const hasManual = meta.manualFields.length > 0;
  const activeQrOption = meta.qrOptions.find(o => o.id === selectedQrId) ?? meta.qrOptions[0];
  const mobile = isMobileDevice();

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="safe-bottom flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()}
      >
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-white/15 sm:hidden" />
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/30">
              <HardDrive className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-medium text-white">
                配置 {meta.name} 授权
              </h2>
              <p className="truncate text-xs text-zinc-400">
                {currentFlag
                  ? `当前线路「${currentFlag}」· ${meta.aliasesHint || '支持扫码或手动填写 Cookie'}`
                  : meta.aliasesHint || '配置后自动保存并重试当前剧集'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 内容滚动区 */}
        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          {/* 网盘切换条 */}
          <div className="scroll-fade-r no-scrollbar flex gap-1.5 overflow-x-auto pb-1 pr-4 sm:pr-0">
            {PAN_CONFIG_LIST.map(item => {
              const st = item.catNodeKey ? providerStatuses[item.catNodeKey] : undefined;
              const isSelected = item.provider === selectedProvider;
              const dotClass = st?.login
                ? 'bg-emerald-400'
                : st?.configured
                  ? 'bg-rose-400'
                  : 'bg-zinc-600';
              return (
                <button
                  key={item.provider}
                  type="button"
                  onClick={() => setSelectedProvider(item.provider)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    isSelected
                      ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
                      : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:bg-white/8 hover:text-white'
                  }`}
                >
                  {item.catNodeKey && <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />}
                  {item.shortLabel}
                </button>
              );
            })}
          </div>

          {/* CatNode 未运行或状态读取失败 */}
          {(!catNodeRunning || statusError) && (
            <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3.5 text-xs text-amber-200">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <div className="space-y-2">
                  <p>{statusError || 'CatNode 配置中心尚未运行，无法直接在线扫码配置网盘。'}</p>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      to="/settings"
                      onClick={onClose}
                      className="inline-flex h-7 items-center rounded-lg bg-amber-400 px-3 font-medium text-zinc-950 hover:bg-amber-300"
                    >
                      前往设置页加载 CatNode 源
                    </Link>
                    <button
                      type="button"
                      onClick={() => void fetchStatuses()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-400/30 px-2.5 text-amber-200 hover:bg-amber-400/15"
                    >
                      <RefreshCw className="h-3 w-3" />
                      重试检测
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 当前网盘实时授权状态 */}
          {meta.catNodeKey && !statusError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/8 bg-white/[0.025] px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-zinc-400">当前配置状态：</span>
                {statusLoading ? (
                  <span className="inline-flex items-center gap-1 text-zinc-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                    检测中…
                  </span>
                ) : currentStatus ? (
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium ${
                      currentStatus.login
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : currentStatus.configured
                          ? 'bg-rose-500/15 text-rose-300'
                          : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {currentStatus.login && <CheckCircle2 className="h-3 w-3" />}
                    {currentStatus.state || (currentStatus.configured ? '已配置' : '未配置')}
                  </span>
                ) : (
                  <span className="text-zinc-500">未知</span>
                )}
              </div>
              <button
                type="button"
                disabled={statusLoading}
                onClick={() => void fetchStatuses()}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
              >
                <RefreshCw className={`h-3 w-3 ${statusLoading ? 'animate-spin' : ''}`} />
                刷新状态
              </button>
            </div>
          )}

          {/* Android JAR 站点已配置但仍报扫码时的专属提示与一键同步 */}
          {isAndroidJarSite && currentStatus?.login && (
            <div className="rounded-xl border border-sky-400/25 bg-sky-400/10 p-3.5 text-xs text-sky-100">
              <p className="leading-relaxed">
                CatNode 配置中心里 <strong>{meta.name}</strong> 已处于登录状态，但当前播放的是 Android JAR 爬虫线路（如饭太硬系「{currentFlag || meta.shortLabel}」）。你可以一键同步 Cookie 到 JAR 桥接，或重新扫码刷新授权；若该 JAR 爬虫仅支持 App 内独立扫码，建议切换该站的夸克（夸父）线路或 CatNode 站源。
              </p>
              <button
                type="button"
                disabled={syncingJar}
                onClick={() => void handleSyncJarNow()}
                className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-lg bg-sky-400/20 px-3 text-xs font-medium text-sky-200 ring-1 ring-sky-400/40 hover:bg-sky-400/30 disabled:opacity-50"
              >
                {syncingJar ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                同步 Cookie 到 JAR 桥接并重试
              </button>
            </div>
          )}

          {/* 仅支持在 /website 配置的网盘引导 */}
          {!hasQr && !hasManual && meta.websiteOnlyHint && (
            <div className="rounded-xl border border-white/8 bg-white/[0.025] p-4 text-center text-xs text-zinc-300">
              <p className="leading-relaxed">{meta.websiteOnlyHint}</p>
              <button
                type="button"
                onClick={openFullWebsite}
                className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300"
              >
                打开 CatNode 配置中心
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* 扫码 / 手动 切换标签 */}
          {hasQr && hasManual && (
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/8 bg-black/25 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('qr')}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition ${
                  activeTab === 'qr'
                    ? 'bg-amber-400 text-zinc-950'
                    : 'text-zinc-300 hover:bg-white/8 hover:text-white'
                }`}
              >
                <QrCode className="h-3.5 w-3.5" />
                扫码登录
              </button>
              <button
                type="button"
                onClick={() => {
                  stopPolling(true);
                  setActiveTab('manual');
                }}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition ${
                  activeTab === 'manual'
                    ? 'bg-amber-400 text-zinc-950'
                    : 'text-zinc-300 hover:bg-white/8 hover:text-white'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                手动填 Cookie
              </button>
            </div>
          )}

          {/* 扫码登录面板 */}
          {hasQr && activeTab === 'qr' && (
            <div className="rounded-xl border border-white/8 bg-white/[0.025] p-4">
              {meta.qrOptions.length > 1 && (
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {meta.qrOptions.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSelectedQrId(opt.id);
                        stopPolling(true);
                        setQrTask(null);
                      }}
                      className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                        opt.id === activeQrOption?.id
                          ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                          : 'border-white/10 text-zinc-400 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-col items-center gap-3 text-center">
                {qrTask?.qrImage ? (
                  <div className="relative overflow-hidden rounded-xl bg-white p-2.5 shadow-lg">
                    <img
                      src={qrTask.qrImage}
                      alt={`${meta.name}登录二维码`}
                      className="h-44 w-44 object-contain"
                    />
                    {qrTask.status === 'expired' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/75 text-white">
                        <span className="text-xs font-medium">二维码已过期</span>
                        <button
                          type="button"
                          onClick={() => void handleStartQr()}
                          className="rounded-lg bg-amber-400 px-3 py-1 text-xs font-medium text-zinc-950"
                        >
                          重新生成
                        </button>
                      </div>
                    )}
                    {qrTask.status === 'success' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-emerald-950/85 text-emerald-200">
                        <CheckCircle2 className="h-8 w-8 text-emerald-400" />
                        <span className="text-xs font-medium">授权成功</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex h-44 w-44 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 bg-black/30 px-4 text-zinc-400">
                    {qrLoading ? (
                      <>
                        <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
                        <span className="text-xs">正在生成二维码…</span>
                      </>
                    ) : (
                      <>
                        <QrCode className="h-7 w-7 text-zinc-500" />
                        <span className="text-[11px] leading-relaxed">
                          点击下方按钮生成 {meta.name} 登录二维码
                        </span>
                      </>
                    )}
                  </div>
                )}

                <p className="max-w-xs text-xs text-zinc-300">
                  {qrTask?.msg || activeQrOption?.hint}
                </p>

                {mobile && (
                  <p className="max-w-xs rounded-lg border border-sky-400/20 bg-sky-500/10 px-3 py-2 text-[11px] leading-relaxed text-sky-200/90">
                    手机端可保存/截屏下方二维码后在 {meta.shortLabel} App 内选择「相册扫码」
                    {hasManual ? '，或直接切换到「手动填写」粘贴 Cookie。' : '。'}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={qrLoading || Boolean(statusError)}
                    onClick={() => void handleStartQr()}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 transition hover:bg-amber-300 disabled:opacity-50 sm:h-9"
                  >
                    {qrLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <QrCode className="h-3.5 w-3.5" />
                    )}
                    {qrTask ? '刷新二维码' : `生成${meta.shortLabel}登录二维码`}
                  </button>

                  {qrTask?.qrImage && qrTask.status !== 'expired' && (
                    <a
                      href={qrTask.qrImage}
                      download={`${meta.provider}-qr.png`}
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3.5 text-xs font-medium text-zinc-100 hover:bg-white/12 sm:h-9"
                    >
                      <Download className="h-3.5 w-3.5" />
                      保存二维码
                    </a>
                  )}

                  {mobile && hasManual && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('manual')}
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.04] px-3.5 text-xs text-zinc-200 hover:bg-white/10 sm:h-9"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      改用手动填写
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 手动 Cookie / 账号面板 */}
          {hasManual && (!hasQr || activeTab === 'manual') && (
            <div className="space-y-3 rounded-xl border border-white/8 bg-white/[0.025] p-4">
              {meta.manualFields.map(field =>
                field.kind === 'pan123-account' ? (
                  <div key={field.key} className="space-y-2.5">
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-zinc-300">
                        123 云盘账号（手机号/邮箱）
                      </span>
                      <input
                        type="text"
                        autoComplete="username"
                        value={pan123Account}
                        onChange={e => setPan123Account(e.target.value)}
                        placeholder="输入 123 云盘登录账号"
                        className="h-10 w-full rounded-lg border border-white/10 bg-black/30 px-3 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none sm:h-9 sm:text-xs"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-zinc-300">密码</span>
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={pan123Password}
                        onChange={e => setPan123Password(e.target.value)}
                        placeholder="输入 123 云盘密码"
                        className="h-10 w-full rounded-lg border border-white/10 bg-black/30 px-3 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none sm:h-9 sm:text-xs"
                      />
                    </label>
                  </div>
                ) : (
                  <label key={field.key} className="block">
                    <span className="mb-1.5 block text-xs font-medium text-zinc-300">
                      {field.label}
                    </span>
                    {field.multiline ? (
                      <textarea
                        rows={4}
                        value={manualValues[field.key] ?? ''}
                        onChange={e =>
                          setManualValues(prev => ({ ...prev, [field.key]: e.target.value }))
                        }
                        placeholder={field.placeholder}
                        className="w-full rounded-lg border border-white/10 bg-black/30 p-3 font-mono text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
                      />
                    ) : (
                      <input
                        type="text"
                        value={manualValues[field.key] ?? ''}
                        onChange={e =>
                          setManualValues(prev => ({ ...prev, [field.key]: e.target.value }))
                        }
                        placeholder={field.placeholder}
                        className="h-9 w-full rounded-lg border border-white/10 bg-black/30 px-3 font-mono text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
                      />
                    )}
                  </label>
                ),
              )}

              <button
                type="button"
                disabled={saving || Boolean(statusError)}
                onClick={() => void handleSaveManual()}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 transition hover:bg-amber-300 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {saving ? '保存中…' : `保存 ${meta.name} 配置并重试播放`}
              </button>
            </div>
          )}

          {/* 操作反馈 */}
          {feedback && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                feedback.type === 'ok'
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : feedback.type === 'info'
                    ? 'border-sky-400/30 bg-sky-400/10 text-sky-200'
                    : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/8 px-5 py-3.5">
          <button
            type="button"
            onClick={openFullWebsite}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 px-3 text-xs text-zinc-300 hover:bg-white/10 hover:text-white"
          >
            完整配置中心
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-lg border border-white/10 px-3.5 text-xs text-zinc-300 hover:bg-white/10"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={onConfigured}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white/12 px-3.5 text-xs font-medium text-white hover:bg-white/20"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重试播放
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
