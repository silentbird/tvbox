import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { fallbackBadge, tennisFlag } from '../../../server/services/sports/clubBadges';
import {
  ArrowDownWideNarrow, Check, ChevronDown, ChevronUp, Clock3, Flame,
  Flag, List, Play, Radio, Signal, Star, UserRound,
} from 'lucide-react';
import { sportsApi, type SportsExternalSignal, type SportsMatch } from '../../lib/sportsApi';
import { leaguePriority, sortSchedule, tennisRound } from '../../lib/sportsGuide';
import { Sheet } from './SportsSheet';
import '../../preview/sports-matches.css';

interface SportsMatchListProps {
  matches: SportsMatch[];
  today: string;
  allDates: boolean;
  compact: boolean;
  showEnded: boolean;
  favorites: string[];
  pins: string[];
  onFavorite: (match: SportsMatch) => void;
  onPrewarm: (match: SportsMatch) => void;
  onWatch: (match: SportsMatch, signal?: SportsExternalSignal) => void;
}

type Side = 'home' | 'away';
const sides: Side[] = ['home', 'away'];
const pageSize = 40;
const colors = ['#6e5bb6', '#c46029', '#3270b8', '#96712e', '#32846e', '#ac4158'];
function teamColor(match: SportsMatch, side: Side) {
  const color = match[`${side}Color`];
  return color && /^#[\da-f]{6}$/i.test(color) ? color : colors[(match[side].charCodeAt(0) || 0) % colors.length];
}

function Team({ match, side }: { match: SportsMatch; side: Side }) {
  const name = match[side];
  const tennis = match.sport === 'tennis';
  const flag = tennis && tennisFlag(name);
  const primary = flag || match[`${side}Logo`];
  const [failed, setFailed] = useState<string[]>([]);
  const logo = primary && !failed.includes(primary) ? primary : fallbackBadge(match, side);
  const code = match[`${side}Code`];
  const short = code && /^[a-z\d]{1,3}$/i.test(code) ? code : /^[a-z]/i.test(name)
    ? name.split(/\s+/).filter(s => /^[a-z]/i.test(s)).map(s => s[0]).join('').slice(0, 3).toUpperCase()
    : Array.from(name)[0];
  return (
    <span className="sm-team">
      {logo && !failed.includes(logo) ? (
        <img className={flag ? 'sm-flag' : tennis ? 'sm-portrait' : undefined}
          src={logo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(prev => [...prev, logo])} />
      ) : tennis ? (
        <span aria-hidden className="sm-crest sm-portrait">{flag ? <Flag size={15} /> : <UserRound size={16} />}</span>
      ) : (
        <span aria-hidden className="sm-crest" style={{ backgroundColor: teamColor(match, side) }}>{short}</span>
      )}
      <span title={name}>{name}</span>
      {match.status === 'ended' && <b>{match.score?.[`${side}Score`] || '–'}</b>}
    </span>
  );
}

function FlipScore({ value, behind }: { value: string; behind: boolean }) {
  const last = useRef(value);
  const [previous, setPrevious] = useState<string>();
  useLayoutEffect(() => {
    const from = last.current;
    last.current = value;
    if (from === value || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPrevious(undefined);
      return;
    }
    setPrevious(from);
    const timer = window.setTimeout(() => setPrevious(undefined), 480);
    return () => window.clearTimeout(timer);
  }, [value]);

  return (
    <b role="img" aria-label={value} className={behind ? 'sm-flip sm-behind' : 'sm-flip'}>
      {Array.from(value, (digit, index) => {
        // 从个位对齐，进位时只翻发生变化的牌。
        const place = value.length - index;
        const old = previous?.at(-place) ?? ' ';
        return (
          <span key={place} className="sm-digit" aria-hidden="true">
            {digit}
            {previous && old !== digit && (
              <span key={digit} className="sm-flipping" data-from={old} data-to={digit}>
                <span data-from={old} />
              </span>
            )}
          </span>
        );
      })}
    </b>
  );
}

function Score({ match, side }: { match: SportsMatch; side: Side }) {
  const score = match.score?.[`${side}Score`];
  const other = side === 'home' ? match.score?.awayScore : match.score?.homeScore;
  const behind = Number(score) < Number(other);
  if (match.status === 'live' && score && /^\d+$/.test(score)) {
    return <FlipScore value={score} behind={behind} />;
  }
  return <b className={behind ? 'sm-behind' : ''}>{score || '–'}</b>;
}

