import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
  Zap,
} from 'lucide-react';
import { api, type ShellLatestReleaseInfo, type ShellReleaseAsset } from '../lib/api';
import { copyTextToClipboard } from '../lib/mobile';
import {
  applyGithubMirrorPrefix,
  CHECK_APP_UPDATE_EVENT_NAME,
  compareShellVersions,
  getIgnoredUpdateVersion,
  getNativeShellInfo,
  getSavedGithubMirrorPrefix,
  getShellUpdater,
  GITHUB_MIRROR_PRESETS,
  normalizeGithubMirrorPrefix,
  openShellExternalUrl,
  setIgnoredUpdateVersion,
  setSavedGithubMirrorPrefix,
  type NativeShellInfo,
  type ShellUpdaterEvent,
} from '../lib/nativeShellBridge';

type DownloadPhase =
  | 'idle'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'permission_required'
  | 'error';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '测速中…';
  return `${formatBytes(bps)}/s`;
}

function formatEta(remainingBytes: number, speedBps: number): string | null {
  if (remainingBytes <= 0 || speedBps <= 0) return null;
  const sec = Math.ceil(remainingBytes / speedBps);
  if (!Number.isFinite(sec) || sec <= 0 || sec > 36000) return null;
  if (sec < 60) return `约 ${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `约 ${m} 分 ${s} 秒` : `约 ${m} 分钟`;
}

function formatReleaseDate(iso?: string): string {
  if (!iso) return '最新构建';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '最新构建';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `今天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function extractReleaseBulletLines(notes: string): string[] {
  const lines = notes
    .split(/\r?\n/)
    .map(l => l.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);
  return lines.slice(0, 5);
}

/**
 * 全局客户端更新管理器（挂载于 AppShell）：
 * - 启动时自动检测 GitHub Release 最新版本，发现更新自动弹出更新弹窗
 * - Android / Windows 支持应用内下载进度条、后台悬浮胶囊、下载完成自动重启安装
 * - iOS 展示更新提示并支持一键复制（支持加速镜像前缀）或浏览器打开
 */
export function AppUpdateManager() {
  const [shellInfo] = useState<NativeShellInfo | null>(() => getNativeShellInfo());
  const updaterApi = useMemo(() => getShellUpdater(), []);

  const [releaseInfo, setReleaseInfo] = useState<ShellLatestReleaseInfo | null>(null);
  const [asset, setAsset] = useState<ShellReleaseAsset | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);

  const [mirrorPrefix, setMirrorPrefix] = useState<string>(
    () => getSavedGithubMirrorPrefix() ?? '',
  );
  const [phase, setPhase] = useState<DownloadPhase>('idle');
  const [progress, setProgress] = useState<{
    downloadedBytes: number;
    totalBytes: number;
    percent: number;
    speedBps: number;
    message?: string;
  }>({
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    speedBps: 0,
  });

  const [autoInstallCountdown, setAutoInstallCountdown] = useState<number | null>(null);
  const [inlineToast, setInlineToast] = useState<string | null>(null);
  const [globalToast, setGlobalToast] = useState<string | null>(null);

  const autoCheckedRef = useRef(false);
  const inlineToastTimerRef = useRef<number | null>(null);
  const globalToastTimerRef = useRef<number | null>(null);
  const phaseRef = useRef<DownloadPhase>(phase);
  phaseRef.current = phase;

  const showInlineToast = useCallback((msg: string, ms = 3200) => {
    setInlineToast(msg);
    if (inlineToastTimerRef.current !== null) {
      window.clearTimeout(inlineToastTimerRef.current);
    }
    inlineToastTimerRef.current = window.setTimeout(() => {
      setInlineToast(null);
      inlineToastTimerRef.current = null;
    }, ms);
  }, []);

  const showGlobalToast = useCallback((msg: string, ms = 3200) => {
    setGlobalToast(msg);
    if (globalToastTimerRef.current !== null) {
      window.clearTimeout(globalToastTimerRef.current);
    }
    globalToastTimerRef.current = window.setTimeout(() => {
      setGlobalToast(null);
      globalToastTimerRef.current = null;
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (inlineToastTimerRef.current !== null) window.clearTimeout(inlineToastTimerRef.current);
      if (globalToastTimerRef.current !== null) window.clearTimeout(globalToastTimerRef.current);
    };
  }, []);

  const checkForUpdate = useCallback(
    async (manual: boolean) => {
      if (!shellInfo) return;
      try {
        const info = await api.getShellLatestRelease(manual);
        setReleaseInfo(info);

        // 若用户未手动保存过镜像前缀且服务端配置了默认镜像，采用服务端默认值
        if (getSavedGithubMirrorPrefix() === null && info.defaultMirrorPrefix) {
          setMirrorPrefix(info.defaultMirrorPrefix);
        }

        const matched =
          shellInfo.kind === 'macos' && shellInfo.arch === 'x64'
            ? (info.platforms.macosX64 ?? info.platforms.macos)
            : info.platforms[shellInfo.kind];
        if (!matched) {
          if (manual) {
            showGlobalToast('暂未在 Release 中找到当前平台安装包');
          }
          return;
        }

        const hasNewer = compareShellVersions(matched.version, shellInfo.version) > 0;
        if (!hasNewer) {
          if (manual) {
            showGlobalToast(`当前已是最新版本 (v${shellInfo.version})`);
          }
          return;
        }

        if (!manual) {
          const ignored = getIgnoredUpdateVersion(shellInfo.kind);
          if (ignored && compareShellVersions(ignored, matched.version) >= 0) {
            return;
          }
        }

        setAsset(matched);
        setMinimized(false);
        setModalOpen(true);
      } catch (err) {
        if (manual) {
          showGlobalToast(
            `检查更新失败：${err instanceof Error ? err.message : '网络异常'}`,
            4000,
          );
        }
      }
    },
    [shellInfo, showGlobalToast],
  );

  // 启动静默自动检测（延迟 1.5s 避开首屏渲染峰值）
  useEffect(() => {
    if (!shellInfo || autoCheckedRef.current) return;
    autoCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForUpdate(false);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [shellInfo, checkForUpdate]);

  // 响应设置页手动检查更新事件
  useEffect(() => {
    if (!shellInfo) return;
    const handler = () => {
      if (phaseRef.current === 'downloading' || phaseRef.current === 'downloaded') {
        setMinimized(false);
        setModalOpen(true);
        return;
      }
      showGlobalToast('正在检查最新版本…', 2000);
      void checkForUpdate(true);
    };
    window.addEventListener(CHECK_APP_UPDATE_EVENT_NAME, handler);
    return () => window.removeEventListener(CHECK_APP_UPDATE_EVENT_NAME, handler);
  }, [shellInfo, checkForUpdate, showGlobalToast]);

  // 订阅 Android / Windows 原生流式下载进度与状态事件
  useEffect(() => {
    if (!updaterApi) return;
    return updaterApi.onEvent((ev: ShellUpdaterEvent) => {
      if (!ev || !ev.status) return;
      if (ev.status === 'downloading') {
        setPhase('downloading');
        setAutoInstallCountdown(null);
        setProgress({
          downloadedBytes: ev.downloadedBytes || 0,
          totalBytes: ev.totalBytes || 0,
          percent: Math.max(0, Math.min(99, ev.percent || 0)),
          speedBps: ev.speedBps || 0,
          message: ev.message,
        });
      } else if (ev.status === 'downloaded') {
        setPhase('downloaded');
        setProgress({
          downloadedBytes: ev.downloadedBytes || ev.totalBytes || 0,
          totalBytes: ev.totalBytes || ev.downloadedBytes || 0,
          percent: 100,
          speedBps: 0,
          message: ev.message,
        });
        setMinimized(false);
        setModalOpen(true);
        // 桌面端（Windows / macOS）下载完成后等待用户点击「立即重启更新」（一键静默覆盖并重启），避免打断正在观看的内容；Android 保留 3 秒自动调起
        if (shellInfo?.kind !== 'windows' && shellInfo?.kind !== 'macos') {
          setAutoInstallCountdown(3);
        } else {
          setAutoInstallCountdown(null);
        }
      } else if (ev.status === 'installing') {
        setPhase('installing');
        setAutoInstallCountdown(null);
        setProgress(prev => ({ ...prev, percent: 100, message: ev.message }));
      } else if (ev.status === 'permission_required') {
        setPhase('permission_required');
        setAutoInstallCountdown(null);
        setProgress(prev => ({ ...prev, percent: 100, message: ev.message }));
      } else if (ev.status === 'cancelled') {
        setPhase('idle');
        setAutoInstallCountdown(null);
        setProgress({ downloadedBytes: 0, totalBytes: 0, percent: 0, speedBps: 0 });
        showInlineToast('已取消下载');
      } else if (ev.status === 'error') {
        setPhase('error');
        setAutoInstallCountdown(null);
        setMinimized(false);
        setModalOpen(true);
        setProgress(prev => ({
          ...prev,
          speedBps: 0,
          message: ev.message || '下载中断或超时，请切换加速镜像重试',
        }));
      }
    });
  }, [updaterApi, showInlineToast, shellInfo]);

  const handleInstallNow = useCallback(() => {
    if (!updaterApi) return;
    setAutoInstallCountdown(null);
    void updaterApi.installDownloaded().catch(err => {
      setPhase('error');
      setProgress(prev => ({
        ...prev,
        message: err instanceof Error ? err.message : '启动安装程序失败',
      }));
    });
  }, [updaterApi]);

  // 下载完成后 3 秒倒计时自动安装并重启
  useEffect(() => {
    if (autoInstallCountdown === null || phase !== 'downloaded') return;
    if (autoInstallCountdown <= 0) {
      handleInstallNow();
      return;
    }
    const timer = window.setTimeout(() => {
      setAutoInstallCountdown(c => (c === null ? null : c - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoInstallCountdown, phase, handleInstallNow]);

  const effectiveDownloadUrl = useMemo(
    () => (asset ? applyGithubMirrorPrefix(asset.downloadUrl, mirrorPrefix) : ''),
    [asset, mirrorPrefix],
  );

  const handleMirrorChange = useCallback((nextRaw: string) => {
    setMirrorPrefix(nextRaw);
    setSavedGithubMirrorPrefix(nextRaw);
  }, []);

  const handleStartDownload = useCallback(
    (overridePrefix?: string) => {
      if (!asset) return;
      const prefixToUse = overridePrefix !== undefined ? overridePrefix : mirrorPrefix;
      const targetUrl = applyGithubMirrorPrefix(asset.downloadUrl, prefixToUse);
      if (!targetUrl) return;
      setSavedGithubMirrorPrefix(prefixToUse);

      if (updaterApi) {
        setPhase('downloading');
        setAutoInstallCountdown(null);
        setProgress({
          downloadedBytes: 0,
          totalBytes: asset.sizeBytes || 0,
          percent: 0,
          speedBps: 0,
          message: prefixToUse.trim() ? '正通过加速镜像连接…' : '正在直连 GitHub…',
        });
        void updaterApi
          .startDownload({ url: targetUrl, fileName: asset.fileName })
          .catch(err => {
            setPhase('error');
            setProgress(prev => ({
              ...prev,
              message:
                err instanceof Error
                  ? err.message
                  : typeof err === 'string' && err.trim()
                    ? err.trim()
                    : '无法启动下载',
            }));
          });
      } else {
        void openShellExternalUrl(targetUrl);
        showInlineToast('已调用系统浏览器开始下载');
      }
    },
    [asset, mirrorPrefix, updaterApi, showInlineToast],
  );

  const handleCancelDownload = useCallback(() => {
    setAutoInstallCountdown(null);
    if (updaterApi) {
      void updaterApi.cancelDownload().catch(() => {});
    }
    setPhase('idle');
    setProgress({ downloadedBytes: 0, totalBytes: 0, percent: 0, speedBps: 0 });
  }, [updaterApi]);

  const handleSwitchMirrorAndRetry = useCallback(() => {
    const normalizedCur = normalizeGithubMirrorPrefix(mirrorPrefix);
    const presetPrefixes = GITHUB_MIRROR_PRESETS.map(p => normalizeGithubMirrorPrefix(p.prefix));
    const curIdx = presetPrefixes.indexOf(normalizedCur);
    // 优先切到下一个加速镜像；如果当前在最后一项则循环切回下一项
    const nextPrefix = presetPrefixes[(curIdx + 1) % presetPrefixes.length] ?? '';
    setMirrorPrefix(nextPrefix);
    setSavedGithubMirrorPrefix(nextPrefix);
    handleStartDownload(nextPrefix);
  }, [mirrorPrefix, handleStartDownload]);

  const handleCopyIosLink = useCallback(async () => {
    if (!effectiveDownloadUrl) return;
    const ok = await copyTextToClipboard(effectiveDownloadUrl);
    showInlineToast(
      ok
        ? '已复制最新 IPA 下载链接，可粘贴到浏览器或签名工具安装'
        : '复制失败，请长按上方链接手动复制',
      3800,
    );
  }, [effectiveDownloadUrl, showInlineToast]);

  const handleIgnoreVersion = useCallback(() => {
    if (shellInfo && asset) {
      setIgnoredUpdateVersion(shellInfo.kind, asset.version);
    }
    setAutoInstallCountdown(null);
    setModalOpen(false);
    setMinimized(false);
  }, [shellInfo, asset]);

  const handleCloseForLater = useCallback(() => {
    setAutoInstallCountdown(null);
    if (phase === 'downloading' || phase === 'downloaded') {
      setModalOpen(false);
      setMinimized(true);
    } else {
      setModalOpen(false);
    }
  }, [phase]);

  if (!shellInfo) return null;

  const isIos = shellInfo.kind === 'ios';
  const isMac = shellInfo.kind === 'macos';
  const isDesktop = shellInfo.kind === 'windows' || isMac;
  const platformLabel = isMac
    ? shellInfo.arch === 'x64'
      ? 'macOS (Intel x64)'
      : 'macOS (Apple Silicon)'
    : shellInfo.kind === 'windows'
      ? 'Windows x64'
      : isIos
        ? 'iOS / iPadOS'
        : 'Android';
  const pkgLabel = isMac
    ? 'macOS DMG'
    : shellInfo.kind === 'windows'
      ? 'NSIS Setup.exe'
      : isIos
        ? 'IPA (KSPlayer)'
        : 'APK (Release)';
  const normalizedMirror = normalizeGithubMirrorPrefix(mirrorPrefix);
  const presetMatched = GITHUB_MIRROR_PRESETS.some(
    p => normalizeGithubMirrorPrefix(p.prefix) === normalizedMirror,
  );
  const totalBytes = progress.totalBytes || asset?.sizeBytes || 0;
  const remainingBytes = Math.max(0, totalBytes - progress.downloadedBytes);
  const etaText = phase === 'downloading' ? formatEta(remainingBytes, progress.speedBps) : null;
  const noteBullets = releaseInfo?.releaseNotes
    ? extractReleaseBulletLines(releaseInfo.releaseNotes)
    : [];

  return (
    <>
      {/* 轻量全局提示（如设置页手动检查已是最新版本） */}
      {globalToast && (
        <div
          role="status"
          className="safe-toast-nav fixed left-1/2 z-[80] -translate-x-1/2 rounded-full border border-white/12 bg-[#14161b]/95 px-4 py-2 text-xs font-medium text-zinc-100 shadow-2xl backdrop-blur-md"
        >
          {globalToast}
        </div>
      )}

      {/* 后台下载 / 等待安装时的悬浮胶囊 */}
      {minimized && asset && (phase === 'downloading' || phase === 'downloaded' || phase === 'permission_required') && (
        <button
          type="button"
          onClick={() => {
            setMinimized(false);
            setModalOpen(true);
          }}
          className={`safe-dock-bottom fixed right-4 z-[75] inline-flex items-center gap-2.5 rounded-full border px-3.5 py-2 text-xs font-medium text-zinc-100 shadow-2xl backdrop-blur-md transition-transform active:scale-95 ${
            phase === 'downloaded' || phase === 'permission_required'
              ? 'border-emerald-400/45 bg-[#111916]/95'
              : 'border-amber-400/40 bg-[#14161b]/95'
          }`}
        >
          {phase === 'downloading' ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
              <span className="tabular-nums">更新下载中 {progress.percent}%</span>
              <span className="h-1.5 w-14 overflow-hidden rounded-full bg-white/12">
                <span
                  className="block h-full rounded-full bg-amber-400 transition-[width] duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </span>
            </>
          ) : (
            <>
              <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
              <span>v{asset.version} 已就绪 · {isDesktop ? '点击重启更新' : '点击安装'}</span>
            </>
          )}
        </button>
      )}

      {/* 主更新弹窗 */}
      {modalOpen && asset && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cinebox-update-modal-title"
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-[432px] overflow-hidden rounded-2xl border border-white/12 bg-[#14161b]/98 text-zinc-100 shadow-[0_24px_60px_rgba(0,0,0,0.68)]">
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-white/8 px-5 pb-3.5 pt-4">
              <div className="flex min-w-0 items-center gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                    phase === 'downloaded' || phase === 'installing'
                      ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                      : phase === 'error'
                        ? 'border-rose-400/35 bg-rose-500/15 text-rose-300'
                        : 'border-amber-400/35 bg-amber-400/15 text-amber-300'
                  }`}
                >
                  {phase === 'downloaded' || phase === 'installing' ? (
                    <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
                  ) : phase === 'error' ? (
                    <AlertCircle className="h-5 w-5" strokeWidth={2} />
                  ) : (
                    <Download className="h-5 w-5" strokeWidth={2} />
                  )}
                </div>
                <div className="min-w-0">
                  <h3 id="cinebox-update-modal-title" className="text-[15px] font-bold text-white">
                    {phase === 'downloaded'
                      ? isDesktop
                        ? '新版已就绪'
                        : 'APK 已下载完成'
                      : phase === 'installing'
                        ? isDesktop
                          ? '正在静默更新并重启…'
                          : '正在启动安装…'
                        : phase === 'error'
                          ? '下载中断或超时'
                          : '发现新版本'}
                  </h3>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
                    <span className="rounded-full bg-white/8 px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-300">
                      v{shellInfo.version}
                    </span>
                    <span className="text-zinc-600">→</span>
                    <span className="rounded-full border border-amber-400/35 bg-amber-400/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-200">
                      v{asset.version}
                    </span>
                    <span className="text-[11px] text-zinc-400">{platformLabel}</span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseForLater}
                aria-label="关闭更新弹窗"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-white/8 hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="max-h-[70dvh] space-y-3.5 overflow-y-auto px-5 py-4">
              {/* 包元信息 */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-white/6 bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-zinc-500">安装包</div>
                  <div className="mt-0.5 truncate text-xs font-semibold text-zinc-200">{pkgLabel}</div>
                </div>
                <div className="rounded-xl border border-white/6 bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-zinc-500">文件大小</div>
                  <div className="mt-0.5 truncate text-xs font-semibold tabular-nums text-zinc-200">
                    {asset.sizeBytes > 0 ? formatBytes(asset.sizeBytes) : '待获取'}
                  </div>
                </div>
                <div className="rounded-xl border border-white/6 bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-zinc-500">更新时间</div>
                  <div className="mt-0.5 truncate text-xs font-semibold tabular-nums text-zinc-200">
                    {formatReleaseDate(asset.updatedAt || releaseInfo?.publishedAt)}
                  </div>
                </div>
              </div>

              {/* Release 说明 */}
              {noteBullets.length > 0 && phase === 'idle' && (
                <div className="rounded-xl border border-white/6 bg-white/[0.025] px-3 py-2.5">
                  <div className="mb-1 text-[11px] font-semibold text-zinc-400">版本说明</div>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-zinc-300">
                    {noteBullets.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* GitHub 下载加速镜像前缀配置 */}
              <div className="space-y-2 rounded-xl border border-white/8 bg-white/[0.03] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200">
                    <Zap className="h-3.5 w-3.5 text-amber-400" strokeWidth={2} />
                    GitHub 下载加速镜像前缀
                  </span>
                  <span className="text-[10.5px] text-zinc-500">自动记住设置</span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {GITHUB_MIRROR_PRESETS.map(preset => {
                    const active = normalizeGithubMirrorPrefix(preset.prefix) === normalizedMirror;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        disabled={phase === 'downloading' || phase === 'installing'}
                        onClick={() => handleMirrorChange(preset.prefix)}
                        className={`rounded-lg border px-2 py-1 text-[11px] transition-colors disabled:opacity-50 ${
                          active
                            ? 'border-amber-400/45 bg-amber-400/16 font-semibold text-amber-200'
                            : 'border-white/10 bg-white/[0.04] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                  {!presetMatched && (
                    <span className="rounded-lg border border-amber-400/45 bg-amber-400/16 px-2 py-1 text-[11px] font-semibold text-amber-200">
                      自定义
                    </span>
                  )}
                </div>

                <input
                  type="text"
                  value={mirrorPrefix}
                  disabled={phase === 'downloading' || phase === 'installing'}
                  onChange={e => handleMirrorChange(e.target.value)}
                  placeholder="留空为直连 GitHub，例如 https://ghfast.top/"
                  className="no-mobile-zoom-guard w-full rounded-lg border border-white/12 bg-[#0b0c10] px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-amber-400/55 focus:outline-none disabled:opacity-50"
                />

                <div className="break-all rounded-lg border border-white/6 bg-black/35 px-2.5 py-1.5 font-mono text-[10.5px] leading-relaxed text-zinc-400 select-all">
                  {normalizedMirror ? (
                    <>
                      <span className="font-semibold text-amber-300">{normalizedMirror}</span>
                      <span>{asset.downloadUrl}</span>
                    </>
                  ) : (
                    asset.downloadUrl
                  )}
                </div>
              </div>

              {/* iOS 侧载安装提示 */}
              {isIos && (
                <div className="rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-sky-200">
                  iOS 受系统签名机制限制无法在 App 内直接覆盖安装。请复制上方加速下载链接，在{' '}
                  <strong className="text-white">Safari 下载</strong> 或通过{' '}
                  <strong className="text-white">TrollStore / SideStore / ESign</strong> 安装新版 IPA。
                </div>
              )}

              {/* 下载中 / 完成 / 权限引导 / 失败 进度面板（Android & Windows） */}
              {!isIos && phase !== 'idle' && (
                <div
                  className={`space-y-2 rounded-xl border p-3 ${
                    phase === 'downloaded' || phase === 'installing'
                      ? 'border-emerald-400/30 bg-emerald-500/10'
                      : phase === 'error'
                        ? 'border-rose-400/30 bg-rose-500/10'
                        : 'border-amber-400/25 bg-amber-400/8'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                    <span
                      className={`font-semibold ${
                        phase === 'downloaded' || phase === 'installing'
                          ? 'text-emerald-300'
                          : phase === 'error'
                            ? 'text-rose-300'
                            : 'text-amber-200'
                      }`}
                    >
                      {phase === 'downloading'
                        ? progress.message || (normalizedMirror ? '镜像加速下载中…' : '正在下载安装包…')
                        : phase === 'downloaded'
                          ? autoInstallCountdown !== null
                            ? isDesktop
                              ? `${autoInstallCountdown} 秒后自动静默更新并重启…`
                              : `${autoInstallCountdown} 秒后自动调起系统安装器…`
                            : isDesktop
                              ? '新版已就绪，点击下方按钮一键重启完成更新'
                              : '安装包已就绪，点击下方按钮立即安装'
                          : phase === 'installing'
                            ? progress.message || (isDesktop ? '正在静默更新并重启…' : '正在启动安装程序…')
                            : phase === 'permission_required'
                              ? progress.message || '请在系统设置允许安装未知应用，返回后自动继续'
                              : progress.message || '下载中断或超时'}
                    </span>
                    <span className="shrink-0 font-mono text-xs font-bold text-white">
                      {progress.percent}%
                    </span>
                  </div>

                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className={`h-full rounded-full transition-[width] duration-150 ${
                        phase === 'downloaded' || phase === 'installing'
                          ? 'bg-gradient-to-r from-emerald-500 to-emerald-300'
                          : phase === 'error'
                            ? 'bg-gradient-to-r from-rose-600 to-rose-400'
                            : 'bg-gradient-to-r from-amber-500 to-amber-300'
                      }`}
                      style={{ width: `${Math.max(phase === 'downloading' ? 3 : 0, progress.percent)}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-zinc-400 tabular-nums">
                    <span>
                      {formatBytes(progress.downloadedBytes)} / {formatBytes(totalBytes)}
                    </span>
                    <span>
                      {phase === 'downloading'
                        ? [formatSpeed(progress.speedBps), etaText].filter(Boolean).join(' · ')
                        : phase === 'downloaded' || phase === 'installing'
                          ? '已完成'
                          : phase === 'permission_required'
                            ? '等待授权'
                            : '已停止'}
                    </span>
                  </div>

                  {phase === 'downloaded' && (
                    <p className="pt-0.5 text-[11px] leading-relaxed text-zinc-300">
                      {isMac
                        ? '点击「立即重启更新」将自动退出客户端、挂载 DMG 静默替换应用并重启（若安装目录需要权限会自动打开 DMG 供拖入应用程序）。'
                        : isDesktop
                          ? '点击「立即重启更新」将自动退出当前客户端、后台静默覆盖升级并重新打开新版，无需再走安装向导。'
                          : '将调起 Android 系统安装器覆盖升级；若首次未开启「允许安装未知应用」，授权返回后会自动继续安装。'}
                    </p>
                  )}
                </div>
              )}

              {/* 内联轻提示 */}
              {inlineToast && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/12 px-3 py-2 text-xs font-medium text-emerald-200">
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span>{inlineToast}</span>
                </div>
              )}
            </div>

            {/* Footer Actions */}
            <div className="space-y-2 border-t border-white/8 px-5 pb-4 pt-3.5">
              {isIos ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyIosLink()}
                    className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                  >
                    <Copy className="h-3.5 w-3.5" strokeWidth={2} />
                    复制下载链接
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void openShellExternalUrl(effectiveDownloadUrl);
                      showInlineToast('已调起浏览器打开下载链接');
                    }}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.06] px-3.5 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/12"
                  >
                    <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                    浏览器打开
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const trollUrl = `apple-magnifier://install?url=${encodeURIComponent(effectiveDownloadUrl)}`;
                      void openShellExternalUrl(trollUrl);
                    }}
                    title="若已安装 TrollStore（巨魔），可直接拉起一键安装"
                    className="inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    巨魔安装
                  </button>
                </div>
              ) : phase === 'idle' ? (
                <div className="flex gap-2">
                  <button
                    type="button"
                    data-tv-default=""
                    onClick={() => handleStartDownload()}
                    className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                  >
                    <Download className="h-3.5 w-3.5" strokeWidth={2} />
                    {updaterApi ? '立即下载更新' : '打开下载安装包'}
                  </button>
                </div>
              ) : phase === 'downloading' ? (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setModalOpen(false);
                      setMinimized(true);
                    }}
                    className="inline-flex h-10 flex-1 items-center justify-center rounded-xl border border-white/12 bg-white/[0.06] px-3.5 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/12"
                  >
                    后台下载
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelDownload}
                    className="inline-flex h-10 items-center justify-center rounded-xl border border-rose-400/35 bg-rose-500/14 px-4 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/22"
                  >
                    取消下载
                  </button>
                </div>
              ) : phase === 'downloaded' || phase === 'permission_required' ? (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleInstallNow}
                    className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-emerald-950 transition-colors hover:bg-emerald-400"
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
                    {isDesktop
                      ? '立即重启更新'
                      : phase === 'permission_required'
                        ? '已开启权限 · 继续安装'
                        : '立即安装并重启'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCloseForLater}
                    className="inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/12"
                  >
                    稍后
                  </button>
                </div>
              ) : phase === 'installing' ? (
                <div className="flex items-center justify-center gap-2 py-2 text-xs text-emerald-300">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{isDesktop ? '正在后台静默覆盖升级并自动重启客户端…' : '正在调起系统安装器…'}</span>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSwitchMirrorAndRetry}
                    className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
                    换镜像重试
                  </button>
                  <button
                    type="button"
                    onClick={() => void openShellExternalUrl(effectiveDownloadUrl)}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.06] px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/12"
                  >
                    <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                    浏览器下载
                  </button>
                </div>
              )}

              {(phase === 'idle' || phase === 'error' || isIos) && (
                <div className="flex items-center justify-between pt-0.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={handleIgnoreVersion}
                    className="text-zinc-500 transition-colors hover:text-zinc-300"
                  >
                    忽略此版本 (v{asset.version})
                  </button>
                  <button
                    type="button"
                    onClick={handleCloseForLater}
                    className="text-zinc-500 transition-colors hover:text-zinc-300"
                  >
                    稍后再说
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
