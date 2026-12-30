import { Activity, useEffect, useRef, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BookOpen, ChevronLeft, ChevronRight, LayoutGrid, LibraryBig, Loader2, Plus, Search, SlidersHorizontal } from 'lucide-react';
import type { ReadingBook, ReadingLibrary } from '../../../server/shared/reading';
import { BookCover } from './BookCover';
import { useBookContextMenu } from './BookContextMenu';
import { BookLink } from './BookOpening';
import { ReadingChart } from './ReadingChart';
import { OnlineResults } from './ReadingSources';
import { FollowControls } from './ReadingTools';
import { getChapters } from '../../lib/readingApi';
import { readerId } from '../../lib/readingOffline';
import { ReaderPreload, usePreloadAllowed } from './readerPreload';

const bookUnit = (book: ReadingBook) => book.kind === 'novel' ? '章' : book.format === 'pepper' ? '集' : book.format === 'online' ? '话' : '页';

// 只预读一个候选，跳过需要整本传输的导入文件。
export function ShelfPreload({ book, library }: { book: ReadingBook; library: ReadingLibrary }) {
  const allowed = usePreloadAllowed();
  const queries = allowed && (book.format === 'online' || book.format === 'pepper' || book.format === 'classic') ? [{
    queryKey: ['reading-content', book.id, readerId(), book.revision, undefined],
    queryFn: () => getChapters(book, library),
    staleTime: Infinity, gcTime: 60000, retry: false,
  }] : [];
  const [toc] = useQueries({ queries });
  if (!toc?.data || book.format === 'classic') return null;
  const progress = library.progress[book.id];
  const index = progress?.chapter ?? 0;
  return <ReaderPreload book={book} chapter={toc.data[index]} index={index} offset={progress?.offset} />;
}

export function BookShelf({ books, library, spines = false, featured = false, onRefresh }: {
  books: ReadingBook[]; library: ReadingLibrary; spines?: boolean; featured?: boolean; onRefresh?: () => Promise<void>;
}) {
  const hover = useRef<number | undefined>(undefined);
  const [selected, setSelected] = useState<string>();
  const { bindBook, menuNode } = useBookContextMenu(library, onRefresh);
  useEffect(() => () => clearTimeout(hover.current), []);
  const target = books.find(book => book.id === selected) ?? books[0];
  const preload = target && <ShelfPreload book={target} library={library} />;
  if (featured && books.length === 1 && !spines) {
    const book = books[0];
    const position = library.progress[book.id];
    return <>
      <section className="cm-feature" data-pepper={book.format === 'pepper' || undefined} {...bindBook(book)}>
        {preload}
        <BookLink aria-label={book.title} to={'/reading/book/' + book.id}><BookCover book={book} /></BookLink>
        <div>
          <BookLink to={'/reading/book/' + book.id}>{book.title}</BookLink>
          <small>{book.author && book.author + ' · '}共 {book.count} {bookUnit(book)}</small>
          {book.description && <p>{book.description}</p>}
          <BookLink className="cm-start" to={'/reading/read/' + book.id + '/' + (position?.chapter ?? 0)}>
            <BookOpen size={16} />{position ? '继续阅读' : '开始阅读'}
          </BookLink>
        </div>
      </section>
      {menuNode}
    </>;
  }
  return <div className="cm-rack"><div className="cm-shelves" data-spines={spines || undefined}>
    {preload}
    {books.map(book => {
      const progress = library.progress[book.id];
      const unread = library.follows[book.id]?.unread.length;
      const position = typeof progress?.fraction === 'number'
        ? '已读 ' + Math.round(progress.fraction * 100) + '%'
        : progress && '第 ' + (progress.chapter + 1) + ' ' + bookUnit(book);
      return <div className="cm-slot" key={book.id} {...bindBook(book)} onFocus={() => setSelected(book.id)}
        onPointerEnter={e => {
          if (e.pointerType === 'mouse') hover.current = window.setTimeout(() => setSelected(book.id), 120);
        }}
        onPointerLeave={() => clearTimeout(hover.current)}>
        <BookLink to={'/reading/book/' + book.id} aria-label={book.title} title={book.title}>
          <BookCover book={book} />
          <b>{book.title}</b>
          {!!unread && <em aria-label={unread + ' 条更新'}>{unread} 新</em>}
        </BookLink>
        {!spines && (progress
          ? <BookLink className="cm-resume" to={'/reading/read/' + book.id + '/' + progress.chapter}
              aria-label={'继续阅读《' + book.title + '》' + position}>
              {position}<ChevronRight size={12} />
            </BookLink>
          : <small>{book.author || book.count + ' ' + bookUnit(book)}</small>)}
      </div>;
    })}
  </div>{menuNode}</div>;
}

