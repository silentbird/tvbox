import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Loader2 } from 'lucide-react';
import { readingGenres, type ReadingChart as Chart, type ReadingBook } from '../../../server/shared/reading';
import { readingRequest } from '../../lib/readingApi';
import { useOpenReadingBook } from './ReadingSources';
import { BookCover, isCoverLoaded, markCoverLoaded } from './BookCover';

function ChartCover({ src, directSrc, name }: { src: string; directSrc?: string; name: string }) {
  const [failed, setFailed] = useState('');
  const [directFailed, setDirectFailed] = useState('');
  const usingDirect = Boolean(directSrc && directFailed !== directSrc);
  const activeUrl = usingDirect ? directSrc! : src;
  const loaded = isCoverLoaded(activeUrl);
  return !activeUrl || failed === activeUrl ? <div className="rd-cover"><strong>{name.slice(0, 6)}</strong></div>
    : <img
        className="rd-cover"
        src={activeUrl}
        referrerPolicy={usingDirect ? 'no-referrer' : undefined}
        loading={loaded ? 'eager' : 'lazy'}
        decoding={loaded ? 'sync' : 'async'}
        alt=""
        onLoad={() => markCoverLoaded(activeUrl)}
        onError={() => {
          if (usingDirect) setDirectFailed(directSrc!);
          else setFailed(activeUrl);
        }}
      />;
}

export function ReadingChart({ kind, preview = false, summary = false, active = true }: { kind: ReadingBook['kind']; preview?: boolean; summary?: boolean; active?: boolean }) {
  const [params] = useSearchParams();
  const [chosen, setChosen] = useState('hot');
  const open = useOpenReadingBook();
  const novel = kind === 'novel';
  const label = novel ? '小说' : '漫画';
  const ranks = novel
    ? [
        ['hot', '起点月票'],
        ['qidian_sell', '起点畅销'],
        ['fanqie_hot', '番茄精选'],
        ['fanqie_rank', '番茄热榜'],
        ['zongheng_hot', '纵横月票'],
        ['qq_hot', 'QQ男生'],
        ['qq_female', 'QQ女生'],
        ['faloo_hot', '飞卢热榜'],
        ['jjwxc_hot', '晋江月榜'],
        ['new', '起点新书'],
        ['finished', 'QQ完结'],
        ['recent', '最近更新'],
      ]
    : [
        ['hot', '快看人气'],
        ['baozi_hot', '包子热门'],
        ['mkzhan_hot', '漫客栈热榜'],
        ['baozi_dayup', '包子更新'],
        ['new', '新作'],
        ['finished', '完结'],
        ['recent', '新上架'],
      ];
  const genres = Object.keys(readingGenres[kind]);
  const request = preview ? chosen : params.get('filter') || 'hot';
  const paramFilter = ranks.some(([id]) => id === request) || genres.includes(request) ? request : 'hot';
  const [filter, setFilter] = useState(paramFilter);
  if (active && filter !== paramFilter) setFilter(paramFilter);
  const target = (id: string) => '/reading?tab=' + kind + '&filter=' + encodeURIComponent(id);
  const query = useQuery<Chart>({
    queryKey: ['reading-chart', kind, filter],
    queryFn: async ({ signal }) => (await readingRequest('chart?kind=' + kind + '&filter=' + encodeURIComponent(filter), { signal })).json(),
    enabled: active,
    staleTime: 15 * 60_000, gcTime: 30 * 60_000, refetchInterval: 20 * 60_000, refetchOnWindowFocus: false, retry: false,
  });
  const chart = query.data;
  return <section className={'rd-chart' + (preview ? ' rd-mini-chart' : '')}>
    <h2>{summary ? '人气' + label : label + '榜'}{(preview || summary) && <Link to={target(filter)}>全部 <ArrowRight size={15} /></Link>}</h2>
    {!summary && <div className="rd-chart-switch" aria-label={label + '排行榜'}>
      {ranks.map(([id, title]) => preview
        ? <button key={id} aria-pressed={id === filter} onClick={() => setChosen(id)}>{title}</button>
        : <Link key={id} aria-current={id === filter ? 'page' : undefined} to={target(id)}>{title}</Link>)}
    </div>}
    {!preview && !summary && <nav className="rd-genres" aria-label={label + '题材'}>
      {genres.map(genre => <Link key={genre} to={target(genre)} aria-current={genre === filter ? 'page' : undefined}>{genre}</Link>)}
    </nav>}
    {query.isLoading && <div className="rd-wait" role="status"><Loader2 size={18} className="animate-spin" />读取{label}榜…</div>}
    {query.error && <p>{query.error.message}　<button onClick={() => void query.refetch()}>重试</button></p>}
    {open.error && <p role="alert">{open.error.message}　<button onClick={() => void query.refetch()}>刷新榜单</button></p>}
    {chart && <>
      <div className="rd-chart-credit">
        <a href={chart.url} rel="noreferrer" target="_blank">{chart.label} ↗</a>
        <span>{chart.stale ? '上次成功获取 ' : '获取于 '}{new Date(chart.updated).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
      </div>
      {!preview ? <div className="cm-rack"><div className="cm-shelves">
        {chart.items.slice(0, summary ? 6 : undefined).map((item, i) =>
          <button key={item.key} disabled={open.isPending} className="cm-slot" onClick={() => open.mutate(item.key)}>
            <BookCover kind={kind} src={item.cover} directSrc={item.directCover} title={item.title} author={item.author} />
            <em>{open.isPending && open.variables === item.key ? <Loader2 size={14} className="animate-spin" /> : i + 1}</em>
            <b>{item.title}</b><small>{item.author || item.genre}</small>
          </button>)}
      </div></div> : <div className="rd-top-books">
        {chart.items.slice(0, 6).map((item, i) =>
          <button key={item.key} disabled={open.isPending} className="rd-ranked" onClick={() => open.mutate(item.key)}>
            <ChartCover src={item.cover} directSrc={item.directCover} name={item.title} />
            <em>{open.isPending && open.variables === item.key ? <Loader2 size={16} className="animate-spin" /> : i + 1}</em>
            <div><b>{item.title}</b><span>{item.author || label}</span>
            {item.genre && <span>{item.genre}</span>}</div>
          </button>)}
      </div>}
    </>}
    {preview && <nav className="rd-genres" aria-label={label + '分类推荐'}>
      {genres.slice(0, 5).map(genre => <Link key={genre} to={target(genre)}>{genre}</Link>)}
    </nav>}
  </section>;
}
