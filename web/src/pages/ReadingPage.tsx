import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, BookOpen, Check, Plus, SlidersHorizontal, Trash2, Upload } from 'lucide-react';
import { useOnlineStatus } from '../lib/mobile';
import { cacheKey, clearDownload, downloads, localPosition, localRawFile, readerId, syncPositions, type Download } from '../lib/readingOffline';
import { DownloadPanel, FollowControls, OfflineList } from '../components/reading/ReadingTools';
import { getBookBlob, getChapters, getLibrary, importBook, readingRequest, saveReading } from '../lib/readingApi';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { isRichEbookFormat, type ReaderPrefsData, type ReadingBook as Book, type ReadingLibrary as Library, type ReadingProgress } from '../../server/shared/reading';
import { ReadingChart } from '../components/reading/ReadingChart';
import { OnlineResults, ReadingSources } from '../components/reading/ReadingSources';
import { Reader } from '../components/reading/Reader';
import { loadPrefs } from '../components/reading/readerPrefs';
import '../preview/reading.css';

const FoliateReader = lazy(() => import('../components/reading/FoliateReader').then(m => ({ default: m.FoliateReader })));

const bookPath = (id: string) => '/reading/book/' + id;
const readPath = (id: string, chapter = 0) => '/reading/read/' + id + '/' + chapter;
const edition = (book: Book) => book.format === 'online' ? (book.kind === 'novel' ? '在线小说' : '在线漫画') : book.format === 'classic' ? '古典小说' : book.format === 'pepper' ? '奇幻漫画' : book.format.toUpperCase();
const unit = (book: Book) => book.kind === 'novel' ? '章' : book.format === 'pepper' ? '集' : book.format === 'online' ? '话' : '页';

function Cover({ book }: { book: Book }) {
  const [failed, setFailed] = useState('');
  if (book.hasCover && failed !== book.id && navigator.onLine) return <img className="rd-cover" alt="" loading="lazy"
    src={'/api/reading/covers/' + book.id} onError={() => setFailed(book.id)} />;
  if (book.format === 'pepper') return <img className="rd-cover" alt="" src="/reading/cover1.jpg" />;
  return <div aria-hidden className="rd-cover" data-book={book.id}>
    <strong>{book.title.length > 6 ? book.title.slice(0, 5) + '…' : book.title}</strong>
    <small>{book.format === 'classic' ? book.author.split(' · ')[0] : edition(book)}</small>
  </div>;
}

function BookGrid({ books, library }: { books: Book[]; library: Library }) {
  return <div className="rd-grid">{books.map(book => {
    const progress = library.progress[book.id];
    return <Link key={book.id} to={bookPath(book.id)}>
      <Cover book={book} />
      <b>{!!library.follows[book.id]?.unread.length && <small>更新 {library.follows[book.id].unread.length}</small>}{book.sources && !library.follows[book.id]?.unread.length && <small>在线</small>}{book.title}</b>
      <span>{progress
        ? (typeof progress.fraction === 'number'
          ? '已读 ' + Math.round(progress.fraction * 100) + '%'
          : '读至第 ' + (progress.chapter + 1) + ' ' + unit(book))
        : book.author || edition(book)}</span>
    </Link>;
  })}</div>;
}

