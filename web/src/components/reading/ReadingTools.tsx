import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, ChevronLeft, ChevronRight, Download as DownloadIcon, HardDrive, RefreshCw, Search, Trash2, WifiOff, X } from 'lucide-react';
import { isRichEbookFormat, type ReadingLibrary, type ReadingBook } from '../../../server/shared/reading';
import { readingRequest, type Chapter } from '../../lib/readingApi';
import { clearDownload, downloadRange, localPosition, readerId, type Download } from '../../lib/readingOffline';
import { BookCover } from './BookCover';
import { BookLink } from './BookOpening';

const bytes = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const size = (entry: Download) => Object.values(entry.sizes).reduce((n, count) => n + count, 0);

export function OfflineList({ items, disconnected, reconnect, embedded = false, externalQuery = '' }: {
  items: Download[]; disconnected: boolean; reconnect?: () => void; embedded?: boolean; externalQuery?: string;
}) {
  const client = useQueryClient();
  const owner = readerId();
  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const query = (embedded ? externalQuery : search)?.trim().toLowerCase();
  const visible = items.filter(({ book }) => (kind === 'all' || kind === book.kind) &&
    (!query || [book.title, book.author].some(s => s.toLowerCase().includes(query))));
  const remove = useMutation({
    networkMode: 'always',
    mutationFn: (id: string) => clearDownload(owner, id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['downloads', owner] }),
  });
  const body = <>
    {!embedded && <div className="cm-heading">
      {!disconnected && <Link className="cm-round" aria-label="返回阅读" to="/reading"><ChevronLeft /></Link>}
      <h1>离线书库</h1>
      {!!items.length && <button className="cm-round" aria-label="搜索离线书库" aria-expanded={search !== null}
        onClick={() => setSearch(search === null ? '' : null)}><Search /></button>}
      {disconnected && reconnect && <button className="cm-round" aria-label="重新连接" title="重新连接" onClick={reconnect}><RefreshCw /></button>}
    </div>}
    {!embedded && !!items.length && search !== null && <div className="cm-search" role="search">
      <input autoFocus type="search" aria-label="搜索本机缓存" placeholder="搜索书名或作者" value={search}
        onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setSearch(null); }} />
      <button onClick={() => setSearch(null)}>取消</button>
    </div>}
    {!!items.length && (embedded ? (
      <div className="rd-subtools">
        <div className="rd-subfilters" role="group" aria-label="离线筛选">
          {[['all', '全部'], ['novel', '小说'], ['comic', '漫画']].map(([key, label]) =>
            <button type="button" key={key} aria-pressed={kind === key} onClick={() => setKind(key)}>{label}</button>)}
        </div>
        <button type="button" className="rd-subaction" aria-pressed={managing} onClick={() => setManaging(!managing)}>
          {managing ? '完成' : '管理'}
        </button>
      </div>
    ) : (
      <div className="cm-tools">
        <nav aria-label="离线分类">
          {[['all', '全部'], ['novel', '小说'], ['comic', '漫画']].map(([key, label]) =>
            <button key={key} aria-pressed={kind === key} onClick={() => setKind(key)}>{label}</button>)}
        </nav>
        <button className="cm-manage" aria-pressed={managing} onClick={() => setManaging(!managing)}>{managing ? '完成' : '管理'}</button>
      </div>
    ))}
    <div className="cm-storage">
      {disconnected ? <WifiOff size={16} /> : <HardDrive size={16} />}
      {disconnected ? '当前离线' : '本机缓存'} · {items.length} 部 · {bytes(items.reduce((n, item) => n + size(item), 0))}
    </div>
    {remove.error && <p role="alert">{remove.error.message}</p>}
    {!!visible.length && <div className="cm-rack"><div className="cm-shelves">{visible.map(entry => {
      const { book, sizes, chapters } = entry;
      const position = localPosition(owner, book.id, entry) || entry.progress;
      const isRich = isRichEbookFormat(book.format);
      const unit = book.kind === 'novel' ? '章' : book.format === 'pepper' ? '集' : book.format === 'online' ? '话' : '页';
      const count = chapters.filter(c => sizes[c.key]).length;
      const index = isRich
        ? (entry.hasRawFile ? Math.max(0, position?.chapter ?? 0) : -1)
        : (position && sizes[chapters[position.chapter]?.key] ? position.chapter : chapters.findIndex(c => sizes[c.key]));
      const label = position?.chapter === index ? '继续阅读' : '开始阅读';
      return <div key={book.id} className="cm-slot">
        <BookLink to={'/reading/book/' + book.id + '?offline=1'} aria-label={book.title} title={book.title}>
          <BookCover book={book} />
          <b>{book.title}</b>
        </BookLink>
        <small>{managing ? bytes(size(entry)) : isRich && entry.hasRawFile ? '整本已缓存' : count + ' / ' + book.count + ' ' + unit}</small>
        {managing ? <button title="删除缓存" aria-label={'删除《' + book.title + '》的缓存'} disabled={remove.isPending}
          onClick={() => {
            if (confirm('移除《' + book.title + '》的本机缓存？不会删除服务器上的书籍。')) remove.mutate(book.id);
          }}><Trash2 size={13} />删除缓存</button>
          : index >= 0 && <BookLink className="cm-resume" aria-label={label + '《' + book.title + '》'}
            to={'/reading/read/' + book.id + '/' + index + '?offline=1'}>{label}<ChevronRight size={13} /></BookLink>}
      </div>;
    })}</div></div>}
    {!items.length ? <div className="cm-empty">
      <DownloadIcon size={34} />
      还没有离线内容。联网时打开作品，选择「离线缓存」即可下载。
      {!disconnected && <Link to="/reading">浏览精选 <ChevronRight size={16} /></Link>}
    </div> : !visible.length ? <div className="cm-empty">
      {query ? '没有找到匹配的缓存。' : '此分类还没有离线内容。'}
      {!embedded && <button onClick={() => { setKind('all'); setSearch(null); }}>查看全部</button>}
      {embedded && kind !== 'all' && <button type="button" onClick={() => setKind('all')}>查看全部</button>}
    </div> : <p className="cm-import-note">缓存在当前浏览器中，清除网站数据会移除下载。</p>}
  </>;

  if (embedded) return <div className="rd-tab-panel cm-offline">{body}</div>;
  return <section className="rd-home pv-width cm-room cm-library cm-offline">{body}</section>;
}

