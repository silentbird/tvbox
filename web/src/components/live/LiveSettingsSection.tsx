import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Eye,
  EyeOff,
  HelpCircle,
  Loader2,
  Monitor,
  QrCode,
  Radio,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { liveApi } from '../../lib/liveApi';
import { getDesktopLiveAuth, getDesktopShell } from '../../lib/nativeShellBridge';

type CookiePlatform = 'bilibili' | 'douyin';

interface BiliQrState {
  qrcodeKey: string;
  qrImageDataUrl: string;
  status: 'waiting' | 'scanned' | 'expired' | 'confirmed';
  message: string;
}

function isCurlLike(val: string): boolean {
  return /^\s*curl(?:\.exe)?\s+/i.test(val);
}

export function LiveSettingsSection() {
  const queryClient = useQueryClient();
  const [cookieInput, setCookieInput] = useState('');
  const [showCookie, setShowCookie] = useState(false);
  const [douyinCookieInput, setDouyinCookieInput] = useState('');
  const [showDouyinCookie, setShowDouyinCookie] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // B 站官方 App 扫码登录状态
  const [biliQr, setBiliQr] = useState<BiliQrState | null>(null);
  const [biliQrLoading, setBiliQrLoading] = useState(false);

  // Windows 桌面端原生弹窗登录状态
  const [desktopAuthPlatform, setDesktopAuthPlatform] = useState<CookiePlatform | null>(null);
  const [desktopAuthHint, setDesktopAuthHint] = useState('');
  const [desktopAuthBusy, setDesktopAuthBusy] = useState(false);
  const desktopSavingRef = useRef(false);

  const desktopShell = getDesktopShell();
  const desktopLiveAuth = getDesktopLiveAuth();

  const { data: settings } = useQuery({
    queryKey: ['live', 'settings'],
    queryFn: liveApi.getSettings,
    staleTime: 30_000,
  });

  const saveMut = useMutation({
    mutationFn: (patch: {
      bilibiliCookie?: string;
      douyinCookie?: string;
      defaultBaseBuffer?: 3 | 5 | 8;
    }) => liveApi.updateSettings(patch),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'settings'] });
      if (vars.bilibiliCookie !== undefined) setCookieInput('');
      if (vars.douyinCookie !== undefined) setDouyinCookieInput('');
      setMsg({ type: 'ok', text: '直播设置已保存' });
    },
    onError: err => {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!cookieInput.trim()) return;
    saveMut.mutate({ bilibiliCookie: cookieInput.trim() });
  };

  const handleDouyinSubmit = () => {
    setMsg(null);
    if (!douyinCookieInput.trim()) return;
    saveMut.mutate({ douyinCookie: douyinCookieInput.trim() });
  };

  // ==================== B 站扫码登录 ====================
  const startBiliQrLogin = useCallback(async () => {
    setMsg(null);
    setBiliQrLoading(true);
    try {
      const data = await liveApi.generateBilibiliQr();
      setBiliQr({
        qrcodeKey: data.qrcodeKey,
        qrImageDataUrl: data.qrImageDataUrl,
        status: 'waiting',
        message: '请使用哔哩哔哩 App 扫描二维码',
      });
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '获取 B 站登录二维码失败',
      });
    } finally {
      setBiliQrLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!biliQr || biliQr.status === 'expired' || biliQr.status === 'confirmed') return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const res = await liveApi.pollBilibiliQr(biliQr.qrcodeKey);
        if (cancelled) return;
        if (res.status === 'confirmed') {
          setBiliQr(null);
          void queryClient.invalidateQueries({ queryKey: ['live', 'settings'] });
          setMsg({ type: 'ok', text: res.message || 'B 站扫码登录成功，已自动保存 Cookie' });
        } else {
          setBiliQr(prev =>
            prev && prev.qrcodeKey === biliQr.qrcodeKey
              ? { ...prev, status: res.status, message: res.message }
              : prev,
          );
        }
      } catch {
        // 偶发网络抖动忽略，下一轮继续
      }
    }, 1800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [biliQr, queryClient]);

  // ==================== Windows 桌面端原生弹窗登录 ====================
  const finishDesktopCookie = useCallback(
    async (platform: CookiePlatform, cookie: string) => {
      if (desktopSavingRef.current) return;
      desktopSavingRef.current = true;
      try {
        await liveApi.updateSettings(
          platform === 'bilibili' ? { bilibiliCookie: cookie } : { douyinCookie: cookie },
        );
        await desktopLiveAuth?.closeLogin().catch(() => false);
        setDesktopAuthPlatform(null);
        setDesktopAuthHint('');
        void queryClient.invalidateQueries({ queryKey: ['live', 'settings'] });
        setMsg({
          type: 'ok',
          text:
            platform === 'bilibili'
              ? '已从桌面登录窗口自动同步哔哩哔哩 Cookie'
              : '已从桌面登录窗口自动同步抖音 Cookie',
        });
      } catch (err) {
        setMsg({
          type: 'err',
          text: err instanceof Error ? err.message : '保存 Cookie 失败',
        });
      } finally {
        desktopSavingRef.current = false;
      }
    },
    [desktopLiveAuth, queryClient],
  );

  const startDesktopLogin = useCallback(
    async (platform: CookiePlatform) => {
      if (!desktopLiveAuth) return;
      setMsg(null);
      setDesktopAuthBusy(true);
      try {
        await desktopLiveAuth.openLogin(platform);
        setDesktopAuthPlatform(platform);
        setDesktopAuthHint(
          platform === 'bilibili'
            ? '请在弹出的哔哩哔哩窗口中完成登录，登录成功后将自动同步 Cookie…'
            : '请在弹出的抖音直播窗口中点击右上角扫码登录，登录成功后将自动同步 Cookie…',
        );
      } catch (err) {
        setMsg({
          type: 'err',
          text: err instanceof Error ? err.message : '无法打开桌面登录窗口',
        });
      } finally {
        setDesktopAuthBusy(false);
      }
    },
    [desktopLiveAuth],
  );

  const readDesktopCookieNow = useCallback(async () => {
    if (!desktopLiveAuth || !desktopAuthPlatform) return;
    setDesktopAuthBusy(true);
    try {
      const res = await desktopLiveAuth.readCookies(desktopAuthPlatform);
      if (!res.windowOpen) {
        setDesktopAuthPlatform(null);
        setDesktopAuthHint('');
        setMsg({ type: 'err', text: '登录窗口已关闭，请重新点击登录获取' });
        return;
      }
      if (!res.cookie) {
        setMsg({ type: 'err', text: '暂未读取到 Cookie，请确认页面已加载并完成登录' });
        return;
      }
      if (!res.authenticated) {
        setDesktopAuthHint(
          desktopAuthPlatform === 'bilibili'
            ? `当前已读到 ${res.cookieCount} 项 Cookie，但尚未检测到登录态（SESSDATA），请先在弹窗中登录`
            : `当前已读到 ${res.cookieCount} 项 Cookie，但尚未检测到抖音登录态（sessionid），请先在弹窗中登录`,
        );
        return;
      }
      await finishDesktopCookie(desktopAuthPlatform, res.cookie);
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '读取窗口 Cookie 失败',
      });
    } finally {
      setDesktopAuthBusy(false);
    }
  }, [desktopAuthPlatform, desktopLiveAuth, finishDesktopCookie]);

  const closeDesktopLogin = useCallback(async () => {
    await desktopLiveAuth?.closeLogin().catch(() => false);
    setDesktopAuthPlatform(null);
    setDesktopAuthHint('');
  }, [desktopLiveAuth]);

  useEffect(() => {
    if (!desktopAuthPlatform || !desktopLiveAuth) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (desktopSavingRef.current) return;
      try {
        const res = await desktopLiveAuth.readCookies(desktopAuthPlatform);
        if (cancelled) return;
        if (!res.windowOpen) {
          setDesktopAuthPlatform(null);
          setDesktopAuthHint('');
          return;
        }
        if (res.authenticated && res.cookie) {
          await finishDesktopCookie(desktopAuthPlatform, res.cookie);
        }
      } catch {
        // ignore transient read errors
      }
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [desktopAuthPlatform, desktopLiveAuth, finishDesktopCookie]);

  return (
    <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Radio className="h-4 w-4 shrink-0 text-amber-400" strokeWidth={1.75} />
          <div>
            <h2 className="text-base font-medium text-white">网络直播设置</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              虎牙、斗鱼、B 站与抖音默认游客即看；配置 B 站或抖音 Cookie 可解锁更高画质、抖音全站关键词搜索与更稳防风控（全端共享）。
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowGuide(v => !v)}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-[11px] text-zinc-300 transition hover:bg-white/10 hover:text-white"
        >
          <HelpCircle className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.6} />
          <span>{showGuide ? '收起指引' : '如何获取 Cookie'}</span>
        </button>
      </div>

      {showGuide && (
        <div className="mb-4 space-y-1.5 rounded-xl border border-white/10 bg-black/30 p-3 text-xs leading-relaxed text-zinc-300">
          <div className="font-medium text-amber-300">快速获取方式：</div>
          <p>
            1. <span className="text-white">哔哩哔哩</span>：直接点击下方「App 扫码登录」即可自动保存，无需手动复制。
          </p>
          <p>
            2. <span className="text-white">Windows 桌面端</span>：直接点击「桌面登录获取」，在弹出的官方页面扫码登录，系统会自动提取含 HttpOnly 的完整 Cookie 并保存。
          </p>
          <p>
            3. <span className="text-white">浏览器手动复制（10 秒）</span>：打开并登录{' '}
            <code className="rounded bg-white/10 px-1 py-0.5 text-[11px]">live.douyin.com</code> /{' '}
            <code className="rounded bg-white/10 px-1 py-0.5 text-[11px]">live.bilibili.com</code> → 按{' '}
            <code className="rounded bg-white/10 px-1 py-0.5 text-[11px]">F12</code> → Network → Fetch/XHR → 刷新后右键任意请求选{' '}
            <span className="text-white">Copy as cURL</span>（或复制 Request Headers 中的 <code className="rounded bg-white/10 px-1 py-0.5 text-[11px]">cookie:</code>），直接整段粘贴到输入框保存即可自动提取。
          </p>
        </div>
      )}

      {/* Windows 桌面端弹窗登录进行中横幅 */}
      {desktopAuthPlatform && (
        <div className="mb-4 flex flex-wrap items-center gap-2.5 rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2.5 text-xs text-amber-100">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-300" strokeWidth={1.8} />
          <span className="min-w-0 flex-1">{desktopAuthHint}</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={desktopAuthBusy}
              onClick={() => void readDesktopCookieNow()}
              className="h-7 rounded-lg bg-amber-400 px-2.5 text-[11px] font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
            >
              立即读取 Cookie
            </button>
            <button
              type="button"
              onClick={() => void closeDesktopLogin()}
              className="h-7 rounded-lg border border-white/15 bg-black/30 px-2 text-[11px] text-zinc-200 hover:bg-black/50"
            >
              关闭窗口
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        {/* B 站 Cookie */}
        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-zinc-300">哔哩哔哩 Cookie（可选）</span>
              <button
                type="button"
                disabled={biliQrLoading}
                onClick={() => void startBiliQrLogin()}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-[#fb7299]/40 bg-[#fb7299]/12 px-2 text-[11px] font-medium text-[#ff9db9] transition hover:bg-[#fb7299]/22 disabled:opacity-50"
              >
                {biliQrLoading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <QrCode className="h-3 w-3" strokeWidth={1.75} />
                )}
                <span>App 扫码登录</span>
              </button>
              {desktopLiveAuth && (
                <button
                  type="button"
                  disabled={desktopAuthBusy}
                  onClick={() => void startDesktopLogin('bilibili')}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-sky-400/35 bg-sky-400/12 px-2 text-[11px] font-medium text-sky-300 transition hover:bg-sky-400/20 disabled:opacity-50"
                >
                  <Monitor className="h-3 w-3" strokeWidth={1.75} />
                  <span>桌面登录获取</span>
                </button>
              )}
            </div>
            <span className="max-w-full truncate font-mono text-[11px] text-zinc-500">
              {settings?.hasBilibiliCookie ? settings.bilibiliCookieMasked : '当前游客模式'}
            </span>
          </div>

          {biliQr && (
            <div className="mb-2.5 flex flex-col items-center gap-3 rounded-xl border border-white/10 bg-black/35 p-3 sm:flex-row">
              <div className="relative shrink-0 overflow-hidden rounded-lg bg-white p-1.5">
                <img
                  src={biliQr.qrImageDataUrl}
                  alt="哔哩哔哩扫码登录二维码"
                  className={`h-32 w-32 ${biliQr.status === 'expired' ? 'opacity-25 blur-[1px]' : ''}`}
                />
                {biliQr.status === 'expired' && (
                  <button
                    type="button"
                    onClick={() => void startBiliQrLogin()}
                    className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/60 text-xs font-medium text-white"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>点击刷新</span>
                  </button>
                )}
              </div>
              <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center sm:items-start sm:text-left">
                <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-100">
                  {biliQr.status !== 'expired' && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#fb7299]" />
                  )}
                  <span>{biliQr.message}</span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  扫码确认后将自动保存含 SESSDATA / buvid3 的完整 Cookie，全端立即可用。
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void startBiliQrLogin()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.06] px-2.5 text-[11px] text-zinc-200 hover:bg-white/10"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>刷新二维码</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setBiliQr(null)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-[11px] text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200"
                  >
                    <X className="h-3 w-3" />
                    <span>取消</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <input
                type={showCookie ? 'text' : 'password'}
                value={cookieInput}
                onChange={e => setCookieInput(e.target.value)}
                placeholder={
                  settings?.hasBilibiliCookie
                    ? '输入新 Cookie 或粘贴 Copy as cURL 覆盖现有配置'
                    : '粘贴 Cookie（SESSDATA=...）或浏览器 Copy as cURL 自动提取'
                }
                className="h-10 w-full rounded-xl border border-white/10 bg-black/30 pl-3 pr-10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none sm:h-9 sm:text-xs"
              />
              <button
                type="button"
                onClick={() => setShowCookie(v => !v)}
                aria-label={showCookie ? '隐藏 Cookie' : '显示 Cookie'}
                className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-200"
              >
                {showCookie ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={saveMut.isPending || !cookieInput.trim()}
                className="h-10 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-40 sm:h-9"
              >
                保存 Cookie
              </button>
              {settings?.hasBilibiliCookie && (
                <button
                  type="button"
                  disabled={saveMut.isPending}
                  onClick={() => {
                    setMsg(null);
                    saveMut.mutate({ bilibiliCookie: '' });
                  }}
                  className="inline-flex h-10 items-center gap-1 rounded-xl border border-white/10 bg-white/[0.05] px-3 text-xs text-zinc-300 hover:bg-white/10 hover:text-rose-300 sm:h-9"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>清除</span>
                </button>
              )}
            </div>
          </div>
          {isCurlLike(cookieInput) && (
            <p className="mt-1 text-[11px] text-emerald-400">
              已识别为 cURL 命令，点击「保存 Cookie」时将自动提取其中的 Cookie 头。
            </p>
          )}
        </div>

        {/* 抖音 Cookie */}
        <div className="border-t border-white/6 pt-3">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-zinc-300">抖音直播 Cookie（可选）</span>
              {desktopLiveAuth ? (
                <button
                  type="button"
                  disabled={desktopAuthBusy}
                  onClick={() => void startDesktopLogin('douyin')}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-[#fe2c55]/45 bg-[#fe2c55]/14 px-2 text-[11px] font-medium text-[#ff8aa0] transition hover:bg-[#fe2c55]/24 disabled:opacity-50"
                >
                  <Monitor className="h-3 w-3" strokeWidth={1.75} />
                  <span>桌面登录获取</span>
                </button>
              ) : desktopShell ? (
                <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-zinc-400">
                  更新 Windows 桌面端后支持弹窗一键登录获取
                </span>
              ) : null}
            </div>
            <span className="max-w-full truncate font-mono text-[11px] text-zinc-500">
              {settings?.hasDouyinCookie ? settings.douyinCookieMasked : '当前游客模式（自动获取 ttwid）'}
            </span>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <input
                type={showDouyinCookie ? 'text' : 'password'}
                value={douyinCookieInput}
                onChange={e => setDouyinCookieInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleDouyinSubmit();
                  }
                }}
                placeholder={
                  settings?.hasDouyinCookie
                    ? '输入新抖音 Cookie 或粘贴 Copy as cURL 覆盖现有配置'
                    : '粘贴抖音 Cookie 或浏览器 Copy as cURL 自动提取（解锁全站搜索）'
                }
                className="h-10 w-full rounded-xl border border-white/10 bg-black/30 pl-3 pr-10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none sm:h-9 sm:text-xs"
              />
              <button
                type="button"
                onClick={() => setShowDouyinCookie(v => !v)}
                aria-label={showDouyinCookie ? '隐藏抖音 Cookie' : '显示抖音 Cookie'}
                className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-200"
              >
                {showDouyinCookie ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDouyinSubmit}
                disabled={saveMut.isPending || !douyinCookieInput.trim()}
                className="h-10 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-40 sm:h-9"
              >
                保存 Cookie
              </button>
              {settings?.hasDouyinCookie && (
                <button
                  type="button"
                  disabled={saveMut.isPending}
                  onClick={() => {
                    setMsg(null);
                    saveMut.mutate({ douyinCookie: '' });
                  }}
                  className="inline-flex h-10 items-center gap-1 rounded-xl border border-white/10 bg-white/[0.05] px-3 text-xs text-zinc-300 hover:bg-white/10 hover:text-rose-300 sm:h-9"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>清除</span>
                </button>
              )}
            </div>
          </div>
          {isCurlLike(douyinCookieInput) && (
            <p className="mt-1 text-[11px] text-emerald-400">
              已识别为 cURL 命令，点击「保存 Cookie」时将自动提取其中的 Cookie 头。
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/6 pt-3 text-xs">
          <span className="text-zinc-400">双房合并默认基础缓冲</span>
          <div className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-black/25 p-1">
            {([3, 5, 8] as const).map(sec => (
              <button
                key={sec}
                type="button"
                onClick={() => saveMut.mutate({ defaultBaseBuffer: sec })}
                className={`h-8 rounded-md px-3 font-mono text-xs transition sm:h-7 sm:px-2.5 ${
                  (settings?.defaultBaseBuffer ?? 3) === sec
                    ? 'bg-white/15 font-medium text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {sec}s
              </button>
            ))}
          </div>
        </div>

        {msg && (
          <p className={`text-xs ${msg.type === 'ok' ? 'text-emerald-400' : 'text-rose-400'}`}>
            {msg.text}
          </p>
        )}
      </form>
    </section>
  );
}
