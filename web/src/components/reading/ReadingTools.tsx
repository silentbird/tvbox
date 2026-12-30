import { useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Bell,
  BellOff,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download as DownloadIcon,
  HardDrive,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { isRichEbookFormat, type ReadingLibrary, type ReadingBook } from '../../../server/shared/reading';
import { readingRequest, type Chapter } from '../../lib/readingApi';
import { readingDownloadQueue, type ReadingDownloadTaskSnapshot } from '../../lib/readingDownloadQueue';
import { cacheKey, clearDownload, localPosition, readerId, type Download } from '../../lib/readingOffline';
import { BookCover } from './BookCover';
import { BookLink } from './BookOpening';

const bytes = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const size = (entry: Download) => Object.values(entry.sizes).reduce((n, count) => n + count, 0);

function taskPercent(task: ReadingDownloadTaskSnapshot): number {
  if (task.status === 'completed') return 100;
  const ratio = task.progress > 0 ? task.progress : task.total > 0 ? task.completed / task.total : 0;
  return Math.min(100, Math.max(0, Math.round(ratio * 100)));
}

function DownloadQueuePanel({ owner, tasks }: { owner: string; tasks: ReadingDownloadTaskSnapshot[] }) {
  if (!tasks.length) return null;
  const hasFinished = tasks.some(t => t.status === 'completed' || t.status === 'cancelled');
  return (
    <div className="cm-queue" aria-label="后台下载队列">
      <div className="cm-queue-head">
        <b>下载队列 · {tasks.length}</b>
        {hasFinished && (
          <button type="button" onClick={() => readingDownloadQueue.clearFinished(owner)}>
            清除已完成
          </button>
        )}
      </div>
      <div className="cm-queue-list">
        {tasks.map(task => {
          const pct = taskPercent(task);
          const active = task.status === 'downloading' || task.status === 'queued';
          return (
            <div key={task.id} className="cm-queue-item" data-status={task.status}>
              <div className="cm-queue-row">
                {active ? (
                  <Loader2 size={14} className="cm-spin cm-dl-icon" aria-hidden="true" />
                ) : task.status === 'completed' ? (
                  <CheckCircle2 size={14} className="cm-ok cm-dl-icon" aria-hidden="true" />
                ) : task.status === 'error' ? (
                  <AlertCircle size={14} className="cm-err cm-dl-icon" aria-hidden="true" />
                ) : (
                  <Pause size={14} className="cm-dl-icon" aria-hidden="true" />
                )}
                <BookLink className="cm-queue-title" to={'/reading/book/' + task.bookId}>
                  {task.bookTitle}
                </BookLink>
                <span className="cm-queue-meta">
                  {pct}% · {task.completed}/{task.total}
                  {task.bytes > 0 ? ` · ${bytes(task.bytes)}` : ''}
                </span>
                <div className="cm-queue-actions">
                  {active ? (
                    <button
                      type="button"
                      title="暂停"
                      aria-label={`暂停下载《${task.bookTitle}》`}
                      onClick={() => readingDownloadQueue.pause(owner, task.bookId)}
                    >
                      <Pause size={13} />
                    </button>
                  ) : task.status === 'paused' ? (
                    <button
                      type="button"
                      title="继续"
                      aria-label={`继续下载《${task.bookTitle}》`}
                      onClick={() => readingDownloadQueue.resume(owner, task.bookId)}
                    >
                      <Play size={13} />
                    </button>
                  ) : task.status === 'error' ? (
                    <button
                      type="button"
                      title="重试"
                      aria-label={`重试下载《${task.bookTitle}》`}
                      onClick={() => readingDownloadQueue.retry(owner, task.bookId)}
                    >
                      <RotateCcw size={13} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    title={task.status === 'completed' ? '移除记录' : '取消下载'}
                    aria-label={`取消《${task.bookTitle}》下载任务`}
                    onClick={() => readingDownloadQueue.cancel(owner, task.bookId)}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
              <div className="cm-queue-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${Math.max(task.status === 'completed' ? 100 : active ? 8 : 3, pct)}%` }} />
              </div>
              <small className="cm-queue-status">{task.label}</small>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function OfflineList({ items, disconnected, reconnect, embedded = false, externalQuery = '' }: {
  items: Download[]; disconnected: boolean; reconnect?: () => void; embedded?: boolean; externalQuery?: string;
}) {
  const client = useQueryClient();
  const owner = readerId();
  const queueTasks = useSyncExternalStore(
    readingDownloadQueue.subscribe,
    readingDownloadQueue.getSnapshot,
    readingDownloadQueue.getSnapshot,
  ).filter(t => t.owner === owner);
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
    <DownloadQueuePanel owner={owner} tasks={queueTasks} />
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
  const owner = readerId();
  const allTasks = useSyncExternalStore(
    readingDownloadQueue.subscribe,
    readingDownloadQueue.getSnapshot,
    readingDownloadQueue.getSnapshot,
  );
  const task = allTasks.find(t => t.owner === owner && t.bookId === book.id);
  const isRich = isRichEbookFormat(book.format);
  const unit = book.kind === 'novel' ? '章' : book.format === 'online' || book.format === 'pepper' ? '话' : '页';
  const totalChapters = Math.max(chapters.length, book.count, 1);
  const startAt = Math.min(totalChapters, Math.max(1, (library.progress[book.id]?.chapter ?? 0) + 1));
  const defaultEnd = Math.min(totalChapters, startAt + 19);
  const [start, setStart] = useState(startAt);
  const [end, setEnd] = useState(defaultEnd);
  const [open, setOpen] = useState(false);

  const safeStart = Math.min(totalChapters, Math.max(1, Number.isFinite(start) && start > 0 ? Math.floor(start) : 1));
  const safeEnd = Math.min(totalChapters, Math.max(safeStart, Number.isFinite(end) && end > 0 ? Math.floor(end) : safeStart));
  const selectedCount = safeEnd - safeStart + 1;

  let cachedInRange = 0;
  if (!isRich && item) {
    const upper = Math.min(chapters.length, safeEnd);
    for (let i = safeStart - 1; i < upper; i++) {
      if (item.sizes[cacheKey(chapters[i], i)]) cachedInRange++;
    }
  }
  const pendingInRange = Math.max(0, selectedCount - cachedInRange);
  const totalCachedCount = item
    ? Object.keys(item.sizes).filter(k => k !== '__raw__').length
    : 0;

  const busy = task?.status === 'downloading' || task?.status === 'queued';
  const paused = task?.status === 'paused';
  const errored = task?.status === 'error';
  const completed = task?.status === 'completed';
  const percent = task ? taskPercent(task) : 0;

  function enqueueDownload(from = safeStart, to = safeEnd) {
    const clampedStart = Math.min(totalChapters, Math.max(1, Math.floor(from)));
    const clampedEnd = Math.min(totalChapters, Math.max(clampedStart, Math.floor(to)));
    setStart(clampedStart);
    setEnd(clampedEnd);
    setOpen(false);
    readingDownloadQueue.enqueue({
      owner,
      book,
      chapters,
      library,
      startIndex: isRich ? 0 : clampedStart - 1,
      endIndex: isRich ? 0 : clampedEnd - 1,
    });
  }

  const presets: { label: string; from: number; to: number }[] = [];
  const next20End = Math.min(totalChapters, startAt + 19);
  if (next20End < totalChapters || startAt > 1) {
    presets.push({ label: `后 ${next20End - startAt + 1} ${unit}`, from: startAt, to: next20End });
  }
  if (totalChapters - startAt + 1 > 20) {
    const next50End = Math.min(totalChapters, startAt + 49);
    if (next50End > next20End && next50End < totalChapters) {
      presets.push({ label: `后 50 ${unit}`, from: startAt, to: next50End });
    }
  }
  if (startAt > 1 && next20End < totalChapters) {
    presets.push({ label: '剩余全部', from: startAt, to: totalChapters });
  }
  presets.push({ label: '全本', from: 1, to: totalChapters });

  const statusHeading = task?.status === 'queued'
    ? '排队等待缓存'
    : task?.status === 'downloading'
      ? '正在后台缓存'
      : task?.status === 'paused'
        ? '已暂停缓存'
        : task?.status === 'error'
          ? '缓存失败'
          : '缓存已完成';

  return <section className="rd-download">
    <div className="rd-actions">
      {isRich ? (
        <button
          type="button"
          className="rd-action"
          data-downloading={busy || undefined}
          data-completed={completed || undefined}
          disabled={busy}
          onClick={() => enqueueDownload(1, 1)}
        >
          {busy ? <Loader2 size={15} className="cm-spin" /> : completed ? <CheckCircle2 size={15} className="cm-ok" /> : <DownloadIcon size={16} />}
          {busy ? `正在缓存 ${percent}%` : item?.hasRawFile ? '重新缓存整本' : '缓存整本离线阅读'}
        </button>
      ) : (
        <button
          type="button"
          className="rd-action"
          data-downloading={busy || undefined}
          data-completed={completed || undefined}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {busy ? (
            <Loader2 size={15} className="cm-spin" />
          ) : completed ? (
            <CheckCircle2 size={15} className="cm-ok" />
          ) : errored ? (
            <AlertCircle size={15} className="cm-err" />
          ) : (
            <DownloadIcon size={16} />
          )}
          {busy
            ? `缓存中 ${task!.completed}/${task!.total}${percent > 0 ? ` · ${percent}%` : ''}`
            : paused
              ? `已暂停 ${task!.completed}/${task!.total}`
              : errored
                ? '缓存失败'
                : '离线缓存'}
        </button>
      )}
      {item && (
        <Link to="/reading?tab=offline">
          {isRich ? '已整本缓存' : `已缓存 ${totalCachedCount} ${unit}`} · {bytes(size(item))}
        </Link>
      )}
    </div>
    {task && (
      <div className="cm-dl-progress" data-status={task.status}>
        <div className="cm-dl-head">
          <span className="cm-dl-title">
            {busy ? (
              <Loader2 size={14} className="cm-spin cm-dl-icon" aria-hidden="true" />
            ) : completed ? (
              <CheckCircle2 size={14} className="cm-ok cm-dl-icon" aria-hidden="true" />
            ) : errored ? (
              <AlertCircle size={14} className="cm-err cm-dl-icon" aria-hidden="true" />
            ) : (
              <Pause size={14} className="cm-dl-icon" aria-hidden="true" />
            )}
            <b>{statusHeading}</b>
          </span>
          <span className="cm-dl-stats">
            <strong>{percent}%</strong>
            <span>
              {task.completed}/{task.total} {unit}
              {task.bytes > 0 ? ` · ${bytes(task.bytes)}` : ''}
            </span>
          </span>
        </div>
        <div className="cm-queue-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${Math.max(completed ? 100 : busy ? 8 : 3, percent)}%` }} />
        </div>
        <div className="cm-dl-progress-row">
          <p role="status">{task.label}</p>
          <div className="cm-dl-actions">
            {busy && (
              <>
                <button type="button" onClick={() => readingDownloadQueue.pause(owner, book.id)}>
                  <Pause size={12} />暂停
                </button>
                <button type="button" onClick={() => readingDownloadQueue.cancel(owner, book.id)}>
                  <X size={12} />取消
                </button>
              </>
            )}
            {paused && (
              <>
                <button type="button" className="cm-dl-primary-btn" onClick={() => readingDownloadQueue.resume(owner, book.id)}>
                  <Play size={12} />继续
                </button>
                <button type="button" onClick={() => readingDownloadQueue.cancel(owner, book.id)}>
                  <X size={12} />取消
                </button>
              </>
            )}
            {errored && (
              <>
                <button type="button" className="cm-dl-primary-btn" onClick={() => readingDownloadQueue.retry(owner, book.id)}>
                  <RotateCcw size={12} />重试
                </button>
                <button type="button" onClick={() => readingDownloadQueue.cancel(owner, book.id)}>
                  <X size={12} />关闭
                </button>
              </>
            )}
            {completed && (
              <>
                <Link to="/reading?tab=offline">离线书库</Link>
                <button type="button" onClick={() => readingDownloadQueue.cancel(owner, book.id)}>
                  收起
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    )}
    {!isRich && open && <form noValidate onSubmit={e => { e.preventDefault(); enqueueDownload(safeStart, safeEnd); }}>
      <div className="cm-dl-presets" role="group" aria-label="快捷范围">
        {presets.map(preset => {
          const activePreset = safeStart === preset.from && safeEnd === preset.to;
          return (
            <button
              key={preset.label}
              type="button"
              className="cm-dl-preset"
              aria-pressed={activePreset}
              disabled={busy}
              onClick={() => { setStart(preset.from); setEnd(preset.to); }}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
      <div className="rd-actions">
        <label>第 <input aria-label="开始序号" type="number" min={1} max={totalChapters} value={start || ''} disabled={busy}
          onChange={e => { const n = Number(e.target.value); setStart(n); if (n > end) setEnd(n); }} /></label>
        <label>到 <input aria-label="结束序号" type="number" min={1} max={totalChapters} value={end || ''} disabled={busy}
          onChange={e => setEnd(Number(e.target.value))} /> {unit}</label>
        {busy ? (
          <button className="rd-action" type="button" disabled>
            <Loader2 size={14} className="cm-spin" />正在缓存中…
          </button>
        ) : paused ? (
          <button className="rd-action rd-primary" type="button" onClick={() => readingDownloadQueue.resume(owner, book.id)}>
            <Play size={14} />继续缓存
          </button>
        ) : errored ? (
          <button className="rd-action rd-primary" type="button" onClick={() => readingDownloadQueue.retry(owner, book.id)}>
            <RotateCcw size={14} />重试缓存
          </button>
        ) : (
          <button className="rd-action rd-primary" type="submit">
            <DownloadIcon size={14} />
            {pendingInRange > 0 ? `开始缓存 ${pendingInRange} ${unit}` : `重新校验 ${selectedCount} ${unit}`}
          </button>
        )}
      </div>
      <p className="cm-dl-hint">
        {pendingInRange === 0
          ? `已选第 ${safeStart}–${safeEnd} ${unit}均已缓存在本机，可点上方快捷范围缓存后续内容。`
          : cachedInRange > 0
            ? `已选第 ${safeStart}–${safeEnd} ${unit}（${pendingInRange} ${unit}待下载，跳过 ${cachedInRange} ${unit}已缓存），切页后自动后台继续。`
            : `按目录顺序后台缓存第 ${safeStart}–${safeEnd} ${unit}（共 ${selectedCount} ${unit}），切页后继续下载并支持断点续传。`}
      </p>
    </form>}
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