export function DownloadPanel({ book, chapters, library, item }: {
  book: ReadingBook; chapters: Chapter[]; library: ReadingLibrary; item?: Download;
}) {
  const client = useQueryClient();
  const owner = readerId();
  const startAt = (library.progress[book.id]?.chapter ?? 0) + 1;
  const [start, setStart] = useState(startAt);
  const [end, setEnd] = useState(startAt);
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  async function download() {
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setStatus('准备离线阅读…');
    try {
      await downloadRange(owner, book, chapters, library, start - 1, end - 1, controller.signal, setStatus);
      setStatus('已缓存到本机');
    } catch (error) {
      setStatus(controller.signal.aborted ? '已停止，已完成的章节会保留' :
        error instanceof DOMException && error.name === 'QuotaExceededError' ? '本机空间不足，请先清理缓存' :
          (error as Error).message || '下载失败，请重试');
    } finally {
      await client.invalidateQueries({ queryKey: ['downloads', owner] });
      abort.current = null;
      setBusy(false);
    }
  }

  const isRich = isRichEbookFormat(book.format);
  const unit = book.kind === 'novel' ? '章' : book.format === 'online' || book.format === 'pepper' ? '话' : '页';
  return <section className="rd-download">
    <div className="rd-actions">
      {isRich ? (
        <button className="rd-action" disabled={busy} onClick={() => void download()}>
          <DownloadIcon size={16} />{busy ? '正在缓存…' : item?.hasRawFile ? '重新缓存整本' : '缓存整本离线阅读'}
        </button>
      ) : (
        <button className="rd-action" onClick={() => setOpen(!open)} aria-expanded={open}>
          <DownloadIcon size={16} />离线缓存</button>
      )}
      {item && <Link to="/reading?tab=offline">{isRich ? '已整本缓存' : `已缓存 ${Object.keys(item.sizes).length} ${unit}`} · {bytes(size(item))}</Link>}
    </div>
    {!isRich && open && <form onSubmit={e => { e.preventDefault(); void download(); }}>
      <div className="rd-actions">
        <label>第 <input aria-label="开始序号" type="number" min={1} max={book.count} value={start || ''} required disabled={busy}
          onChange={e => { const n = Number(e.target.value); setStart(n); setEnd(Math.max(n, end)); }} /></label>
        <label>到 <input aria-label="结束序号" type="number" min={start || 1} max={book.count} value={end || ''} required disabled={busy}
          onChange={e => setEnd(Number(e.target.value))} /> {unit}</label>
        <button type="button" className="rd-action" disabled={busy} onClick={() => { setStart(1); setEnd(book.count); }}>全部</button>
        {busy ? <button className="rd-action" type="button" onClick={() => abort.current?.abort()}><X size={14} />停止</button>
          : <button className="rd-action rd-primary" type="submit">开始缓存</button>}
      </div>
      <p>按目录顺序下载，自动跳过已缓存的章节。下载期间请留在本页。</p>
    </form>}
    {status && <p role="status">{status}</p>}
  </section>;
}

