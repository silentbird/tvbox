import '../preview/reading.css';
import '../preview/book-library.css';
import '../preview/book-detail.css';
import '../preview/reader-controls.css';
import '../preview/page-turn.css';
import '../preview/reading-offline.css';
import '../preview/reading-sources.css';
import '../preview/book-opening.css';
import { Activity, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Dices } from 'lucide-react';
import { useOnlineStatus } from '../lib/mobile';
import { clientCache, swrClientFetch } from '../lib/clientCache';
import { setNativeSwipeBackEnabled } from '../lib/nativeShellBridge';
import { readingDownloadQueue } from '../lib/readingDownloadQueue';
import { cacheKey, clearDownload, downloads, ebookFileQuery, localPosition, localRawFile, readerId, syncPositions, type Download } from '../lib/readingOffline';
import { OfflineList } from '../components/reading/ReadingTools';
import { getBookBlob, getChapters, getLibrary, importBook, readingRequest, saveReading, type Chapter } from '../lib/readingApi';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { isRichEbookFormat, type ReaderPrefsData, type ReadingBook as Book, type ReadingChart as ChartData, type ReadingLibrary as Library, type ReadingProgress, type ReadingSource } from '../../server/shared/reading';
import { BookDetail } from '../components/reading/BookDetail';
import { BookLink, BookOpening } from '../components/reading/BookOpening';
import { BookHeader, BookLibrary, BookShelf, ShelfPreload } from '../components/reading/BookLibrary';
import {
  ReadingChartShelf,
  ReadingGenreShelf,
  ReadingHeroCarousel,
  ReadingRandomPickBanner,
  ReadingResumeShelf,
  useReadingChartQuery,
} from '../components/reading/ReadingShowcase';
import { OnlineResults, ReadingSources } from '../components/reading/ReadingSources';
import { Reader } from '../components/reading/Reader';
import { openingQuery } from '../components/reading/readerPreload';
import { shouldSkipBackgroundIdlePrefetch } from '../lib/routePrefetch';
import { loadPrefs } from '../components/reading/readerPrefs';

const FoliateReader = lazy(() => import('../components/reading/FoliateReader').then(m => ({ default: m.FoliateReader })));

const bookPath = (id: string) => '/reading/book/' + id;
const readPath = (id: string, chapter = 0) => '/reading/read/' + id + '/' + chapter;
const edition = (book: Book) => book.format === 'online' ? (book.kind === 'novel' ? '在线小说' : '在线漫画') : book.format === 'classic' ? '古典小说' : book.format === 'pepper' ? '奇幻漫画' : book.format.toUpperCase();
const unit = (book: Book) => book.kind === 'novel' ? '章' : book.format === 'pepper' ? '集' : book.format === 'online' ? '话' : '页';

type PortalTab = 'discover' | 'novel' | 'comic' | 'shelf' | 'offline';

