import { useEffect, useState } from 'react';
import { Check, Copy, Download, RefreshCw, X } from 'lucide-react';
import {
  detectBrowserExtensionTarget,
  LATEST_DIRECT_PLAY_EXT_VERSION,
  triggerExtensionDownloadAndCopy,
} from '../lib/directPlayExtension';
import {
  canInstallDesktopExtension,
  copyTextToClipboard,
  useBodyScrollLock,
  useEscapeKey,
} from '../lib/mobile';

interface ExtensionGuideModalProps {
  open: boolean;
  mode: 'install' | 'update';
  currentVersion?: string | null;
  onClose: () => void;
  onVerified: () => void;
  onRecheck: () => Promise<{ installed: boolean; version: string | null; needsUpdate: boolean }>;
}

/** 点击「前往安装插件 / 更新插件」后自动下载 ZIP、复制浏览器扩展页地址并弹出极简引导 */
export function ExtensionGuideModal({
  open,
  mode,
  currentVersion,
  onClose,
  onVerified,
  onRecheck,
}: ExtensionGuideModalProps) {
  const target = detectBrowserExtensionTarget();
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkHint, setCheckHint] = useState<string | null>(null);

  const supported = canInstallDesktopExtension();
  const visible = open && supported;
  useBodyScrollLock(visible);
  useEscapeKey(visible, onClose);

  useEffect(() => {
    if (!visible) return;
    setCheckHint(null);
    let cancelled = false;
    void triggerExtensionDownloadAndCopy().then(res => {
      if (!cancelled) setCopied(res.copied);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, mode]);

  if (!visible) return null;

  const handleCopyUrl = async () => {
    const ok = await copyTextToClipboard(target.extensionsUrl);
    setCopied(ok);
  };

  const handleDownloadAgain = () => {
    void triggerExtensionDownloadAndCopy().then(res => setCopied(res.copied));
  };

  const handleVerify = async () => {
    setChecking(true);
    setCheckHint(null);
    try {
      const res = await onRecheck();
      if (res.installed && (mode === 'install' || !res.needsUpdate)) {
        onVerified();
        onClose();
        return;
      }
      if (!res.installed) {
        setCheckHint('暂未检测到扩展，完成加载后请先刷新当前页面，或再点一次检测');
      } else {
        setCheckHint(
          `当前仍为 v${res.version}，请在 ${target.browserName} 扩展页点刷新图标后再刷新本页`,
        );
      }
    } finally {
      setChecking(false);
    }
  };

  const isUpdate = mode === 'update';

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="safe-bottom-sheet max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl border-t border-white/10 bg-[#14161b] p-5 text-zinc-100 sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15 sm:hidden" />
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-medium text-white">
              {isUpdate
                ? `更新直连扩展至 v${LATEST_DIRECT_PLAY_EXT_VERSION}`
                : `安装 CineBox 直连扩展 (${target.browserName})`}
            </h3>
            <p className="mt-1 text-xs text-zinc-400">
              {isUpdate
                ? `已检测到本地版本 v${currentVersion || '1.0.0'}，新版支持直播直连与多槽位规则`
                : '扩展包已开始下载，浏览器不允许网页直接打开扩展管理页，已为你复制地址'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/8 hover:text-white sm:h-8 sm:w-8"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* 自动识别的 Edge / Chrome 扩展管理地址 */}
        <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#0d0e11] px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-[11px] text-zinc-500">
              {target.browserName} 扩展管理页地址（新标签页粘贴回车）
            </div>
            <code className="mt-0.5 block truncate font-mono text-xs text-zinc-200">
              {target.extensionsUrl}
            </code>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyUrl()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-[#1b1e25] px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/12 hover:text-white"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.75} />
                已复制
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                复制
              </>
            )}
          </button>
        </div>

        <ol className="mt-4 space-y-2 text-xs text-zinc-300">
          {isUpdate ? (
            <>
              <li className="flex gap-2">
                <span className="font-mono text-zinc-500">1.</span>
                <span>解压刚下载的压缩包，覆盖原来的扩展文件夹</span>
              </li>
              <li className="flex gap-2">
                <span className="font-mono text-zinc-500">2.</span>
                <span>
                  新标签页粘贴打开 <code className="font-mono text-zinc-200">{target.extensionsUrl}</code>，点击「CineBox 网盘直连助手」的刷新图标
                </span>
              </li>
              <li className="flex gap-2">
                <span className="font-mono text-zinc-500">3.</span>
                <span>回到本页刷新即可使用新版直连</span>
              </li>
            </>
          ) : (
            <>
              <li className="flex gap-2">
                <span className="font-mono text-zinc-500">1.</span>
                <span>解压刚下载的 ZIP 压缩包到固定文件夹</span>
              </li>
              <li className="flex gap-2">
                <span className="font-mono text-zinc-500">2.</span>
                <span>
                  新标签页粘贴打开 <code className="font-mono text-zinc-200">{target.extensionsUrl}</code>，开启「开发者模式」
                </span>
              </li>
              <li className="flex gap-2">
                <span className="font-mono text-zinc-500">3.</span>
                <span>点击「加载已解压的扩展程序」选择该文件夹，回到本页继续播放</span>
              </li>
            </>
          )}
        </ol>

        {checkHint && <p className="mt-3 text-xs text-amber-300/90">{checkHint}</p>}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleDownloadAgain}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#1b1e25] px-3 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/12 hover:text-white"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
            重新下载 ZIP
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-transparent px-3 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/8 hover:text-white"
            >
              刷新页面
            </button>
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleVerify()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              {isUpdate ? '我已更新' : '我已安装'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
