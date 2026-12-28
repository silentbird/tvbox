import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Loader2, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { currentAccount } from '../../lib/accountSession';
import { readingRequest } from '../../lib/readingApi';
import type { ReadingSearch, ReadingSource } from '../../../server/shared/reading';

const json = (method: string, data: object) => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

export function ReadingSources() {
  const client = useQueryClient();
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const [catalog, setCatalog] = useState<{ name: string; url: string }[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const canEdit = currentAccount()?.role !== 'member';
  const list = useQuery<ReadingSource[]>({
    refetchInterval: query => query.state.data?.some(s => s.probing) ? 2500 : 60000,
    queryKey: ['reading-sources'], queryFn: async () => (await readingRequest('sources')).json(),
  });
  const probe = useMutation({
    mutationFn: (id: string) => readingRequest('health', json('POST', { id })),
    onSuccess: () => list.refetch(),
  });
  const change = useMutation({
    mutationFn: async ({ path, init }: { path: string; init: RequestInit }) => {
      const response = await readingRequest('sources' + path, init);
      return response.json() as Promise<{ added?: string[]; skipped?: string[]; catalog?: typeof catalog }>;
    },
    onSuccess: async data => {
      if (data.catalog) {
        setCatalog(data.catalog);
        setNotice(data.catalog.length ? '请选择目录中的漫画源，再点击导入源。' : '此目录没有可导入的 JS 文件。');
        return;
      }
      if (data.added) {
        setNotice(['已导入 ' + data.added.length + ' 个源', ...new Set(data.skipped)].join('；'));
        if (data.added.length) setText('');
      }
      await Promise.all([list.refetch(), client.invalidateQueries({ queryKey: ['reading-chart'] }), client.invalidateQueries({ queryKey: ['reading-search'] })]);
    },
  });
  return <div className="rd-sources">
    <h2>在线书源与漫画源
      {canEdit && <button className="rd-action" disabled={probe.isPending || list.data?.some(s => s.probing)}
        onClick={() => probe.mutate('')}>{list.data?.some(s => s.probing) ? '检测中…' : '检测已启用源'}</button>}
    </h2>
    <p>提交搜索时，关键词会发送到已启用的源。阅读失败时，系统会尝试同作品的其他来源，只切换到能匹配的章节。</p>
    <p>每 12 小时抽检搜索、目录和正文或首图。失败后每小时复测，连续失败两次的源会排到后面，恢复后重新参与正常排序。</p>
    {probe.error && <p role="alert">{probe.error.message}</p>}
    {list.isLoading && <p>正在读取源…</p>}
    {(list.error || change.error) && <p role="alert">{(list.error || change.error)?.message}</p>}
    {list.data?.map(s => <div key={s.id} className="rd-source">
      <div><b>{s.name}</b><span>{s.type === 'venera' ? 'Venera 漫画' : 'Legado 小说'} · {s.builtin ? '内置' : '导入'}</span>
        {s.enabled && <span className="rd-probe" data-level={s.health?.degraded ? 'low' : s.health?.stage}>
          {s.probing ? '检测中…' : !s.health ? '尚未检测' : <>
            {s.health.degraded && '已降级 · '}
            {{ ok: '正常', empty: '未命中样本', search: '搜索失败', toc: '目录失败', text: '正文失败', image: '图片失败' }[s.health.stage]}
            {' · '}{(s.health.elapsed / 1000).toFixed(1)} 秒 · {new Date(s.health.checked).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </>}
        </span>}
      </div>
      {canEdit && s.enabled && <button className="rd-action" disabled={s.probing || probe.isPending} aria-label={'检测' + s.name}
        onClick={() => probe.mutate(s.id)}>{probe.isPending && probe.variables === s.id ? '检测中' : '检测'}</button>}
      {canEdit && !s.builtin && <button title={'删除' + s.name} className="rd-action" disabled={change.isPending}
        onClick={() => { if (confirm('删除“' + s.name + '”后，来自该源的作品可能无法继续阅读。')) change.mutate({ path: '/' + s.id, init: { method: 'DELETE' } }); }}><Trash2 size={16} /></button>}
      <button role="switch" aria-checked={s.enabled} aria-label={s.name} disabled={!canEdit || change.isPending}
        onClick={() => change.mutate({ path: '/' + s.id, init: json('PUT', { enabled: !s.enabled }) })}>
        {s.enabled ? '已开启' : '已停用'}
      </button>
    </div>)}
    {!canEdit ? <p>由管理员统一管理源。</p> : <>
      <h2>导入共享源</h2>
      <p>可粘贴 Legado JSON、单个 Venera JS、文件直链或 Venera 目录链接。仅导入可信规则，所有账号共用。暂不支持需登录、验证码或完整 App 环境的源。</p>
      {catalog.length > 0 && <select aria-label="选择漫画源" value={catalog.some(item => item.url === text) ? text : ''}
        onChange={e => setText(e.target.value)}>
        <option value="">选择漫画源（{catalog.length} 个）</option>
        {catalog.map(item => <option key={item.url} value={item.url}>{item.name}</option>)}
      </select>}
      <textarea rows={4} value={text} aria-label="源规则或链接" placeholder="粘贴源规则或 https://…" onChange={e => setText(e.target.value)} />
      <div className="rd-actions">
        <input hidden ref={file} type="file" accept=".json,.js,.txt" onChange={async e => {
          const selection = e.target.files?.[0];
          e.target.value = '';
          if (!selection) return;
          if (selection.size > 1800000) return setNotice('源文件请控制在 1.8 MB 以内');
          setText(await selection.text());
        }} />
        <button className="rd-action" onClick={() => file.current?.click()}>选择文件</button>
        <button className="rd-action rd-primary" disabled={change.isPending || !text.trim()} onClick={() => {
          setNotice(''); change.mutate({ path: '', init: json('POST', { text }) });
        }}>{change.isPending ? '正在处理…' : '导入源'}</button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </>}
  </div>;
}

export function useOpenReadingBook() {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: async (key: string) => (await readingRequest('open/' + key, { method: 'POST' })).json() as Promise<{ id?: string; search?: string; kind?: 'novel' | 'comic' }>,
    onSuccess: async ({ id, search, kind }) => {
      if (id) {
        client.removeQueries({ queryKey: ['reading-content', id] });
        await client.invalidateQueries({ queryKey: ['reading-library'] });
        navigate('/reading/book/' + id);
      } else if (search) {
        navigate(`/reading?tab=${kind || 'novel'}&q=${encodeURIComponent(search)}`);
      }
    },
  });
}

