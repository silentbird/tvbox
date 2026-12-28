import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, ChevronLeft, ChevronRight, Dices, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { readingGenres, type ReadingBook as Book, type ReadingChart as Chart, type ReadingLibrary as Library } from '../../../server/shared/reading';
import { readingRequest } from '../../lib/readingApi';
import { ShelfNav } from '../DiscoveryShelf';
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
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
    retry: false,
  });
}

function PosterArt({ src, title, book }: { src?: string; title: string; book?: Book }) {
  const [failed, setFailed] = useState(false);
  const resolved = src || (book?.hasCover ? '/api/reading/covers/' + book.id : book?.format === 'pepper' ? '/reading/cover1.jpg' : '');
  if (resolved && !failed) {
    return <img className="rd-poster-img" src={resolved} alt="" loading="lazy" onError={() => setFailed(true)} />;
  }
  return (
    <div aria-hidden className="rd-cover rd-poster-fallback" data-book={book?.id}>
      <strong>{title.length > 6 ? title.slice(0, 5) + '…' : title}</strong>
      <small>{book ? (book.format === 'classic' ? book.author.split(' · ')[0] : edition(book)) : '阅读'}</small>
    </div>
  );
}

interface HeroEntry {
  key: string;
  badge: string;
  title: string;
  meta: string;
  summary: string;
  cover?: string;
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
            : `读至第 ${resume.chapter + 1} ${unit(featured)} · 本章进度 ${Math.round(resume.offset * 100)}%`)
          : (featured.description || '点击立即开始沉浸式阅读，支持多源切换与进度同步。'),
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
        if (!item.cover || seen.has(norm)) continue;
        seen.add(norm);
        list.push({
          key: `${badge}-${item.key}`,
          badge,
          title: item.title,
          meta: [item.author || (kind === 'comic' ? '人气漫画' : '热门小说'), item.genre].filter(Boolean).join(' · '),
          summary: `来自 ${chart.label} · 站内多源聚合检索，一键直达正文阅读。`,
          cover: item.cover,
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

  if (!slides.length) {
    return (
      <section className="rd-hero" aria-label="阅读精选轮播" aria-busy="true">
        <div className="rd-hero-slide">
          <div className="rd-hero-bg" aria-hidden="true"><div className="rd-hero-hills" /></div>
          <div className="rd-hero-inner pv-width">
            <div className="rd-hero-copy">
              <span className="rd-hero-badge"><Sparkles size={13} />精选推荐</span>
              <h1>正在加载全站榜单…</h1>
              <p>汇集起点、番茄、纵横、飞卢、QQ 阅读、包子漫画、快看与漫客栈实时热门。</p>
            </div>
          </div>
        </div>
      </section>
    );
  }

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
          const bgSrc = slide.cover || (slide.book?.hasCover ? '/api/reading/covers/' + slide.book.id : slide.book?.format === 'pepper' ? '/reading/cover1.jpg' : '');
          return (
            <div key={slide.key} className="rd-hero-slide" data-current={current || undefined} aria-hidden={!current}>
              <div className="rd-hero-bg" aria-hidden="true">
                {bgSrc ? <img src={bgSrc} alt="" loading={i === 0 ? 'eager' : 'lazy'} /> : <div className="rd-hero-hills" />}
              </div>
              <div className="rd-hero-inner pv-width">
                <div className="rd-hero-copy">
                  <span className="rd-hero-badge">
                    <Sparkles size={13} />
                    {slide.badge}
                  </span>
                  <h1 className={slide.title.length > 10 ? 'rd-hero-long' : ''}>{slide.title}</h1>
                  <div className="rd-hero-meta">{slide.meta}</div>
                  <p>{slide.summary}</p>
                  <div className="rd-actions">
                    {slide.book ? (
                      <>
                        <Link className="rd-action rd-primary" tabIndex={current ? 0 : -1} to={readPath(slide.book.id, slide.resumeChapter)}>
                          <BookOpen size={17} />
                          {resume ? '接着读' : '开始阅读'}
                        </Link>
                        <Link className="rd-action" tabIndex={current ? 0 : -1} to={bookPath(slide.book.id)}>
                          查看目录
                        </Link>
                      </>
                    ) : slide.chartKey ? (
                      <button
                        type="button"
                        className="rd-action rd-primary"
                        tabIndex={current ? 0 : -1}
                        disabled={open.isPending}
                        onClick={() => open.mutate(slide.chartKey!)}
                      >
                        {opening ? <Loader2 size={17} className="animate-spin" /> : <BookOpen size={17} />}
                        {opening ? '正在打开…' : '立即阅读'}
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="rd-hero-book">
                  {slide.book ? (
                    <Link to={bookPath(slide.book.id)} tabIndex={current ? 0 : -1} aria-label={slide.title}>
                      <PosterArt title={slide.title} book={slide.book} />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      tabIndex={current ? 0 : -1}
                      aria-label={slide.title}
                      disabled={open.isPending}
                      onClick={() => slide.chartKey && open.mutate(slide.chartKey)}
                    >
                      <PosterArt src={slide.cover} title={slide.title} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {open.error && <div className="rd-hero-alert pv-width" role="alert">{open.error.message}</div>}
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

export function ReadingResumeShelf({ recent, library }: { recent: Book[]; library: Library }) {
  const row = useRef<HTMLDivElement>(null);
  if (!recent.length) return null;
  return (
    <section className="pv-resume rd-resume-shelf" aria-label="继续阅读">
      <div className="pv-shelf-title">
        <h2>
          <Link to="/reading?tab=shelf" aria-label="继续阅读，查看我的书架">
            继续阅读<ChevronRight />
          </Link>
        </h2>
        {recent.length > 1 && <ShelfNav row={row} label="阅读记录" />}
      </div>
      <div ref={row} className="no-scrollbar">
        {recent.slice(0, 12).map(book => {
          const prog = library.progress[book.id];
          const unread = library.follows[book.id]?.unread.length || 0;
          const pct = typeof prog?.fraction === 'number'
            ? Math.round(prog.fraction * 100)
            : book.count > 0
              ? Math.min(100, Math.round(((prog.chapter + (prog.offset || 0)) / book.count) * 100))
              : Math.round((prog?.offset || 0) * 100);
          const coverSrc = book.hasCover ? '/api/reading/covers/' + book.id : book.format === 'pepper' ? '/reading/cover1.jpg' : '';
          return (
            <div key={book.id} className="pv-resume-card rd-resume-card">
              <Link to={readPath(book.id, prog.chapter)} aria-label={`继续阅读 ${book.title}`}>
                <span className="pv-resume-art rd-resume-art">
                  {coverSrc ? (
                    <>
                      <img className="pv-resume-blur" src={coverSrc} alt="" loading="lazy" />
                      <img className="pv-resume-poster" src={coverSrc} alt="" loading="lazy" />
                    </>
                  ) : (
                    <PosterArt title={book.title} book={book} />
                  )}
                  {unread > 0 && <em className="rd-resume-unread">更新 {unread}</em>}
                  <span className="pv-resume-progress">
                    <time>第 {prog.chapter + 1} {unit(book)}{pct > 0 ? ` · ${pct}%` : ''}</time>
                    <span><i style={{ width: `${Math.max(4, pct)}%` }} /></span>
                  </span>
                </span>
                <span className="pv-resume-name">
                  <strong>{book.title}</strong>
                  <span className="pv-resume-meta">
                    <small>{book.author || edition(book)}</small>
                    <small>{book.kind === 'comic' ? '漫画' : '小说'}</small>
                  </span>
                </span>
              </Link>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ReadingChartShelf({
  kind,
  filter,
  title,
  subtitle,
  sourceTag,
  eager = false,
  variant = 'rail',
  showRank = false,
  onChartLoaded,
}: {
  kind: Book['kind'];
  filter: string;
  title: string;
  subtitle?: string;
  sourceTag?: string;
  eager?: boolean;
  variant?: 'rail' | 'collage';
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
  const isCollage = variant === 'collage';
  const items = chart?.items ?? [];

  return (
    <section className="pv-shelf rd-shelf" data-chart={isCollage || undefined} aria-label={title}>
      <div className="pv-shelf-title">
        <h2>
          <Link to={href} aria-label={`查看全部${title}`}>
            {title}<ChevronRight />
          </Link>
          {isCollage && subtitle && <small>{subtitle}</small>}
        </h2>
        {!isCollage && (sourceTag || chart?.label) && (
          <span className="rd-shelf-tag">{sourceTag || chart?.label}</span>
        )}
        {!isCollage && <ShelfNav row={row} label={title} />}
      </div>
      {open.error && <p className="rd-shelf-err" role="alert">{open.error.message}</p>}
      <div ref={row} className="pv-film-row no-scrollbar">
        {items.slice(0, isCollage ? 18 : 20).map((item, i) => {
          const busy = open.isPending && open.variables === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className="cb-card rd-rail-card"
              disabled={open.isPending}
              title={isCollage ? item.title : undefined}
              onClick={() => open.mutate(item.key)}
            >
              <div className="cb-card-frame rd-rail-frame">
                <PosterArt src={item.cover} title={item.title} />
                {showRank && !isCollage && i < 10 && (
                  <em className="rd-rail-rank" data-top={i < 3 || undefined}>
                    {busy ? <Loader2 size={12} className="animate-spin" /> : i + 1}
                  </em>
                )}
                {!showRank && busy && (
                  <em className="rd-rail-rank"><Loader2 size={12} className="animate-spin" /></em>
                )}
                {!isCollage && item.genre && <span className="rd-rail-badge">{item.genre}</span>}
              </div>
              <h3 className={isCollage ? 'sr-only' : 'truncate'}>{item.title}</h3>
              {!isCollage && (
                <p className="pv-card-meta truncate">{item.author || (kind === 'comic' ? '热门漫画' : '热门小说')}</p>
              )}
            </button>
          );
        })}
        {!chart && !query.isError && Array.from({ length: isCollage ? 15 : 8 }, (_, i) => (
          <div key={i} className="pv-film-loading" aria-hidden="true">
            <div className="cb-sweep cb-card-frame" />
          </div>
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
              {covers.map(item => (
                <img
                  key={item.key}
                  loading="lazy"
                  alt=""
                  src={item.cover}
                  onError={e => { e.currentTarget.hidden = true; }}
                />
              ))}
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
      <div className="rd-random-cover">
        <PosterArt src={pick.item.cover} title={pick.item.title} />
      </div>
      <div className="rd-random-body">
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
