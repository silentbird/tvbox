import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Download as DownloadIcon, RefreshCw, Trash2, X } from 'lucide-react';
import { isRichEbookFormat, type ReadingLibrary, type ReadingBook } from '../../../server/shared/reading';
import { readingRequest, type Chapter } from '../../lib/readingApi';
import { clearDownload, downloadRange, localPosition, readerId, type Download } from '../../lib/readingOffline';

const bytes = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const size = (entry: Download) => Object.values(entry.sizes).reduce((n, count) => n + count, 0);

export function OfflineList({ items, disconnected }: { items: Download[]; disconnected: boolean }) {
  const client = useQueryClient();
  const owner = readerId();
  const remove = useMutation({
    mutationFn: (id: string) => clearDownload(owner, id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['downloads', owner] }),
  });
  return <section className="rd-sources">
    <h2>离线书库 <span>{items.length} 部 · {bytes(items.reduce((n, item) => n + size(item), 0))}</span></h2>
    <p>{disconnected ? '当前未联网，可阅读本机已缓存的章节。' : '缓存在当前浏览器中，清除网站数据会移除下载。'}</p>
    {remove.error && <p role="alert">{remove.error.message}</p>}
    {items.map(entry => {
      const { book, sizes, chapters } = entry;
      const position = localPosition(owner, book.id, entry) || entry.progress;
      const isRich = isRichEbookFormat(book.format);
      const count = chapters.filter(c => sizes[c.key]).length;
      const index = isRich
        ? (position?.chapter ?? 0)
        : (position && sizes[chapters[position.chapter]?.key] ? position.chapter : chapters.findIndex(c => sizes[c.key]));
      return <div key={book.id} className="rd-source">
        <div>
          <Link to={'/reading/book/' + book.id + '?offline=1'}><b>{book.title}</b></Link>
          <span>{isRich ? '整本已缓存（含插图排版）' : `${count} / ${book.count} ${book.kind === 'novel' ? '章' : book.format === 'pepper' ? '集' : book.format === 'online' ? '话' : '页'}`} · {bytes(size(entry))}</span>
        </div>
        <Link className="rd-action" to={'/reading/read/' + book.id + '/' + index + '?offline=1'}>阅读</Link>
        <button title="删除缓存" className="rd-action" disabled={remove.isPending} onClick={() => {
          if (confirm('移除《' + book.title + '》的本机缓存？不会删除服务器上的书籍。')) remove.mutate(book.id);
        }}><Trash2 size={16} /></button>
      </div>;
    })}
    {!items.length && <div className="rd-empty">还没有离线内容。联网时打开作品，选择「离线缓存」即可下载。</div>}
  </section>;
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
    {book && !!follow?.unread.length && <Link className="rd-new" to={'/reading/read/' + book.id + '/' + follow.unread[0]}>
      阅读更新 · 第 {follow.unread[0] + 1} {book.kind === 'novel' ? '章' : '话'}
    </Link>}
    {(message || action.error) && <p role="status">{action.error?.message || message}</p>}
  </div>;
}
