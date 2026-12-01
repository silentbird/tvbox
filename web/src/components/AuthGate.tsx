import { useState, type FormEvent } from 'react';
import { Lock } from 'lucide-react';
import { api } from '../lib/api';
import { useDocumentTitle, useSiteName } from '../lib/useDocumentTitle';
import { BrandLogo } from './BrandLogo';

export function AuthGate({ onSuccess }: { onSuccess: () => void }) {
  const siteName = useSiteName();
  useDocumentTitle('登录');
  const [password, setPassword] = useState('');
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
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0b0c10] px-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-950/90 p-7 shadow-2xl"
      >
        <div className="mb-6 flex items-center gap-3">
          <BrandLogo className="h-10 w-10 shrink-0 drop-shadow-[0_4px_14px_rgba(245,158,11,0.25)]" />
          <div>
            <h1 className="text-lg font-semibold text-white">{siteName}</h1>
            <p className="text-xs text-zinc-400">请输入访问密码继续观影</p>
          </div>
        </div>

        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-zinc-400">访问密码</span>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              type="password"
              autoFocus
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="输入 TVBOX_PASSWORD"
              className="w-full rounded-xl border border-white/10 bg-white/[0.05] py-2.5 pl-9 pr-3 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
            />
          </div>
        </label>

        {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}

        <button
          type="submit"
          disabled={submitting || !password}
          className="mt-5 w-full rounded-xl bg-amber-400 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? '验证中...' : '进入影院'}
        </button>
      </form>
    </div>
  );
}