export function OnlineResults({
  query,
  kind = 'all',
  onChangeKind,
}: {
  query: string;
  kind?: 'all' | 'comic' | 'novel';
  onChangeKind?: (next: 'all' | 'comic' | 'novel') => void;
}) {
  const open = useOpenReadingBook();
  const [partial, setPartial] = useState<ReadingSearch>();
  const search = useQuery<ReadingSearch>({
    queryKey: ['reading-search', query, kind], retry: false, staleTime: 90000,
    queryFn: async ({ signal }) => {
      const qs = 'search?stream=1&q=' + encodeURIComponent(query) + (kind === 'all' ? '' : '&kind=' + kind);
      const response = await readingRequest(qs, { signal });
      if (!response.headers.get('content-type')?.includes('text/event-stream')) return response.json();
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let latest: ReadingSearch | undefined;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop()!;
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          latest = JSON.parse(line.slice(6)) as ReadingSearch;
          if (!signal.aborted) setPartial(latest);
        }
      }
      if (!latest || latest.status.length !== latest.total) throw Error('搜索中断，已保留返回的结果');
      return latest;
    },
  });
  const data = search.isFetching || search.error ? partial || search.data : search.data;
  const comicCount = data?.results.filter(r => r.kind === 'comic').length ?? 0;
  const novelCount = data?.results.filter(r => r.kind === 'novel').length ?? 0;

  return <section className="rd-online">
    <h2>在线搜索 <Link to="/reading?tab=sources">管理源 <ChevronRight size={15} /></Link></h2>
    {onChangeKind && (
      <div className="rd-search-tabs" role="tablist" aria-label="按类型筛选在线搜索">
        {([
          ['all', '全部', kind === 'all' ? data?.results.length : undefined],
          ['comic', '只搜漫画', kind === 'comic' ? data?.results.length : (kind === 'all' && data ? comicCount : undefined)],
          ['novel', '只搜小说', kind === 'novel' ? data?.results.length : (kind === 'all' && data ? novelCount : undefined)],
        ] as const).map(([value, label, count]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={kind === value}
            onClick={() => onChangeKind(value)}
          >
            {label}
            {typeof count === 'number' && <small>{count}</small>}
          </button>
        ))}
      </div>
    )}
    <div className="rd-status">
      {search.isFetching && <span role="status"><Loader2 size={14} className="animate-spin" /> 正在搜索{kind === 'comic' ? '漫画源' : kind === 'novel' ? '小说源' : ''}{data ? ' ' + data.status.length + '/' + data.total : '…'}</span>}
      {data && <details className="rd-search-progress">
        <summary>{data.results.length} 部作品 · {data.status.filter(s => s.count).length} 个源命中</summary>
        <div>{data.status.map((s, i) => <span key={i} data-failed={s.failed}>{s.name} · {s.failed ? '未响应' : s.count}</span>)}</div>
      </details>}
      <button disabled={search.isFetching} onClick={() => { setPartial(undefined); void search.refetch(); }}>重新搜索</button>
    </div>
    {(search.error || open.error) && <p role="alert">{(search.error || open.error)?.message}</p>}
    {data && !search.isFetching && !data.results.length && <p>{data.status.length ? '在线源没有返回匹配的作品。' : '尚未开启在线源。'}</p>}
    <div className="rd-hits">
      {data?.results.map(hit => <button key={hit.key} className="rd-source" disabled={open.isPending}
        onClick={() => open.mutate(hit.key)}>
        <div>
          <b><em className="rd-kind-pill" data-kind={hit.kind}>{hit.kind === 'comic' ? '漫画' : '小说'}</em>{hit.title}</b>
          <span>{[hit.author, ...hit.sources].filter(Boolean).join(' · ')}</span>
        </div>
        {hit.sources.length > 1 && <small>{hit.sources.length} 个源</small>}
        {open.isPending && open.variables === hit.key ? <Loader2 className="animate-spin" size={16} /> : <ChevronRight size={16} />}
      </button>)}
    </div>
  </section>;
}
