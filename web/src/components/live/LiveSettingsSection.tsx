import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Radio, Trash2 } from 'lucide-react';
import { liveApi } from '../../lib/liveApi';

export function LiveSettingsSection() {
  const queryClient = useQueryClient();
  const [cookieInput, setCookieInput] = useState('');
  const [showCookie, setShowCookie] = useState(false);
  const [douyinCookieInput, setDouyinCookieInput] = useState('');
  const [showDouyinCookie, setShowDouyinCookie] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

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

  return (
    <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Radio className="h-4 w-4 text-amber-400" strokeWidth={1.75} />
          <div>
            <h2 className="text-base font-medium text-white">网络直播设置</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              虎牙、斗鱼、B 站与抖音默认游客即看；可选填 B 站或抖音 Cookie 以解锁更高画质、完整搜索与更稳防风控。
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-zinc-300">哔哩哔哩 Cookie（可选）</span>
            <span className="max-w-full truncate font-mono text-[11px] text-zinc-500">
              {settings?.hasBilibiliCookie ? settings.bilibiliCookieMasked : '当前游客模式'}
            </span>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <input
                type={showCookie ? 'text' : 'password'}
                value={cookieInput}
                onChange={e => setCookieInput(e.target.value)}
                placeholder={
                  settings?.hasBilibiliCookie
                    ? '输入新 Cookie 以覆盖现有配置'
                    : '粘贴浏览器中的 SESSDATA=...; buvid3=...; DedeUserID=...'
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
        </div>

        <div className="border-t border-white/6 pt-3">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-zinc-300">抖音直播 Cookie（可选）</span>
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
                    ? '输入新抖音 Cookie 以覆盖现有配置'
                    : '可选：粘贴浏览器中的抖音 Cookie 以支持完整关键词搜索'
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
          <div
            className={`rounded-xl border px-3.5 py-2 text-xs ${
              msg.type === 'ok'
                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
            }`}
          >
            {msg.text}
          </div>
        )}
      </form>
    </section>
  );
}