export function BookHeader({
  title, home, showBack = home !== '/reading', keyword, searchLabel, inputLabel = searchLabel, placeholder,
  importLabel, importTitle, onImport, importing, sourceCount,
}: {
  title: string; home: string; showBack?: boolean; keyword: string; searchLabel: string; inputLabel?: string; placeholder: string;
  importLabel: string; importTitle: string; onImport: () => void; importing: boolean; sourceCount?: number;
}) {
  const navigate = useNavigate();
  const [searching, setSearching] = useState(false);
  const closeSearch = () => {
    setSearching(false);
    if (keyword) navigate(home, { replace: true });
  };

  return <>
    <div className="cm-heading">
      {showBack && <Link className="cm-round" aria-label="返回阅读" to="/reading"><ChevronLeft /></Link>}
      <h1>{title}</h1>
      <button className="cm-round" aria-label={searchLabel} aria-expanded={searching || !!keyword}
        onClick={() => searching || keyword ? closeSearch() : setSearching(true)}><Search /></button>
      <Link className="cm-round" aria-label="书源管理" to="/reading?tab=sources"
        title={sourceCount === undefined ? '书源管理' : '书源管理 · 已启用 ' + sourceCount + ' 个'}><SlidersHorizontal /></Link>
      <button className="cm-round" disabled={importing} aria-label={importLabel} title={importTitle}
        onClick={onImport}>{importing ? <Loader2 className="animate-spin" /> : <Plus />}</button>
    </div>
    {(searching || keyword) && <form className="cm-search" role="search" onSubmit={event => {
      event.preventDefault();
      const value = String(new FormData(event.currentTarget).get('q')).trim();
      if (value) navigate(home + (home.includes('?') ? '&q=' : '?q=') + encodeURIComponent(value));
    }}>
      <input key={keyword} type="search" name="q" autoFocus={searching && !keyword} defaultValue={keyword}
        aria-label={inputLabel} placeholder={placeholder} onKeyDown={e => { if (e.key === 'Escape') closeSearch(); }} />
      <button type="submit">搜索</button>
      <button type="button" onClick={closeSearch}>取消</button>
    </form>}
  </>;
}

