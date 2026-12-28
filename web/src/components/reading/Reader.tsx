import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, List, Minus, Plus, Settings2, X } from 'lucide-react';
import type { OnlineChapter, ReadingBook, ReadingLibrary, ReadingProgress } from '../../../server/shared/reading';
import { readingRequest, saveReading, type Chapter } from '../../lib/readingApi';
import { cacheKey, localChapter, progressKey, readerId, type Download, type LocalChapter } from '../../lib/readingOffline';

interface Props {
  book: ReadingBook;
  chapters: Chapter[];
  episode?: ReadingLibrary['episodes'][number];
  current: number;
  initial: number;
  offline: boolean;
  disconnected: boolean;
  download?: Download;
  remember: (value: ReadingProgress) => void;
  go: (index: number) => void;
}

function ComicPage({ image, blob: stored, url, page, onFail }: { blob?: Blob; image?: Chapter['image']; url?: string; page: number; onFail?: () => void }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (stored) {
      const url = URL.createObjectURL(stored);
      setSrc(url);
      return () => URL.revokeObjectURL(url);
    }
    if (!image) return;
    let active = true;
    let blob = '';
    image().then(file => {
      if (active) setSrc(blob = URL.createObjectURL(file));
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; if (blob) URL.revokeObjectURL(blob); };
  }, [image, stored, attempt]);
  if (failed) return <button className="rd-retry" onClick={() => {
    setFailed(false); setAttempt(n => n + 1);
  }}>第 {page} 页加载失败，点击重试</button>;
  return <img loading="lazy" src={url || src || undefined} alt={'第 ' + page + ' 页'}
    onError={() => { setFailed(true); onFail?.(); }} />;
}

export function Reader(props: Props) {
  const { book, current } = props;
  const [prefer, setPrefer] = useState('');
  const [skip, setSkip] = useState<string[]>([]);
  const owner = readerId();
  const chapter = props.chapters[current];
  const key = cacheKey(chapter, current);
  const local = useQuery({
    queryKey: ['offline-chapter', owner, book.id, key], enabled: props.offline,
    queryFn: async () => (await localChapter(owner, book.id, key)) ?? null,
    networkMode: 'always', gcTime: 0, retry: false,
  });
  const online = useQuery<OnlineChapter>({
    enabled: !props.offline && book.format === 'online',
    queryKey: ['online-chapter', owner, book.id, key, prefer, skip],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ prefer, skip: skip.join(',') });
      if (chapter.key) params.set('key', chapter.key);
      return (await readingRequest('chapters/' + book.id + '/' + current + '?' + params, { signal })).json();
    },
    gcTime: 0, retry: false,
  });
  if (props.offline) {
    if (!local.data) return <div className="rd-empty">
      {local.isPending ? '正在读取缓存…' : '本机未缓存这一章'}
      <Link to={'/reading/book/' + book.id + '?offline=1'}>返回离线目录</Link>
    </div>;
    return <ChapterView {...props} cached={local.data} />;
  }
  if (book.format === 'online' && !online.data) return <div className="rd-empty">
    {online.error ? online.error.message : skip.length ? '正在切换同章来源…' : '正在读取章节…'}
    {online.error && <button onClick={() => { setSkip([]); setPrefer(''); if (!skip.length && !prefer) void online.refetch(); }}>重新尝试所有源</button>}
    <Link replace to={'/reading/book/' + book.id}>返回目录</Link>
  </div>;
  const data = online.data;
  function fail() {
    if (!data || !book.sources?.some(s => s.id !== data.source && !skip.includes(s.id))) return;
    setSkip(previous => previous.includes(data.source) ? previous : [...previous, data.source]);
  }
  return <ChapterView {...props} online={data} onFail={fail}
    choose={source => { setSkip([]); setPrefer(source); }} />;
}

