import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight, Bookmark, BookOpen, Clock3, Ellipsis, Film, Loader2, LogOut, Search,
  Server, Settings, SlidersHorizontal, User, X,
} from 'lucide-react';
import { api, tmdbImageUrl } from '../lib/api';
import { quickSearchOptions } from '../lib/quickSearch';
import { prefetchNavTarget, preloadRouteChunk } from '../lib/routePrefetch';
import { sessionChanged } from '../lib/accountSession';
import { getAndroidShell, isNativeShell, openNativeServerSettings } from '../lib/nativeShellBridge';
import { parseTitle } from '../lib/tmdbMatcher';
import { useSiteName } from '../lib/useDocumentTitle';
import { BrandLogo } from './BrandLogo';

const channels = [
  ['/', '发现'], ['/?view=douban', '豆瓣'], ['/?view=shorts', '短剧'],
  ['/live', '直播'], ['/music', '音乐'], ['/reading', '阅读'],
];

const mobileVideoChannels = [
  ['/', '发现'], ['/?view=douban', '豆瓣'], ['/?view=shorts', '短剧'],
  ['/favorites', '片单'], ['/history', '历史'],
];

function QuickSearch() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const reading = pathname.startsWith('/reading');
  const scoped = reading || pathname === '/music' || pathname === '/live';
  const compact = pathname === '/' || pathname === '/favorites' || pathname === '/history';
  const params = new URLSearchParams(search);
  const readingTab = reading ? params.get('tab') : null;
  const hint = reading
    ? (readingTab === 'comic' ? '搜索漫画名或作者' : readingTab === 'novel' ? '搜索小说名或作者' : '搜索小说、漫画或作者')
    : pathname === '/music' ? '搜索歌曲、歌手或专辑'
      : pathname === '/live' ? '搜索主播或房间' : '搜索影片、剧集或影人';
  const submitted = scoped || pathname === '/search' ? params.get('q') ?? '' : '';
  const [value, setValue] = useState(submitted);
  const [open, setOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const [index, setIndex] = useState(-1);
  const [debounced, setDebounced] = useState('');
  const term = value.trim();
  const parsed = parseTitle(term);
  const keyword = parsed.query || term;

  useEffect(() => {
    // 懒加载页面提交时，用户可能已经开始输入下一次查询。
    if (document.activeElement === input.current) return;
    setValue(submitted);
    setOpen(false);
    setIndex(-1);
  }, [pathname, search, submitted]);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && input.current?.offsetWidth) {
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        event.preventDefault();
        input.current.focus();
        input.current.select();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, []);

  useEffect(() => {
    if (scoped || !open || composing || keyword.length < 2) return;
    const timer = window.setTimeout(() => setDebounced(keyword), 240);
    return () => window.clearTimeout(timer);
  }, [open, composing, keyword, scoped]);

  const { data: history } = useQuery({
    queryKey: ['search', 'history'], queryFn: api.searchHistory, staleTime: 30_000,
    enabled: !scoped && open && !term,
  });
  const ready = !scoped && open && !composing && keyword.length >= 2 && keyword === debounced;
  const quick = useQuery({ ...quickSearchOptions(debounced), enabled: ready });
  const suggestions = !term
    ? (history?.items ?? []).slice(0, 6).map(title => ({
        title, detail: '', img: undefined, to: '/search?q=' + encodeURIComponent(title), state: null,
      }))
    : ready ? [
        ...(quick.data?.items ?? []).slice(0, 5).map(item => ({
          title: item.title,
          detail: [item.mediaType === 'tv' ? '剧集' : '电影', item.year].filter(Boolean).join(' · '),
          img: tmdbImageUrl(item.imageBase, item.posterPath, 'w154'),
          to: `/tmdb/${item.mediaType}/${item.tmdbID}` +
            (item.mediaType === 'tv' && parsed.season ? '?season=' + parsed.season : ''),
          state: { searchItem: item },
        })),
        ...(quick.data?.people ?? []).slice(0, 2).map(person => ({
          title: person.name, detail: '影人', img: tmdbImageUrl(person.imageBase, person.profilePath, 'w185'),
          to: '/person/' + person.id, state: { personPreview: person },
        })),
      ] : [];
  const expanded = !scoped && open && !composing && Boolean(term || suggestions.length);
  const selected = expanded ? suggestions[index] : undefined;

  function close() {
    setIndex(-1);
    setOpen(false);
    input.current?.blur();
  }

  return (
    <form
      role="search"
      className="pv-search" data-compact={compact || undefined} data-open={open || undefined}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onSubmit={event => {
        event.preventDefault();
        if (composing) return;
        if (scoped) {
          if (!term) { input.current?.focus(); return; }
          const next = new URLSearchParams({ q: term });
          if (reading && (readingTab === 'comic' || readingTab === 'novel')) next.set('tab', readingTab);
          if (pathname === '/music') next.set('view', 'search');
          if (pathname === '/live' || params.get('view') === 'search') {
            for (const key of ['platform', 'type']) {
              const choice = params.get(key);
              if (choice) next.set(key, choice);
            }
          }
          close();
          navigate((reading ? '/reading' : pathname) + '?' + next.toString());
          return;
        }
        close();
        if (selected) navigate(selected.to, { state: selected.state });
        else navigate(term ? '/search?q=' + encodeURIComponent(term) : '/search');
      }}
    >
      <button type="submit" aria-label="搜索" onClick={event => {
        if (compact && !open) {
          event.preventDefault();
          input.current?.focus();
        }
      }}><Search size={19} /></button>
      <input
        ref={input}
        type="search"
        role={scoped ? undefined : 'combobox'}
        aria-label={hint}
        aria-autocomplete={scoped ? undefined : 'list'}
        aria-expanded={scoped ? undefined : expanded}
        aria-controls={expanded ? 'pv-suggestions' : undefined}
        aria-activedescendant={selected ? 'pv-choice-' + index : undefined}
        autoComplete="off"
        enterKeyHint="search"
        value={value}
        placeholder={scoped ? hint : '搜索影片、剧集、影人'}
        onChange={event => { setValue(event.target.value); setOpen(true); setIndex(-1); }}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onFocus={() => { setOpen(true); setIndex(-1); if (!scoped) preloadRouteChunk('search'); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            setValue(submitted);
            close();
          }
          if (expanded && suggestions.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const last = suggestions.length - 1;
            const next = event.key === 'ArrowDown'
              ? (index === last ? 0 : index + 1)
              : (index <= 0 ? last : index - 1);
            setIndex(next);
            document.getElementById('pv-choice-' + next)?.scrollIntoView({ block: 'nearest' });
          }
        }}
      />
      {value ? (
        <button type="button" aria-label="清空输入" onClick={() => {
          setValue(''); setIndex(-1); input.current?.focus();
          if (scoped && submitted) {
            const platform = pathname === '/live' ? params.get('platform') : null;
            navigate(platform ? '/live?platform=' + encodeURIComponent(platform) : pathname);
          }
        }}><X size={16} /></button>
      ) : compact && open ? (
        <button type="button" aria-label="收起搜索" onClick={close}><X size={16} /></button>
      ) : <kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>}
      {expanded && (
        <div className="pv-pop pv-suggestions" onMouseDown={event => event.preventDefault()}>
          {!term && <div className="pv-caption">最近搜索</div>}
          <div id="pv-suggestions" role="listbox" aria-label={term ? '搜索建议' : '最近搜索'}>
            {suggestions.map((suggestion, i) => (
              <Link
                key={suggestion.to}
                id={'pv-choice-' + i}
                role="option"
                aria-selected={index === i}
                to={suggestion.to}
                state={suggestion.state}
                onClick={close}
              >
                {suggestion.img ? <img src={suggestion.img} alt="" onError={e => { e.currentTarget.hidden = true; }} /> :
                  !term ? <Clock3 size={16} /> : suggestion.detail === '影人' ? <User size={16} /> : <Film size={16} />}
                <span className="truncate">{suggestion.title}</span>
                <small>{suggestion.detail}</small>
              </Link>
            ))}
          </div>
          <Link to={term ? '/search?q=' + encodeURIComponent(term) : '/search'} onClick={close}>
            <Search size={16} />
            <span className="truncate">{term ? '搜索「' + term + '」' : '查看搜索记录'}</span>
            {ready && quick.isFetching
              ? <Loader2 size={15} className="ml-auto animate-spin" aria-label="正在查找建议" />
              : <ArrowUpRight size={15} className="ml-auto" />}
          </Link>
          {term && <Link to={'/reading?q=' + encodeURIComponent(term)} onClick={close}>
            <BookOpen size={16} />
            <span className="truncate">在小说和漫画中搜索「{term}」</span>
            <ArrowUpRight size={15} className="ml-auto" />
          </Link>}
        </div>
      )}
    </form>
  );
}

