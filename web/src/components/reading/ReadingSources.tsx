import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, BookOpen, ChevronDown, ChevronLeft, ChevronRight, FileUp, Loader2, PanelsTopLeft, Plus, Search, Trash2, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { currentAccount } from '../../lib/accountSession';
import {
  canUseExtensionForComics,
  canUseNativeShellForComics,
  DIRECT_PLAY_EXT_DOWNLOAD_URL,
  useDirectPlayExtension,
} from '../../lib/directPlayExtension';
import { comicScoreTier, getReadingSources, readingRequest, type Chapter } from '../../lib/readingApi';
import { readerId } from '../../lib/readingOffline';
import type { ReadingBook, ReadingLibrary, ReadingSearch, ReadingSource } from '../../../server/shared/reading';

const json = (method: string, data: object) => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

export function ReadingSources() {
  const client = useQueryClient();
  const ext = useDirectPlayExtension();
  const comicExtReady = canUseExtensionForComics();
  const comicNativeReady = canUseNativeShellForComics();
  const [panel, setPanel] = useState<'search' | 'import'>();
  const [keyword, setKeyword] = useState('');
  const [kind, setKind] = useState('all');
  const [sortBy, setSortBy] = useState<'default' | 'score' | 'clarity'>('default');
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const [catalog, setCatalog] = useState<{ name: string; url: string }[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const canEdit = currentAccount()?.role !== 'member';
  const list = useQuery<ReadingSource[]>({
    refetchInterval: query => query.state.data?.some(s => s.probing) ? 2500 : 60000,
    queryKey: ['reading-sources'], queryFn: getReadingSources,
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
        setNotice(['已导入 ' + data.added.length + ' 个源', ...new Set(data.skipped)].join('。'));
        if (data.added.length) setText('');
      }
      await Promise.all([list.refetch(), client.invalidateQueries({ queryKey: ['reading-chart'] }), client.invalidateQueries({ queryKey: ['reading-search'] })]);
    },
  });
  const sources = list.data ?? [];
  const probing = sources.some(s => s.probing) || probe.isPending;
  const query = panel === 'search' ? keyword.trim().toLowerCase() : '';
  const matches = sources.filter(s => s.name.toLowerCase().includes(query));
  const filtered = kind === 'all' ? matches : matches.filter(s => s.type === kind);
  const visible = sortBy === 'default' ? filtered : [...filtered].sort((a, b) => {
    const enabledDiff = Number(b.enabled) - Number(a.enabled);
    if (enabledDiff) return enabledDiff;
    const va = sortBy === 'clarity' ? (a.health?.clarityScore ?? -1) : (a.health?.score ?? -1);
    const vb = sortBy === 'clarity' ? (b.health?.clarityScore ?? -1) : (b.health?.score ?? -1);
    return vb - va;
  });
  const enabled = visible.filter(s => s.enabled);
  const degraded = enabled.filter(s => s.health?.degraded).length;
  const groups = [['all', '全部'], ['legado', '小说'], ['venera', '漫画']];
  const stages = { ok: '正常', empty: '未命中样本', search: '搜索失败', toc: '目录失败', text: '正文失败', image: '图片失败' };

  return <div className="rd-home pv-width cm-room cm-library cm-sources">
    <div className="cm-heading">
      <Link className="cm-round" aria-label="返回阅读" to="/reading"><ChevronLeft /></Link>
      <h1>书源管理</h1>
      <button className="cm-round" aria-label="搜索书源" aria-expanded={panel === 'search'}
        onClick={() => { setKeyword(''); setPanel(panel === 'search' ? undefined : 'search'); }}><Search /></button>
      {canEdit && <button className="cm-round" aria-label="导入共享源" title="导入共享源" aria-expanded={panel === 'import'}
        onClick={() => setPanel(panel === 'import' ? undefined : 'import')}>{panel === 'import' ? <X /> : <Plus />}</button>}
    </div>
    {panel === 'search' && <div className="cm-search" role="search">
      <input type="search" autoFocus aria-label="搜索书源名称" value={keyword} placeholder="搜索书源名称"
        onChange={e => setKeyword(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setPanel(undefined); }} />
      <button onClick={() => setPanel(undefined)}>取消</button>
    </div>}
    {canEdit && panel === 'import' && <section className="cm-source-import">
      <h2>导入共享源</h2>
      <p>所有账号共用，请只导入可信规则。支持 Legado JSON、单个 Venera JS、文件直链或 Venera 目录链接。暂不支持需要登录、验证码或完整 App 环境的源。</p>
      {notice && <p role="status">{notice}</p>}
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
        <button className="rd-action" onClick={() => file.current?.click()}><FileUp size={16} />选择文件</button>
        <button className="rd-action rd-primary" disabled={change.isPending || !text.trim()} onClick={() => {
          setNotice(''); change.mutate({ path: '', init: json('POST', { text }) });
        }}>{change.isPending && !change.variables.path ? '正在处理…' : '导入源'}</button>
      </div>
      {change.error && change.variables.path === '' && <p role="alert">{change.error.message}</p>}
    </section>}
    <div className="cm-tools">
      <nav aria-label="书源类型">
        {groups.map(([key, title]) => <button key={key} aria-pressed={kind === key} onClick={() => setKind(key)}>
          {title}<small>{key === 'all' ? matches.length : matches.filter(s => s.type === key).length}</small>
        </button>)}
      </nav>
      <select className="cm-source-sort" aria-label="排序书源" value={sortBy}
        onChange={e => setSortBy(e.target.value as 'default' | 'score' | 'clarity')}>
        <option value="default">默认排序</option>
        <option value="score">按综合评分</option>
        <option value="clarity">按清晰度</option>
      </select>
      {canEdit && <button className="rd-action" disabled={probing || !sources.some(s => s.enabled)}
        aria-label="检测已启用源" title="检测已启用源" onClick={() => probe.mutate('')}>
        {probing ? <><Loader2 size={16} className="animate-spin" />检测中</> : <><Activity size={16} />检测全部</>}
      </button>}
    </div>
    <details className="cm-source-note">
      <summary>
        <span>{query || kind !== 'all' ? '当前' : ''}已启用 {enabled.length} 个{degraded > 0 && <em> · {degraded} 个已降级</em>}</span>
        检测说明<ChevronDown size={15} />
      </summary>
      <p>搜索在线作品时，关键词会发送给已启用的源。阅读失败时，系统会尝试同一作品的其他来源，只切换到匹配的章节。</p>
      {canEdit && <p>「检测全部」会检测所有已启用的源，不受当前筛选影响。</p>}
      <p>每 12 小时抽检搜索、目录和正文或样图。失败后每小时复测，连续失败两次的源会排到后面，恢复后参与正常排序。</p>
      <p>漫画源按实测分辨率、压缩密度、响应速度与章节完整度评分（清晰度 70 / 稳速 20 / 完整 10），默认优先选用高分源；Komiic 游客共享 300 张/天额度，检测时仅抽检 1 张图。</p>
      <p>支持无 Referer 访问的漫画图床与封面会自动走「省流直连」（0 字节 VPS 图片流量），失败时无缝回退服务端代理；强制校验 Referer 的图床在纯网页下通过服务端转发。</p>
      <p>
        {comicNativeReady
          ? '当前原生客户端已启用本机代理直连，强校验 Referer 的图床（如 Komiic、动漫屋）同样走本机网络，0 字节 VPS 流量。'
          : comicExtReady
            ? `已启用 CineBox 直连扩展 v${ext.version}，强校验 Referer 的图床（如 Komiic、动漫屋）已自动走本机直连（0 字节 VPS 流量，Komiic 额度按本机 IP 独立计算）。`
            : <>安装或更新 <a href={DIRECT_PLAY_EXT_DOWNLOAD_URL} download="cinebox-direct-play-extension.zip">CineBox 直连扩展 v1.0.4</a>（或使用 Android/桌面壳）后，Komiic、动漫屋等强校验 Referer 的图床也可本机直连，0 字节 VPS 流量且 Komiic 额度按本机 IP 计算。</>}
      </p>
    </details>
    {!canEdit && <p>书源由管理员统一管理。</p>}
    {probe.error && <p role="alert">{probe.error.message}</p>}
    {change.error && change.variables.path && <p role="alert">{change.error.message}</p>}
    {list.error && <p role="alert">{list.error.message} <button onClick={() => void list.refetch()}>重试</button></p>}
    {list.isLoading && <div className="cm-empty" role="status"><Loader2 className="animate-spin" />正在读取书源…</div>}
    {list.data && !visible.length && <div className="cm-empty">
      <BookOpen size={34} />
      {sources.length ? <>没有符合条件的书源<button onClick={() => { setKeyword(''); setKind('all'); }}>查看全部</button></>
        : canEdit ? '还没有书源，点击右上角加号导入。' : '还没有书源，请联系管理员添加。'}
    </div>}
    <ul className="cm-source-list">
      {visible.map(s => {
        const checking = s.probing || (probe.isPending && probe.variables === s.id);
        const health = s.enabled && !checking ? s.health : undefined;
        const scoreTier = s.type === 'venera' ? comicScoreTier(health?.score) : undefined;
        const clarity = s.type === 'venera' ? health?.clarity : undefined;
        const scoreTitle = health && typeof health.score === 'number'
          ? `综合 ${health.score}/100（清晰度 ${health.clarityScore ?? 0}/70 · 稳速 ${health.speedScore ?? 0}/20 · 完整 ${health.coverageScore ?? 0}/10）${clarity ? ` · ${clarity.width}×${clarity.height} · ${clarity.format.toUpperCase()} · ${clarity.kbPerMp} KB/MP` : ''}`
          : undefined;
        return <li key={s.id}>
          <i aria-hidden>{s.type === 'venera' ? <PanelsTopLeft /> : <BookOpen />}</i>
          <div className="cm-source-name">
            <b>{s.name}</b>
            <small>{s.type === 'venera' ? '漫画 · Venera' : '小说 · Legado'} · {s.builtin ? '内置' : '导入'}{s.type === 'venera' && health?.directOk === true ? ' · 省流直连' : s.type === 'venera' && health?.directOk === false ? (comicNativeReady ? ' · 本机直连' : comicExtReady ? ' · 插件直连' : ' · 服务端代理') : ''}{s.name === 'Komiic' ? ' · 游客300张/天' : ''}</small>
          </div>
          <div className="cm-source-health">
            <div className="cm-source-status">
              <span data-level={health?.degraded ? 'low' : health?.stage}>
                {!s.enabled ? '已停用' : checking ? '检测中…' : !health ? '尚未检测' :
                  (health.degraded ? '已降级 · ' : '') + stages[health.stage]}
              </span>
              {scoreTier && typeof health?.score === 'number' && (
                <em className="cm-source-score" data-tier={scoreTier} title={scoreTitle}>
                  {health.score}分{clarity ? ` · ${clarity.label}` : ''}
                </em>
              )}
            </div>
            {health && <small>
              {clarity ? `${clarity.width}×${clarity.height} · ${clarity.format.toUpperCase()} · ${clarity.kbPerMp} KB/MP${clarity.pages ? ` · ${clarity.pages}P` : ''} · ` : ''}
              {(health.elapsed / 1000).toFixed(1)} 秒 · {new Date(health.checked).toLocaleString('zh-CN',
              { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
            </small>}
          </div>
          <div className="cm-source-actions">
            {canEdit && !s.builtin && <button className="cm-source-remove" title={'删除' + s.name} aria-label={'删除' + s.name} disabled={change.isPending}
              onClick={() => { if (confirm('删除“' + s.name + '”后，来自该源的作品可能无法继续阅读。')) change.mutate({ path: '/' + s.id, init: { method: 'DELETE' } }); }}><Trash2 size={16} /></button>}
            {canEdit && s.enabled && <button className="cm-source-check" disabled={checking || probe.isPending} aria-label={'检测' + s.name}
              onClick={() => probe.mutate(s.id)}>{checking ? <Loader2 className="animate-spin" size={16} /> : '检测'}</button>}
            <button role="switch" aria-checked={s.enabled} aria-label={s.name} disabled={!canEdit || change.isPending}
              onClick={() => change.mutate({ path: '/' + s.id, init: json('PUT', { enabled: !s.enabled }) })} />
          </div>
        </li>;
      })}
    </ul>
  </div>;
}

export function useOpenReadingBook() {
  const client = useQueryClient();
  const navigate = useNavigate();
  const owner = readerId();
  return useMutation({
    mutationFn: async (key: string): Promise<{
      id?: string; book?: ReadingBook; chapters?: Chapter[]; search?: string; kind?: 'novel' | 'comic';
    }> => (await readingRequest('open/' + key + '?include=book', { method: 'POST' })).json(),
    onSuccess: async ({ id, book, chapters, search, kind }) => {
      if (owner !== readerId()) return;
      if (id) {
        client.removeQueries({ queryKey: ['reading-content', id] });
        const queryKey = ['reading-library', owner];
        if (book?.id === id && chapters?.length) {
          client.setQueryData(['reading-content', id, owner, book.revision, undefined], chapters);
          client.setQueryData<ReadingLibrary>(queryKey, old => old && ({
            ...old, books: [...old.books.filter(b => b.id !== id), book],
          }));
        } else {
          await client.invalidateQueries({ queryKey });
        }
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
