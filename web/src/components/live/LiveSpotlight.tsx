import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bookmark, Play, Radio } from 'lucide-react';
import { proxyImageUrl } from '../../lib/api';
import { formatOnlineCount, PLATFORM_META, type LiveRoomCard } from '../../lib/liveTypes';

interface LiveSpotlightProps {
  rooms: LiveRoomCard[];
  favorites: Set<string>;
  onFavorite: (room: LiveRoomCard) => void;
  busy: boolean;
}

// 只显示静态封面，选定房间并进入后再连接直播和弹幕。
export function LiveSpotlight({ rooms, favorites, onFavorite, busy }: LiveSpotlightProps) {
  const [index, setIndex] = useState(0);
  const picks = rooms.filter(room => room.isLive && room.cover).slice(0, 4);
  if (!picks.length) return null;
  const active = picks[index] ?? picks[0];
  const saved = favorites.has(`${active.platform}:${active.roomId}`);

  return (
    <section className="pv-onair" aria-label="推荐直播">
      <div className="pv-onair-stage">
        <img key={active.cover} src={proxyImageUrl(active.cover)} alt="" fetchPriority="high"
          onError={event => { event.currentTarget.hidden = true; }} />
        <div className="pv-onair-copy" aria-live="polite">
          <div className="pv-onair-label">
            <Radio size={17} />正在直播
            <span>{PLATFORM_META[active.platform].name}</span>
          </div>
          <h1>{active.title || active.anchorName}</h1>
          <p>
            {[active.anchorName, active.category, active.online ? formatOnlineCount(active.online) + ' 热度' : '']
              .filter(Boolean).join(' · ')}
          </p>
          <div className="pv-actions">
            <Link to={`/live/watch/${active.platform}/${encodeURIComponent(active.roomId)}`}
              state={{ previewRoom: active, fromLobby: true }}>
              <Play size={16} fill="currentColor" />进入直播间
            </Link>
            <button type="button" disabled={busy} aria-pressed={saved} onClick={() => onFavorite(active)}>
              <Bookmark size={16} fill={saved ? 'currentColor' : 'none'} />{saved ? '已收藏' : '收藏主播'}
            </button>
          </div>
        </div>
      </div>
      {picks.length > 1 && (
        <div className="pv-onair-list" aria-label="切换推荐直播">
          {picks.map((room, i) => (
            <button key={room.platform + room.roomId} type="button" aria-pressed={room === active}
              aria-label={'预览 ' + room.anchorName} onClick={() => setIndex(i)}>
              <img src={proxyImageUrl(room.cover)} alt="" decoding="async"
                onError={event => { event.currentTarget.hidden = true; }} />
              <span>
                <strong>{room.anchorName}</strong>
                <small>{room.category || PLATFORM_META[room.platform].name}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
