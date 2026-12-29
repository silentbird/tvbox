import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CalendarDays, Check, ChevronDown, CircleDot, Dribbble, Flag, Flame, Goal, Grid2X2,
  List, Loader2, PanelLeft, Pin, Radio, RefreshCw, RotateCcw, Search, Settings2,
  SlidersHorizontal, Star, Table2, Trophy, Video, Volleyball, X, Zap,
} from 'lucide-react';
import { accountKey } from '../../lib/accountSession';
import {
  SPORTS_CATEGORY_META, sportsApi, type SportCategory, type SportsExternalSignal, type SportsMatch,
  type SportsScheduleResponse,
} from '../../lib/sportsApi';
import {
  combineSchedule, defaultFilters, guideDates, leaguePriority, selectMatches, tennisFinalNotices, type GuideStatus,
} from '../../lib/sportsGuide';
import { SlidingTabs } from '../SlidingTabs';
import { Sheet } from './SportsSheet';
import { SportsMatchList } from './SportsMatchList';
import '../../preview/sports-guide.css';

const sportsIcons = {
  all: Grid2X2, basketball: Dribbble, football: Goal, tennis: Volleyball, table_tennis: Table2,
  badminton: Trophy, f1: Flag, snooker: CircleDot, other: Trophy,
};
const tabs = [
  ['all', '全部'], ['live', '直播中'], ['upcoming', '未开赛'], ['ended', '已完赛'],
] as const;
const switches = [
  ['playable', '仅看可播', Video], ['direct', '仅看 JRS 直连', Zap],
  ['hot', '仅看热门', Flame], ['favorites', '我的关注', Star],
] as const;

function toggle(values: string[], key: string) {
  return values.includes(key) ? values.filter(v => v !== key) : [...values, key];
}

function useSavedList(name: string, initial: string[]) {
  const key = accountKey(`cinebox:sports:${name}`);
  const [list, setList] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      if (Array.isArray(saved)) return saved.filter(v => typeof v === 'string');
    } catch { /* 受限模式仅在当前页面记忆。 */ }
    return initial;
  });
  return [list, (value: string) => {
    const next = toggle(list, value);
    setList(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* 存储空间不足 */ }
  }] as const;
}

interface Props {
  sport: SportCategory;
  schedule?: SportsScheduleResponse;
  loading: boolean;
  refreshing: boolean;
  error: boolean;
  channels: ReactNode;
  onSettings?: () => void;
  onRefresh: () => void;
  onSport: (sport: SportCategory) => void;
  onPrefetch: (sport: SportCategory) => void;
  onPrewarm: (match: SportsMatch) => void;
  onWatch: (match: SportsMatch, siblings: SportsMatch[], signal?: SportsExternalSignal) => void;
}

