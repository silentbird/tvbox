import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, tmdbImageUrl } from '../lib/api';
import { getTmdbGenreLabel, TMDB_MOVIE_GENRES } from '../lib/discoverFilters';
import { cancelHoverIntent, prefetchTmdbDetail, scheduleHoverIntent } from '../lib/routePrefetch';
import { wrapSwrQuery } from '../lib/swrCache';
import type { TMDBDiscoverCategory, TMDBSearchItem } from '../lib/types';
import { navigateWithPosterTransition } from '../lib/viewTransition';
import { lookupWatchFavorite, WATCH_STATUS_META, type WatchStatusIndex } from '../lib/watchStatus';
import { TmdbPoster } from './TmdbPoster';

export function DiscoveryShelf({ category, label, hideWatched, watchStatus, children }: {
  category: TMDBDiscoverCategory;
  label: string;
  hideWatched: boolean;
  watchStatus: WatchStatusIndex;
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const row = useRef<HTMLDivElement>(null);
  const wide = category === 'trending';
  const chart = category === 'tv_top' || category === 'movie_top';
  const [near, setNear] = useState(false);

  // 趋势复用首页查询，其余分类靠近视口时才加载。
  useEffect(() => {
    const el = row.current;
    if (!el || wide || near) return;
    if (!window.IntersectionObserver) return setNear(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: '240px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [wide, near]);
  const { data, isError, refetch } = useQuery({
    queryKey: ['tmdb', 'discover', category, 1],
    queryFn: wrapSwrQuery(`tmdb:discover:${category}:1`, () => api.discoverTmdb(category, 1)),
    enabled: !wide && near,
    staleTime: 10 * 60_000,
  });
  const cards = data?.items.map(item => ({
    item,
    status: lookupWatchFavorite(watchStatus, {
      tmdbType: item.mediaType, tmdbId: item.tmdbID, title: item.title,
    })?.status,
  })).filter(card => !hideWatched || card.status !== 'watched');
  return (
    <section className="pv-shelf" data-wide={wide || undefined} data-chart={chart || undefined} aria-label={label}>
      <div className="pv-shelf-title">
        <h2>
          <Link to={`/?tcat=${category}${hideWatched ? '&hw=1' : ''}`} aria-label={`查看全部${label}`}>
            {label}<ChevronRight />
          </Link>
          {chart && <small>{category === 'tv_top' ? '值得追完的好故事' : '值得反复回味'}</small>}
        </h2>
        {children}
        {!chart && <ShelfNav row={row} label={label} />}
      </div>
      <div ref={row} className="pv-film-row no-scrollbar" data-tv-row={category}>
        {cards?.map(({ item, status }) => {
          const key = `${category}-${item.mediaType}_${item.tmdbID}`;
          const prefetch = () => prefetchTmdbDetail(client, item.mediaType, item.tmdbID);
          const genre = wide && item.genreIds?.map(getTmdbGenreLabel).find(Boolean);
          return (
            <button key={key} type="button" className="cb-card" data-tv-id={key} title={chart ? item.title : undefined}
              onPointerEnter={e => scheduleHoverIntent(e.currentTarget, prefetch)}
              onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
              onPointerDown={prefetch} onFocus={prefetch}
              onClick={e => navigateWithPosterTransition(navigate, `/tmdb/${item.mediaType}/${item.tmdbID}`,
                { state: { searchItem: item } }, e.currentTarget.querySelector('[data-poster-key]'))}
            >
              <div className="cb-card-frame" data-poster-key={key}>
                <TmdbPoster item={item} wide={wide} />
                {status && <span>{WATCH_STATUS_META[status].shortLabel}</span>}
              </div>
              <h3 className={chart ? 'sr-only' : 'truncate'}>{item.title}</h3>
              {!chart && <p className="pv-card-meta truncate">{[item.year, genre].filter(Boolean).join(' · ')}</p>}
            </button>
          );
        })}
        {!data && !isError && Array.from({ length: chart ? 15 : 7 }, (_, i) =>
          <div key={i} className="pv-film-loading" aria-hidden="true"><div className="cb-sweep cb-card-frame" /></div>)}
        {isError && !data && <button onClick={() => void refetch()}>加载失败，点击重试</button>}
        {cards?.length === 0 && <p>{hideWatched ? '本页暂无未看影片' : '暂无影片'}</p>}
      </div>
    </section>
  );
}

export function GenreShelf({ items, hideWatched }: { items: TMDBSearchItem[]; hideWatched: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  const covers = new Set<number>();
  const groups = TMDB_MOVIE_GENRES.flatMap(({ value, label }) => {
    const films = items.filter(item => item.mediaType === 'movie' && item.posterPath && item.genreIds?.includes(value));
    if (films.length < 2) return [];
    const front = films.find(item => !covers.has(item.tmdbID)) ?? films[0];
    covers.add(front.tmdbID);
    return [{ value, label, films: [...films.filter(item => item !== front).slice(0, 2), front] }];
  });
  if (!groups.length) return null;
  const href = '/?tcat=filter' + (hideWatched ? '&hw=1' : '');

  return (
    <section className="pv-shelf pv-genres" aria-label="分类浏览">
      <div className="pv-shelf-title">
        <h2><Link to={href}>分类浏览<ChevronRight /></Link></h2>
        <ShelfNav row={row} label="分类浏览" />
      </div>
      <div className="pv-film-row no-scrollbar" data-tv-row="genres" ref={row}>
        {groups.map(({ value, label, films }) => (
          <Link key={value} to={`${href}&tf_genres=${value}`}>
            <span aria-hidden="true">
              {films.map(item => (
                <img key={item.tmdbID} loading="lazy" alt="" src={tmdbImageUrl(item.imageBase, item.posterPath, 'w185')}
                  onError={e => { e.currentTarget.hidden = true; }} />
              ))}
            </span>
            {label}
          </Link>
        ))}
      </div>
    </section>
  );
}

export function ShelfNav({ row, label }: { row: RefObject<HTMLDivElement | null>; label: string }) {
  const scroll = (direction: number) => {
    const el = row.current;
    if (!el) return;
    const end = el.scrollWidth - el.clientWidth;
    const distance = el.clientWidth * .85 * direction;
    el.scrollTo({
      left: direction > 0 && el.scrollLeft >= end - 1 ? 0 :
        direction < 0 && el.scrollLeft <= 1 ? end : el.scrollLeft + distance,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  };

  return (
    <div className="pv-rail-nav">
      <button type="button" aria-label={`上一组${label}`} onClick={() => scroll(-1)}><ChevronLeft /></button>
      <button type="button" aria-label={`下一组${label}`} onClick={() => scroll(1)}><ChevronRight /></button>
    </div>
  );
}