export default function PreviewHeader() {
  const { pathname, search } = useLocation();
  const navigation = useNavigationType();
  const params = new URLSearchParams(search);
  const view = params.get('view');
  const category = params.get('tcat') || params.get('dcat') || params.get('scat');
  const keyword = params.get('q');
  const current = pathname === '/' && (view === 'douban' || view === 'shorts') ? '/?view=' + view : pathname;
  const channel = channels.findIndex(([to]) => to === current || (to !== '/' && pathname.startsWith(to + '/')));
  const isVideoHub = pathname === '/' || pathname === '/favorites' || pathname === '/history';
  const mobileChannel = mobileVideoChannels.findIndex(([to]) => to === current);
  const client = useQueryClient();
  const siteName = useSiteName();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const { data: auth } = useQuery({ queryKey: ['auth', 'status'], queryFn: api.authStatus, staleTime: 60_000 });
  const { data: config } = useQuery({
    queryKey: ['config', 'summary'], queryFn: api.getConfigSummary, staleTime: 30_000, enabled: open,
  });

  useLayoutEffect(() => {
    // 新频道从顶部开始，浏览器后退/前进仍由原生滚动恢复处理。
    if (navigation === 'PUSH') window.scrollTo(0, 0);
  }, [navigation, pathname, view, category, keyword]);

  useEffect(() => { setOpen(false); }, [pathname, search]);
  useEffect(() => {
    setConfirm(false);
    setLogoutError(false);
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (!confirm) return;
    const timer = window.setTimeout(() => setConfirm(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirm]);

  return (
    <header className="pv-header safe-top" data-discover={isVideoHub || undefined}>
      <div className="pv-width pv-bar">
        <Link className="pv-brand" to="/" tabIndex={getAndroidShell()?.isTv ? -1 : undefined} aria-label={siteName}><BrandLogo /><span>{siteName}</span></Link>
        <nav aria-label="频道" className="pv-channels pv-channels-desktop">
          {channel >= 0 && <i aria-hidden="true" style={{ transform: `translateX(${channel * 100}%)` }} />}
          {channels.map(([to, label], i) => (
            <Link key={to} to={to}
              aria-current={channel === i ? 'page' : undefined}
              onPointerEnter={() => prefetchNavTarget(to, client)}
              onFocus={() => prefetchNavTarget(to, client)}
            >{label}</Link>
          ))}
        </nav>
        {isVideoHub && (
          <nav aria-label="影视子页签" className="pv-channels pv-channels-mobile">
            {mobileChannel >= 0 && <i aria-hidden="true" style={{ transform: `translateX(${mobileChannel * 100}%)` }} />}
            {mobileVideoChannels.map(([to, label], i) => (
              <Link key={to} to={to}
                aria-current={mobileChannel === i ? 'page' : undefined}
                onTouchStart={() => prefetchNavTarget(to, client)}
                onPointerDown={() => prefetchNavTarget(to, client)}
              >{label}</Link>
            ))}
          </nav>
        )}
        <QuickSearch />
        <div className="pv-tools">
          <Link to="/history" title="观看历史" aria-label="观看历史" aria-current={pathname === '/history' ? 'page' : undefined}
            onPointerEnter={() => prefetchNavTarget('/history', client)}><Clock3 /></Link>
          <Link to="/favorites" title="我的片单" aria-label="我的片单" aria-current={pathname === '/favorites' ? 'page' : undefined}
            onPointerEnter={() => prefetchNavTarget('/favorites', client)}><Bookmark /></Link>
        </div>
        <div ref={menu} className="relative"
          onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
          onKeyDown={event => {
            if (event.key === 'Escape') { setOpen(false); menu.current?.querySelector('button')?.focus(); }
          }}
        >
          <button type="button" className="pv-menu-toggle" aria-expanded={open} aria-label="更多选项"
            onClick={() => setOpen(!open)}><Ellipsis size={21} /></button>
          {open && (
            <div className="pv-pop pv-menu">
              <div className="pv-caption truncate">{auth?.user?.username || siteName}</div>
              {auth?.user && (
                <Link to="/account" onClick={() => setOpen(false)}>
                  <User size={17} />{auth.user.role === 'admin' ? '账号管理' : '我的账号'}
                </Link>
              )}
              {(pathname === '/live' || pathname === '/music' || pathname.startsWith('/reading')) && (
                <Link to="/search"><Search size={17} />搜索影视</Link>
              )}
              {auth?.user?.role !== 'member' && (
                <Link to="/settings" onClick={() => setOpen(false)}><Settings size={17} />设置</Link>
              )}
              {isNativeShell() && (
                <button type="button" onClick={() => { setOpen(false); void openNativeServerSettings(); }}>
                  <Server size={17} />服务器线路
                </button>
              )}
              {auth?.user?.role !== 'member' && config?.catNodeRunning && (
                <a href="/website" target="_blank" rel="noreferrer"><SlidersHorizontal size={17} />配置中心<ArrowUpRight size={14} className="ml-auto" /></a>
              )}
              {auth?.passwordEnabled && (
                <button type="button" onClick={async () => {
                  if (!confirm) { setConfirm(true); return; }
                  try {
                    await api.logout();
                    sessionChanged(false);
                  } catch {
                    setConfirm(false);
                    setLogoutError(true);
                  }
                }}><LogOut size={17} />{confirm ? '确认退出登录' : '退出登录'}</button>
              )}
              {logoutError && <p role="alert" className="px-3 py-2 text-xs text-rose-300">退出失败，请检查网络后重试</p>}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
