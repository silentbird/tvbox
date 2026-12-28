import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { api, tmdbImageUrl } from '../lib/api';
import { getTmdbGenreLabel } from '../lib/discoverFilters';
import { cancelHoverIntent, prefetchTmdbDetail, scheduleHoverIntent } from '../lib/routePrefetch';
import { navigateWithPosterTransition } from '../lib/viewTransition';
import { CinemaArt } from './CinemaArt';
import { TrailerPreview } from './TrailerPreview';
import { MultiRatingBar } from './MultiRatingBar';
import type { FavoriteItem, TMDBSearchItem } from '../lib/types';

function HeroSlide({ pick, current }: { pick: TMDBSearchItem; current: boolean }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const to = `/tmdb/${pick.mediaType}/${pick.tmdbID}`;
  const prefetch = () => prefetchTmdbDetail(client, pick.mediaType, pick.tmdbID);
  const [settled, setSettled] = useState(false);
  const [loadedLogo, setLoadedLogo] = useState<string>();
  // 快速划过时不请求沿途每部影片的资料。停稳后与详情页共用缓存。
  useEffect(() => {
    if (!current || settled) return;
    const timer = window.setTimeout(() => setSettled(true), 320);
    return () => window.clearTimeout(timer);
  }, [current, settled]);
  const { data } = useQuery({
    queryKey: ['tmdb', 'detail', pick.mediaType, pick.tmdbID, 1],
    queryFn: () => api.tmdbDetail(pick.mediaType, pick.tmdbID),
    enabled: current && settled,
    retry: false,
    staleTime: 10 * 60_000,
  });
  const meta = data?.metadata;
  const logo = tmdbImageUrl(meta?.imageBase, meta?.logoPath, 'w500');
  const ready = !!logo && loadedLogo === logo;
  const genres = meta?.genres?.length ? meta.genres : pick.genreIds?.map(getTmdbGenreLabel).filter(Boolean);
  const summary = pick.overview || meta?.overview;
  const date = meta?.releaseDate || pick.year;
  return (
    <div className="pv-slide" aria-hidden={!current} data-current={current || undefined}>
      <CinemaArt
        posterKey={'hero-' + pick.mediaType + pick.tmdbID}
        src={tmdbImageUrl(pick.imageBase, pick.backdropPath, 'w1280')}
        fallback={tmdbImageUrl(pick.imageBase, pick.posterPath, 'w500')}
        active={current}
      />
      <Link to={to} state={{ searchItem: pick }} tabIndex={current ? 0 : -1}
        aria-label={`查看详情，${pick.title}`} draggable={false}
        onPointerEnter={e => scheduleHoverIntent(e.currentTarget, prefetch)}
        onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
        onFocus={prefetch}
        onClick={e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          prefetch();
          navigateWithPosterTransition(navigate, to, { state: { searchItem: pick } },
            e.currentTarget.parentElement!.querySelector('.pv-art'));
        }}
      >
        <div className="pv-copy">
          <h1 className={pick.title.length > 10 ? 'pv-long' : ''} data-logo={ready || undefined}>
            {logo && <img key={logo} src={logo} alt="" draggable={false} fetchPriority={current ? 'high' : 'low'}
              onLoad={() => setLoadedLogo(logo)} />}
            <span className={ready ? 'sr-only' : undefined}>{pick.title}</span>
          </h1>
          <div className="pv-meta">
            <span>{genres?.slice(0, 2).join(' · ') || (pick.mediaType === 'tv' ? '剧集' : '电影')}</span>
            {date && <span>{date}</span>}
          </div>
          {summary && <p>{ready && `「${pick.title}」`}{summary}</p>}
          {current && settled && meta ? <MultiRatingBar meta={meta} fallbackRating={pick.rating} compact /> :
            !!pick.rating && <div className="pv-score"><b>TMDB</b>{pick.rating.toFixed(1)}</div>}
        </div>
      </Link>
      {current && settled && meta?.trailerKey && (
        <TrailerPreview key={meta.trailerKey} videoId={meta.trailerKey} title={pick.title} />
      )}
    </div>
  );
}

