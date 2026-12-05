import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { api } from '../lib/api';
import { isMobileDevice } from '../lib/mobile';
import { useDocumentTitle, useSiteName } from '../lib/useDocumentTitle';
import { BrandLogo } from './BrandLogo';

export function AuthGate({ onSuccess }: { onSuccess: () => void }) {
  const siteName = useSiteName();
  useDocumentTitle('登录');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.login(password);
      onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登录失败';
      setError(/failed to fetch|load failed|network/i.test(msg) ? '无法连接服务器，请检查网络后重试' : msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="safe-top safe-bottom flex min-h-[100dvh] items-center justify-center bg-[#0b0c10] px-4 py-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#12141a] p-6"
      >
        <div className="mb-6 flex items-center gap-3">
          <BrandLogo className="h-10 w-10 shrink-0" />
          <div>
            <h1 className="text-lg font-semibold text-white">{siteName}</h1>
            <p className="text-xs text-zinc-400">请输入访问密码继续观影</p>
          </div>
        </div>

        <label className="block">
          <span className="mb-2 block text-xs font-medium text-zinc-400">访问密码</span>
          <div className="relative">
            <Lock
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
              strokeWidth={1.75}
            />
            <input
              type={showPassword ? 'text' : 'password'}
              name="password"
              autoComplete="current-password"
              enterKeyHint="go"
              autoFocus={!isMobileDevice()}
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="输入访问密码"
              className="h-11 w-full rounded-lg border border-white/10 bg-white/[0.04] pl-9 pr-11 text-base text-white placeholder:text-zinc-500 transition-colors focus:border-amber-400/60 focus:outline-none sm:text-sm"
            />
            <button
              type="button"
              onClick={() => setShowPassword(v => !v)}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 transition-colors hover:text-zinc-200"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </label>

        {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}

        <button
          type="submit"
          disabled={submitting || !password}
          className="mt-5 h-11 w-full rounded-lg bg-amber-400 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? '验证中...' : '进入影院'}
        </button>
      </form>
    </div>
  );
}
