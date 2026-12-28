import { useMemo, useRef, useState } from 'react';
import {
  Bookmark, BookmarkMinus, ChevronDown, ChevronUp, Ellipsis, LayoutGrid, Loader2,
  PictureInPicture2, Plus, RefreshCw, Search, Trash2, X,
} from 'lucide-react';
import { proxyImageUrl } from '../../lib/api';
import { useBodyScrollLock, useEscapeKey } from '../../lib/mobile';
import {
  formatOnlineCount, PLATFORM_META,
  type LiveDualPreset, type LiveFavoriteItem, type LiveRoomStatus, type LiveSourceRef,
} from '../../lib/liveTypes';
import { SlidingTabs } from '../SlidingTabs';
import { SwipeableSheet } from '../SwipeableSheet';

export interface LiveFavoritesPanelProps {
  mode: 'lobby' | 'multi' | 'dual';
  favorites: LiveFavoriteItem[];
  statuses?: Record<string, LiveRoomStatus>;
  isRefreshing?: boolean;
  loadFailed?: boolean;
  onRefresh?: () => void;
  onOpenWatch?: (fav: LiveFavoriteItem) => void;
  onAddToMulti?: (ref: LiveSourceRef) => void;
  onAssignDual?: (slot: 'a' | 'b', ref: LiveSourceRef) => void;
  onRemoveFavorite?: (fav: LiveFavoriteItem) => void;
  onOpenTop4Multi?: (refs: LiveSourceRef[]) => void;
  presets?: LiveDualPreset[];
  onRetryPresets?: () => void;
  onOpenPreset?: (id?: string) => void;
  onRemovePreset?: (id: string) => void;
  selectedMultiKeys?: string[];
  onToggleMultiSlot?: (ref: LiveSourceRef) => void;
  dualKeyA?: string;
  dualKeyB?: string;
  collapsedLimit?: number;
  headerExtra?: React.ReactNode;
}

function Avatar({ name, src }: { name: string; src?: string }) {
  return (
    <span className="pv-fav-avatar" aria-hidden="true">
      {Array.from(name)[0]}
      {src && <img key={src} src={proxyImageUrl(src)} alt="" loading="lazy"
        onError={event => { event.currentTarget.hidden = true; }} />}
    </span>
  );
}

function FavoriteCover({ room, status }: { room: LiveSourceRef; status?: LiveRoomStatus }) {
  const [failed, setFailed] = useState('');
  const cover = status?.cover && failed !== status.cover ? status.cover : '';
  return (
    <span className="pv-fav-media">
      {cover ? (
        <img className="pv-fav-cover" src={proxyImageUrl(cover)} alt="" loading="lazy"
          decoding="async" onError={() => setFailed(cover)} />
      ) : (
        <>
          {room.avatar && <img className="pv-fav-blur" src={proxyImageUrl(room.avatar)} alt="" loading="lazy"
            onError={event => { event.currentTarget.hidden = true; }} />}
          <Avatar name={room.anchorName} src={room.avatar} />
        </>
      )}
      {status?.isLive ? (
        <span className="pv-fav-live">
          <span className="cb-eq-bars" aria-hidden="true"><i /><i /><i /></span>
          {status.online > 0 ? formatOnlineCount(status.online) : '直播中'}
        </span>
      ) : <span className="pv-fav-live">{status ? '未开播' : '待更新'}</span>}
    </span>
  );
}

type View = 'all' | 'live' | 'presets';