export default function PreviewHero({ items, favorites }: {
  items: TMDBSearchItem[];
  favorites?: FavoriteItem[];
}) {
  const client = useQueryClient();
  const slides = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number } | null>(null);
  const [index, setIndex] = useState(0);
  const picks = items.filter(item => item.backdropPath || item.posterPath).slice(0, 8);
  const active = Math.min(index, picks.length - 1);
  const item = picks[active];
  useLayoutEffect(() => {
    const el = slides.current;
    if (el?.contains(document.activeElement)) {
      el.querySelector<HTMLElement>('[data-current] a')?.focus({ preventScroll: true });
    }
  }, [active]);
  const add = useMutation({
    mutationFn: (pick: TMDBSearchItem) => api.upsertFavorite({
      siteKey: 'tmdb',
      siteName: 'TMDB',
      vodId: `${pick.mediaType}_${pick.tmdbID}`,
      vodName: pick.title,
      vodPic: pick.posterPath ? `${pick.imageBase.replace(/\/+$/, '')}/t/p/w342${pick.posterPath}` : undefined,
      status: 'want',
      mediaType: pick.mediaType,
      tmdbType: pick.mediaType,
      tmdbId: pick.tmdbID,
      tmdbSeason: pick.mediaType === 'tv' ? 1 : undefined,
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['favorites'] }),
  });
  if (!item) return null;

  const saved = favorites?.some(fav => fav.tmdbId === item.tmdbID && fav.tmdbType === item.mediaType);
  const move = (to: number) => {
    const el = slides.current;
    if (!el) return;
    const next = (to + picks.length) % picks.length;
    el.scrollTo({
      left: next * el.clientWidth,
      behavior: Math.abs(next - active) > 1 || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  };

  return (
    <section className="pv-hero" aria-label="本周精选" aria-roledescription="轮播"
      onKeyDown={event => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        move(active + (event.key === 'ArrowRight' ? 1 : -1));
      }}
    >
      <div ref={slides} className="pv-slides no-scrollbar" data-tv-row="hero" tabIndex={-1}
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
          move(from + (Math.abs(dx) > el.clientWidth * .15 ? Math.sign(dx) : 0));
        }}
        onScroll={event => {
          const el = event.currentTarget;
          const next = Math.round(el.scrollLeft / el.clientWidth);
          if (next >= 0 && next < picks.length && next !== active) setIndex(next);
        }}
      >
        {picks.map((pick, i) => (
          <HeroSlide key={pick.mediaType + pick.tmdbID} pick={pick} current={i === active} />
        ))}
      </div>
      <div className="pv-hero-tools">
        {saved ? (
          <Link to="/favorites" aria-label="已在片单" title="已在片单"><Check /></Link>
        ) : (
          <button type="button" aria-label="加入片单" title="加入片单"
            disabled={add.isPending || !favorites} onClick={() => add.mutate(item)}><Plus /></button>
        )}
        {add.isError && add.variables === item && <span role="alert">加入失败，请重试</span>}
      </div>
      {picks.length > 1 && (
        <div className="pv-reel">
          <button type="button" aria-label="上一部" onClick={() => move(active - 1)}><ChevronLeft /></button>
          {picks.map((pick, i) => (
            <button type="button" className="pv-dot" key={pick.mediaType + pick.tmdbID}
              aria-current={i === active ? 'true' : undefined}
              aria-label={`第 ${i + 1} 部，${pick.title}`} title={pick.title}
              onClick={() => move(i)}
            />
          ))}
          <button type="button" aria-label="下一部" onClick={() => move(active + 1)}><ChevronRight /></button>
        </div>
      )}
    </section>
  );
}
