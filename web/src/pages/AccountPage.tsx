import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, KeyRound, Loader2, LogOut, Plus, ShieldCheck, Ticket, UserRound, UsersRound, X } from 'lucide-react';
import { api } from '../lib/api';
import { sessionChanged, type Account, type AccountListItem } from '../lib/accountSession';
import { isNativeShell } from '../lib/nativeShellBridge';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { DirectPlayExtensionSection } from '../components/DirectPlayExtensionSection';
import { ClientCacheSection } from '../components/ClientCacheSection';

type Action =
  | { kind: 'create' | 'password' | 'logout' }
  | { kind: 'reset' | 'disable' | 'enable'; member: AccountListItem };

const titles = {
  create: '创建成员账号', password: '修改密码', reset: '重置密码',
  disable: '停用账号', enable: '启用账号', logout: '退出登录',
};
const primary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-[#ffcd60] px-4 text-sm font-semibold text-black hover:bg-amber-200 disabled:opacity-60';
const secondary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3.5 text-sm font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-60';
const input = 'mt-2 h-11 w-full rounded-xl border border-white/15 bg-black/25 px-3.5 text-base text-white outline-none focus:border-[#ffcd60] focus:ring-2 focus:ring-[#ffcd60]/15';

function AccountDialog({ action, user, close }: {
  action: Action; user: Account; close: (notice?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { kind } = action;
  const asksPassword = kind === 'create' || kind === 'password' || kind === 'reset';
  const name = 'member' in action ? action.member.username : user.username;

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const password = String(data.get('newPassword') ?? '');
    if (asksPassword && password !== data.get('confirm')) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (kind === 'logout') {
        await api.logout();
        sessionChanged(false);
      } else if (kind === 'create') {
        const result = await api.createAccount(String(data.get('username')).trim(), password);
        close(`已创建账号「${result.user.username}」`);
      } else if (kind === 'password') {
        await api.changePassword(String(data.get('currentPassword')), password);
        close('密码已更新，其他设备需要重新登录');
      } else if ('member' in action) {
        await api.updateAccount(action.member.id, kind === 'reset' ? { password } : { disabled: kind === 'disable' });
        close(kind === 'reset' ? `已为「${name}」重置密码` : `已${kind === 'disable' ? '停用' : '启用'}「${name}」`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后重试');
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-dialog-title"
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}
      className="m-auto max-h-[90dvh] w-[min(420px,92vw)] overflow-y-auto rounded-3xl border border-white/10 bg-[#16181e] text-white shadow-2xl backdrop:bg-black/75"
    >
      <form onSubmit={submit} className="space-y-5 p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 id="account-dialog-title" className="text-xl font-semibold">{titles[kind]}</h2>
          <button aria-label="关闭" type="button" disabled={busy} onClick={() => close()} className="rounded-lg p-2 text-zinc-400 hover:bg-white/10"><X size={18} /></button>
        </div>
        {kind === 'create' ? (
          <label className="block text-sm text-zinc-300">用户名
            <input className={input} name="username" autoComplete="off" autoCapitalize="none" minLength={2} maxLength={32} placeholder="中文、字母、数字、下划线或短横线" required />
          </label>
        ) : (
          <p className="break-words text-sm leading-6 text-zinc-300">
            {kind === 'password' && '修改后，此设备会保持登录，其他设备需要重新登录。'}
            {kind === 'logout' && `将退出当前设备上的「${name}」。`}
            {kind === 'disable' && `「${name}」将在所有设备上退出，观看记录和收藏会保留。`}
            {kind === 'enable' && `「${name}」可以使用原密码重新登录。`}
            {kind === 'reset' && `「${name}」将在所有设备上退出，下次登录时使用新密码。`}
          </p>
        )}
        {kind === 'password' && (
          <label className="block text-sm text-zinc-300">当前密码
            <input type="password" name="currentPassword" className={input} autoComplete="current-password" required />
          </label>
        )}
        {asksPassword && (
          <>
            <label className="block text-sm text-zinc-300">{kind === 'create' ? '初始密码' : '新密码'}
              <input type="password" name="newPassword" className={input} autoComplete="new-password" minLength={8} maxLength={128} placeholder="8 到 128 个字符" required />
            </label>
            <label className="block text-sm text-zinc-300">确认密码
              <input type="password" name="confirm" className={input} autoComplete="new-password" minLength={8} maxLength={128} required />
            </label>
          </>
        )}
        {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
        <div className="flex justify-end gap-3 pt-1">
          <button className={secondary} disabled={busy} onClick={() => close()} type="button">取消</button>
          <button className={kind === 'disable' ? primary + ' !bg-rose-300' : primary} disabled={busy} type="submit">
            {busy && <Loader2 className="animate-spin" size={16} />}
            {kind === 'create' ? '创建账号' : kind === 'password' ? '保存密码' : '确认' + titles[kind]}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export default function AccountPage({ user }: { user: Account }) {
  const admin = user.role === 'admin';
  const title = admin ? '账号管理' : '我的账号';
  useDocumentTitle(title);
  const client = useQueryClient();
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState('');
  const invite = useMutation({ mutationFn: api.createInvite, gcTime: 0 });
  const [copyStatus, setCopyStatus] = useState('');
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['accounts'], queryFn: api.getAccounts, enabled: admin, staleTime: 0,
  });
  const members = data?.users.filter(account => account.role === 'member') ?? [];
  function open(next: Action) {
    setNotice('');
    setAction(next);
  }

  return (
    <div className="pv-settings mx-auto max-w-4xl px-4 py-7 text-zinc-100 sm:px-8 sm:py-12">
      <h1 className="mb-6 text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
      <section
        className="flex flex-wrap items-center justify-between gap-6 rounded-3xl border border-white/10 bg-cover bg-center p-6 sm:px-8 sm:py-9"
        style={{ backgroundImage: 'linear-gradient(90deg,#141419 0%,#121316e6 45%,#120e0abb),url(/preview-cinema.webp)' }}
      >
        <div className="flex min-w-0 items-center gap-4">
          <div className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl border border-[#ffcd60]/30 bg-[#ffcd60]/10 text-[#ffcd60]">
            {admin ? <ShieldCheck size={27} /> : <UserRound size={27} />}
          </div>
          <div className="min-w-0">
            <h2 className="break-all text-2xl font-semibold">{user.username}</h2>
            <p className="mt-1 text-sm text-[#ffcd60]">{admin ? '管理员' : '成员'}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => open({ kind: 'password' })} className={secondary}><KeyRound size={16} />修改密码</button>
          <button onClick={() => open({ kind: 'logout' })} className={secondary}><LogOut size={16} />退出登录</button>
        </div>
      </section>
      {notice && <p role="status" className="mt-4 flex items-center gap-2 text-sm text-emerald-300"><Check size={16} />{notice}</p>}
      {isNativeShell() && (
        <div className="mt-8">
          <DirectPlayExtensionSection />
        </div>
      )}
      <div className="mt-8">
        <ClientCacheSection />
      </div>
      {admin && (
        <section className="mt-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">成员账号 <span className="ml-1 text-sm font-normal text-zinc-400">{members.length}</span></h2>
            <div className="flex flex-wrap gap-2">
              <button className={secondary} disabled={invite.isPending} onClick={() => {
                setCopyStatus('');
                invite.mutate();
              }}><Ticket size={18} />{invite.isPending ? '生成中…' : '生成邀请码'}</button>
              <button className={primary} onClick={() => open({ kind: 'create' })}><Plus size={18} />添加成员</button>
            </div>
          </div>
          <p className="mb-5 mt-3 text-sm leading-6 text-zinc-400">成员共用站点片源，各自保存观看进度、收藏和歌单。</p>
          {invite.error && <p role="alert" className="mb-5 text-sm text-rose-300">{invite.error.message}</p>}
          {invite.data && (
            <div className="mb-5 rounded-2xl border border-[#ffcd60]/25 bg-[#ffcd60]/5 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <input aria-label="一次性邀请码" readOnly value={invite.data.code} onFocus={e => e.target.select()}
                  className="min-w-[17ch] flex-1 select-all bg-transparent font-mono text-lg text-[#ffcd60]" />
                <button className={secondary} onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(invite.data.code);
                    setCopyStatus('已复制');
                  } catch {
                    setCopyStatus('请手动复制');
                  }
                }}>{copyStatus || '复制'}</button>
                <button aria-label="隐藏邀请码" className="p-2 text-zinc-400 hover:text-white" onClick={() => invite.reset()}><X size={18} /></button>
              </div>
              <p className="mt-2 text-sm leading-6 text-zinc-300">仅可注册一次，有效期至 {new Date(invite.data.expiresAt).toLocaleString('zh-CN')}。请在离开前复制并发给受邀人。</p>
            </div>
          )}
          <div className="divide-y divide-white/10 overflow-hidden rounded-2xl border border-white/10 bg-[#12141a]">
            {isLoading ? <p className="p-6 text-sm text-zinc-400">正在加载成员…</p> : isError ? (
              <button onClick={() => void refetch()} className="p-6 text-sm text-amber-200">成员加载失败，点击重试</button>
            ) : !members.length ? (
              <div className="flex items-center gap-4 p-7 text-zinc-400"><UsersRound size={22} />还没有成员</div>
            ) : members.map(member => (
              <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="min-w-0">
                  <p className="break-all text-base font-medium">{member.username}</p>
                  <p className="mt-1.5 flex items-center gap-2 text-xs text-zinc-400">
                    <span className={member.disabled ? 'text-zinc-400' : 'text-emerald-300'}>{member.disabled ? '已停用' : '已启用'}</span>
                    <span>创建于 {new Date(member.createdAt).toLocaleDateString('zh-CN')}</span>
                  </p>
                </div>
                <div className="flex gap-2">
                  <button className={secondary} onClick={() => open({ kind: 'reset', member })}>重置密码</button>
                  <button className={secondary} onClick={() => open({ kind: member.disabled ? 'enable' : 'disable', member })}>
                    {member.disabled ? '启用' : '停用'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {action && <AccountDialog action={action} user={user} close={message => {
        setAction(null);
        if (message) {
          setNotice(message);
          if (admin) void client.invalidateQueries({ queryKey: ['accounts'] });
        }
      }} />}
    </div>
  );
}
