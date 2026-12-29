import { useState, type CSSProperties, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Server, Ticket, UserRound } from 'lucide-react';
import { api } from '../lib/api';
import { sessionChanged } from '../lib/accountSession';
import { isMobileDevice } from '../lib/mobile';
import { isNativeShell, openNativeServerSettings } from '../lib/nativeShellBridge';
import { useDocumentTitle, useSiteName } from '../lib/useDocumentTitle';
import { BrandLogo } from './BrandLogo';

// 6 × 3 的本地海报图集。按球面纬度分层，反向自转让海报始终面向用户。
const posters = Array.from({ length: 18 }, (_, i) => {
  const latitude = (i + 0.5) / 9 - 1;
  const y = latitude * 0.82 + Math.sign(latitude) * 0.18;
  const phase = (i * 0.618034 + 0.49) % 1;
  return (
    <i key={i} style={{
      top: `${41.6 + y * 44}%`,
      '--orbit-radius': `calc(var(--orbit-size) * ${0.42 * Math.sqrt(1 - y * y)})`,
      '--phase': phase,
      '--poster': `${(i % 6) * 20}% ${Math.floor(i / 6) * 50}%`,
    } as CSSProperties} />
  );
});

const field = 'h-12 w-full rounded-2xl border border-white/20 bg-white/10 pl-10 text-base text-white placeholder:text-white/50 focus:border-white/70 focus:outline-none focus:ring-2 focus:ring-white/15';
const icon = 'pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400';

export function AuthGate() {
  const siteName = useSiteName();
  const [registering, setRegistering] = useState(false);
  const action = registering ? '注册' : '登录';
  useDocumentTitle(action);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    if (registering && password !== new FormData(e.currentTarget).get('confirm')) {
      setError('两次输入的密码不一致');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      if (registering) await api.register(username.trim(), password, inviteCode.trim());
      else await api.login(username.trim(), password);
      sessionChanged(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : action + '失败';
      setError(/failed to fetch|load failed|network/i.test(msg) ? '无法连接服务器，请检查网络后重试' : msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={registering ? 'pv-auth pv-register' : 'pv-auth'}>
      <div className="pv-auth-orbit" aria-hidden="true">
        <BrandLogo className="pv-auth-mark" />
        {posters}
      </div>
      <form onSubmit={handleSubmit}>
        <h1 className="truncate text-4xl font-bold tracking-tight text-white">{siteName}</h1>
        <h2 className="mb-7 mt-2 text-lg font-medium text-white/70">{registering ? '注册新账号' : '欢迎回来'}</h2>

        {registering && (
          <label className="mb-5 block">
            <span className="mb-2 block text-sm font-medium text-zinc-300">邀请码</span>
            <div className="relative">
              <Ticket aria-hidden="true" className={icon} />
              <input name="inviteCode" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                enterKeyHint="next" required value={inviteCode} onChange={e => setInviteCode(e.target.value)}
                placeholder="输入管理员提供的邀请码" className={field + ' pr-4'} />
            </div>
          </label>
        )}
        <label className="mb-5 block">
          <span className="mb-2 block text-sm font-medium text-zinc-300">用户名</span>
          <div className="relative">
            <UserRound aria-hidden="true" className={icon} />
            <input
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              autoFocus={!isMobileDevice()}
              value={username}
              onChange={e => setUsername(e.target.value)}
              placeholder={registering ? '2 到 32 个字符' : '输入用户名'}
              required
              minLength={registering ? 2 : undefined}
              maxLength={32}
              className={field + ' pr-4'}
            />
          </div>
        </label>
        <label className="block">
          <span className="mb-2 block text-sm font-medium text-zinc-300">密码</span>
          <div className="relative">
            <Lock className={icon} strokeWidth={1.75} />
            <input
              type={showPassword ? 'text' : 'password'}
              name="password"
              autoComplete={registering ? 'new-password' : 'current-password'}
              enterKeyHint={registering ? 'next' : 'go'}
              minLength={registering ? 8 : undefined}
              maxLength={registering ? 128 : undefined}
              required
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder={registering ? '8 到 128 个字符' : '输入密码'}
              className={field + ' pr-12'}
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

        {registering && (
          <label className="mt-5 block">
            <span className="mb-2 block text-sm font-medium text-zinc-300">确认密码</span>
            <div className="relative">
              <Lock aria-hidden="true" className={icon} />
              <input name="confirm" type={showPassword ? 'text' : 'password'} autoComplete="new-password"
                enterKeyHint="go" required maxLength={128} placeholder="再次输入密码" className={field + ' pr-4'} />
            </div>
          </label>
        )}
        {error && <p role="alert" className="mt-3 text-xs text-rose-300">{error}</p>}

        <button
          type="submit"
          disabled={submitting || !username.trim() || !password || (registering && !inviteCode.trim())}
          className="mt-7 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-white text-base font-semibold text-zinc-950 hover:bg-zinc-200 disabled:cursor-not-allowed"
        >
          {submitting ? `正在${action}…` : action}
          <ArrowRight className="h-4 w-4" />
        </button>
        <p className="mt-3 text-center text-sm text-white/70">
          {registering ? '已有账号？' : '有邀请码？'}
          <button type="button" disabled={submitting} className="px-1 py-2 font-medium text-[#ffcd60] hover:underline"
            onClick={() => {
              setRegistering(!registering);
              setError('');
              setPassword('');
              setShowPassword(false);
              setInviteCode('');
            }}>
            {registering ? '返回登录' : '立即注册'}
          </button>
        </p>
        {isNativeShell() && (
          <div className="mt-2 flex justify-center">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void openNativeServerSettings()}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium text-white/60 transition-colors hover:bg-white/10 hover:text-white"
            >
              <Server className="h-3.5 w-3.5" />
              切换服务器线路
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
