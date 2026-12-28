import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, List, Maximize2, Pause, Play, Settings2, X } from 'lucide-react';
import type { OnlineChapter, ReadingBook, ReadingLibrary, ReadingProgress } from '../../../server/shared/reading';
import type { Chapter } from '../../lib/readingApi';
import { cacheKey, localChapter, readerId, type Download, type LocalChapter } from '../../lib/readingOffline';
import { firstPage, pageOffset } from '../../lib/readerLayout';
import { chapterQuery, pageQuery, useReaderPreload, warmNearEnd } from './readerPreload';
import { useReaderProgress } from './readerProgress';
import { useReaderGestures } from './readerGestures';
import { fonts, loadPrefs, ReaderSettings, type ReaderPrefs } from './ReaderSettings';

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
  go: (index: number, fromEnd?: boolean) => void;
}

interface ChapterProps extends Props {
  immersive: boolean;
  setImmersive: (value: boolean) => void;
  playing: boolean;
  setPlaying: (value: boolean) => void;
}

function ComicPage({ image, blob, url, page, onFail, paged }: {
  blob?: Blob; image?: Chapter['image']; url?: string; page: number; onFail?: () => void; paged: boolean;
}) {
  const element = useRef<HTMLImageElement>(null);
  const [near, setNear] = useState(false);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const remote = useQuery({ ...pageQuery(readerId(), url || ''), enabled: !!url && (paged || near) });
  const stored = remote.data || blob;

  useEffect(() => {
    if (!url || paged || near || !element.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: '250px 0px' });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [url, paged, near]);
  useEffect(() => {
    if (!stored && !image) return;
    let active = true;
    let objectUrl = '';
    const file = stored ? Promise.resolve(stored) : image!();
    file.then(value => {
      if (active) setSrc(objectUrl = URL.createObjectURL(value));
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [image, stored, attempt]);
  useEffect(() => { if (url && remote.error) onFail?.(); }, [url, remote.error]);
  if (failed || (url && remote.error)) return <button className="rd-retry" onClick={() => {
    if (url) void remote.refetch();
    setFailed(false); setAttempt(n => n + 1);
  }}>第 {page} 页加载失败，点击重试</button>;
  return <img ref={element} draggable={false} loading="lazy" src={src || undefined} alt={'第 ' + page + ' 页'}
    onError={() => { setFailed(true); onFail?.(); }} />;
}

export function Reader(props: Props) {
  const [immersive, setImmersive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const endAt = useRef(-1);
  return <ReaderContent key={props.current} {...props}
    initial={props.current === endAt.current ? 1 : props.initial}
    immersive={immersive} setImmersive={setImmersive} playing={playing} setPlaying={setPlaying}
    go={(index, fromEnd) => {
      endAt.current = fromEnd ? index : -1;
      props.go(index);
    }} />;
}

function ReaderContent(props: ChapterProps) {
  const { book, current } = props;
  const client = useQueryClient();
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
  const online = useQuery({
    ...chapterQuery(owner, book.id, chapter, current, prefer, skip),
    enabled: !props.offline && book.format === 'online',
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
  function resetWarmSource() {
    client.removeQueries({ queryKey: ['online-chapter', owner, book.id], type: 'inactive' });
  }
  function fail() {
    if (!data || !book.sources?.some(s => s.id !== data.source && !skip.includes(s.id))) return;
    resetWarmSource();
    setSkip(previous => previous.includes(data.source) ? previous : [...previous, data.source]);
  }
  return <ChapterView {...props} online={data} onFail={fail}
    choose={source => { resetWarmSource(); setSkip([]); setPrefer(source); }} />;
}

function ChapterView({ book, chapters, episode, current, initial, remember, go, online, choose, onFail,
  cached, download, offline, disconnected, immersive, setImmersive, playing, setPlaying }: ChapterProps & {
  online?: OnlineChapter;
  cached?: LocalChapter;
  choose?: (source: string) => void;
  onFail?: () => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const toc = useRef<HTMLDialogElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const comic = book.kind === 'comic';
  const chapter = chapters[current];
  const owner = readerId();
  const key = 'reading:' + owner;
  const [settings, setSettings] = useState(false);
  const [prefs, setPrefs] = useState(() => loadPrefs(key));
  const [zoom, setZoom] = useState(100);
  const [landscape, setLandscape] = useState(() => innerWidth > innerHeight);
  const [columns, setColumns] = useState(1);
  const [short, setShort] = useState(false);
  const { offset, record, percent, failed } = useReaderProgress(owner, book.id, current, chapter.key,
    initial, !!download, disconnected, remember);
  const [page, setPage] = useState(0);
  const paged = (comic ? prefs.comicMode : prefs.novelMode) !== 'scroll';
  const rtl = comic && paged && prefs.rtl;
  const step = comic && landscape && prefs.comicMode === 'spread' ? 2 : 1;
  const archive = book.format === 'cbz' || book.format === 'zip';
  const count = archive ? chapters.length : comic ? cached?.pages?.length ?? online?.pages?.length ?? episode?.pages ?? 1 : columns;
  const available = (i: number) => !!chapters[i] && (!cached || !!download?.sizes[cacheKey(chapters[i], i)]);
  const start = archive ? current - (step === 2 && current % 2 && available(current - 1) ? 1 : 0) : page;
  const pageEnd = step === 2 && start + 1 < count && (!archive || available(start + 1)) ? start + 1 : start;
  const nextIndex = archive && paged ? pageEnd + 1 : current + 1;
  const previousIndex = archive && paged ? (available(start - step) ? start - step : start - 1) : current - 1;
  const canNext = (paged && !archive && pageEnd + 1 < count) || available(nextIndex);
  const canPrevious = (paged && !archive && start > 0) || available(previousIndex);
  const pageText = (start + 1) + (pageEnd > start ? '–' + (pageEnd + 1) : '') + ' / ' + count;
  const label = !comic ? '章' : episode ? '集' : book.format === 'online' ? '话' : '页';
  const urls = online?.pages || (episode && !cached
    ? Array.from({ length: episode.pages }, (_, i) => '/api/reading/pepper/' + current + '/' + i) : []);
  const nearEnd = warmNearEnd(percent / 100, paged ? count - pageEnd - 1 : short ? 0 : Infinity,
    chapters[current + 1], offline || disconnected);
  useReaderPreload(owner, book, chapters, current, offline || disconnected, nearEnd,
    paged && comic ? urls.slice(pageEnd + 1, pageEnd + 1 + step) : []);

  const extraIndex = current === start ? pageEnd : start;
  const extra = useQuery({
    queryKey: ['offline-chapter', owner, book.id, String(extraIndex)],
    queryFn: async () => (await localChapter(owner, book.id, cacheKey(chapters[extraIndex], extraIndex))) ?? null,
    enabled: archive && offline && paged && extraIndex !== current, networkMode: 'always', gcTime: 0, retry: false,
  });

  function change(patch: Partial<ReaderPrefs>) {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    if (patch.comicMode || patch.rtl !== undefined) setZoom(100);
    try { localStorage.setItem(key + ':prefs', JSON.stringify(next)); } catch { /* Private browsing */ }
  }

  const focus = useRef<{ x: number; y: number; fx: number; fy: number } | null>(null);
  function magnify(value: number, x?: number, y?: number) {
    const el = scroll.current!;
    const rect = el.getBoundingClientRect();
    const px = x === undefined ? el.clientWidth / 2 : x - rect.left;
    const py = y === undefined ? el.clientHeight / 2 : y - rect.top;
    focus.current = { x: px, y: py, fx: (el.scrollLeft + px) / el.scrollWidth, fy: (el.scrollTop + py) / el.scrollHeight };
    setZoom(Math.max(100, Math.min(350, Math.round(value))));
  }

  // Keep the reading position through orientation, font and toolbar changes.
  useLayoutEffect(() => {
    const el = scroll.current!;
    function layout() {
      setLandscape(innerWidth > innerHeight);
      const anchor = focus.current;
      focus.current = null;
      if (anchor) {
        el.scrollLeft = el.scrollWidth * anchor.fx - anchor.x;
        el.scrollTop = el.scrollHeight * anchor.fy - anchor.y;
      } else if (paged) {
        const article = paper.current?.querySelector('article');
        const total = article ? Math.max(1, Math.round((article.scrollWidth + 40) / (article.clientWidth + 40))) : count;
        if (article) setColumns(total);
        if (!archive) setPage(firstPage(offset.current, total, step));
      } else {
        const distance = el.scrollHeight - el.clientHeight;
        el.scrollTop = offset.current * distance;
        setShort(distance <= el.clientHeight && (!comic || !!el.querySelector('img')?.naturalWidth));
      }
    }
    layout();
    let height = el.scrollHeight;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (height === el.scrollHeight && width === el.clientWidth) return;
      height = el.scrollHeight;
      width = el.clientWidth;
      layout();
    });
    observer.observe(el);
    const pages = el.querySelector('.rd-pages');
    if (!paged && pages) observer.observe(pages);
    window.addEventListener('resize', layout);
    return () => { observer.disconnect(); window.removeEventListener('resize', layout); };
  }, [paged, step, archive, prefs.size, prefs.font, prefs.spacing, immersive, comic, zoom, count]);

  function turn(delta: number) {
    if (delta > 0 ? !canNext : !canPrevious) return;
    setPlaying(false);
    if (!paged || archive || (delta > 0 ? pageEnd + 1 >= count : page === 0)) {
      go(delta > 0 ? nextIndex : previousIndex, paged && !archive && delta < 0);
      return;
    }
    const next = Math.max(0, page + delta * step);
    if (paper.current && prefs.novelMode === 'flip' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const frame = paper.current;
      frame.querySelector('.rd-leaf')?.remove();
      const leaf = frame.querySelector('article')!.cloneNode(true) as HTMLElement;
      const wrapper = document.createElement('div');
      wrapper.className = 'rd-leaf';
      wrapper.setAttribute('aria-hidden', 'true');
      wrapper.style.transformOrigin = delta > 0 ? 'left' : 'right';
      wrapper.append(leaf);
      frame.append(wrapper);
      const animation = wrapper.animate([
        { transform: 'rotateY(0deg)', filter: 'brightness(1)' },
        { transform: 'rotateY(' + (-delta * 105) + 'deg)', filter: 'brightness(.68)' },
      ], { duration: 390, easing: 'cubic-bezier(.32,.02,.2,1)' });
      animation.onfinish = () => wrapper.remove();
    }
    setPage(next);
    record(pageOffset(next, count));
    setZoom(100);
    scroll.current?.scrollTo(0, 0);
  }

  useReaderGestures(scroll, {
    comic, rtl, zoom, paged, turn, magnify,
    stop: () => setPlaying(false),
    tap: () => { if (settings) setSettings(false); else setImmersive(!immersive); },
  });

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (toc.current?.open || (event.target as HTMLElement)?.closest?.('input,select,textarea')) return;
      if (event.key === 'Escape') { setSettings(false); setImmersive(false); setPlaying(false); return; }
      if (settings || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        turn((event.key === 'ArrowRight') !== rtl ? 1 : -1);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (!playing || comic || paged) return;
    const el = scroll.current!;
    let frame: number;
    let last = performance.now();
    let y = el.scrollTop;
    function tick(now: number) {
      y += prefs.speed * Math.min(100, now - last) / 1000;
      last = now;
      el.scrollTop = y;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) {
        if (available(current + 1)) go(current + 1);
        else setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    }
    function pause() { if (document.hidden) setPlaying(false); }
    frame = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', pause);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', pause); };
  }, [playing, prefs.speed, comic, paged, current, immersive]);

  function draw(i: number) {
    const data = archive && i !== current ? extra.data : cached;
    return <ComicPage key={(urls[i] || '') + i} page={i + 1} paged={paged}
      blob={data?.pages?.[archive ? 0 : i]} url={urls[i]} image={archive && !offline ? chapters[i]?.image : undefined}
      onFail={onFail} />;
  }

  const text = cached?.text || online?.text || chapter.text;
  const article = <article style={{
    fontSize: prefs.size, lineHeight: prefs.spacing, fontFamily: fonts[prefs.font],
    transform: paged ? 'translateX(calc(' + (-page * 100) + '% - ' + (page * 40) + 'px))' : undefined,
  }}>
    <h1>{chapter.title}</h1>
    {text?.split('\n').map((p, i) => <p key={i}>{p}</p>)}
  </article>;
  const credits = <>
    {cached?.source && <p>{cached.source}</p>}
    {(online?.name || cached?.source)?.startsWith('xkcd') && <p>© Randall Munroe · <a href="https://xkcd.com/license.html">CC BY-NC 2.5</a></p>}
    {episode && <p>© David Revoy · <a href={episode.url} target="_blank" rel="noreferrer">Pepper&amp;Carrot</a> · {episode.credit} <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a></p>}
  </>;
  return <section className="rd-reader" data-theme={comic ? 'night' : prefs.theme} data-immersive={immersive || undefined}>
    <header className="safe-top">
      <Link aria-label="返回作品" to={'/reading/book/' + book.id + (cached ? '?offline=1' : '')} replace><ArrowLeft /></Link>
      <div><b>{book.title}</b><span>{cached ? '离线 · ' : ''}{chapter.title}</span></div>
      {!comic && !paged && <button aria-label={playing ? '暂停滚屏' : '自动滚屏'} onClick={() => setPlaying(!playing)}>
        {playing ? <Pause size={18} /> : <Play size={18} />}</button>}
      <button aria-label="沉浸阅读" onClick={() => setImmersive(true)}><Maximize2 size={18} /></button>
      <button onClick={() => {
        setPlaying(false);
        setSettings(false);
        toc.current?.showModal();
        toc.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
      }}><List size={19} />目录</button>
      <button aria-label="阅读设置" aria-expanded={settings} onClick={() => { setPlaying(false); setSettings(!settings); }}><Settings2 /></button>
    </header>
    {online && <div className="rd-current">
      <span>{online.switched ? '已自动换源' : '当前来源'}</span>
      <select aria-label="切换来源" value={online.source} onChange={e => choose?.(e.target.value)}>
        {book.sources?.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}
      </select>
      {online.url && <a href={online.url} target="_blank" rel="noreferrer">原站 ↗</a>}
    </div>}
    {settings && <ReaderSettings prefs={prefs} change={change} comic={comic} zoom={zoom}
      magnify={magnify} close={() => setSettings(false)} />}
    <div className="rd-scroll" ref={scroll} tabIndex={0}
      data-paged={paged || undefined} data-comic={comic || undefined} data-zoomed={zoom > 100 || undefined}
      onWheel={() => setPlaying(false)} onScroll={e => {
        if (paged) return;
        const el = e.currentTarget;
        const distance = el.scrollHeight - el.clientHeight;
        if (distance > 0) record(el.scrollTop / distance);
      }}>
      {comic ? <div className={'rd-pages' + (paged ? ' rd-spread' : '')}
          data-rtl={rtl || undefined} style={{ width: zoom + '%', maxWidth: paged ? undefined : 9 * zoom,
            height: paged ? zoom + '%' : undefined }}>
          {paged ? <>{draw(start)}{pageEnd > start && draw(pageEnd)}</>
            : archive ? draw(current) : Array.from({ length: count }, (_, i) => draw(i))}
          {!paged && credits}
        </div> : paged ? <div className="rd-paper" data-mode={prefs.novelMode} ref={paper}>{article}</div> : article}
      {!paged && <div className="rd-end">{cached && !available(current + 1) ?
        <Link to={'/reading/book/' + book.id + '?offline=1'}>返回离线目录</Link> : current + 1 === chapters.length ?
        <Link to="/reading">已读完，返回书库</Link> :
        <button onClick={() => go(current + 1)}>下一{label}　{chapters[current + 1].title}<ChevronRight size={17} /></button>}</div>}
    </div>
    {comic && paged && <div className="rd-credit">{credits}</div>}
    <footer dir={rtl ? 'rtl' : 'ltr'}>
      <button disabled={!canPrevious} onClick={() => turn(-1)}>
        {rtl ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}上{paged ? '一页' : '一' + label}</button>
      <span dir="ltr">{failed ? '进度未同步' : paged ? pageText + ' 页' : (current + 1) + ' / ' + chapters.length + '　·　' + percent + '%'}</span>
      <button disabled={!canNext} onClick={() => turn(1)}>下{paged ? '一页' : '一' + label}
        {rtl ? <ChevronLeft size={17} /> : <ChevronRight size={17} />}</button>
    </footer>
    <dialog ref={toc} className="rd-toc" onClick={e => { if (e.target === toc.current) toc.current.close(); }}>
      <div><header><b>目录 · {chapters.length} {label}</b><button aria-label="关闭目录" onClick={() => toc.current?.close()}><X /></button></header>
        {chapters.map(({ title }, i) => available(i) && <button key={i} aria-current={current === i ? 'step' : undefined}
          onClick={() => { toc.current?.close(); go(i); }}>{title}</button>)}
      </div>
    </dialog>
  </section>;
}
