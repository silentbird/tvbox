import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Download, RefreshCw, Settings2, ShieldCheck, Smartphone, Zap } from 'lucide-react';
import {
  detectBrowserExtensionTarget,
  DIRECT_PLAY_EXT_DOWNLOAD_URL,
  useDirectPlayExtension,
} from '../lib/directPlayExtension';
import { copyTextToClipboard, isAndroidDevice, isIosDevice } from '../lib/mobile';
import { openNativeServerSettings, triggerCheckAppUpdate } from '../lib/nativeShellBridge';

export function DirectPlayExtensionSection() {
  const { installed, version, needsUpdate, latestVersion, nativeShell, extensionSupported, recheck } =
    useDirectPlayExtension();
  const browserTarget = detectBrowserExtensionTarget();
  const [checking, setChecking] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);

  useEffect(() => {
    if (window.location.hash === '#direct-play-extension') {
      const el = document.getElementById('direct-play-extension');
      if (el) {
        setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
      }
    }
  }, []);

  if (nativeShell) {
    const isMac = nativeShell.kind === 'macos';
    const isDesktop = nativeShell.kind === 'windows' || isMac;
    const isIos = nativeShell.kind === 'ios';
    return (
      <section
        id="direct-play-extension"
        className="scroll-mt-20 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Zap className="h-4 w-4 text-emerald-400" strokeWidth={2} />
              <h2 className="text-base font-semibold text-white">{nativeShell.label}</h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 tabular-nums">
                <CheckCircle2 className="h-3 w-3" />
                已启用 v{nativeShell.version} · 0 插件 · 0 VPS 流量
              </span>
              {nativeShell.isTv && (
                <span className="inline-flex items-center rounded-full border border-white/12 bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                  TV 模式
                </span>
              )}
              {nativeShell.isPad && (
                <span className="inline-flex items-center rounded-full border border-white/12 bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                  iPad
                </span>
              )}
              {isIos && nativeShell.hasKsPlayer && (
                <span className="inline-flex items-center rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                  KSPlayer + AVPlayer 双内核
                </span>
              )}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {isMac
                ? '当前运行于 CineBox macOS 桌面客户端，网盘与直播流由内置 libmpv（VideoToolbox 硬解）及本机直连桥直接拉流，自动携带所需请求头并保持 0 VPS 媒体流量，无需安装任何浏览器扩展。'
                : isDesktop
                  ? '当前运行于 CineBox Windows 桌面客户端，网盘与直播流由内置 libmpv 及本机直连桥直接拉流，自动携带所需请求头并保持 0 VPS 媒体流量，无需安装任何浏览器扩展。'
                  : isIos
                    ? '当前运行于 CineBox iOS 客户端，网盘与直播流由本机 127.0.0.1 直连代理与原生播放器（KSPlayer / AVPlayer，支持 4K HDR / 画中画 / AirPlay）直接拉流，保持 0 VPS 媒体流量。'
                    : '当前运行于 CineBox 安卓客户端，网盘与直播流由本机直连桥与原生 Media3 播放器直接拉流，自动携带所需请求头并保持 0 VPS 媒体流量，无需安装任何浏览器扩展。'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => triggerCheckAppUpdate()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/12 px-3.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              检查更新
            </button>
            <button
              type="button"
              onClick={() => void openNativeServerSettings()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
            >
              <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              客户端服务器设置
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!extensionSupported) {
    return (
      <section
        id="direct-play-extension"
        className="scroll-mt-20 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-amber-300">
            <Smartphone className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-white sm:text-base">移动浏览器播放模式</h2>
              <span className="inline-flex items-center rounded-full border border-white/12 bg-white/[0.05] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                服务端代理自动接管
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              手机浏览器不支持桌面端 Chrome/Edge 扩展，点播网盘直链会自动由服务端代理转发，无需手动安装插件。
              {isIosDevice()
                ? ' 如需 0 服务器流量直连与原生 4K MKV / HDR 硬解，建议使用 CineBox iOS 客户端，或在播放页一键拉起 Infuse / VLC 播放。'
                : isAndroidDevice()
                  ? ' 如需 0 服务器流量直连与原生 Media3 硬解，建议使用 CineBox 安卓客户端或在播放页调用 VLC。'
                  : ' 桌面端 Chrome/Edge 访问本页时可安装直连加速扩展。'}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const handleRecheck = async () => {
    setChecking(true);
    try {
      await recheck();
    } finally {
      setTimeout(() => setChecking(false), 250);
    }
  };

  const handleCopyExtUrl = async () => {
    const ok = await copyTextToClipboard(browserTarget.extensionsUrl);
    if (ok) {
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1800);
    }
  };

  return (
    <section
      id="direct-play-extension"
      className="scroll-mt-20 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Zap className="h-4 w-4 text-emerald-400" strokeWidth={2} />
            <h2 className="text-base font-semibold text-white">浏览器直连加速扩展（0 服务器流量）</h2>
            {installed && !needsUpdate ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 tabular-nums">
                <CheckCircle2 className="h-3 w-3" />
                已安装最新 v{version}
              </span>
            ) : needsUpdate ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-300 tabular-nums">
                可更新 v{version} → v{latestVersion}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-zinc-400">
                当前浏览器未安装
              </span>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
            安装后，播放百度网盘（嘟嘟）、夸克、UC、115、天翼、123 等公网网盘直链时，扩展会自动为当前播放标签页注入必需的
            <code className="mx-1 rounded bg-white/8 px-1 py-0.5 text-zinc-200">User-Agent / Cookie / Referer</code>
            ，浏览器直接从网盘 CDN 拉流播放 4K 原画，不再消耗家宽上行、Cloudflare Tunnel 或 VPS 带宽。
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRecheck()}
            disabled={checking}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            重新检测
          </button>

          <a
            href={DIRECT_PLAY_EXT_DOWNLOAD_URL}
            download={`cinebox-direct-play-extension-v${latestVersion}.zip`}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={2} />
            {needsUpdate ? `更新扩展 v${latestVersion}` : `下载扩展 v${latestVersion} (.zip)`}
          </a>
        </div>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-white/6 bg-black/25 p-3.5 text-xs text-zinc-300">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-white">安装步骤（Chrome / Edge，约 15 秒）</span>
            <button
              type="button"
              onClick={() => void handleCopyExtUrl()}
              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-white/10"
              title="复制 chrome://extensions/"
            >
              <Copy className="h-3 w-3" />
              {copiedAddr ? '已复制扩展页地址' : '复制扩展页地址'}
            </button>
          </div>
          <ol className="mt-2.5 list-decimal space-y-1.5 pl-4 text-zinc-400">
            <li>点击右上角「下载直连扩展 (.zip)」并解压到一个固定文件夹。</li>
            <li>
              在地址栏打开 <code className="text-zinc-200">chrome://extensions/</code>（Edge 打开{' '}
              <code className="text-zinc-200">edge://extensions/</code>），打开右上角
              <strong className="text-zinc-200">「开发者模式」</strong>。
            </li>
            <li>
              点击<strong className="text-zinc-200">「加载已解压的扩展程序」</strong>
              ，选中解压出来的文件夹（或直接把文件夹拖入扩展页）。
            </li>
            <li>回到本页刷新，上方变为「已安装」后，播放页即自动启用绿色「插件直连」。</li>
          </ol>
        </div>

        <div className="rounded-xl border border-white/6 bg-black/25 p-3.5 text-xs text-zinc-300">
          <div className="flex items-center gap-1.5 font-medium text-white">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            安全与兼容说明
          </div>
          <ul className="mt-2.5 space-y-1.5 text-zinc-400">
            <li>
              • 规则通过 MV3 <code className="text-zinc-200">updateSessionRules</code> 仅绑定到
              <strong className="text-zinc-200">当前播放标签页</strong>，关闭页面自动清除，不影响平时逛网盘网页。
            </li>
            <li>
              • 手机浏览器或未安装扩展的电脑会自动走原来的<strong className="text-zinc-200">服务端代理</strong>
              ，两边互不干扰；若直连遇跨域或防盗链也会自动无缝回退代理。
            </li>
            <li>
              • Android 模拟器内本地转发流（如 <code className="text-zinc-200">夸父原1</code> 走模拟器 GoProxy）仍由服务端代理，公网直链（如百度 <code className="text-zinc-200">嘟嘟原3/4</code> 与 CatNode 夸克/UC）可直接 0 流量直连。
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
}