export function BookLibrary({ kind, library, refresh, onImport, importing, error, embedded = false, active = true }: {
  kind: ReadingBook['kind'] | 'shelf'; library: ReadingLibrary; refresh: () => Promise<void>;
  onImport: () => void; importing: boolean; error?: string; embedded?: boolean; active?: boolean;
}) {
  const isShelf = kind === 'shelf';
  const label = isShelf ? '书架' : kind === 'novel' ? '小说' : '漫画';
  const formats = kind === 'novel' ? 'EPUB、MOBI、AZW3、KF8、FB2 或 TXT' : 'CBZ 或 ZIP';
  const home = '/reading?tab=' + kind;
  const layoutKey = 'reading:' + kind + '-layout';
  const sections = isShelf ? [
    ['all', '全部', home], ['novel', '小说', home + '&list=novel'],
    ['comic', '漫画', home + '&list=comic'], ['updates', '有更新', home + '&list=updates'],
  ] : [
    ['all', '全部', home], ['recent', '在读', home + '&list=recent'],
    ['saved', '已收藏', home + '&list=saved'], ['chart', '榜单', home + '&filter=hot'],
  ];
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const keyword = active ? (params.get('q')?.trim() || '') : '';
  const list = params.get('list');
  const paramSection = !isShelf && params.has('filter') ? 'chart' : sections.find(([key]) => key === list)?.[0] ?? 'all';
  const [section, setSection] = useState(paramSection);
  if (active && section !== paramSection) setSection(paramSection);
  const [chartVisited, setChartVisited] = useState(paramSection === 'chart');
  if (active && section === 'chart' && !chartVisited) setChartVisited(true);
  const [spines, setSpines] = useState(() => {
    try { return localStorage.getItem(layoutKey) === 'spines'; } catch { return false; }
  });
  const query = keyword.toLowerCase();
  const { progress, shelf, follows } = library;
  const saved = new Set(shelf);
  const updates = (book: ReadingBook) => follows[book.id]?.unread.length ?? 0;
  const books = library.books.filter(book => {
    if (isShelf ? !saved.has(book.id) : book.kind !== kind) return false;
    if (query) {
      const edition = book.format === 'online' ? (book.kind === 'novel' ? '在线小说' : '在线漫画')
        : book.format === 'classic' ? '古典小说' : book.format === 'pepper' ? '奇幻漫画' : book.format;
      return [book.title, book.author, isShelf ? edition : book.format].some(s => s.toLowerCase().includes(query));
    }
    if (section === 'updates') return !!updates(book);
    if (section === 'novel' || section === 'comic') return book.kind === section;
    if (section === 'saved') return saved.has(book.id);
    return section !== 'recent' || progress[book.id];
  }).sort((a, b) => (isShelf ? updates(b) - updates(a) : 0) || (progress[b.id]?.updated ?? 0) - (progress[a.id]?.updated ?? 0));

  const body = <>
    {!embedded && <BookHeader title={isShelf ? '我的书架' : label + '书库'} home={home} keyword={keyword} searchLabel={'搜索' + label}
      inputLabel={isShelf ? '搜索书架和在线作品' : '搜索书库和在线' + label}
      placeholder={isShelf ? '搜索书名或作者' : '搜索书名、作者或在线' + label}
      importLabel={isShelf ? '导入书籍' : '导入' + label} onImport={onImport} importing={importing}
      importTitle={isShelf ? '导入书籍 · 单本最大 50 MB' : '导入' + label + ' · ' + formats + '，最大 50 MB'} />}
    {!embedded && error && <p role="alert">{error}</p>}
    {!keyword && (embedded ? (
      <div className="rd-subtools">
        <nav className="rd-subfilters" aria-label={label + '筛选'}>
          {sections.map(([key, text, url]) => (
            <Link key={key} to={url} aria-current={section === key ? 'page' : undefined}>{text}</Link>
          ))}
        </nav>
        {section !== 'chart' && (
          <button type="button" className="rd-subaction" title={spines ? '切换到封面模式' : '切换到书脊模式'}
            aria-label={spines ? '切换到封面模式' : '切换到书脊模式'} onClick={() => {
              setSpines(!spines);
              try { localStorage.setItem(layoutKey, spines ? 'covers' : 'spines'); } catch { /* 仅本次有效 */ }
            }}>
            {spines ? <LayoutGrid size={15} /> : <LibraryBig size={15} />}
            <span>{spines ? '封面' : '书脊'}</span>
          </button>
        )}
      </div>
    ) : (
      <div className="cm-tools">
        <nav aria-label={label + '分类'}>
          {sections.map(([key, label, url]) => <Link key={key} to={url} aria-current={section === key ? 'page' : undefined}>
            {label}
          </Link>)}
        </nav>
        {section !== 'chart' && <button className="cm-round" title={spines ? '封面模式' : '书脊模式'}
          aria-label={spines ? '切换到封面模式' : '切换到书脊模式'} onClick={() => {
            setSpines(!spines);
            try { localStorage.setItem(layoutKey, spines ? 'covers' : 'spines'); } catch { /* 仅本次有效 */ }
          }}>{spines ? <LayoutGrid /> : <LibraryBig />}</button>}
      </div>
    ))}
    {isShelf && !keyword && shelf.length > 0 && <FollowControls library={library} refresh={refresh} />}
    {!isShelf && chartVisited && (
      <Activity mode={active && !keyword && section === 'chart' ? 'visible' : 'hidden'}>
        <ReadingChart kind={kind} active={active && !keyword && section === 'chart'} />
      </Activity>
    )}
    {(isShelf || !!keyword || section !== 'chart') && <>
      {keyword && books.length > 0 && <h2>{isShelf ? '书架' : '书库'}中找到 {books.length} 部</h2>}
      {!!books.length && <BookShelf books={books} library={library} spines={spines && !keyword} featured={!isShelf && !keyword && section === 'all'} onRefresh={refresh} />}
      {!books.length && !keyword && (isShelf ? <div className="cm-empty">
        <BookOpen size={34} />
        {!shelf.length ? '书架还是空的，打开喜欢的作品就能加入书架。' : section === 'updates' ? '暂时没有新章节。' : '还没有收藏' + (section === 'novel' ? '小说' : '漫画') + '。'}
        <Link to="/reading">浏览精选 <ChevronRight size={16} /></Link>
      </div> : <div className="cm-empty">
        <BookOpen size={34} />
        {section === 'saved' ? '从作品详情页加入书架后，' + label + '会出现在这里。' :
          section === 'recent' ? '开始阅读后，可以在这里接着看。' : '导入 ' + formats + '，或从榜单选择一本' + label + '。'}
        <Link to={home + '&filter=hot'}>去看{label}榜 <ChevronRight size={16} /></Link>
      </div>)}
      {keyword ? <OnlineResults key={keyword} query={keyword} kind={isShelf ? 'all' : kind} onChangeKind={next =>
        navigate('/reading?' + (next === 'all' ? '' : 'tab=' + next + '&') + 'q=' + encodeURIComponent(keyword))} />
        : !isShelf && section === 'all' && <ReadingChart kind={kind} summary active={active} />}
    </>}
    {isShelf && !keyword && <p className="cm-import-note">支持导入 EPUB、MOBI、AZW3、KF8、FB2、TXT 电子书与 CBZ、ZIP 漫画，保留插图、封面与原书排版，保存在当前账号下（单本限 50 MB，共 256 MB）。</p>}
  </>;

  if (embedded) return <div className="rd-tab-panel">{body}</div>;
  return <div className="rd-home pv-width cm-room cm-library">{body}</div>;
}
