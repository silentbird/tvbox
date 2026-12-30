import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, ChevronLeft, ChevronRight, Dices, Loader2, RefreshCw, X } from 'lucide-react';
import { readingGenres, type ReadingBook as Book, type ReadingChart as Chart, type ReadingLibrary as Library } from '../../../server/shared/reading';
import { readingRequest } from '../../lib/readingApi';
import { ShelfNav } from '../DiscoveryShelf';
import { BookCover, isCoverLoaded, markCoverLoaded } from './BookCover';
import { useBookContextMenu } from './BookContextMenu';
import { BookLink } from './BookOpening';
import { useOpenReadingBook } from './ReadingSources';

type ChartItem = Chart['items'][number];

const bookPath = (id: string) => '/reading/book/' + id;
const readPath = (id: string, chapter = 0) => '/reading/read/' + id + '/' + chapter;
const edition = (book: Book) =>
  book.format === 'online' ? (book.kind === 'novel' ? '在线小说' : '在线漫画')
    : book.format === 'classic' ? '古典小说'
      : book.format === 'pepper' ? '奇幻漫画' : book.format.toUpperCase();
const unit = (book: Book) =>
  book.kind === 'novel' ? '章' : book.format === 'pepper' ? '集' : book.format === 'online' ? '话' : '页';