function ScoreTable({ match, full = false }: { match: SportsMatch; full?: boolean }) {
  const periods = match.score?.periods || [];
  const shown = periods.slice(full ? 0 : -4);
  const current = match.status === 'live' ? shown.length - 1 : -1;
  if (match.sport === 'basketball' && shown[0]?.label === 'Q1') {
    while (shown.length < 4) shown.push({ label: 'Q' + (shown.length + 1), home: '–', away: '–' });
  }
  if (!match.away) return <div className="sm-title">{match.title}</div>;
  return (
    <div className="sm-table">
      <table>
        <thead>
          <tr>
            <th aria-label="队伍" />
            {shown.map((p, i) => <th key={i} className={i === current ? 'sm-current' : ''}>{p.label}</th>)}
            <th>总分</th>
          </tr>
        </thead>
        <tbody>
          {sides.map(side => (
            <tr key={side}>
              <th scope="row"><Team match={match} side={side} /></th>
              {shown.map((p, i) => <td key={i} className={i === current ? 'sm-current' : ''}>{p[side] || '–'}</td>)}
              <td><Score match={match} side={side} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LiveScore({ match }: { match: SportsMatch }) {
  const periods = match.score?.periods || [];
  if (!match.away) return <div className="sm-title">{match.title}</div>;
  return (
    <>
      <div className="sm-duel">
        <Team match={match} side="home" />
        <div className="sm-score">
          <Score match={match} side="home" /><span>:</span><Score match={match} side="away" />
        </div>
        <Team match={match} side="away" />
      </div>
      {periods.length > 0 && (
        <div className="sm-periods">
          {periods.map((p, i) => (
            <span key={i}><small>{p.label}</small>{p.home}–{p.away}</span>
          ))}
        </div>
      )}
      <ScoreTable match={match} />
    </>
  );
}

function MatchDetails({ match, onWatch }: { match: SportsMatch; onWatch: SportsMatchListProps['onWatch'] }) {
  const playable = match.status !== 'ended' && match.externalSignals.length > 0;
  return (
    <div className="sm-details">
      <div className="sm-detail-info">
        {match.league} · {match.date} {match.time} {match.stage}
      </div>
      {match.status === 'upcoming'
        ? <strong>{match.title}</strong>
        : <ScoreTable match={match} full />}
      {playable ? (
        <div className="sm-options">
          {match.externalSignals.map((sig, index) => (
            <button key={sig.id} onClick={() => onWatch(match, sig)}>
              <Signal size={15} />
              <span>{sig.provider === 'jrskan' ? 'JRS 直播' : '90直播'} · 线路 {index + 1}
                {sig.label && !/^(JRS|90\s*直播)/i.test(sig.label) && ` · ${sig.label}`}
              </span>
              <Play size={13} fill="currentColor" />
            </button>
          ))}
        </div>
      ) : (
        <p>{match.status === 'upcoming' ? '直播线路尚未公布，请临近开赛时再查看。'
          : match.status === 'ended' ? '比赛已结束' : '仅提供比分，暂无视频信号。'}</p>
      )}
    </div>
  );
}

function MatchEntry({ match, favorite, onFavorite, onPrewarm, onWatch, expanded: showDetails, toggle }: {
  match: SportsMatch;
  favorite: boolean;
  expanded: boolean;
  toggle: () => void;
} & Pick<SportsMatchListProps, 'onFavorite' | 'onPrewarm' | 'onWatch'>) {
  const { status, externalSignals, league, isHot } = match;
  const live = status === 'live';
  const playable = status !== 'ended' && externalSignals.length > 0;
  const watchNow = live && playable;
  const expanded = showDetails && !watchNow;
  const action = playable ? (live ? '看直播' : '查看线路') : status === 'upcoming' ? '直播待定' : '查看赛况';
  const providers = new Set(externalSignals.map(sig => sig.provider === 'jrskan' ? 'JRS 直播' : '90直播'));
  const leagueName = (
    <span className="sm-league">
      <span title={league}>{league || '其他'}</span>
      {isHot && <Flame size={15} fill="currentColor" />}
    </span>
  );
  const star = (
    <button className="sm-star" aria-label={`${favorite ? '取消关注' : '关注'}${match.title}`}
      aria-pressed={favorite} onClick={() => onFavorite(match)}>
      <Star size={18} fill={favorite ? 'currentColor' : 'none'} />
    </button>
  );
  const button = (
    <button className={`sm-action${playable ? ' sm-playable' : ''}`} aria-expanded={watchNow ? undefined : expanded}
      onPointerEnter={() => { if (playable) onPrewarm(match); }}
      onFocus={() => { if (playable) onPrewarm(match); }}
      onClick={watchNow ? () => onWatch(match) : toggle}>
      {expanded ? <>收起 <ChevronUp size={14} /></> : <>{watchNow && <Play size={13} fill="currentColor" />}{action}</>}
    </button>
  );
  const stage = match.score?.statusText || match.stage || '直播中';
  const round = tennisRound(match);
  return (
    <article className={live ? 'sm-live' : 'sm-event'} aria-label={match.title} data-match={match.id}
      data-watchable={watchNow || undefined}
      onClick={watchNow ? event => {
        if (!(event.target as Element).closest('button')) onWatch(match);
      } : undefined}
      style={live && isHot ? { '--home': teamColor(match, 'home') + '30', '--away': teamColor(match, 'away') + '30' } as CSSProperties : undefined}>
      {live ? (
        <>
          <div className="sm-meta">
            {leagueName}
            <span className="sm-stage" title={stage}>{round && round !== stage && `${round} · `}{stage}</span>
            {star}
          </div>
          <LiveScore match={match} />
          <div className="sm-signals">
            {playable ? (
              <span><Signal size={15} /><strong>{Array.from(providers).join(' · ')}</strong><small>共 {externalSignals.length} 路</small></span>
            ) : (
              <span><List size={15} />仅比分{match.score?.source === '365scores' && ' · 365Scores'}</span>
            )}
            {button}
          </div>
        </>
      ) : (
        <div className="sm-row">
          <div className={round ? 'sm-time sm-round-time' : 'sm-time'}>
            <b>{match.time}</b>{leagueName}{round && <small>{round}</small>}
          </div>
          {match.away ? (
            <div className="sm-pair">
              <Team match={match} side="home" />
              <strong>{status === 'ended' ? `${match.score?.homeScore || '–'} : ${match.score?.awayScore || '–'}` : 'VS'}</strong>
              <Team match={match} side="away" />
            </div>
          ) : <span className="sm-title">{match.title}</span>}
          <div className="sm-buttons">{star}{button}</div>
        </div>
      )}
      {expanded && <MatchDetails match={match} onWatch={onWatch} />}
    </article>
  );
}

function Schedule({ matches, allDates, grouped, pins, renderEntry }: {
  matches: SportsMatch[];
  allDates: boolean;
  grouped: boolean;
  pins: string[];
  renderEntry: (match: SportsMatch) => ReactNode;
}) {
  const [limits, setLimits] = useState<Record<string, number>>({});
  const days = new Map<string, SportsMatch[]>();
  const sorted = sortSchedule(matches, allDates, grouped, pins);
  for (const match of sorted) {
    const date = allDates ? match.date : '';
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(match);
  }
  return Array.from(days, ([date, games]) => {
    const limit = limits[date] ?? (allDates ? 5 : pageSize);
    const groups = new Map<string, SportsMatch[]>();
    for (const match of games.slice(0, limit)) {
      const name = grouped ? match.league || '其他' : '';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name)!.push(match);
    }
    return (
      <div key={date}>
        {date && <h4 className="sm-group">{date} · {games.length} 场</h4>}
        {Array.from(groups, ([name, entries]) => (
          <div key={name}>
            {name && <h4 className="sm-group">{name}</h4>}
            <div className="sm-rows">{entries.map(renderEntry)}</div>
          </div>
        ))}
        {limit < games.length && (
          <button className="sm-more" onClick={() => setLimits({ ...limits, [date]: limit + pageSize })}>
            显示更多 · 还有 {games.length - limit} 场 <ChevronDown size={16} />
          </button>
        )}
      </div>
    );
  });
}

export function SportsMatchList({
  matches, today, allDates, compact, showEnded, favorites, pins, onFavorite, onWatch, onPrewarm,
}: SportsMatchListProps) {
  const [grouped, setGrouped] = useState(false);
  const [folded, setFolded] = useState(false);
  const [selected, setSelected] = useState<{ id: string; sheet: boolean }>();
  const [liveLimit, setLiveLimit] = useState(pageSize);
  const grid = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<Set<string>>(new Set());
  const live = matches.filter(m => m.status === 'live').sort((a, b) =>
    leaguePriority(a.league, a.sport, pins) - leaguePriority(b.league, b.sport, pins) ||
    Number(!!b.externalSignals.length) - Number(!!a.externalSignals.length) ||
    Number(!!b.isHot) - Number(!!a.isHot) || a.startTs - b.startTs,
  );
  const upcoming = matches.filter(m => m.status === 'upcoming');
  const ended = matches.filter(m => m.status === 'ended');
  const onlyEnded = ended.length > 0 && ended.length === matches.length;
  const [archive, setArchive] = useState(showEnded || onlyEnded);
  // 只剩赛果时自动展开，定时刷新同一视图时保留手动收起的选择。
  useEffect(() => setArchive(showEnded || onlyEnded), [showEnded, onlyEnded]);
  // 只轮询视口内的直播，滚走、收起或切到后台时停止请求。
  useEffect(() => {
    const root = grid.current;
    if (!root) return;
    const current = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.match!;
        if (entry.isIntersecting) current.add(id);
        else current.delete(id);
      }
      setVisible(new Set(current));
    });
    for (const card of root.children) observer.observe(card);
    return () => observer.disconnect();
  }, [matches, folded, liveLimit, pins]);
  const opened = selected && matches.find(m => m.id === selected.id);
  // 滚出视口时停用查询但保留最近一次结果，避免滚回时短暂显示旧分数。
  const targets = folded ? [] : live.slice(0, liveLimit).filter(m => m.score?.externalId);
  if (opened?.status === 'ended' && opened.score?.externalId) targets.push(opened);
  const details = useQueries({
    queries: targets.map(m => {
      const { source, externalId } = m.score!;
      const playing = m.status === 'live';
      return {
        queryKey: ['sports', 'score', source, externalId],
        enabled: !playing || visible.has(m.id) || Boolean(selected?.sheet && m === opened),
        queryFn: async () => {
          const { score } = await sportsApi.getScore(externalId!, source);
          // 获取失败时保留上一次比分，避免用旧赛程反复翻回。
          if (!score && playing) throw new Error('实时比分暂不可用');
          return score;
        },
        staleTime: playing ? 4_500 : 60_000,
        refetchInterval: playing ? 5_000 : false as const,
        refetchIntervalInBackground: false,
        retry: false,
      };
    }),
  });
  function withScore(match: SportsMatch) {
    const score = details[targets.indexOf(match)]?.data;
    return score ? { ...match, score } : match;
  }
  const sheetMatch = selected?.sheet && opened;
  const entry = (match: SportsMatch) => (
    <MatchEntry
      key={match.id} match={withScore(match)} favorite={favorites.includes(match.id)}
      onFavorite={onFavorite} onWatch={onWatch} onPrewarm={onPrewarm}
      expanded={!selected?.sheet && selected?.id === match.id}
      toggle={() => setSelected(selected?.id === match.id ? undefined
        : { id: match.id, sheet: window.matchMedia('(max-width: 899px)').matches })}
    />
  );
  return (
    <div className={`sports-matches${compact ? ' sm-compact' : ''}`}>
      {live.length > 0 && (
        <>
          <div className="sm-heading">
            <h3 className="sm-red"><Radio />正在直播 <small>{live.length}</small></h3>
            <button aria-expanded={!folded} onClick={() => setFolded(!folded)}>
              {folded ? <>展开 <ChevronDown /></> : <>收起 <ChevronUp /></>}
            </button>
          </div>
          {!folded && (
            <>
              <div className="sm-grid" ref={grid}>{live.slice(0, liveLimit).map(entry)}</div>
              {liveLimit < live.length && (
                <button className="sm-more" onClick={() => setLiveLimit(liveLimit + pageSize)}>
                  更多直播 · 还有 {live.length - liveLimit} 场 <ChevronDown size={16} />
                </button>
              )}
            </>
          )}
        </>
      )}
      {upcoming.length > 0 && (
        <>
          <div className="sm-heading">
            <h3><Clock3 />{!allDates && upcoming[0].date === today ? '即将开赛' : '未开赛'} <small>{upcoming.length}</small></h3>
            <button onClick={() => setGrouped(!grouped)}>
              <ArrowDownWideNarrow />{grouped ? '按时间排列' : '按联赛分组'}
            </button>
          </div>
          <Schedule matches={upcoming} allDates={allDates} grouped={grouped} pins={pins} renderEntry={entry} />
        </>
      )}
      {ended.length > 0 && (
        <>
          <div className="sm-heading">
            <h3><Check />已完赛 <small>{ended.length}</small></h3>
            <button aria-expanded={archive} onClick={() => setArchive(!archive)}>
              {archive ? <>收起 <ChevronUp /></> : <>展开 <ChevronDown /></>}
            </button>
          </div>
          {archive && <Schedule matches={ended} allDates={allDates} grouped={false} pins={pins} renderEntry={entry} />}
        </>
      )}
      {sheetMatch && (
        <Sheet
          title={sheetMatch.externalSignals.length && sheetMatch.status !== 'ended' ? '直播线路' : '比赛详情'}
          close={() => setSelected(undefined)}
        >
          <MatchDetails match={withScore(sheetMatch)} onWatch={onWatch} />
        </Sheet>
      )}
    </div>
  );
}