function Discovery({ library, refresh, items }: { library: Library; refresh: () => Promise<void>; items: Download[] }) {
  const [params] = useSearchParams();
  const tab = params.get('tab') || 'discover';
  const keyword = params.get('q')?.trim() || '';
  const q = keyword.toLowerCase();
  const navigate = useNavigate();
  const client = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => importBook(file, loadPrefs('reading:' + readerId(), library.prefs).txtRule),
    onSuccess: async ({ id, chapters }) => {
      client.setQueryData(['reading-content', id, undefined, undefined], chapters);
      await refresh();
      navigate(bookPath(id));
    },
  });
  const { books, shelf, progress, episodes } = library;
  const results = books.filter(book =>
    (tab !== 'discover' || q || book.format === 'classic') &&
    (!q || [book.title, book.author, edition(book)].some(s => s.toLowerCase().includes(q))) &&
    (tab === 'shelf' ? shelf.includes(book.id) : tab === 'discover' || tab === book.kind));
  if (tab === 'shelf') results.sort((a,b) =>
    (library.follows[b.id]?.unread.length ?? 0) - (library.follows[a.id]?.unread.length ?? 0));
  const recent = books.filter(b => progress[b.id]).sort((a, b) => progress[b.id].updated - progress[a.id].updated);
  const updated = books.filter(b => library.follows[b.id]?.unread.length)
    .sort((a, b) => library.follows[b.id].checked - library.follows[a.id].checked);
  const picks = books.filter(b => b.format === 'classic' || b.format === 'pepper');
  const featured = recent[0] || picks[Math.floor(Date.now() / 86400000) % picks.length];
  const resume = progress[featured.id];
  const home = !q && tab === 'discover';
  const comics = !q && (home || tab === 'comic');
  const episodeMatches = episodes.map((e, index) => ({ ...e, index })).filter(e => e.title.includes(q));
  const visible = comics ? results.filter(b => b.format !== 'pepper' && (!home || b.kind === 'novel')) : results;
  return <div className="rd-home pv-width">
    <div className="rd-toolbar">
      <nav aria-label="阅读分类">{[['discover','精选'], ['novel','小说'], ['comic','漫画'], ['shelf','书架'], ['offline','离线']].map(([key, label]) =>
        <Link key={key} aria-current={!q && tab === key ? 'page' : undefined}
          to={key === 'discover' ? '/reading' : '/reading?tab=' + key}>{label}{key === 'shelf' && Object.values(library.follows).some(f => f.unread.length > 0) &&
          <i className="rd-dot" aria-label="有更新" />}</Link>)}</nav>
      <Link className="rd-action rd-config" title="书源管理" aria-label="书源管理" aria-current={tab === 'sources' ? 'page' : undefined}
        to="/reading?tab=sources"><SlidersHorizontal size={16} /><span>书源</span></Link>
      <button className="rd-action" disabled={upload.isPending} title="导入到个人书库 · 单本最大 50 MB"
        onClick={() => picker.current?.click()}><Upload size={16} />{upload.isPending ? '导入中' : '导入'}</button>
      <input ref={picker} hidden type="file" accept=".epub,.mobi,.azw3,.kf8,.fb2,.txt,.cbz,.zip" onChange={e => {
        const file = e.target.files?.[0];
        if (file) upload.mutate(file);
        e.target.value = '';
      }} />
    </div>
    {tab === 'offline' && <OfflineList items={items} disconnected={false} />}
    {tab === 'sources' && <ReadingSources />}
    {upload.error && <p role="alert">{upload.error.message}</p>}
    {home && <>
      <div className="rd-feature">
        <div>
          <span>{resume ? '继续阅读' : '今日荐读'}　/　{featured.author || edition(featured)}</span>
          <h1>{featured.title}</h1>
          <p>{resume
            ? (typeof resume.fraction === 'number'
              ? '全书已读 ' + Math.round(resume.fraction * 100) + '%'
              : '第 ' + (resume.chapter + 1) + ' ' + unit(featured) + ' · 已读 ' + Math.round(resume.offset * 100) + '%')
            : featured.description}</p>
          <div className="rd-actions">
            <Link className="rd-action rd-primary" to={readPath(featured.id, resume?.chapter)}><BookOpen size={17} />{resume ? '接着读' : '开始阅读'}</Link>
            <Link className="rd-action" to={bookPath(featured.id)}>查看目录</Link>
          </div>
        </div>
        <Link to={bookPath(featured.id)} aria-label={featured.title}><Cover book={featured} /></Link>
      </div>
      {recent.length > 1 && <div className="rd-recent">
        <span>最近阅读</span>
        {recent.slice(1, 7).map(b => <Link key={b.id} to={readPath(b.id, progress[b.id].chapter)}>
          {b.title} <span>第 {progress[b.id].chapter + 1} {unit(b)}</span>
        </Link>)}
      </div>}
    </>}
    {home && updated.length > 0 && <>
      <h2>书架更新 <Link to="/reading?tab=shelf">查看书架 <ArrowRight size={15} /></Link></h2>
      <div className="rd-updates">
        {updated.slice(0, 6).map(b => <Link key={b.id} to={readPath(b.id, library.follows[b.id].unread[0])}>
          <b>{b.title}</b><span>{library.follows[b.id].unread.length} {unit(b)}更新</span>
        </Link>)}
      </div>
    </>}
    {home && <div className="rd-boards">
      <ReadingChart kind="novel" preview />
      <ReadingChart kind="comic" preview />
    </div>}
    {!q && (tab === 'novel' || tab === 'comic') && <ReadingChart kind={tab} key={tab} />}
    {q && visible.length > 0 && <h2>书库中的“{keyword}”</h2>}
    {tab === 'shelf' && <><h2>我的书架</h2><FollowControls library={library} refresh={refresh} /><p>支持导入 EPUB、MOBI、AZW3、KF8、FB2、TXT 电子书与 CBZ、ZIP 漫画，保留插图、封面与原书排版，保存在当前账号下（单本限 50 MB，共 256 MB）。</p></>}
    {!q && visible.length > 0 && tab !== 'shelf' && <h2>{home ? '经典小说' : tab === 'novel' ? '书库 · 小说' : '书库 · 漫画'}
      {home && <Link to="/reading?tab=novel">全部小说 <ArrowRight size={15} /></Link>}</h2>}
    {visible.length > 0 && <BookGrid books={home ? visible.slice(0, 6) : visible} library={library} />}
    {comics && <>
      <h2>小辣椒与萝卜头 <Link to={bookPath('pepper')}>全部 {episodes.length} 集 <ArrowRight size={15} /></Link></h2>
      <div className="rd-episodes">{[0, 6, 12, 18, 24, 30, 36].map(i =>
        <Link key={i} to={readPath('pepper', i)}><img src={'/reading/cover' + (i + 1) + '.jpg'} alt="" />
          <b>{episodes[i].title}</b></Link>)}</div>
      <p>© David Revoy · <a href="https://www.peppercarrot.com/cn/webcomics/peppercarrot.html" target="_blank" rel="noreferrer">Pepper&amp;Carrot</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a></p>
    </>}
    {q && episodeMatches.length > 0 && <><h2>小辣椒与萝卜头</h2><div className="rd-index">
      {episodeMatches.map(e => <Link key={e.index} to={readPath('pepper', e.index)}>{e.title}</Link>)}
    </div></>}
    {q && <OnlineResults key={keyword} query={keyword} />}
    {!visible.length && !comics && !q && tab === 'shelf' &&
      <div className="rd-empty">书架还是空的，打开喜欢的作品就能加入书架。<Link to="/reading">浏览精选</Link></div>}
  </div>;
}