export function SportsGuide({
  sport, schedule, loading, refreshing, error, channels, onSettings, onRefresh,
  onSport, onPrefetch, onPrewarm, onWatch,
}: Props) {
  const [panel, setPanel] = useState<'calendar' | 'filters' | 'search' | 'channels' | null>(null);
  const [selected, setSelected] = useState('all');
  const [status, setStatus] = useState<GuideStatus>('all');
  const [filters, setFilters] = useState(defaultFilters);
  const [draft, setDraft] = useState(defaultFilters);
  const [collapsed, setCollapsed] = useState(false);
  const [compact, setCompact] = useState(false);
  const [pins, pin] = useSavedList('pinned-leagues', ['NBA', 'CBA']);
  const [favorites, star] = useSavedList('favorites', []);
  const top = useRef<HTMLDivElement>(null);
  const days = guideDates(Date.now());
  const today = days[0].iso;
  const date = !selected ? today : days.some(d => d.iso === selected) ? selected : 'all';
  const label = days.find(d => d.iso === date)?.label || '全部 14 天';
  const far = date === 'all' || date > days[1].iso;
  const useScores = schedule?.configSummary.enable365Scores !== false &&
    ['all', 'basketball', 'football', 'tennis'].includes(sport);
  const upcoming = useQuery({
    queryKey: ['sports', 'upcoming', sport, today],
    queryFn: () => sportsApi.getUpcoming(sport),
    enabled: useScores && (far || sport === 'tennis' || panel === 'calendar'),
    staleTime: query => query.state.data?.partial ? 0 : (sport === 'tennis' ? 2 : 15) * 60_000,
    refetchInterval: sport === 'tennis' ? 2 * 60_000 : false,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const future = useScores ? upcoming.data?.matches : undefined;
  const games = useMemo(() => combineSchedule(schedule?.matches || [], future || [], sport, days),
    [schedule?.matches, future, sport, today]);
  const results = useMemo(() => selectMatches(games, date, status, filters, favorites),
    [games, date, status, filters, favorites]);
  const editing = panel === 'filters';
  const applied = editing ? draft : filters;
  const setApplied = editing ? setDraft : setFilters;
  const preview = editing ? selectMatches(games, date, status, draft, favorites) : results;
  const leagues = [...preview.leagues].sort(([a, x], [b, y]) =>
    leaguePriority(a, sport, pins) - leaguePriority(b, sport, pins) ||
    Number(y.live) - Number(x.live) || y.count - x.count);
  const count = switches.filter(([key]) => filters[key]).length + filters.leagues.length;
  const sources = schedule?.status;
  const degraded = sources && [sources.jrskan, sources.zhibo90, sources.scores365].some(s => s.enabled && !s.ok);
  const close = () => setPanel(null);
  const scrollUp = () => {
    if (top.current && top.current.getBoundingClientRect().top < 0) {
      top.current.scrollIntoView({ block: 'start' });
    }
  };
  function selectDate(iso: string) {
    setSelected(iso === today ? '' : iso);
    setStatus('all');
    close();
    scrollUp();
  }
  function reset() {
    setFilters(defaultFilters);
    selectDate('all');
  }
  function changeFlag(key: typeof switches[number][0]) {
    const next = { ...applied, [key]: !applied[key] };
    if (key === 'direct' && next.direct) next.playable = true;
    if (key === 'playable' && !next.playable) next.direct = false;
    setApplied(next);
    if (!editing) scrollUp();
  }
  function changeLeague(name: string) {
    setApplied({ ...applied, leagues: toggle(applied.leagues, name) });
    if (!editing) scrollUp();
  }
  const search = (
    <label className="sg-search">
      <Search size={16} />
      <input type="search" aria-label="搜索球队或赛事" placeholder="搜索球队、联赛或选手"
        value={filters.query} onChange={e => { setFilters({ ...filters, query: e.target.value }); scrollUp(); }} />
    </label>
  );
  const leaguePanel = (
    <>
      <div className="sg-switches">
        {switches.map(([key, text, Icon]) => (
          <button key={key} aria-pressed={applied[key]} onClick={() => changeFlag(key)}>
            <Icon size={16} />{text}<i />
          </button>
        ))}
      </div>
      <div className="sg-side-title">
        <strong>联赛</strong>
        {applied.leagues.length ? <button onClick={() => setApplied({ ...applied, leagues: [] })}>取消选择</button> : <small>可多选</small>}
      </div>
      <div className="sg-leagues">
        {leagues.map(([name, info]) => (
          <div key={name} className="sg-league" data-selected={applied.leagues.includes(name)}>
            <button aria-label={`筛选 ${name}`} title={name} aria-pressed={applied.leagues.includes(name)}
              onClick={() => changeLeague(name)}>
              <Check size={15} /><span>{name}</span>
              <small>{info.live && <i />}{info.count}</small>
            </button>
            <button aria-label={`${pins.includes(name) ? '取消置顶' : '置顶'} ${name}`}
              aria-pressed={pins.includes(name)} onClick={() => pin(name)}><Pin size={14} /></button>
          </div>
        ))}
      </div>
    </>
  );
  const calendarButton = (mobile: boolean) => (
    <button aria-label="选择日期" title="14 天赛程" className="sg-calendar-btn"
      onClick={() => setPanel('calendar')}>
      <CalendarDays size={16} />{mobile || far ? label : '14 天'}<ChevronDown size={13} />
    </button>
  );
  const futureLoading = useScores && upcoming.isFetching && !upcoming.data;
  const futureAlert = useScores && (upcoming.isError || upcoming.data?.partial);
  const nextRounds = sport === 'tennis' ? tennisFinalNotices(results.matches, games) : [];
  const futureNote = futureLoading ? (
    <span role="status"><Loader2 size={14} className="animate-spin" />正在加载远期赛程…</span>
  ) : futureAlert ? (
    <span role="status">
      {upcoming.isError ? `远期赛程加载失败（${upcoming.error.message}）` : '部分远期赛程未能获取'}
      <button disabled={upcoming.isFetching} onClick={() => void upcoming.refetch()}>重试</button>
    </span>
  ) : null;
  const chipQuery = filters.query.trim();
  return (
    <div className="sports-guide" ref={top}>
      <div className="sg-header">
        <div className="sg-width sg-heading">
          <SlidingTabs<SportCategory>
            className="sg-sports" variant="underline" ariaLabel="运动项目" value={sport}
            onHover={onPrefetch}
            onChange={id => {
              if (sport === id) return;
              onSport(id);
              setFilters({ ...filters, leagues: [] });
              setStatus('all');
              scrollUp();
            }}
            items={SPORTS_CATEGORY_META.map(item => {
              const Icon = sportsIcons[item.id];
              return { value: item.id, label: <><Icon size={18} />{item.label}</> };
            })}
          />
          <div className="sg-actions">
            <h1>体育赛程</h1>
            {search}
            {calendarButton(true)}
            <button className="sg-icon sg-search-btn" aria-label="打开搜索" onClick={() => setPanel('search')}><Search size={18} /></button>
            <button className="sg-icon" aria-label="刷新赛程" title="刷新赛程" disabled={refreshing}
              onClick={() => { onRefresh(); if ((far || sport === 'tennis') && useScores) void upcoming.refetch(); }}>
              <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
            </button>
            <button className="sg-icon" aria-label="信号源状态" title="信号源状态" onClick={() => setPanel('channels')}>
              <Radio size={18} />{degraded && <i />}
            </button>
            {onSettings && <button className="sg-icon" aria-label="源与通道设置" title="源与通道设置" onClick={onSettings}><Settings2 size={17} /></button>}
          </div>
        </div>
      </div>
      <div className="sg-width sg-layout" data-collapsed={collapsed}>
        <aside className="sg-sidebar" aria-label="赛事筛选">
          <div className="sg-side-title">
            <strong><SlidersHorizontal size={16} />赛事筛选</strong>
            <button onClick={reset}><RotateCcw size={13} />重置</button>
          </div>
          {leaguePanel}
        </aside>
        <div className="sports-board">
          <div className="sg-tools">
            <div className="sg-dates">
              {days.slice(0, 2).map(d => (
                <button key={d.iso} aria-pressed={date === d.iso} onClick={() => selectDate(d.iso)}>{d.label}</button>
              ))}
              {calendarButton(false)}
            </div>
            <SlidingTabs<GuideStatus>
              className="sg-tabs" variant="underline" ariaLabel="比赛状态" value={status}
              onChange={key => { setStatus(key); scrollUp(); }}
              items={tabs.map(([key, text]) => ({
                value: key, label: <>{text}<small>{results.statusCounts[key]}</small></>,
              }))}
            />
            <div className="sg-modes">
              <button className="sg-icon" title={collapsed ? '展开筛选栏' : '收起筛选栏'}
                aria-label="切换筛选栏" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}><PanelLeft size={17} /></button>
              <button className="sg-icon" title="舒适视图" aria-label="舒适视图" aria-pressed={!compact}
                onClick={() => setCompact(false)}><Grid2X2 size={17} /></button>
              <button className="sg-icon" title="紧凑视图" aria-label="紧凑视图" aria-pressed={compact}
                onClick={() => setCompact(true)}><List size={18} /></button>
            </div>
            <button className="sg-filter-btn" aria-label="筛选赛事" aria-pressed={count > 0}
              onClick={() => { setDraft(filters); setPanel('filters'); }}>
              <SlidersHorizontal size={16} />筛选{count > 0 && ` ${count}`}
            </button>
          </div>
          {(count > 0 || chipQuery) && (
            <div className="sg-chips">
              {chipQuery && <button onClick={() => setFilters({ ...filters, query: '' })}><span>{chipQuery}</span><X size={13} /></button>}
              {filters.leagues.map(name => <button key={name} onClick={() => changeLeague(name)}>{name}<X size={13} /></button>)}
              {switches.filter(([key]) => filters[key]).map(([key, text]) =>
                <button key={key} onClick={() => changeFlag(key)}>{text}<X size={13} /></button>)}
              <button onClick={() => { setFilters(defaultFilters); scrollUp(); }}>清空</button>
            </div>
          )}
          {(far || nextRounds.length > 0) && futureNote && <div className="sg-note">{futureNote}</div>}
          {nextRounds.map(({ league, final }) => final ? (
            <button key={league} className="sg-next-round" onClick={() => {
              setFilters({ ...defaultFilters, leagues: [league] });
              selectDate(final.date);
            }}>
              <Trophy size={16} />
              <span>{league} · 决赛　<time>{final.date.slice(5).replace('-', '.')} {final.time}</time></span>
              <strong>查看赛程</strong>
            </button>
          ) : !futureNote && !loading && !error && (
            <div key={league} className="sg-note" role="status">
              {league} · {useScores ? '未来 14 天暂未查到决赛排期，赛程更新后会自动显示。' : '比分源已关闭，暂时无法查询决赛排期。'}
            </div>
          ))}
          {error && <div className="sg-note" role="alert">近期赛程加载失败，<button onClick={onRefresh}>重试</button></div>}
          {results.matches.length ? (
            <SportsMatchList matches={results.matches} today={today} allDates={date === 'all'} compact={compact}
              showEnded={status === 'ended'} favorites={favorites} pins={pins} onFavorite={m => star(m.id)}
              onPrewarm={onPrewarm} onWatch={(m, signal) => onWatch(m, results.matches, signal)} />
          ) : loading || far && futureLoading ? (
            <div className="sg-empty" role="status"><Loader2 className="animate-spin" size={22} />正在同步赛程</div>
          ) : (
            <div className="sg-empty">
              <strong>{far && futureAlert ? '暂无可显示的赛程' : '没有符合条件的比赛'}</strong>
              {filters.playable ? '未公布直播线路的场次已隐藏。' : '试试其他日期，或清除筛选。'}
              <div><button onClick={() => setPanel('calendar')}>选择日期</button><button onClick={reset}>重置筛选</button></div>
            </div>
          )}
        </div>
      </div>
      {panel === 'calendar' && (
        <Sheet title="14 天赛程" close={close}>
          <div className="sg-calendar">
            <div className="sg-caption"><strong>{today.replaceAll('-', '.')} — {days[13].iso.replaceAll('-', '.')}</strong>北京时间</div>
            <div className="sg-days">
              {days.map((d, index) => {
                const total = results.dayCounts.get(d.iso) || 0;
                const pending = index > 1 && futureLoading;
                return (
                  <button key={d.iso} aria-label={`${d.iso} ${total} 场`} aria-pressed={date === d.iso}
                    onClick={() => selectDate(d.iso)}>
                    <small>{d.day}</small><b>{d.label.slice(-5)}</b>
                    <small>{pending ? '…' : total ? `${total}场` : '—'}</small>
                  </button>
                );
              })}
            </div>
            <button className="sg-all-days" onClick={() => selectDate('all')}>查看全部 14 天
              {!futureLoading && ` · ${[...results.dayCounts.values()].reduce((a, b) => a + b, 0)} 场`}
            </button>
            <div className="sg-note">{futureNote || '按当前筛选统计全部状态，直播线路以开赛前公布为准。'}</div>
          </div>
        </Sheet>
      )}
      {panel === 'filters' && (
        <Sheet title="筛选赛事" close={close}>
          <div className="sg-scroll">{leaguePanel}</div>
          <div className="sg-foot">
            <button onClick={() => setDraft({ ...defaultFilters, query: filters.query })}>重置</button>
            <button onClick={() => { setFilters(draft); close(); scrollUp(); }}>查看 {preview.matches.length} 场比赛</button>
          </div>
        </Sheet>
      )}
      {panel === 'search' && (
        <Sheet title="搜索赛事" close={close}>
          <form className="sg-foot" onSubmit={e => { e.preventDefault(); close(); scrollUp(); }}>
            {search}<button>搜索</button>
          </form>
        </Sheet>
      )}
      {panel === 'channels' && <Sheet title="信号源状态" close={close}><div className="sg-scroll">{channels}</div></Sheet>}
    </div>
  );
}