function Discovery({ library, offlineItems, refresh }: { library: Library; offlineItems: Download[]; refresh: () => Promise<void> }) {
  const [params] = useSearchParams();
  const rawTab = params.get('tab') || 'discover';
  const tab: PortalTab = rawTab === 'novel' || rawTab === 'comic' || rawTab === 'shelf' || rawTab === 'offline' ? rawTab : 'discover';
  const keyword = params.get('q')?.trim() || '';
  const q = keyword.toLowerCase();
  const navigate = useNavigate();
  const client = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => importBook(file, loadPrefs('reading:' + readerId(), library.prefs).txtRule),
    onSuccess: async ({ id, chapters }) => {
      client.setQueryData(['reading-content', id, readerId(), undefined, undefined], chapters);
      await refresh();
      navigate(bookPath(id));
    },
  });
  const { books, shelf, progress } = library;
  const results = tab === 'discover' && q ? books.filter(book =>
    [book.title, book.author, edition(book)].some(s => s.toLowerCase().includes(q))) : [];
  const recent = books.filter(b => progress[b.id]).sort((a, b) => progress[b.id].updated - progress[a.id].updated);
  const updated = books.filter(b => library.follows[b.id]?.unread.length)
    .sort((a, b) => library.follows[b.id].checked - library.follows[a.id].checked);
  const featured = recent[0] ?? books.find(b => shelf.includes(b.id)) ?? books[0];
  const home = !q && tab === 'discover';
  const [visitedTabs, setVisitedTabs] = useState<PortalTab[]>(() => [tab]);
  if (!visitedTabs.includes(tab)) setVisitedTabs([...visitedTabs, tab]);

  const sourcesQuery = useQuery<ReadingSource[]>({
    queryKey: ['reading-sources'],
    queryFn: async () => (await readingRequest('sources')).json(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const enabledSourceCount = sourcesQuery.data?.filter(s => s.enabled).length ?? 0;

  const novelHot = useReadingChartQuery('novel', 'hot', home);
  const fanqieHot = useReadingChartQuery('novel', 'fanqie_hot', home);
  const baoziHot = useReadingChartQuery('comic', 'baozi_hot', home);
  const kuaikanHot = useReadingChartQuery('comic', 'hot', home);
  const mkzhanHot = useReadingChartQuery('comic', 'mkzhan_hot', home);

  const [randomPick, setRandomPick] = useState<{ item: ChartData['items'][number]; kind: Book['kind']; sourceLabel: string } | null>(null);
  const pickRandom = () => {
    const novelPool = [
      ...(novelHot.data?.items ?? []).map(item => ({ item, kind: 'novel' as const, sourceLabel: novelHot.data!.label })),
      ...(fanqieHot.data?.items ?? []).map(item => ({ item, kind: 'novel' as const, sourceLabel: fanqieHot.data!.label })),
    ];
    const comicPool = [
      ...(baoziHot.data?.items ?? []).map(item => ({ item, kind: 'comic' as const, sourceLabel: baoziHot.data!.label })),
      ...(kuaikanHot.data?.items ?? []).map(item => ({ item, kind: 'comic' as const, sourceLabel: kuaikanHot.data!.label })),
      ...(mkzhanHot.data?.items ?? []).map(item => ({ item, kind: 'comic' as const, sourceLabel: mkzhanHot.data!.label })),
    ];
    const pools = tab === 'novel' && novelPool.length ? novelPool
      : tab === 'comic' && comicPool.length ? comicPool
        : [...novelPool, ...comicPool];
    if (!pools.length) return;
    const filtered = randomPick && pools.length > 1 ? pools.filter(p => p.item.key !== randomPick.item.key) : pools;
    setRandomPick(filtered[Math.floor(Math.random() * filtered.length)]);
  };

  const portalNovelItems = [
    ...(novelHot.data?.items ?? []),
    ...(fanqieHot.data?.items ?? []),
  ];
  const portalComicItems = [
    ...(baoziHot.data?.items ?? []),
    ...(kuaikanHot.data?.items ?? []),
    ...(mkzhanHot.data?.items ?? []),
  ];

  const novelFiles = '.epub,.mobi,.azw3,.kf8,.fb2,.txt';
  const comicFiles = '.cbz,.zip';
  const accept = tab === 'comic' ? comicFiles : tab === 'novel' ? novelFiles : novelFiles + ',' + comicFiles;
  const fileInput = <input ref={picker} hidden type="file" accept={accept} onChange={e => {
    const file = e.target.files?.[0];
    if (file) upload.mutate(file);
    e.target.value = '';
  }} />;
  const onImport = () => picker.current?.click();
  const headerHome = tab === 'discover' ? '/reading' : '/reading?tab=' + tab;
  const searchPlaceholder = tab === 'novel' ? '搜索书名、作者或在线小说'
    : tab === 'comic' ? '搜索书名、作者或在线漫画'
      : tab === 'offline' ? '搜索本机离线缓存'
        : '搜索书名或作者';
  const importLabel = tab === 'novel' ? '导入小说' : tab === 'comic' ? '导入漫画' : '导入书籍';
  const importTitle = tab === 'novel' ? '导入小说 · EPUB、MOBI、AZW3、KF8、FB2 或 TXT，最大 50 MB'
    : tab === 'comic' ? '导入漫画 · CBZ 或 ZIP，最大 50 MB'
      : '导入书籍 · 单本最大 50 MB';
  const canPickRandom = portalNovelItems.length > 0 || portalComicItems.length > 0;
  const categories = <nav aria-label="阅读分类">
    {[['discover', '精选'], ['novel', '小说'], ['comic', '漫画'], ['shelf', '书架'], ['offline', '离线']].map(([key, label]) =>
      <Link key={key} aria-current={!q && tab === key ? 'page' : undefined}
        to={key === 'discover' ? '/reading' : '/reading?tab=' + key}>
        {label}{key === 'shelf' && updated.length > 0 && <i className="rd-dot" aria-label="有更新" />}
      </Link>)}
  </nav>;

  return <div className="rd-home pv-width cm-room cm-library rd-portal">
    {fileInput}
    <BookHeader title="阅读" home={headerHome} showBack={false} keyword={keyword} searchLabel="搜索阅读" placeholder={searchPlaceholder}
      importLabel={importLabel} importTitle={importTitle} sourceCount={enabledSourceCount}
      onImport={onImport} importing={upload.isPending} />
    {!q && <div className="cm-tools">
      {categories}
      {canPickRandom &&
        <button type="button" className="cm-round" aria-label="随便挑一本" title="从热门榜单随机推荐一本" onClick={pickRandom}>
          <Dices />
        </button>}
    </div>}
    {upload.error && <p role="alert">{upload.error.message}</p>}
    {randomPick && !q && (
      <ReadingRandomPickBanner
        pick={randomPick}
        onReroll={pickRandom}
        onClose={() => setRandomPick(null)}
      />
    )}
    {visitedTabs.includes('discover') && (
      <Activity mode={tab === 'discover' && home ? 'visible' : 'hidden'}>
        <div className="rd-tab-panel">
          {featured && !randomPick && <ShelfPreload book={featured} library={library} />}
          {!randomPick && (
            <ReadingHeroCarousel
              featured={featured}
              library={library}
              novelHot={novelHot.data}
              fanqieHot={fanqieHot.data}
              baoziHot={baoziHot.data}
              kuaikanHot={kuaikanHot.data}
              mkzhanHot={mkzhanHot.data}
            />
          )}
          <ReadingResumeShelf recent={recent.slice(randomPick ? 0 : 1, 13)} library={library} onRefresh={refresh} />
          {updated.length > 0 && (
            <section className="rd-updates-section" aria-label="书架更新">
              <div className="pv-shelf-title">
                <h2><Link to="/reading?tab=shelf&list=updates">书架更新<ArrowRight size={16} /></Link></h2>
              </div>
              <div className="rd-updates">
                {updated.slice(0, 8).map(b => (
                  <BookLink key={b.id} to={readPath(b.id, library.follows[b.id].unread[0])}>
                    <b>{b.title}</b><span>{library.follows[b.id].unread.length} {unit(b)}更新</span>
                  </BookLink>
                ))}
              </div>
            </section>
          )}
          <ReadingChartShelf kind="novel" filter="hot" title="起点月票榜" sourceTag="起点中文网" eager showRank />
          <ReadingChartShelf kind="novel" filter="fanqie_hot" title="番茄小说精选" sourceTag="番茄小说" eager showRank />
          <ReadingChartShelf kind="comic" filter="baozi_hot" title="全站热漫" sourceTag="包子漫画 · 热门" eager showRank />
          <ReadingChartShelf kind="comic" filter="hot" title="人气国漫" sourceTag="快看 · 人气榜" eager showRank />
          <ReadingGenreShelf novelItems={portalNovelItems} comicItems={portalComicItems} />
          <ReadingChartShelf kind="novel" filter="zongheng_hot" title="纵横月票榜" sourceTag="纵横中文网" showRank />
          <ReadingChartShelf kind="novel" filter="faloo_hot" title="飞卢热门榜" sourceTag="飞卢小说网" showRank />
          <ReadingChartShelf kind="comic" filter="mkzhan_hot" title="漫客栈热榜" sourceTag="漫客栈 · 国漫" />
          <ReadingChartShelf kind="novel" filter="finished" title="完结小说佳作" sourceTag="QQ 阅读" />
          <ReadingChartShelf kind="comic" filter="finished" title="完结漫画佳作" sourceTag="快看漫画" />
          <ReadingChartShelf kind="novel" filter="qq_female" title="QQ 阅读 · 女生热榜" sourceTag="QQ 阅读" />
          <ReadingChartShelf kind="novel" filter="new" title="起点新书速递" sourceTag="起点 · 新书榜" />
          <ReadingChartShelf kind="comic" filter="baozi_dayup" title="漫画今日更新" sourceTag="包子漫画 · 日更" />
        </div>
      </Activity>
    )}
    {tab === 'discover' && q && results.length > 0 && <>
      <h2>书库中的“{keyword}”</h2>
      <BookShelf books={results} library={library} onRefresh={refresh} />
    </>}
    {tab === 'discover' && q && (
      <OnlineResults
        key={keyword}
        query={keyword}
        kind="all"
        onChangeKind={next => navigate(
          next === 'all'
            ? '/reading?q=' + encodeURIComponent(keyword)
            : '/reading?tab=' + next + '&q=' + encodeURIComponent(keyword),
        )}
      />
    )}
    {(['novel', 'comic', 'shelf'] as const).map(kind => visitedTabs.includes(kind) ? (
      <Activity key={kind} mode={tab === kind ? 'visible' : 'hidden'}>
        <BookLibrary embedded active={tab === kind} kind={kind} library={library} refresh={refresh}
          onImport={onImport} importing={upload.isPending} error={upload.error?.message} />
      </Activity>
    ) : null)}
    {visitedTabs.includes('offline') && (
      <Activity mode={tab === 'offline' ? 'visible' : 'hidden'}>
        <OfflineList embedded items={offlineItems} disconnected={false} externalQuery={tab === 'offline' ? keyword : ''} />
      </Activity>
    )}
  </div>;
}

export function ReadingPage({ cold = false }: { cold?: boolean }) {
  const { id, chapter } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const connected = useOnlineStatus();
  const owner = readerId();
  const onlineId = id && /^net-[a-f0-9]{24}$/.test(id) ? id : undefined;
  const queryKey = ['reading-library', owner];
  const cachedLibrary = clientCache.peek<Library>('reading-meta', 'library', 24 * 3600_000, owner);
  const library = useQuery({
    queryKey, enabled: !cold && connected,
    initialData: cachedLibrary?.data,
    initialDataUpdatedAt: cachedLibrary?.savedAt,
    queryFn: async () => {
      const open = !params.has('offline') && !client.getQueryData(queryKey) ? onlineId : undefined;
      try {
        const { directory, ...data } = await getLibrary(open);
        if (open && directory && owner === readerId()) {
          const book = data.books.find(b => b.id === open);
          if (book) {
            client.setQueryData(['reading-content', open, owner, book.revision, undefined], directory);
            void clientCache.write('reading-meta', `toc:${open}:${book.revision ?? 0}`, directory, { owner });
          }
        }
        const synced = await syncPositions(owner, data);
        void clientCache.write('reading-meta', 'library', synced, { owner });
        return synced;
      } catch (err) {
        const fallback = await clientCache.read<Library>('reading-meta', 'library', { owner, allowExpired: true });
        if (fallback) return fallback.data;
        throw err;
      }
    },
    refetchOnWindowFocus: chapter === undefined, refetchInterval: chapter === undefined ? 60000 : false,
  });
  const local = useQuery({
    queryKey: ['downloads', owner], queryFn: () => downloads(owner), networkMode: 'always', retry: false,
  });
  useEffect(() => readingDownloadQueue.onDownloadsChanged(changedOwner => {
    if (changedOwner === owner) {
      void client.invalidateQueries({ queryKey: ['downloads', owner] });
    }
  }), [client, owner]);
  const items = local.data ?? [];
  const item = items.find(d => d.book.id === id);
  const disconnected = cold || !connected || !!library.error && !library.data;
  const offline = disconnected || params.has('offline');
  const data = library.data;
  const book = offline ? item?.book : data?.books.find(b => b.id === id);
  const tab = params.get('tab');
  const isReadingView = chapter !== undefined;
  useEffect(() => {
    if (!isReadingView) return;
    setNativeSwipeBackEnabled(false);
    return () => {
      setNativeSwipeBackEnabled(true);
    };
  }, [isReadingView]);
  const titles: Record<string, string> = { comic: '漫画书库', novel: '小说书库', shelf: '我的书架', offline: '离线书库', sources: '书源管理' };
  useDocumentTitle(book?.title || (disconnected ? '离线书库' : titles[tab || '']) || '阅读');
  const txtRule = loadPrefs('reading:' + owner, data?.prefs).txtRule;
  const richEbook = !!book && isRichEbookFormat(book.format);
  const tocCacheable = !!book && (book.format === 'online' || book.format === 'classic');
  const tocCacheKey = book ? `toc:${book.id}:${book.revision ?? 0}` : '';
  const cachedToc = tocCacheable
    ? clientCache.peek<Chapter[]>('reading-meta', tocCacheKey, 24 * 3600_000, owner)
    : undefined;
  const content = useQuery({
    queryKey: ['reading-content', id, owner, book?.revision, book?.format === 'txt' ? txtRule : undefined],
    enabled: !offline && !!book && (chapter === undefined || !richEbook),
    initialData: cachedToc?.data,
    initialDataUpdatedAt: cachedToc?.savedAt,
    staleTime: Infinity, gcTime: 60000,
    queryFn: () => {
      const load = () => getChapters(book!, data!, book?.format === 'txt' ? txtRule : undefined,
        richEbook ? client.fetchQuery(ebookFileQuery(owner, book!.id, false)) : undefined);
      return tocCacheable
        ? swrClientFetch('reading-meta', tocCacheKey, load, { owner, ttlMs: 24 * 3600_000 })
        : load();
    },
    retry: false,
  });
  // 直达阅读页时，正文与书库并行；详情页等续读位置明确后再与目录并行。
  const openingIndex = chapter === undefined ? book && (data?.progress[book.id]?.chapter ?? 0) : Number(chapter);
  useEffect(() => {
    if (!onlineId || offline || !content.isPending || openingIndex === undefined ||
        !Number.isInteger(openingIndex) || openingIndex < 0 || openingIndex >= 20000 ||
        document.hidden || shouldSkipBackgroundIdlePrefetch()) return;
    void client.prefetchQuery(openingQuery(owner, onlineId, openingIndex));
  }, [client, owner, onlineId, openingIndex, offline, content.isPending]);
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
        client.setQueryData(['reading-content', id, owner, book.revision, rule], nextChapters);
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
        if (id) {
          void clientCache.removeByPrefix('reading-auto', `ch:${id}:`, owner);
          void clientCache.removeByPrefix('reading-auto', `img:${id}:`, owner);
          void clientCache.removeByPrefix('reading-meta', `toc:${id}:`, owner);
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
  if (!offline && content.error) return <BookOpening book={chapter !== undefined ? book : undefined}
    status="正在读取目录" error={content.error.message} retry={() => void content.refetch()} retryLabel="重新加载" />;
  const showStandaloneOffline = !id && disconnected;
  if (local.error && (offline || showStandaloneOffline)) return <BookOpening offline status="正在打开离线书库"
    error="无法打开离线书库，请检查浏览器是否允许网站存储。" retry={() => void local.refetch()} />;
  if ((offline || showStandaloneOffline) && local.isPending) return <BookOpening offline status="正在打开离线书库" />;
  if (showStandaloneOffline) return <OfflineList items={items} disconnected={disconnected}
    reconnect={connected ? () => location.reload() : undefined} />;
  if (!id && tab === 'sources') return <ReadingSources />;
  if (!data && !offline) return <BookOpening status="正在打开书库" />;
  if (!id && data) return <Discovery library={data} offlineItems={items} refresh={refresh} />;
  if (!book || !id) return <BookOpening offline={offline} status="正在打开书籍"
    error={offline ? '本机尚未缓存这本书' : '未找到这本书'} />;
  const chapters = offline ? item?.chapters : content.data;
  const available = (index: number) => richEbook
    ? (!offline || !!item?.hasRawFile)
    : (!!chapters?.[index] && !!item?.sizes[cacheKey(chapters[index], index)]);
  const progress = offline ? localPosition(owner, id, item) || item?.progress : data?.progress[id];
  const resume = offline && !richEbook && !available(progress?.chapter ?? 0)
    ? chapters?.findIndex((_, i) => available(i)) : progress?.chapter;
  const current = Number(chapter);
  const path = (n: number) => readPath(id, n) + (offline ? '?offline=1' : '');
  if (chapter !== undefined && richEbook) {
    return <Suspense fallback={<BookOpening book={book} offline={offline} status="正在打开电子书" />}>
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
  if (chapter !== undefined && !offline && !chapters) {
    return <BookOpening book={book} status="正在读取目录" />;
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
  return <div className="rd-home pv-width cm-room cm-detail-room">
    <BookDetail key={id} book={book} chapters={chapters} progress={progress} resume={resume}
      offline={offline} available={available} path={path} library={data} item={item} refresh={refresh}
      saved={!!saved} pending={change.isPending} onChange={remove => change.mutate(remove)} error={change.error?.message}
      canGoOnline={connected && !cold} />
  </div>;
}