export function useReadingChartQuery(kind: Book['kind'], filter: string, enabled = true) {
  return useQuery<Chart>({
    queryKey: ['reading-chart', kind, filter],
    queryFn: async ({ signal }) => (await readingRequest('chart?kind=' + kind + '&filter=' + encodeURIComponent(filter), { signal })).json(),
    enabled,
    staleTime: 15 * 60_000,
    gcTime: 30 * 60_000,
    refetchInterval: 20 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

interface HeroEntry {
  key: string;
  badge: string;
  title: string;
  meta: string;
  summary?: string;
  cover?: string;
  author?: string;
  book?: Book;
  resumeChapter?: number;
  chartKey?: string;
  kind: Book['kind'];
}

export function ReadingHeroCarousel({
  featured,
  library,
  novelHot,
  fanqieHot,
  baoziHot,
  kuaikanHot,
  mkzhanHot,
}: {
  featured?: Book;
  library: Library;
  novelHot?: Chart;
  fanqieHot?: Chart;
  baoziHot?: Chart;
  kuaikanHot?: Chart;
  mkzhanHot?: Chart;
}) {
  const open = useOpenReadingBook();
  const slidesRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number } | null>(null);
  const [index, setIndex] = useState(0);

  const resume = featured ? library.progress[featured.id] : undefined;
  const slides = useMemo<HeroEntry[]>(() => {
    const list: HeroEntry[] = [];
    const seen = new Set<string>();
    if (featured) {
      list.push({
        key: 'featured-' + featured.id,
        badge: resume ? '继续阅读' : '今日荐读',
        title: featured.title,
        meta: [featured.author || edition(featured), featured.kind === 'comic' ? '漫画' : '小说'].filter(Boolean).join(' · '),
        summary: resume
          ? (typeof resume.fraction === 'number'
            ? `全书已读 ${Math.round(resume.fraction * 100)}%`
            : `第 ${resume.chapter + 1} ${unit(featured)} · 全书已读 ${Math.round((resume.chapter + resume.offset) / Math.max(featured.count, 1) * 100)}%`)
          : featured.description,
        book: featured,
        resumeChapter: resume?.chapter,
        kind: featured.kind,
      });
      seen.add(featured.title.trim().toLowerCase());
    }
    const pushFrom = (chart: Chart | undefined, badge: string, kind: Book['kind'], max: number) => {
      if (!chart?.items?.length) return;
      let added = 0;
      for (const item of chart.items) {
        const norm = item.title.trim().toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);
        list.push({
          key: `${badge}-${item.key}`,
          badge,
          title: item.title,
          meta: [item.author || (kind === 'comic' ? '人气漫画' : '热门小说'), item.genre].filter(Boolean).join(' · '),
          cover: item.cover,
          author: item.author,
          chartKey: item.key,
          kind,
        });
        added += 1;
        if (added >= max) break;
      }
    };
    pushFrom(novelHot, '热门小说 · 起点月票', 'novel', 2);
    pushFrom(fanqieHot, '热门小说 · 番茄精选', 'novel', 2);
    pushFrom(baoziHot, '全站热漫 · 包子漫画', 'comic', 2);
    pushFrom(kuaikanHot, '人气国漫 · 快看漫画', 'comic', 1);
    pushFrom(mkzhanHot, '国漫热榜 · 漫客栈', 'comic', 1);
    return list;
  }, [featured, resume, novelHot, fanqieHot, baoziHot, kuaikanHot, mkzhanHot]);

  const active = Math.min(index, Math.max(0, slides.length - 1));

  if (!slides.length) return null;
  const previews = [...slides.slice(active + 1), ...slides.slice(0, active)].slice(0, 3);

  const move = (to: number) => {
    const el = slidesRef.current;
    if (!el || slides.length <= 1) return;
    const next = (to + slides.length) % slides.length;
    el.scrollTo({
      left: next * el.clientWidth,
      behavior: Math.abs(next - active) > 1 || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  };

  return (
    <section
      className="rd-hero"
      aria-label="阅读精选轮播"
      aria-roledescription="轮播"
      onKeyDown={e => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        move(active + (e.key === 'ArrowRight' ? 1 : -1));
      }}
    >
      {open.error && <div className="rd-hero-alert" role="alert">{open.error.message}</div>}
      <div
        ref={slidesRef}
        className="rd-hero-slides no-scrollbar"
        tabIndex={-1}
        onPointerDown={e => {
          drag.current = e.pointerType === 'mouse' && e.button === 0
            ? { x: e.clientX, left: e.currentTarget.scrollLeft } : null;
        }}
        onPointerUp={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) drag.current = null;
        }}
        onPointerMove={e => {
          if (!drag.current || e.buttons !== 1) return;
          const el = e.currentTarget;
          const dx = drag.current.x - e.clientX;
          if (!el.hasPointerCapture(e.pointerId)) {
            if (Math.abs(dx) < 6) return;
            el.setPointerCapture(e.pointerId);
            el.style.scrollSnapType = 'none';
          }
          el.scrollLeft = drag.current.left + dx;
        }}
        onLostPointerCapture={e => {
          const el = e.currentTarget;
          if (!drag.current) return;
          const dx = el.scrollLeft - drag.current.left;
          const from = Math.round(drag.current.left / el.clientWidth);
          drag.current = null;
          el.style.scrollSnapType = '';
          move(from + (Math.abs(dx) > el.clientWidth * 0.15 ? Math.sign(dx) : 0));
        }}
        onScroll={e => {
          const el = e.currentTarget;
          if (!el.clientWidth) return;
          const next = Math.round(el.scrollLeft / el.clientWidth);
          if (next >= 0 && next < slides.length && next !== active) setIndex(next);
        }}
      >
        {slides.map((slide, i) => {
          const current = i === active;
          const opening = !!slide.chartKey && open.isPending && open.variables === slide.chartKey;
          const art = <BookCover book={slide.book} title={slide.title} src={slide.cover} kind={slide.kind} author={slide.author} />;
          const tabIndex = current ? 0 : -1;
          const openSlide = () => slide.chartKey && open.mutate(slide.chartKey);
          return (
            <div key={slide.key} className="cm-feature rd-hero-slide" aria-hidden={!current}>
              {slide.book ? (
                <BookLink to={bookPath(slide.book.id)} tabIndex={tabIndex} aria-label={slide.title}>{art}</BookLink>
              ) : (
                <button type="button" tabIndex={tabIndex} aria-label={slide.title} disabled={open.isPending} onClick={openSlide}>{art}</button>
              )}
              <div className="rd-hero-copy">
                <small>{slide.badge}</small>
                <h2>{slide.title}</h2>
                <div className="rd-hero-meta">{slide.meta}</div>
                {slide.summary && <p data-progress={resume && slide.book ? true : undefined}>{slide.summary}</p>}
                <div className="rd-actions">
                  {slide.book ? <>
                    <BookLink className="cm-start" tabIndex={tabIndex} to={readPath(slide.book.id, slide.resumeChapter)}>
                      <BookOpen size={16} />{resume ? '接着读' : '开始阅读'}
                    </BookLink>
                    <BookLink className="rd-action" tabIndex={tabIndex} to={bookPath(slide.book.id)}>查看目录</BookLink>
                  </> : <button type="button" className="cm-start" tabIndex={tabIndex} disabled={open.isPending} onClick={openSlide}>
                    {opening ? <Loader2 size={16} className="animate-spin" /> : <BookOpen size={16} />}
                    {opening ? '正在打开…' : '立即阅读'}
                  </button>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {previews.length > 0 && <div className="rd-hero-preview">
        {previews.map((slide, i) => (
          <button type="button" key={slide.key} title={slide.title} aria-label={'切换到《' + slide.title + '》'}
            onClick={() => move(active + i + 1)}>
            <BookCover book={slide.book} title={slide.title} src={slide.cover} kind={slide.kind} author={slide.author} />
          </button>
        ))}
      </div>}
      {slides.length > 1 && (
        <div className="pv-reel">
          <button type="button" aria-label="上一本" onClick={() => move(active - 1)}><ChevronLeft /></button>
          {slides.map((s, i) => (
            <button
              type="button"
              key={s.key}
              className="pv-dot"
              aria-current={i === active ? 'true' : undefined}
              aria-label={`第 ${i + 1} 本，${s.title}`}
              title={s.title}
              onClick={() => move(i)}
            />
          ))}
          <button type="button" aria-label="下一本" onClick={() => move(active + 1)}><ChevronRight /></button>
        </div>
      )}
    </section>
  );
}

export function ReadingResumeShelf({ recent, library, onRefresh }: { recent: Book[]; library: Library; onRefresh?: () => Promise<void> }) {
  const row = useRef<HTMLDivElement>(null);
  const { bindBook, menuNode } = useBookContextMenu(library, onRefresh);
  if (!recent.length) return null;
  return (
    <section className="cm-rack" aria-label="最近阅读">
      <div className="pv-shelf-title">
        <h2>最近阅读</h2>
        {recent.length > 1 && <ShelfNav row={row} label="阅读记录" />}
      </div>
      <div ref={row} className="cm-shelves rd-book-row no-scrollbar">
        {recent.map(book => {
          const prog = library.progress[book.id];
          const unread = library.follows[book.id]?.unread.length;
          return (
            <BookLink key={book.id} className="cm-slot" to={readPath(book.id, prog.chapter)} aria-label={`继续阅读 ${book.title}`} {...bindBook(book)}>
              <BookCover book={book} />
              {!!unread && <em>{unread} 新</em>}
              <b>{book.title}</b>
              <small>{typeof prog.fraction === 'number' ? `已读 ${Math.round(prog.fraction * 100)}%`
                : `第 ${prog.chapter + 1} ${unit(book)}`}</small>
            </BookLink>
          );
        })}
      </div>
      {menuNode}
    </section>
  );
}

export function ReadingChartShelf({
  kind,
  filter,
  title,
  sourceTag,
  eager = false,
  showRank = false,
  onChartLoaded,
}: {
  kind: Book['kind'];
  filter: string;
  title: string;
  sourceTag?: string;
  eager?: boolean;
  showRank?: boolean;
  onChartLoaded?: (chart: Chart) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(eager);
  const open = useOpenReadingBook();

  useEffect(() => {
    const el = row.current;
    if (!el || near) return;
    if (!window.IntersectionObserver) return setNear(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: '260px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);

  const query = useReadingChartQuery(kind, filter, near);
  const chart = query.data;

  useEffect(() => {
    if (chart && onChartLoaded) onChartLoaded(chart);
  }, [chart, onChartLoaded]);

  const href = `/reading?tab=${kind}&filter=${encodeURIComponent(filter)}`;
  const items = chart?.items ?? [];

  return (
    <section className="cm-rack" aria-label={title}>
      <div className="pv-shelf-title">
        <h2>
          <Link to={href} aria-label={`查看全部${title}`}>
            {title}<ChevronRight />
          </Link>
        </h2>
        {(sourceTag || chart?.label) && (
          <span className="rd-shelf-tag">{sourceTag || chart?.label}</span>
        )}
        {items.length > 1 && <ShelfNav row={row} label={title} />}
      </div>
      {open.error && <p className="rd-shelf-err" role="alert">{open.error.message}</p>}
      <div ref={row} className="cm-shelves rd-book-row no-scrollbar">
        {items.slice(0, 20).map((item, i) => {
          const busy = open.isPending && open.variables === item.key;
          return (
            <button key={item.key} type="button" className="cm-slot"
              disabled={open.isPending} title={item.title} onClick={() => open.mutate(item.key)}>
              <BookCover kind={kind} src={item.cover} title={item.title} author={item.author} />
              {(busy || (showRank && i < 10)) &&
                <em>{busy ? <Loader2 size={13} className="animate-spin" /> : i + 1}</em>}
              <b>{item.title}</b>
              <small>{[item.author, item.genre].filter(Boolean).join(' · ')}</small>
            </button>
          );
        })}
        {!chart && !query.isError && Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="cb-sweep cm-cover" aria-hidden="true" />
        ))}
        {query.isError && !chart && (
          <button type="button" className="rd-rail-retry" onClick={() => void query.refetch()}>
            <RefreshCw size={15} />加载失败，点击重试
          </button>
        )}
      </div>
    </section>
  );
}

const PORTAL_GENRES: { kind: Book['kind']; label: string }[] = [
  ...Object.keys(readingGenres.novel).slice(0, 6).map(label => ({ kind: 'novel' as const, label })),
  ...Object.keys(readingGenres.comic).slice(0, 6).map(label => ({ kind: 'comic' as const, label })),
];

export function ReadingGenreShelf({ novelItems, comicItems }: { novelItems: ChartItem[]; comicItems: ChartItem[] }) {
  const row = useRef<HTMLDivElement>(null);
  const cards = useMemo(() => {
    const nCovers = novelItems.filter(i => i.cover);
    const cCovers = comicItems.filter(i => i.cover);
    return PORTAL_GENRES.map(({ kind, label }, idx) => {
      const pool = kind === 'novel' ? nCovers : cCovers;
      const matched = pool.filter(i => i.genre?.includes(label));
      const picked: ChartItem[] = [];
      for (const item of [...matched, ...pool.slice((idx * 2) % Math.max(1, pool.length)), ...pool]) {
        if (picked.length >= 3) break;
        if (!picked.some(p => p.cover === item.cover)) picked.push(item);
      }
      return { kind, label, covers: picked };
    });
  }, [novelItems, comicItems]);

  return (
    <section className="pv-shelf pv-genres rd-genre-shelf" aria-label="分类浏览">
      <div className="pv-shelf-title">
        <h2>
          <Link to="/reading?tab=novel">分类浏览<ChevronRight /></Link>
        </h2>
        <ShelfNav row={row} label="分类浏览" />
      </div>
      <div ref={row} className="pv-film-row no-scrollbar">
        {cards.map(({ kind, label, covers }) => (
          <Link key={`${kind}-${label}`} to={`/reading?tab=${kind}&filter=${encodeURIComponent(label)}`}>
            <span aria-hidden="true">
              {covers.map(item => {
                const loaded = isCoverLoaded(item.cover);
                return (
                  <img
                    key={item.key}
                    loading={loaded ? 'eager' : 'lazy'}
                    decoding={loaded ? 'sync' : 'async'}
                    alt=""
                    src={item.cover}
                    onLoad={() => markCoverLoaded(item.cover)}
                    onError={e => { e.currentTarget.hidden = true; }}
                  />
                );
              })}
            </span>
            <div className="rd-genre-label">
              <b>{label}</b>
              <small>{kind === 'novel' ? '小说' : '漫画'}</small>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function ReadingRandomPickBanner({
  pick,
  onReroll,
  onClose,
}: {
  pick: { item: ChartItem; kind: Book['kind']; sourceLabel: string };
  onReroll: () => void;
  onClose: () => void;
}) {
  const open = useOpenReadingBook();
  return (
    <div className="rd-random-card" role="region" aria-label="随机推荐">
      <div className="rd-random-cover" key={'cover-' + pick.item.key}>
        <BookCover kind={pick.kind} src={pick.item.cover} title={pick.item.title} author={pick.item.author} />
      </div>
      <div className="rd-random-body" key={'body-' + pick.item.key}>
        <span className="rd-random-kicker">
          <Dices size={14} />随便挑一本 · {pick.sourceLabel}
        </span>
        <h3>{pick.item.title}</h3>
        <p>{[pick.item.author, pick.item.genre, pick.kind === 'comic' ? '漫画' : '小说'].filter(Boolean).join(' · ')}</p>
        {open.error && <p className="rd-err" role="alert">{open.error.message}</p>}
      </div>
      <div className="rd-random-actions">
        <button type="button" className="rd-action rd-primary" disabled={open.isPending} onClick={() => open.mutate(pick.item.key)}>
          {open.isPending ? <Loader2 size={15} className="animate-spin" /> : <BookOpen size={15} />}
          {open.isPending ? '打开中…' : '立即阅读'}
        </button>
        <button type="button" className="rd-action" onClick={onReroll}>
          <Dices size={15} />换一本
        </button>
        <button type="button" className="rd-random-close" aria-label="关闭推荐" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
