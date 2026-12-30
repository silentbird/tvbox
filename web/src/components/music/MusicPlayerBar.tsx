import type { MouseEvent, PointerEvent, WheelEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ChevronUp,
  Heart,
  ListMusic,
  Loader2,
  Pause,
  Play,
  Radio,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { isPreview } from '../../lib/preview';
import { formatMusicAudioSpec } from '../../lib/musicDspConfig';
import { MusicSeekBar } from './MusicSeekBar';
import { useMusicPlayer } from '../../lib/musicPlayerContext';
import { formatMusicTime, MusicCover } from './MusicCover';
import {
  buildMusicAlbumUrl,
  buildMusicArtistUrl,
  MusicArtistLinks,
} from './MusicArtistLinks';

export function MusicPlayerBar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const {
    currentTrack,
    resolved,
    status,
    error,
    positionSec,
    durationSec,
    volume,
    muted,
    repeatMode,
    dspActive,
    dspBadgeLabel,
    openSoundPanel,
    nowPlayingOpen,
    roamingMode,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    toggleMute,
    cycleRepeatMode,
    toggleFavorite,
    isFavorite,
    openNowPlaying,
    stopAndClear,
  } = useMusicPlayer();

  const isVideoPlayRoute =
    pathname.startsWith('/play/') ||
    pathname.startsWith('/live/watch/') ||
    pathname.startsWith('/live/studio');

  // 展开全屏播放页、无播放曲目或处于视频沉浸播放页时隐藏，绝不出现双重播控栏
  if (!currentTrack || nowPlayingOpen || isVideoPlayRoute) return null;

  const pct = durationSec > 0 ? Math.min(100, (positionSec / durationSec) * 100) : 0;
  const liked = isFavorite(currentTrack.id);
  const isPlayingOrLoading = status === 'playing' || status === 'loading';
  const isHiRes = Boolean(resolved?.spec?.isHiRes || resolved?.actualQuality === 'Hi-Res');
  const isFlac = isHiRes || resolved?.actualQuality === 'FLAC' || resolved?.format === 'FLAC';
  const specCompact = formatMusicAudioSpec(resolved?.spec, { compact: true });

  const handleScrub = (e: MouseEvent<HTMLDivElement>) => {
    if (!durationSec) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seek(durationSec * ratio);
  };

  const applyVolumeFromClientX = (el: HTMLDivElement, clientX: number) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setVolume(ratio);
  };

  const handleVolPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    applyVolumeFromClientX(e.currentTarget, e.clientX);
  };

  const handleVolPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    applyVolumeFromClientX(e.currentTarget, e.clientX);
  };

  const handleVolWheel = (e: WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    setVolume((muted ? 0 : volume) + delta);
  };

  const displayVolPct = muted ? 0 : Math.round(volume * 100);

  return (
    <div
      role="region"
      aria-label="全局音乐播放栏"
      className="pv-music-bar fixed inset-x-0 bottom-[calc(52px+env(safe-area-inset-bottom))] z-30 border-t border-white/8 bg-[#101218]/96 backdrop-blur-xl sm:bottom-0"
    >
      {/* 顶部细进度条 */}
      {isPreview ? <MusicSeekBar /> : (
        <div
          onClick={handleScrub}
          title="点击跳转进度"
          className="group absolute inset-x-0 -top-1.5 flex h-3 cursor-pointer items-center"
        >
          <div className="h-[2px] w-full bg-white/8 transition-[height] duration-150 group-hover:h-1">
            <div className="h-full bg-[#d9a441]" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      <div className="mx-auto grid h-16 max-w-[1440px] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 sm:h-[72px] sm:grid-cols-[minmax(200px,1fr)_minmax(240px,1.2fr)_minmax(200px,1fr)] sm:px-6">
        {/* 左侧：封面与曲目信息 */}
        <div
          role="button"
          tabIndex={0}
          onKeyDown={e => {
            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              openNowPlaying('lyrics');
            }
          }}
          onClick={() => openNowPlaying('lyrics')}
          className="flex min-w-0 cursor-pointer items-center gap-3"
          title="展开播放界面"
        >
          <MusicCover
            src={currentTrack.cover}
            alt={currentTrack.title}
            className="h-10 w-10 rounded-lg sm:h-11 sm:w-11"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-medium text-[#ededf0]">
                {currentTrack.title}
              </span>
              {roamingMode !== 'off' && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded bg-[#d9a441]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#d9a441]">
                  <Radio className="h-2.5 w-2.5 animate-pulse" strokeWidth={1.8} />
                  漫游
                </span>
              )}
            </div>
            <div
              className={`truncate text-xs ${
                status === 'error' ? 'text-[#e5484d]' : 'text-[#6c707a]'
              }`}
            >
              {status === 'error' ? (
                error || '加载失败'
              ) : status === 'loading' ? (
                '正在解析无损音源…'
              ) : (
                <>
                  <MusicArtistLinks
                    artist={currentTrack.artist}
                    artists={currentTrack.artists}
                    platform={currentTrack.platform}
                    onArtistClick={artist => navigate(buildMusicArtistUrl(artist))}
                  />
                  {currentTrack.album && (
                    <>
                      <span className="mx-1 opacity-60">·</span>
                      <button
                        type="button"
                        title={`查看专辑：${currentTrack.album}`}
                        onClick={e => {
                          e.stopPropagation();
                          navigate(
                            buildMusicAlbumUrl({
                              platform: currentTrack.platform,
                              id:
                                currentTrack.albumMid ||
                                (currentTrack.albumId !== undefined
                                  ? String(currentTrack.albumId)
                                  : undefined),
                              title: currentTrack.album,
                              artist: currentTrack.artist,
                            }),
                          );
                        }}
                        className="inline cursor-pointer transition-colors hover:text-[#ededf0] hover:underline"
                      >
                        {currentTrack.album}
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* 中间：播放控制 */}
        <div className="flex items-center justify-end gap-1.5 sm:flex-col sm:justify-center sm:gap-1">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={cycleRepeatMode}
              title={
                repeatMode === 'one' ? '单曲循环' : repeatMode === 'shuffle' ? '随机播放' : '列表循环'
              }
              className="hidden h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0] sm:inline-flex"
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="h-4 w-4" strokeWidth={1.5} />
              ) : repeatMode === 'shuffle' ? (
                <Shuffle className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <Repeat className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>
            <button
              type="button"
              onClick={prevTrack}
              title="上一首"
              className="hidden h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0] sm:inline-flex"
            >
              <SkipBack className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              title={isPlayingOrLoading ? '暂停' : '播放'}
              className="pv-music-toggle inline-flex h-9 w-9 items-center justify-center rounded-full bg-[#ededf0] text-[#0b0c10] transition-opacity hover:opacity-90 active:scale-95"
            >
              {status === 'loading' ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
              ) : status === 'playing' ? (
                <Pause className="h-4 w-4 fill-current" strokeWidth={1.5} />
              ) : (
                <Play className="ml-0.5 h-4 w-4 fill-current" strokeWidth={1.5} />
              )}
            </button>
            <button
              type="button"
              onClick={nextTrack}
              title="下一首"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
            >
              <SkipForward className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => void toggleFavorite(currentTrack)}
              title={liked ? '取消喜欢' : '喜欢'}
              className="hidden h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0] sm:inline-flex"
            >
              <Heart
                className={`h-4 w-4 ${liked ? 'fill-[#e5484d] text-[#e5484d]' : ''}`}
                strokeWidth={1.5}
              />
            </button>
            {isPreview && (
              <button type="button" title="播放队列" onClick={() => openNowPlaying('queue')}
                className="pv-mobile-queue hidden h-9 w-8 items-center justify-center text-zinc-300">
                <ListMusic size={18} />
              </button>
            )}
            <button
              type="button"
              onClick={stopAndClear}
              title="停止并关闭播放栏"
              aria-label="停止并关闭音乐播放栏"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0] active:scale-92 sm:hidden"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
          <div className="hidden font-mono text-[11px] tabular-nums text-[#6c707a] sm:block">
            {formatMusicTime(positionSec)} / {formatMusicTime(durationSec)}
          </div>
        </div>

        {/* 右侧：音源状态微标 + 音量 + 队列 + 展开/关闭 */}
        <div className="hidden items-center justify-end gap-1.5 sm:flex">
          {resolved && (
            <button
              type="button"
              onClick={() => openNowPlaying('sources')}
              title={`${resolved.actualQuality}${specCompact ? ` · ${specCompact}` : ''} · ${resolved.sourceName}（点击切换当前曲目音源）`}
              className="inline-flex h-6 min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/8 bg-[#13151c] px-2 font-mono text-[11px] leading-none tabular-nums text-[#9b9fa8] transition-colors hover:border-white/16 hover:text-[#ededf0]"
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  isHiRes ? 'bg-[#d9a441]' : isFlac ? 'bg-[#4cc38a]' : 'bg-[#d9a441]'
                }`}
              />
              <span
                className={`shrink-0 whitespace-nowrap font-medium ${
                  isHiRes ? 'text-[#d9a441]' : 'text-[#ededf0]'
                }`}
              >
                {resolved.actualQuality}
              </span>
              {specCompact && (
                <span className="hidden shrink-0 text-[10px] text-[#9b9fa8] xl:inline">
                  {specCompact}
                </span>
              )}
              <span className="max-w-[96px] truncate">{resolved.sourceName}</span>
            </button>
          )}
          <button
            type="button"
            onClick={openSoundPanel}
            title={`音质与音效工作台（${dspBadgeLabel}）`}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-white/6 ${
              dspActive ? 'text-[#d9a441]' : 'text-[#9b9fa8] hover:text-[#ededf0]'
            }`}
          >
            <Sliders className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <div className="hidden items-center gap-1 md:inline-flex" onWheel={handleVolWheel}>
            <button
              type="button"
              onClick={toggleMute}
              title={muted || volume === 0 ? '取消静音' : `静音 (${displayVolPct}%)`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
            >
              {muted || volume === 0 ? (
                <VolumeX className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <Volume2 className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>
            <div
              role="slider"
              aria-label="音量"
              tabIndex={0}
              onKeyDown={e => {
                if (!['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(e.key)) return;
                e.preventDefault();
                const delta = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 0.05 : -0.05;
                setVolume((muted ? 0 : volume) + delta);
              }}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={displayVolPct}
              title={`音量 ${displayVolPct}%（支持拖拽与滚轮）`}
              onPointerDown={handleVolPointerDown}
              onPointerMove={handleVolPointerMove}
              className="group flex h-6 w-20 cursor-pointer touch-none items-center"
            >
              <div className="relative h-[3px] w-full rounded-full bg-white/14 transition-[height] duration-150 group-hover:h-1">
                <div
                  className="h-full rounded-full bg-[#9b9fa8] transition-colors group-hover:bg-[#d9a441]"
                  style={{ width: `${displayVolPct}%` }}
                />
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openNowPlaying('queue')}
            title="播放队列"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
          >
            <ListMusic className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => openNowPlaying('lyrics')}
            title="展开播放页"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
          >
            <ChevronUp className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={stopAndClear}
            title="停止并关闭播放栏"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#6c707a] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
      </div>
    </div>
  );
}