export function ReadingPage({ cold = false }: { cold?: boolean }) {
  const { id, chapter } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const connected = useOnlineStatus();
  const owner = readerId();
  const queryKey = ['reading-library', owner];
  const library = useQuery({
    queryKey, queryFn: async () => syncPositions(owner, await getLibrary()), enabled: !cold && connected,
    refetchOnWindowFocus: chapter === undefined, refetchInterval: chapter === undefined ? 60000 : false,
  });
  const local = useQuery({
    queryKey: ['downloads', owner], queryFn: () => downloads(owner), networkMode: 'always', retry: false,
  });
  const items = local.data ?? [];
  const item = items.find(d => d.book.id === id);
  const disconnected = cold || !connected || !!library.error && !library.data;
  const offline = disconnected || params.has('offline');
  const data = library.data;
  const book = offline ? item?.book : data?.books.find(b => b.id === id);
  useDocumentTitle(book?.title || '阅读');
  const txtRule = loadPrefs('reading:' + owner, data?.prefs).txtRule;
  const content = useQuery({
    queryKey: ['reading-content', id, book?.revision, book?.format === 'txt' ? txtRule : undefined],
    enabled: !offline && !!book, staleTime: Infinity, gcTime: 60000,
    queryFn: () => getChapters(book!, data!, book?.format === 'txt' ? txtRule : undefined), retry: false,
  });
  const refresh = () => client.invalidateQueries({ queryKey });
  const onPrefsSynced = useCallback((prefs: Partial<ReaderPrefsData>) => {
    client.setQueryData<Library>(queryKey, old => old ? { ...old, prefs: { ...old.prefs, ...prefs } } : old);
  }, [client, owner]);
  const handleApplyTxtRule = useCallback(async (rule: string) => {
    if (!id || !book || book.format !== 'txt') return;
    try {
      const blob = offline ? await localRawFile(owner, id) : await getBookBlob(id);
      if (!blob) return;
      const { parseFile } = await import('../lib/readingFile');
      const { chapters: nextChapters } = await parseFile(blob, 'txt', rule);
      if (nextChapters.length) {
        client.setQueryData(['reading-content', id, book.revision, rule], nextChapters);
        navigate(readPath(id, 0) + (offline ? '?offline=1' : ''), { replace: true });
      }
    } catch { /* ignore invalid custom regex */ }
  }, [id, book, offline, owner, client, navigate]);
  const saved = !!id && data?.shelf.includes(id);
  const change = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove) await readingRequest('books/' + id, { method: 'DELETE' });
      else await saveReading(id!, { saved: !saved });
      return remove;
    },
    onSuccess: async remove => {
      if (remove) {
        if (item) {
          await clearDownload(owner, id!);
          await local.refetch();
        }
        navigate('/reading?tab=shelf', { replace: true });
        client.removeQueries({ queryKey: ['reading-content', id] });
      }
      await refresh();
    },
  });
  function remember(position: ReadingProgress) {
    if (!id) return;
    client.setQueryData<Library>(queryKey, old => {
      if (!old) return old;
      const entry = old.follows[id];
      const follows = entry?.unread.includes(position.chapter) ? {
        ...old.follows, [id]: { ...entry, unread: entry.unread.filter(i => i !== position.chapter) },
      } : old.follows;
      return { ...old, follows, progress: { ...old.progress, [id]: position } };
    });
  }
  if (!offline && content.error) return <div className="rd-empty" role="alert">
    {content.error.message}
    <button onClick={() => void content.refetch()}>重新加载</button>
    <Link to="/reading">返回阅读</Link>
  </div>;
  if (local.error && (offline || params.get('tab') === 'offline')) return <div className="rd-empty" role="alert">
    无法打开离线书库，请检查浏览器是否允许网站存储。<button onClick={() => void local.refetch()}>重试</button>
  </div>;
  if (offline && local.isPending) return <div className="rd-empty">正在打开离线书库…</div>;
  if (disconnected && !id) return <div className="rd-home pv-width">
    <OfflineList items={items} disconnected />
    {connected && <button className="rd-action" onClick={() => location.reload()}>重新连接</button>}
  </div>;
  if (!data && !offline) return <div className="rd-empty">正在打开书库…</div>;
  if (!id && data) return <Discovery library={data} refresh={refresh} items={items} />;
  const back = offline ? '/reading?tab=offline' : '/reading';
  if (!book || !id) return <div className="rd-empty">{offline ? '本机尚未缓存这本书' : '未找到这本书'}<Link to={back}>返回阅读</Link></div>;
  const chapters = offline ? item?.chapters : content.data;
  const richEbook = isRichEbookFormat(book.format);
  const available = (index: number) => richEbook
    ? (!offline || !!item?.hasRawFile)
    : (!!chapters?.[index] && !!item?.sizes[cacheKey(chapters[index], index)]);
  const progress = offline ? localPosition(owner, id, item) || item?.progress : data?.progress[id];
  const resume = offline && !richEbook && !available(progress?.chapter ?? 0)
    ? chapters?.findIndex((_, i) => available(i)) : progress?.chapter;
  const current = Number(chapter);
  const path = (n: number) => readPath(id, n) + (offline ? '?offline=1' : '');
  const follow = data?.follows[id];
  if (chapter !== undefined && richEbook) {
    return <Suspense fallback={<div className="rd-empty">正在启动电子书引擎…</div>}>
      <FoliateReader key={id}
        book={book} chapters={chapters || []}
        current={Number.isFinite(current) ? current : 0}
        initial={progress?.chapter === current ? progress.offset : 0}
        initialAnchor={progress?.anchor}
        initialFraction={progress?.fraction}
        savedChapter={progress?.chapter}
        offline={offline} download={item} disconnected={disconnected}
        serverPrefs={data?.prefs} onPrefsSynced={onPrefsSynced}
        remember={remember} />
    </Suspense>;
  }
  if (chapter !== undefined && chapters?.[current]) return <Reader key={id}
    book={book} chapters={chapters} episode={book.format === 'pepper' ? (offline ? item?.episodes : data?.episodes)?.[current] : undefined}
    offline={offline} download={item} disconnected={disconnected}
    serverPrefs={data?.prefs} onPrefsSynced={onPrefsSynced}
    onApplyTxtRule={book.format === 'txt' ? handleApplyTxtRule : undefined}
    current={current} initial={progress?.chapter === current ? progress.offset : 0}
    initialAnchor={progress?.chapter === current ? progress.anchor : undefined}
    remember={remember}
    go={n => navigate(path(n), { replace: true })}
    replaceChapterUrl={n => window.history.replaceState(window.history.state, '', path(n))} />;
  return <div className="rd-home pv-width">
    <Link className="rd-back" to={back}><ArrowLeft size={18} />{offline ? '离线书库' : '阅读'}</Link>
    <div className="rd-detail">
      <Cover book={book} />
      <div>
        <span>{edition(book)}　·　{book.count} {unit(book)}</span>
        <h1>{book.title}</h1>
        <p>{book.author}</p>
        {book.sources && <p>可选来源　{book.sources.map(s => s.name).join(' · ')}</p>}
        <p>{book.description}</p>
        <div className="rd-actions">
          <Link className="rd-action rd-primary" to={path(resume ?? 0)}>
            <BookOpen size={17} />{progress ? '继续阅读' : '开始阅读'}</Link>
          {!offline && <button className="rd-action" disabled={change.isPending} onClick={() => change.mutate(false)}>
            {saved ? <Check size={17} /> : <Plus size={17} />}{saved ? '已在书架' : '加入书架'}</button>}
          {!offline && !['classic','pepper'].includes(book.format) && <button className="rd-action" title={book.sources ? '移除在线作品' : '删除导入文件'} disabled={change.isPending}
            onClick={() => { if (confirm('确定从当前账号删除《' + book.title + '》和阅读进度？')) change.mutate(true); }}><Trash2 size={17} /></button>}
        </div>
        {offline && connected && !cold && <Link className="rd-back" to={bookPath(id)}>查看在线目录</Link>}
        {change.error && <p role="alert">{change.error.message}</p>}
      </div>
    </div>
    {!offline && data && chapters && <DownloadPanel key={id} book={book} chapters={chapters} library={data} item={item} />}
    {!offline && data && book.format === 'online' && <FollowControls key={id} book={book} library={data} refresh={refresh} />}
    <h2>目录 {progress && <span>{typeof progress.fraction === 'number'
      ? `已读 ${Math.round(progress.fraction * 100)}%`
      : `读至第 ${progress.chapter + 1} ${unit(book)}`}</span>}</h2>
    {!chapters ? <p>正在读取目录…</p> : <div className="rd-index">
      {chapters.map((c, i) => offline && !available(i) ? null : <Link key={i} aria-current={progress?.chapter === i ? 'step' : undefined}
        style={c.level ? { paddingLeft: 4 + Math.min(3, c.level) * 14 } : undefined}
        to={path(i)}>
          {!offline && follow?.unread.includes(i) && <small>新</small>}
          {!offline && available(i) && <small>已缓存</small>}{c.title}</Link>)}
    </div>}
    {book.format === 'classic' && <p>简体整理自 <a href="https://github.com/xp44mm/hanchuancaolu" target="_blank" rel="noreferrer">漢川草廬</a></p>}
    {book.format === 'pepper' && <p>© David Revoy · <a href="https://www.peppercarrot.com/cn/webcomics/peppercarrot.html">Pepper&amp;Carrot</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></p>}
  </div>;
}
