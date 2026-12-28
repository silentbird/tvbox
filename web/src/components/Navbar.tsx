import { useEffect, useState, type FormEvent } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Bookmark,
  Clock,
  Compass,
  LogOut,
  Music2,
  Radio,
  Search,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { currentAccount } from '../lib/accountSession';
import { prefetchNavTarget, preloadRouteChunk } from '../lib/routePrefetch';
import { readSwrCache, removeSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { useSiteName } from '../lib/useDocumentTitle';
import type { ConfigSummary } from '../lib/types';
import { BrandLogo } from './BrandLogo';

export function Navbar() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const isSearchPage = pathname === '/search';
  const isWideCinemaPage = pathname.startsWith('/play') || pathname.startsWith('/live/watch');

  useEffect(() => {
    setMobileSearchOpen(false);
    setConfirmLogout(false);
  }, [pathname]);

  useEffect(() => {
    if (!confirmLogout) return;
    const t = window.setTimeout(() => setConfirmLogout(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirmLogout]);

  const cachedConfigSummary = readSwrCache<ConfigSummary>('config:summary');
  const { data: config } = useQuery({
    queryKey: ['config', 'summary'],
    queryFn: wrapSwrQuery('config:summary', api.getConfigSummary),
    staleTime: 30_000,
    initialData: cachedConfigSummary?.data,
    initialDataUpdatedAt: cachedConfigSummary?.savedAt,
  });
  const { data: auth } = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: wrapSwrQuery('auth:status', api.authStatus),
    staleTime: 60_000,
  });
  const siteName = useSiteName();

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = keyword.trim();
    if (!q) return;
    setMobileSearchOpen(false);
    navigate(`/search?q=${encodeURIComponent(q)}`);
  };

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors ${
      isActive
        ? 'bg-white/12 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
        : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
    }`;

  return (
    <header className="safe-top sticky top-0 z-40 border-b border-white/8 bg-[#0b0c10]/88 backdrop-blur-xl">
      <div
        className={`mx-auto flex h-14 items-center gap-3 px-4 sm:h-15 sm:px-6 ${
          isWideCinemaPage ? 'max-w-[1440px] xl:max-w-[min(96vw,2360px)]' : 'max-w-[1440px]'
        }`}
      >
        <Link to="/" className="flex min-w-0 items-center gap-2.5 text-white">
          <BrandLogo className="h-8 w-8 shrink-0" />
          <span className="max-w-[160px] truncate text-base font-semibold tracking-tight">
            {siteName}
          </span>
        </Link>

        {/* 桌面端主导航 */}
        <nav className="ml-2 hidden items-center gap-1 sm:flex">
          <NavLink to="/" end className={navClass}>
            首页
          </NavLink>
          <NavLink
            to="/live"
            className={navClass}
            onPointerEnter={() => prefetchNavTarget('/live', queryClient)}
            onFocus={() => prefetchNavTarget('/live', queryClient)}
          >
            <Radio className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>直播</span>
          </NavLink>
          <NavLink
            to="/music"
            className={navClass}
            onPointerEnter={() => prefetchNavTarget('/music', queryClient)}
            onFocus={() => prefetchNavTarget('/music', queryClient)}
          >
            <Music2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>音乐</span>
          </NavLink>
          <NavLink
            to="/history"
            className={navClass}
            onPointerEnter={() => prefetchNavTarget('/history', queryClient)}
            onFocus={() => prefetchNavTarget('/history', queryClient)}
          >
            <Clock className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>历史</span>
          </NavLink>
          <NavLink
            to="/favorites"
            className={navClass}
            onPointerEnter={() => prefetchNavTarget('/favorites', queryClient)}
            onFocus={() => prefetchNavTarget('/favorites', queryClient)}
          >
            <Bookmark className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>片单</span>
          </NavLink>
          {config?.catNodeRunning && (
            <a
              href="/website"
              target="_blank"
              rel="noreferrer"
              className="flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium text-amber-300/90 transition-colors hover:bg-amber-400/10 hover:text-amber-200"
              title="打开 CatNode 网盘与站点配置中心"
            >
              <SlidersHorizontal className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span className="hidden md:inline">配置中心</span>
            </a>
          )}
          <NavLink
            to="/settings"
            className={navClass}
            onPointerEnter={() => prefetchNavTarget('/settings', queryClient)}
            onFocus={() => prefetchNavTarget('/settings', queryClient)}
          >
            <Settings className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>设置</span>
          </NavLink>
        </nav>

        {/* 右侧：桌面搜索 + 手机快捷搜索/配置/退出 */}
        <div className="ml-auto flex items-center gap-2">
          <form onSubmit={handleSubmit} className="hidden w-56 items-center sm:flex md:w-72">
            <div className="relative w-full">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
                strokeWidth={1.75}
              />
              <input
                type="search"
                value={keyword}
                onFocus={() => preloadRouteChunk('search')}
                onChange={e => setKeyword(e.target.value)}
                placeholder="搜索影片、剧集、演员或导演"
                className="h-9 w-full rounded-lg border border-white/10 bg-white/[0.04] pl-9 pr-3 text-sm text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-amber-400/50 focus:bg-white/[0.07] focus:outline-none"
              />
            </div>
          </form>

          {/* 手机端快捷入口 */}
          {config?.catNodeRunning && (
            <a
              href="/website"
              target="_blank"
              rel="noreferrer"
              title="CatNode 配置中心"
              aria-label="CatNode 配置中心"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-amber-300 transition-colors hover:bg-white/10 sm:hidden"
            >
              <SlidersHorizontal className="h-4 w-4" strokeWidth={1.75} />
            </a>
          )}

          {!isSearchPage && (
            <button
              type="button"
              onClick={() => setMobileSearchOpen(v => !v)}
              aria-label={mobileSearchOpen ? '收起搜索' : '搜索影片'}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:hidden"
            >
              {mobileSearchOpen ? (
                <X className="h-4 w-4" strokeWidth={1.75} />
              ) : (
                <Search className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
          )}

          {auth?.passwordEnabled && (
            <button
              type="button"
              onClick={async () => {
                if (!confirmLogout) {
                  setConfirmLogout(true);
                  return;
                }
                setConfirmLogout(false);
                removeSwrCache('auth:status');
                await api.logout();
                await queryClient.invalidateQueries({ queryKey: ['auth', 'status'] });
              }}
              title={confirmLogout ? '再次点击确认退出登录' : '退出登录'}
              aria-label={confirmLogout ? '确认退出登录' : '退出登录'}
              className={`inline-flex h-10 shrink-0 items-center justify-center gap-1 rounded-lg border transition-colors sm:h-9 ${
                confirmLogout
                  ? 'border-rose-400/50 bg-rose-500/20 px-2.5 text-xs font-medium text-rose-200'
                  : 'w-10 border-white/10 bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-white sm:w-9'
              }`}
            >
              <LogOut className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              {confirmLogout && <span>确认退出</span>}
            </button>
          )}
        </div>
      </div>

      {/* 手机端展开的搜索栏 */}
      {mobileSearchOpen && !isSearchPage && (
        <div className="border-t border-white/8 px-4 py-2.5 sm:hidden">
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
                strokeWidth={1.75}
              />
              <input
                type="search"
                enterKeyHint="search"
                autoFocus
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
                placeholder="搜索影片、剧集、演员或导演"
                className="h-10 w-full rounded-lg border border-white/12 bg-white/[0.06] pl-9 pr-3 text-base text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="h-10 shrink-0 rounded-lg bg-amber-400 px-4 text-sm font-medium text-zinc-950 transition-colors active:scale-[0.98]"
            >
              搜索
            </button>
          </form>
        </div>
      )}
    </header>
  );
}

export function MobileBottomNav() {
  const queryClient = useQueryClient();
  const member = currentAccount()?.role === 'member';
  const { pathname } = useLocation();
  const active = ['', 'live', 'music', 'reading', 'favorites', 'history', member ? 'account' : 'settings'].indexOf(pathname.split('/')[1]);
  const tabClass = 'flex flex-1 flex-col items-center justify-center';

  return (
    <nav
      aria-label="底部导航"
      className="pv-dock fixed inset-x-0 z-40 sm:hidden"
    >
      <div className="mx-auto flex max-w-lg items-center">
        {active >= 0 && <i aria-hidden="true" style={{ transform: `translateX(${active * 100}%)` }} />}
        <NavLink to="/" end className={tabClass}>
          <Compass className="h-5 w-5" strokeWidth={1.75} />
          <span>发现</span>
        </NavLink>
        <NavLink
          to="/live"
          className={tabClass}
          onTouchStart={() => prefetchNavTarget('/live', queryClient)}
          onPointerDown={() => prefetchNavTarget('/live', queryClient)}
        >
          <Radio className="h-5 w-5" strokeWidth={1.75} />
          <span>直播</span>
        </NavLink>
        <NavLink
          to="/music"
          className={tabClass}
          onTouchStart={() => prefetchNavTarget('/music', queryClient)}
          onPointerDown={() => prefetchNavTarget('/music', queryClient)}
        >
          <Music2 className="h-5 w-5" strokeWidth={1.75} />
          <span>音乐</span>
        </NavLink>
        <NavLink to="/reading" className={tabClass} onPointerDown={() => preloadRouteChunk('reading')}>
          <BookOpen className="h-5 w-5" strokeWidth={1.75} />
          <span>阅读</span>
        </NavLink>
        <NavLink
          to="/favorites"
          className={tabClass}
          onTouchStart={() => prefetchNavTarget('/favorites', queryClient)}
          onPointerDown={() => prefetchNavTarget('/favorites', queryClient)}
        >
          <Bookmark className="h-5 w-5" strokeWidth={1.75} />
          <span>片单</span>
        </NavLink>
        <NavLink
          to="/history"
          className={tabClass}
          onTouchStart={() => prefetchNavTarget('/history', queryClient)}
          onPointerDown={() => prefetchNavTarget('/history', queryClient)}
        >
          <Clock className="h-5 w-5" strokeWidth={1.75} />
          <span>历史</span>
        </NavLink>
        <NavLink
          to={member ? '/account' : '/settings'}
          className={tabClass}
          onTouchStart={() => !member && prefetchNavTarget('/settings', queryClient)}
          onPointerDown={() => !member && prefetchNavTarget('/settings', queryClient)}
        >
          <Settings className="h-5 w-5" strokeWidth={1.75} />
          <span>{member ? '账号' : '设置'}</span>
        </NavLink>
      </div>
    </nav>
  );
}
