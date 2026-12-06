import { memo, useState } from 'react';
import type { LiveDanmakuSegment } from '../../lib/liveTypes';

interface LiveDanmakuContentProps {
  text: string;
  segments?: LiveDanmakuSegment[];
  /** 是否使用更紧凑尺寸（例如双房紧凑列表或紧凑模式） */
  compact?: boolean;
}

function EmojiImg({
  alt,
  url,
  isBig,
  standalone,
  compact,
}: {
  alt: string;
  url: string;
  isBig?: boolean;
  standalone?: boolean;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  if (failed || !url) {
    return <span>{alt}</span>;
  }

  if (isBig && standalone) {
    return (
      <img
        src={url}
        alt={alt}
        title={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`mt-1 block w-auto rounded object-contain select-none ${
          compact ? 'max-h-10 max-w-[132px]' : 'max-h-12 max-w-[168px]'
        }`}
      />
    );
  }

  if (isBig) {
    return (
      <img
        src={url}
        alt={alt}
        title={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="mx-0.5 inline-block h-7 w-auto max-w-[120px] align-middle object-contain select-none"
      />
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      title={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="mx-0.5 inline-block h-[1.35em] w-auto max-w-[3.2em] align-[-0.28em] object-contain select-none"
    />
  );
}

export const LiveDanmakuContent = memo(function LiveDanmakuContent({
  text,
  segments,
  compact = false,
}: LiveDanmakuContentProps) {
  if (!segments || segments.length === 0) {
    return <>{text}</>;
  }

  const standaloneBig = segments.length === 1 && segments[0].type === 'emoji' && Boolean(segments[0].isBig);

  return (
    <>
      {segments.map((seg, idx) =>
        seg.type === 'text' ? (
          <span key={idx}>{seg.text}</span>
        ) : (
          <EmojiImg
            key={`${idx}_${seg.url}`}
            alt={seg.alt}
            url={seg.url}
            isBig={seg.isBig}
            standalone={standaloneBig}
            compact={compact}
          />
        ),
      )}
    </>
  );
});