export function LiveFavoritesPanel({
  mode, favorites, statuses = {}, isRefreshing = false, loadFailed, onRefresh, onOpenWatch,
  onAddToMulti, onAssignDual, onRemoveFavorite, onOpenTop4Multi,
  presets, onRetryPresets, onOpenPreset, onRemovePreset, selectedMultiKeys = [], onToggleMultiSlot,
  dualKeyA, dualKeyB, collapsedLimit = 6, headerExtra,
}: LiveFavoritesPanelProps) {
  const lobby = mode === 'lobby';
  const [view, setView] = useState<View>('all');
  const [searchText, setSearchText] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [expanded, setExpanded] = useState(!lobby);
  const [menu, setMenu] = useState<LiveFavoriteItem>();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const close = () => {
    setOpen(false);
    opener.current?.focus({ preventScroll: true });
  };
  useBodyScrollLock(open);
  useEscapeKey(open, close);

  const sorted = useMemo(() => [...favorites].sort((a, b) => {
    const first = statuses[a.id];
    const second = statuses[b.id];
    if (!!first?.isLive !== !!second?.isLive) return first?.isLive ? -1 : 1;
    if (first?.isLive && second?.isLive && first.online !== second.online) return second.online - first.online;
    return b.addedAt - a.addedAt;
  }), [favorites, statuses]);

  const toSourceRef = (fav: LiveFavoriteItem): LiveSourceRef => {
    const st = statuses[fav.id];
    return {
      platform: fav.platform,
      roomId: fav.roomId,
      anchorName: st?.anchorName || fav.anchorName || fav.roomId,
      avatar: st?.avatar || fav.avatar,
      title: st?.title || fav.title,
    };
  };
  const live = sorted.filter(fav => statuses[fav.id]?.isLive);
  const keyword = searchText.trim().toLowerCase();
  const rooms = view === 'live' ? live : sorted;
  const filtered = keyword ? rooms.filter(fav => {
    const room = toSourceRef(fav);
    const platform = PLATFORM_META[room.platform];
    return [room.anchorName, room.title, room.roomId, platform.name, platform.short]
      .some(value => value?.toLowerCase().includes(keyword));
  }) : rooms;
  const visible = expanded || keyword ? filtered : filtered.slice(0, collapsedLimit);
  const groupSize = Math.min(4, live.length);
  const selected = menu && toSourceRef(menu);
  const title = mode === 'multi' ? '从收藏选房' : mode === 'dual' ? '从收藏选择 A / B 路' : '收藏主播';
  const searching = view !== 'presets' && favorites.length > 0 && (searchFocused || !!searchText);

  return (
    <section className="pv-fav-rooms" data-mode={mode} aria-label={title}>
      {!lobby && <h2>{title}</h2>}
      <div className="pv-fav-head" data-searching={searching || undefined}>
        <SlidingTabs<View>
          className="pv-fav-tabs" variant="glass" value={view} onChange={setView}
          items={[
            { value: 'all', label: <><span>全部<span className="pv-fav-long">主播</span></span><small>{favorites.length}</small></> },
            { value: 'live', label: <><i />直播中<small>{live.length}</small></> },
            ...(onOpenPreset ? [{ value: 'presets' as const, label: (
              <><span><span className="pv-fav-pair-prefix">双房</span>组合</span>
                {!!presets?.length && <small className="pv-fav-long">{presets.length}</small>}</>
            ) }] : []),
          ]}
        />
        {view === 'presets' ? (
          <button type="button" className="pv-fav-new" onClick={() => onOpenPreset?.()}><Plus size={16} />新建组合</button>
        ) : (
          <div className="pv-fav-tools">
            {favorites.length > 0 && (
              <div className="pv-fav-search">
                <Search size={17} />
                <input ref={search} type="search" enterKeyHint="search" value={searchText}
                  aria-label="搜索收藏主播" placeholder="搜索收藏主播"
                  onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
                  onKeyDown={event => {
                    if (event.key === 'Escape') { setSearchText(''); event.currentTarget.blur(); }
                  }}
                  onChange={event => setSearchText(event.target.value)} />
                {(searchText || searchFocused) && (
                  <button type="button" aria-label={searchText ? '清空收藏搜索' : '收起收藏搜索'}
                    onPointerDown={event => event.preventDefault()}
                    onClick={() => { setSearchText(''); search.current?.blur(); }}>
                    <X size={16} />
                  </button>
                )}
              </div>
            )}
            {lobby && onOpenTop4Multi && groupSize >= 2 && (
              <button type="button" title={`将人气最高的 ${groupSize} 位开播主播加入多屏`}
                aria-label={`前 ${groupSize} 位开播主播多屏同看`}
                onClick={() => onOpenTop4Multi(live.slice(0, groupSize).map(toSourceRef))}>
                <LayoutGrid size={17} /><span className="pv-fav-long">一键多屏</span>
              </button>
            )}
            {headerExtra}
            {onRefresh && <button type="button" className="pv-fav-refresh" onClick={onRefresh} disabled={isRefreshing}
              title="刷新开播状态" aria-label="刷新开播状态">
              <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
            </button>}
          </div>
        )}
      </div>

      {view === 'presets' ? (
        !presets?.length ? (
          <div className="pv-fav-empty" role="status">
            {onRetryPresets ? <>组合加载失败<button type="button" onClick={onRetryPresets}>重试</button></> :
              presets ? <><PictureInPicture2 />把两个常看的直播间存为组合，下次一起打开</> : '正在加载组合…'}
          </div>
        ) : (
          <div className="pv-fav-pairs">
            {presets.map(preset => (
              <div key={preset.id}>
                <button type="button" onClick={() => onOpenPreset?.(preset.id)}>
                  <Avatar name={preset.roomA.anchorName || preset.roomA.roomId} src={preset.roomA.avatar} />
                  <Avatar name={preset.roomB.anchorName || preset.roomB.roomId} src={preset.roomB.avatar} />
                  <span className="pv-fav-label">
                    <strong>{preset.name}</strong>
                    <span>{preset.roomA.anchorName || preset.roomA.roomId} · {preset.roomB.anchorName || preset.roomB.roomId}</span>
                  </span>
                  <small>{preset.offset > 0 ? '+' : ''}{preset.offset.toFixed(1)}s</small>
                </button>
                <button type="button" aria-label={`删除组合 ${preset.name}`} onClick={() => onRemovePreset?.(preset.id)}>
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        )
      ) : !visible.length ? (
        <div className="pv-fav-empty" role="status">
          {isRefreshing && !favorites.length ? <><Loader2 className="animate-spin" />正在加载收藏…</> :
            loadFailed ? <>收藏加载失败<button type="button" onClick={onRefresh}>重试</button></> :
            !favorites.length ? <><Bookmark />收藏主播后，就能在这里看到开播动态</> :
            keyword ? '没有匹配的收藏主播' : '暂无主播开播'}
          {!!favorites.length && <button type="button" onClick={() => { setView('all'); setSearchText(''); }}>查看全部</button>}
        </div>
      ) : (
        <>
          <div className="pv-fav-grid">
            {visible.map(fav => {
              const room = toSourceRef(fav);
              const status = statuses[fav.id];
              const name = room.anchorName;
              const platform = PLATFORM_META[room.platform];
              const slot = selectedMultiKeys.indexOf(fav.id);
              const liveLabel = status?.isLive ? '直播中' : status ? '未开播' : '待更新';
              return (
                <article key={fav.id} data-live={!!status?.isLive}>
                  <button type="button" className="pv-fav-main" title={room.title || name}
                    aria-label={`${name}，${platform.name}，${liveLabel}`}
                    aria-pressed={mode === 'multi' ? slot >= 0 : undefined}
                    onClick={() => {
                      if (lobby) onOpenWatch?.(fav);
                      else if (mode === 'multi') onToggleMultiSlot?.(room);
                      else onAssignDual?.(!dualKeyA ? 'a' : !dualKeyB ? 'b' : 'a', room);
                    }}>
                    {lobby && <FavoriteCover room={room} status={status} />}
                    <span className="pv-fav-identity">
                      <Avatar name={name} src={room.avatar} />
                      <span className="pv-fav-label">
                        <strong>{name}</strong>
                        <span><i style={{ background: platform.dotColor }} />{platform.short} · {room.title || liveLabel}</span>
                      </span>
                      {!lobby && <small>{status?.isLive && status.online ? formatOnlineCount(status.online) : liveLabel}</small>}
                    </span>
                    {mode === 'multi' && <span className="pv-fav-slot">{slot >= 0 ? slot + 1 : <Plus size={17} />}</span>}
                  </button>
                  {lobby && (
                    <button type="button" className="pv-fav-more" aria-label={`${name} 的更多操作`}
                      aria-haspopup="dialog" aria-expanded={open && menu?.id === fav.id}
                      onClick={event => { opener.current = event.currentTarget; setMenu(fav); setOpen(true); }}>
                      <Ellipsis size={18} />
                    </button>
                  )}
                  {mode === 'dual' && (['a', 'b'] as const).map(key => (
                    <button type="button" key={key} className="pv-fav-slot"
                      aria-label={`将 ${name} 设为 ${key.toUpperCase()} 路`}
                      aria-pressed={fav.id === (key === 'a' ? dualKeyA : dualKeyB)}
                      onClick={() => onAssignDual?.(key, room)}>{key.toUpperCase()}</button>
                  ))}
                </article>
              );
            })}
          </div>
          {filtered.length > collapsedLimit && !keyword && (
            <button type="button" className="pv-fav-expand" aria-expanded={expanded} onClick={event => {
              const panel = event.currentTarget.closest('.pv-fav-rooms');
              if (expanded && panel && panel.getBoundingClientRect().top < 0) {
                // 先定位再缩短页面，避免 WebKit 将滚动位置截到下方的推荐区。
                panel.scrollIntoView({ block: 'start', behavior: 'instant' });
              }
              setExpanded(!expanded);
            }}>
              {expanded ? <>收起列表<ChevronUp size={16} /></> : <>展开全部 {filtered.length} 位<ChevronDown size={16} /></>}
            </button>
          )}
        </>
      )}

      {menu && selected && (
        <SwipeableSheet open={open} onClose={close} maxWidthClass="max-w-sm" ariaLabel={`${selected.anchorName} 的直播操作`}>
          <div className="pv-fav-actions" onKeyDown={event => {
            if (event.key !== 'Tab') return;
            event.preventDefault();
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
            const current = buttons.findIndex(button => button === event.target);
            buttons[(current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
          }}>
            <div>
              <Avatar name={selected.anchorName} src={selected.avatar} />
              <strong className="truncate">{selected.anchorName}</strong>
              <button type="button" autoFocus aria-label="关闭" onClick={close}><X size={18} /></button>
            </div>
            {onAddToMulti && <button type="button" onClick={() => { close(); onAddToMulti(selected); }}>
              <LayoutGrid size={18} />加入多屏同看
            </button>}
            {onAssignDual && (['a', 'b'] as const).map(key => (
              <button key={key} type="button" onClick={() => { close(); onAssignDual(key, selected); }}>
                <PictureInPicture2 size={18} />设为双房合并 {key.toUpperCase()} 路
              </button>
            ))}
            {onRemoveFavorite && <button type="button" className="pv-fav-remove"
              onClick={() => { close(); onRemoveFavorite(menu); }}><BookmarkMinus size={18} />取消收藏</button>}
          </div>
        </SwipeableSheet>
      )}
    </section>
  );
}
