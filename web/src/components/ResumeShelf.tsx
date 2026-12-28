import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { Bookmark, CheckCircle2, ChevronRight, Ellipsis, Film, Info, Play, Trash2 } from 'lucide-react';
import { api, proxyImageUrl } from '../lib/api';
import { formatDuration, formatRelativeDate } from '../lib/player';
import {
  cancelHoverIntent, historyDetailUrl, historyPlayUrl, prefetchPlayFromHistory, scheduleHoverIntent,
} from '../lib/routePrefetch';
import type { WatchHistoryItem } from '../lib/types';
import { navigateWithPosterTransition } from '../lib/viewTransition';
import { lookupWatchFavorite, type WatchStatusIndex } from '../lib/watchStatus';
import { ShelfNav } from './DiscoveryShelf';
import { MediaActionMenu } from './MediaActionMenu';

export function ResumeArtwork({ item }: { item: WatchHistoryItem }) {
  const [failed, setFailed] = useState<string[]>([]);
  const wide = item.vodBackdrop && !failed.includes(item.vodBackdrop) ? item.vodBackdrop : '';
  const poster = item.vodPic && !failed.includes(item.vodPic) ? item.vodPic : '';
  return wide ? (
    <img key={wide} src={proxyImageUrl(wide)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(old => [...old, wide])} />
  ) : poster ? (
    <>
      <img className="pv-resume-blur" src={proxyImageUrl(poster)} alt="" loading="lazy" referrerPolicy="no-referrer" />
      <img key={poster} className="pv-resume-poster" src={proxyImageUrl(poster)} alt="" loading="lazy" referrerPolicy="no-referrer"
        onError={() => setFailed(old => [...old, poster])} />
    </>
  ) : <Film size={28} />;
}

function ResumePicture({ item }: { item: WatchHistoryItem }) {
  const time = formatDuration(item.progress);
  const progress = item.duration > 0 ? Math.min(100, item.progress / item.duration * 100) : 0;
  return (
    <span data-poster-key={`resume-${item.id}`} className="pv-resume-art">
      <ResumeArtwork item={item} />
      <span className="pv-resume-progress">
        <time>{item.progress > 0 ? `看到 ${time.length === 5 ? '00:' + time : time.padStart(8, '0')}` : '刚开始'}</time>
        <span><i style={{ width: `${progress}%` }} /></span>
      </span>
      <Play className="pv-resume-play" fill="currentColor" size={22} />
    </span>
  );
}

export function ResumeShelf({ items, watchStatus }: { items: WatchHistoryItem[]; watchStatus?: WatchStatusIndex }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const row = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [menu, setMenu] = useState<{ item: WatchHistoryItem; button: HTMLButtonElement }>();
  const favorite = menu && watchStatus && lookupWatchFavorite(watchStatus, menu.item);

  const action = useMutation({
    mutationFn: async (choice: 'want' | 'watched' | 'remove') => {
      if (!menu) return;
      const { id, siteKey, siteName, vodId, vodName, vodPic, tmdbType, tmdbId, tmdbSeason } = menu.item;
      if (choice === 'remove') await api.deleteHistory(id);
      else if (favorite) await api.updateFavorite(favorite.id, { status: choice });
      else await api.upsertFavorite({
        siteKey, siteName, vodId, vodName, vodPic, tmdbType, tmdbId, tmdbSeason,
        mediaType: tmdbType, status: choice,
      });
      await client.invalidateQueries({ queryKey: [choice === 'remove' ? 'history' : 'favorites'] });
    },
    onSuccess: () => dialog.current?.close(),
  });

  function openDetails(item: WatchHistoryItem) {
    const frame = menu?.button.parentElement?.querySelector<HTMLElement>('[data-poster-key]');
    const previewItem = { vod_id: item.vodId, vod_name: item.vodName, vod_pic: item.vodPic };
    dialog.current?.close();
    navigateWithPosterTransition(navigate, historyDetailUrl(item), { state: { previewItem } }, frame ?? null);
  }

  return (
    <section className="pv-resume">
      <div className="pv-shelf-title">
        <h2><Link to="/history" aria-label="继续观看，查看全部记录">继续观看<ChevronRight /></Link></h2>
        {items.length > 1 && <ShelfNav row={row} label="观看记录" />}
      </div>
      <div ref={row} data-tv-row="resume" className="no-scrollbar">
        {items.map(item => {
          const episode = item.tmdbType === 'movie' ? null
            : (item.episodeTitle || item.episodeName || `第${item.episodeIndex + 1}集`).replace(/^第\s*(\d+)\s*集$/, '第$1集');
          const prefetch = () => prefetchPlayFromHistory(client, item);
          const openMenu = (button: HTMLButtonElement) => {
            action.reset();
            setMenu({ item, button });
          };
          return (
            <div key={item.id} data-tv-card="" className="pv-resume-card">
              <button type="button" data-tv-id={`resume-${item.id}`} aria-label={`继续播放 ${item.vodName}`}
                onMouseEnter={e => scheduleHoverIntent(e.currentTarget, prefetch)}
                onMouseLeave={e => cancelHoverIntent(e.currentTarget)}
                onPointerDown={e => { if (e.button === 0) prefetch(); }}
                onContextMenu={e => { e.preventDefault(); openMenu(e.currentTarget); }}
                onClick={() => navigate(historyPlayUrl(item), { state: { resumeHistory: item } })}>
                <ResumePicture item={item} />
                <span className="pv-resume-name">
                  <strong>{item.vodName}</strong>
                  <span className="pv-resume-meta">
                    {episode && <small>{item.tmdbSeason ? `第${item.tmdbSeason}季 · ` : ''}{episode}</small>}
                    <time>{formatRelativeDate(item.updatedAt).replaceAll(' ', '')}</time>
                  </span>
                </span>
              </button>
              <button type="button" className="pv-resume-more" aria-label={`${item.vodName} 的更多操作`}
                aria-haspopup="dialog" aria-expanded={menu?.item.id === item.id}
                onClick={e => openMenu(e.currentTarget)}>
                <Ellipsis size={18} />
              </button>
            </div>
          );
        })}
      </div>
      {menu && (
        <MediaActionMenu ref={dialog} anchor={menu.button} title={menu.item.vodName} onClose={() => setMenu(undefined)}>
          <button type="button" onClick={() => openDetails(menu.item)}><Info />查看详情</button>
          {favorite ? <Link to="/favorites"><Bookmark />查看我的片单</Link> : (
            <button type="button" disabled={!watchStatus || action.isPending} onClick={() => action.mutate('want')}><Bookmark />加入片单</button>
          )}
          <button type="button" disabled={!watchStatus || action.isPending || favorite?.status === 'watched'}
            onClick={() => action.mutate('watched')}><CheckCircle2 />{favorite?.status === 'watched' ? '已看' : '标记已看'}</button>
          <button type="button" className="pv-resume-remove" disabled={action.isPending} onClick={() => action.mutate('remove')}><Trash2 />移除观看记录</button>
          {action.isError && <p role="alert">操作失败，请重试</p>}
        </MediaActionMenu>
      )}
    </section>
  );
}
