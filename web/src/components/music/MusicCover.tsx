import { useEffect, useState } from 'react';
import { Disc3, UserRound } from 'lucide-react';

interface MusicCoverProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackIcon?: 'disc' | 'artist';
}

export function MusicCover({
  src,
  alt,
  className = 'h-10 w-10 rounded-lg',
  fallbackIcon = 'disc',
}: MusicCoverProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const valid = Boolean(src) && !failed;

  return (
    <div
      className={`relative shrink-0 overflow-hidden border border-white/8 bg-[#171a22] ${className}`}
    >
      {valid ? (
        <img
          src={src!}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-[#151820] text-zinc-600">
          {fallbackIcon === 'artist' ? (
            <UserRound className="h-[46%] w-[46%]" strokeWidth={1.4} />
          ) : (
            <Disc3 className="h-[46%] w-[46%]" strokeWidth={1.4} />
          )}
        </div>
      )}
    </div>
  );
}

export function formatMusicTime(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatAudioSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
