import { Fragment, type KeyboardEvent, type MouseEvent } from 'react';
import type { MusicArtistRef, MusicPlatform } from '../../lib/musicTypes';

export function parseArtistRefs(
  artist: string,
  artists?: MusicArtistRef[],
  platform?: MusicPlatform,
): MusicArtistRef[] {
  if (artists && artists.length > 0) {
    return artists
      .filter(a => a.name?.trim())
      .map(a => ({
        ...a,
        name: a.name.trim(),
        platform: a.platform ?? platform,
      }));
  }
  const raw = (artist || '').trim();
  if (!raw) return [];
  const parts = raw.includes(' / ')
    ? raw.split(/\s+\/\s+/)
    : raw.includes('、')
      ? raw.split(/\s*、\s*/)
      : [raw];
  return parts
    .map(p => p.trim())
    .filter(Boolean)
    .map(name => ({ name, platform }));
}

export function buildMusicArtistParams(artist: MusicArtistRef): URLSearchParams {
  const params = new URLSearchParams({ view: 'artist' });
  const id = artist.mid || artist.id;
  if (artist.platform) params.set('platform', artist.platform);
  if (id) params.set('id', id);
  if (artist.name) params.set('name', artist.name);
  return params;
}

export function buildMusicArtistUrl(artist: MusicArtistRef): string {
  return `/music?${buildMusicArtistParams(artist).toString()}`;
}

export function buildMusicAlbumParams(input: {
  platform?: MusicPlatform;
  id?: string;
  title?: string;
  artist?: string;
}): URLSearchParams {
  const params = new URLSearchParams({ view: 'album' });
  if (input.platform) params.set('platform', input.platform);
  if (input.id) params.set('id', input.id);
  if (input.title) params.set('title', input.title);
  if (input.artist) params.set('artist', input.artist);
  return params;
}

export function buildMusicAlbumUrl(input: {
  platform?: MusicPlatform;
  id?: string;
  title?: string;
  artist?: string;
}): string {
  return `/music?${buildMusicAlbumParams(input).toString()}`;
}

interface MusicArtistLinksProps {
  artist: string;
  artists?: MusicArtistRef[];
  platform?: MusicPlatform;
  onArtistClick: (artist: MusicArtistRef) => void;
  className?: string;
  linkClassName?: string;
  asSpan?: boolean;
  fallback?: string;
}

export function MusicArtistLinks({
  artist,
  artists,
  platform,
  onArtistClick,
  className = '',
  linkClassName = '',
  asSpan = false,
  fallback = '未知歌手',
}: MusicArtistLinksProps) {
  const list = parseArtistRefs(artist, artists, platform);
  if (list.length === 0) {
    return <span className={className}>{fallback}</span>;
  }

  const handleTrigger = (e: MouseEvent, item: MusicArtistRef) => {
    e.stopPropagation();
    onArtistClick(item);
  };

  const handleKeyDown = (e: KeyboardEvent, item: MusicArtistRef) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      onArtistClick(item);
    }
  };

  return (
    <span className={className}>
      {list.map((item, idx) => (
        <Fragment key={`${item.name}-${item.mid || item.id || idx}`}>
          {idx > 0 && <span className="mx-1 text-current opacity-50">/</span>}
          {asSpan ? (
            <span
              role="button"
              tabIndex={0}
              title={`查看歌手：${item.name}`}
              onClick={e => handleTrigger(e, item)}
              onKeyDown={e => handleKeyDown(e, item)}
              className={`cursor-pointer transition-colors hover:text-[#ededf0] hover:underline ${linkClassName}`}
            >
              {item.name}
            </span>
          ) : (
            <button
              type="button"
              title={`查看歌手：${item.name}`}
              onClick={e => handleTrigger(e, item)}
              className={`inline cursor-pointer text-left transition-colors hover:text-[#ededf0] hover:underline ${linkClassName}`}
            >
              {item.name}
            </button>
          )}
        </Fragment>
      ))}
    </span>
  );
}