export function FollowControls({ book, library, refresh }: {
  book?: ReadingBook; library: ReadingLibrary; refresh: () => Promise<void>;
}) {
  const follow = book && library.follows[book.id];
  const count = Object.values(library.follows).filter(f => f.enabled).length;
  const [message, setMessage] = useState('');
  const action = useMutation({
    mutationFn: async (kind: 'check' | 'toggle' | 'seen') => {
      setMessage('');
      if (kind === 'check') {
        const result: ReadingLibrary['follows'] = await (await readingRequest('updates' +
          (book ? '?id=' + encodeURIComponent(book.id) : ''), { method: 'POST' })).json();
        const failures = Object.entries(result).filter(([id, f]) => f.enabled && f.failed && (!book || book.id === id));
        setMessage(failures.length ? failures.length + ' 部检查失败，已保留原目录' : '目录检查完成');
      } else {
        await readingRequest('follow/' + book!.id, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(kind === 'seen' ? { seen: true } : { enabled: !follow?.enabled }),
        });
      }
    },
    onSuccess: refresh,
  });
  if (book && !follow) return <p>加入书架后自动追更，发现新章节会在书架提示。</p>;
  return <div className="rd-follow">
    <div className="rd-actions">
      {follow ? <button className="rd-action" aria-pressed={follow.enabled} disabled={action.isPending}
        onClick={() => action.mutate('toggle')}>{follow.enabled ? <Bell size={15} /> : <BellOff size={15} />}
        {follow.enabled ? '自动追更中' : '开启自动追更'}</button> : <b>自动追更 · {count} 部</b>}
      {(follow?.enabled || (!book && count > 0)) && <button className="rd-action" disabled={action.isPending} onClick={() => action.mutate('check')}>
        <RefreshCw size={15} className={action.isPending ? 'animate-spin' : ''} />检查更新</button>}
      {!!follow?.unread.length && <button disabled={action.isPending} onClick={() => action.mutate('seen')}>清除 {follow.unread.length} 条更新提示</button>}
    </div>
    {(!book || follow?.enabled) && <p>每 6 小时检查在线目录。{follow?.checked ? '上次检查 ' + new Date(follow.checked).toLocaleString() : ''}
      {follow?.failed ? ' · 检查失败，已保留原目录' : ''}</p>}
    {book && !!follow?.unread.length && <BookLink className="rd-new" to={'/reading/read/' + book.id + '/' + follow.unread[0]}>
      阅读更新 · 第 {follow.unread[0] + 1} {book.kind === 'novel' ? '章' : '话'}
    </BookLink>}
    {(message || action.error) && <p role="status">{action.error?.message || message}</p>}
  </div>;
}
