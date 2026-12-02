import { useState, type FormEvent } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { Bookmark, Clock, LogOut, Search, Settings, SlidersHorizontal } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useSiteName } from '../lib/useDocumentTitle';
import { BrandLogo } from './BrandLogo';

export function Navbar() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
    staleTime: 30_000,
  });
  const { data: auth } = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: api.authStatus,
    staleTime: 60_000,
  });
  const siteName = useSiteName();

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = keyword.trim();
    if (!q) return;
    navigate(`/search?q=${encodeURIComponent(q)}`);
  };

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${
      isActive
        ? 'bg-white/14 text-white'
        : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-100'
    }`;

  return (
    <header className="sticky top-0 z-40 border-b border-white/8 bg-[#0b0c10]/80 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
        <Link to="/" className="group flex items-center gap-2.5 text-white">
          <BrandLogo className="h-8 w-8 shrink-0 drop-shadow-[0_2px_10px_rgba(245,158,11,0.2)] transition-transform duration-200 group-hover:scale-105" />
          <span className="max-w-[140px] truncate text-base font-semibold tracking-tight">
            {siteName}
          </span>
        </Link>

        <nav className="flex items-center gap-1 sm:ml-2">
          <NavLink to="/" end className={navClass}>
            首页
          </NavLink>
          <NavLink to="/history" className={navClass}>
            <Clock className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">历史</span>
          </NavLink>
          <NavLink to="/favorites" className={navClass}>
            <Bookmark className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">片单</span>
          </NavLink>
          {config?.catNodeRunning && (
            <a
              href="/website"
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium text-amber-300/90 transition-colors hover:bg-amber-400/12 hover:text-amber-200"
              title="打开 CatNode 网盘与站点配置中心"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden md:inline">配置中心</span>
            </a>
          )}
          <NavLink to="/settings" className={navClass}>
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">设置</span>
          </NavLink>
        </nav>

        <div className="ml-auto flex w-full max-w-xs items-center gap-2 sm:w-auto sm:max-w-none">
          <form onSubmit={handleSubmit} className="flex w-full items-center sm:w-64 md:w-72">
            <div className="relative w-full">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                type="search"
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
                placeholder="全站搜索影片、剧集..."
                className="w-full rounded-full border border-white/10 bg-white/[0.05] py-1.5 pl-9 pr-4 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:bg-white/[0.08] focus:outline-none"
              />
            </div>
          </form>
          {auth?.passwordEnabled && (
            <button
              type="button"
              onClick={async () => {
                await api.logout();
                await queryClient.invalidateQueries({ queryKey: ['auth', 'status'] });
              }}
              title="退出登录"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-zinc-400 transition hover:bg-white/10 hover:text-white"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