function ChapterView({ book, chapters, episode, current, initial, remember, go, online, choose, onFail, cached, download, disconnected }: Props & {
  online?: OnlineChapter;
  cached?: LocalChapter;
  choose?: (source: string) => void;
  onFail?: () => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const toc = useRef<HTMLDialogElement>(null);
  const comic = book.kind === 'comic';
  const chapter = chapters[current];
  const [settings, setSettings] = useState(false);
  const [failed, setFailed] = useState(false);
  const [percent, setPercent] = useState(Math.round(initial * 100));
  const owner = readerId();
  const key = 'reading:' + owner;
  const available = (i: number) => !!chapters[i] && (!cached || !!download?.sizes[cacheKey(chapters[i], i)]);
  const [theme, setTheme] = useState(() => localStorage.getItem(key + ':theme') || 'night');
  const [size, setSize] = useState(() => Number(localStorage.getItem(key + ':size')) || 21);
  const [zoom, setZoom] = useState(100);
  const [spacing, setSpacing] = useState(() => Number(localStorage.getItem(key + ':spacing')) || 1.95);
  const offset = useRef(initial);

  useLayoutEffect(() => {
    const el = scroll.current!;
    el.scrollTop = offset.current * (el.scrollHeight - el.clientHeight);
    localStorage.setItem(key + ':theme', theme);
    localStorage.setItem(key + ':size', String(size));
    localStorage.setItem(key + ':spacing', String(spacing));
  }, [key, size, spacing, theme, zoom]);

  useEffect(() => {
    const el = scroll.current!;
    let timer: number;
    let last = -1;
    let moved = false;
    let active = true;
    function sync() {
      clearTimeout(timer);
      if (offset.current === last) return;
      last = offset.current;
      const position = { chapter: current, offset: last, key: chapter.key };
      const progress = { ...position, updated: Date.now() };
      if (download) {
        try { localStorage.setItem(progressKey(owner, book.id), JSON.stringify({ ...progress, pending: disconnected })); }
        catch { if (active) setFailed(true); }
      }
      if (disconnected) return;
      saveReading(book.id, position).then(confirmed => {
        remember(confirmed);
        if (active) setFailed(false);
      }).catch(() => {
        last = -1;
        if (download && active) {
          try { localStorage.setItem(progressKey(owner, book.id), JSON.stringify({ ...progress, pending: true })); }
          catch { /* The sync warning remains visible. */ }
        }
        if (active) setFailed(true);
      });
    }
    function onScroll() {
      moved = true;
      const distance = el.scrollHeight - el.clientHeight;
      offset.current = distance <= 0 ? 0 : Math.max(0, Math.min(1, el.scrollTop / distance));
      setPercent(Math.round(offset.current * 100));
      clearTimeout(timer);
      timer = window.setTimeout(sync, 450);
    }
    function onHide() { if (document.hidden) sync(); }
    function onKey(event: KeyboardEvent) {
      if (toc.current?.open || event.target instanceof HTMLInputElement) return;
      if (event.key === 'ArrowRight' && available(current + 1)) go(current + 1);
      if (event.key === 'ArrowLeft' && available(current - 1)) go(current - 1);
      if (event.key === 'Escape') setSettings(false);
    }
    timer = window.setTimeout(sync, 100);
    // 图片加载后实际高度会变化，沿用当前阅读比例。
    const pages = el.querySelector('.rd-pages');
    const resize = pages && new ResizeObserver(() => {
      el.scrollTop = offset.current * (el.scrollHeight - el.clientHeight);
    });
    if (pages) resize?.observe(pages);
    el.addEventListener('scroll', onScroll);
    window.addEventListener('pagehide', sync);
    document.addEventListener('visibilitychange', onHide);
    document.addEventListener('keydown', onKey);
    return () => {
      active = false;
      clearTimeout(timer);
      if (moved) sync();
      resize?.disconnect();
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', sync);
      document.removeEventListener('visibilitychange', onHide);
      document.removeEventListener('keydown', onKey);
    };
  }, [book.id, current, chapters.length, disconnected]);

  const label = !comic ? '章' : episode ? '集' : book.format === 'online' ? '话' : '页';
  const end = current + 1 === chapters.length;
  return <section className="rd-reader" data-theme={comic ? 'night' : theme}>
    <header className="safe-top">
      <Link aria-label="返回作品" to={'/reading/book/' + book.id + (cached ? '?offline=1' : '')} replace><ArrowLeft /></Link>
      <div><b>{book.title}</b><span>{cached ? '离线 · ' : ''}{chapter.title}</span></div>
      <button onClick={() => {
        setSettings(false);
        toc.current?.showModal();
        toc.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
      }}><List size={19} />目录</button>
      <button aria-label="阅读设置" aria-expanded={settings} onClick={() => setSettings(!settings)}><Settings2 /></button>
    </header>
    {online && <div className="rd-current">
      <span>{online.switched ? '已自动换源' : '当前来源'}</span>
      <select aria-label="切换来源" value={online.source} onChange={e => choose?.(e.target.value)}>
        {book.sources?.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}
      </select>
      {online.url && <a href={online.url} target="_blank" rel="noreferrer">原站 ↗</a>}
    </div>}
    {settings && <div className="rd-settings">
      {comic ? <label>缩放 {zoom}%<input type="range" min="80" max="200" step="10" value={zoom} onChange={e => setZoom(+e.target.value)} /></label> : <>
        <div>字号<button aria-label="减小字号" onClick={() => setSize(Math.max(15, size - 1))}><Minus size={17} /></button>{size}
          <button aria-label="增大字号" onClick={() => setSize(Math.min(36, size + 1))}><Plus size={17} /></button></div>
        <label>行距<input type="range" min="1.4" max="2.6" step="0.05" value={spacing} onChange={e => setSpacing(+e.target.value)} /></label>
        <div>{[['night','夜间'], ['paper','纸张'], ['green','青绿'], ['black','纯黑']].map(([id, name]) =>
          <button key={id} aria-pressed={theme === id} onClick={() => setTheme(id)}>{name}</button>)}</div>
      </>}
    </div>}
    <div className="rd-scroll" ref={scroll} tabIndex={0} onClick={() => setSettings(false)}>
      {comic ? <div className="rd-pages" style={{ width: zoom + '%', maxWidth: 9 * zoom }}>
        {cached?.pages ? cached.pages.map((blob, i) =>
          <ComicPage key={i} blob={blob} page={i + 1} />) : online?.pages ? online.pages.map((url, i) =>
          <ComicPage key={url} page={i + 1} url={url} onFail={onFail} />) : episode ? Array.from({ length: episode.pages }, (_, page) =>
          <ComicPage key={page} page={page + 1} url={'/api/reading/pepper/' + current + '/' + page} />)
          : <ComicPage page={current + 1} image={chapter.image} />}
        {cached?.source && <p>{cached.source}</p>}
        {(online?.name || cached?.source)?.startsWith('xkcd') && <p>© Randall Munroe · <a href="https://xkcd.com/license.html">CC BY-NC 2.5</a></p>}
        {episode && <p>© David Revoy · <a href={episode.url} target="_blank" rel="noreferrer">Pepper&amp;Carrot</a> · {episode.credit} <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a></p>}
      </div> : <article style={{ fontSize: size, lineHeight: spacing }}>
        <h1>{chapter.title}</h1>
        {(cached?.text || online?.text || chapter.text)?.split('\n').map((p, i) => <p key={i}>{p}</p>)}
      </article>}
      <div className="rd-end">{cached && !available(current + 1) ?
        <Link to={'/reading/book/' + book.id + '?offline=1'}>返回离线目录</Link> : end ? <Link to="/reading">已读完，返回书库</Link> :
        <button onClick={() => go(current + 1)}>下一{label}　{chapters[current + 1].title}<ChevronRight size={17} /></button>}</div>
    </div>
    <footer>
      <button disabled={!available(current - 1)} onClick={() => go(current - 1)}><ChevronLeft size={17} />上一{label}</button>
      <span>{failed ? '进度未同步' : (current + 1) + ' / ' + chapters.length + '　·　' + percent + '%'}</span>
      <button disabled={!available(current + 1)} onClick={() => go(current + 1)}>下一{label}<ChevronRight size={17} /></button>
    </footer>
    <dialog ref={toc} className="rd-toc" onClick={e => { if (e.target === toc.current) toc.current.close(); }}>
      <div><header><b>目录 · {chapters.length} {label}</b><button aria-label="关闭目录" onClick={() => toc.current?.close()}><X /></button></header>
        {chapters.map(({ title }, i) => available(i) && <button key={i} aria-current={current === i ? 'step' : undefined}
          onClick={() => { toc.current?.close(); go(i); }}>{title}</button>)}
      </div>
    </dialog>
  </section>;
}
