import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Star, X } from 'lucide-react';
import { tmdbImageUrl } from '../lib/api';
import { useBodyScrollLock } from '../lib/mobile';
import type { VodMetadata } from '../lib/types';
import { ShelfNav } from './DiscoveryShelf';
import { TmdbPoster } from './TmdbPoster';

export function WorkGallery({ meta }: { meta: VodMetadata }) {
  const photos = useRef<HTMLDivElement>(null);
  const related = useRef<HTMLDivElement>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useBodyScrollLock(open);
  const stills = meta.backdropPaths ?? [];
  const similar = meta.similar ?? [];

  function move(step: number) {
    const row = strip.current!;
    const index = Math.round(row.scrollLeft / row.clientWidth);
    const next = (index + step + stills.length) % stills.length;
    row.scrollTo({ left: next * row.clientWidth, behavior: Math.abs(index - next) > 1 ? 'instant' : 'auto' });
  }

  return (
    <div className="pv-gallery">
      {meta.genres.length > 0 && (
        <section>
          <h2>分类</h2>
          <div className="pv-work-genres">
            {meta.genres.map((genre, i) => {
              const id = meta.genreIds?.[i];
              return id ? (
                <Link key={id} to={`/?tcat=filter&tf_type=${meta.mediaType}&tf_genres=${id}`}>{genre}</Link>
              ) : <span key={genre}>{genre}</span>;
            })}
          </div>
        </section>
      )}
      {stills.length > 0 && (
        <section>
          <div className="pv-shelf-title">
            <h2>剧照</h2>
            {stills.length > 1 && <ShelfNav row={photos} label="剧照" />}
          </div>
          <div className="pv-work-row no-scrollbar" data-tv-row="stills" ref={photos}>
            {stills.map((path, i) => (
              <button type="button" key={path} aria-label={`查看第 ${i + 1} 张剧照`} onClick={() => {
                viewer.current!.showModal();
                const row = strip.current!;
                row.scrollTo({ left: i * row.clientWidth, behavior: 'instant' });
                setOpen(true);
              }}>
                <img src={tmdbImageUrl(meta.imageBase, path, 'w500')} alt="" loading="lazy" />
              </button>
            ))}
          </div>
          <dialog ref={viewer} className="pv-photo-viewer" aria-label={`${meta.title} 剧照`}
            onClose={() => setOpen(false)} onKeyDown={e => {
              if (e.key === 'ArrowLeft') move(-1);
              if (e.key === 'ArrowRight') move(1);
            }}>
            <div className="no-scrollbar" ref={strip}>
              {stills.map((path, i) => (
                <img key={path} src={tmdbImageUrl(meta.imageBase, path, 'w1280')} alt={`${meta.title} 剧照 ${i + 1}`} loading="lazy" />
              ))}
            </div>
            <button type="button" data-tv-dismiss="" aria-label="关闭剧照" onClick={() => viewer.current?.close()}><X /></button>
            {stills.length > 1 && <>
              <button type="button" aria-label="上一张剧照" onClick={() => move(-1)}><ChevronLeft /></button>
              <button type="button" aria-label="下一张剧照" onClick={() => move(1)}><ChevronRight /></button>
            </>}
          </dialog>
        </section>
      )}
      {similar.length > 0 && (
        <section>
          <div className="pv-shelf-title">
            <h2>相似作品</h2>
            <ShelfNav row={related} label="相似作品" />
          </div>
          <div className="pv-work-row no-scrollbar" data-tv-row="similar" ref={related}>
            {similar.map(item => (
              <Link key={item.tmdbID} to={`/tmdb/${item.mediaType}/${item.tmdbID}`} state={{ searchItem: item }}>
                <div><TmdbPoster item={item} wide /></div>
                <span>
                  <strong>{item.title}</strong>
                  {!!item.rating && <span><Star size={12} fill="currentColor" />{item.rating.toFixed(1)}</span>}
                  {item.year && <small>{item.year}</small>}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
