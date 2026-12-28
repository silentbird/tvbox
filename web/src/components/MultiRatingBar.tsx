import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Star } from 'lucide-react';
import { api } from '../lib/api';
import type { ExternalRatingItem, VodMetadata } from '../lib/types';

interface MultiRatingBarProps {
  meta?: VodMetadata | null;
  compact?: boolean;
  fallbackTitle?: string;
  fallbackYear?: string;
  fallbackRating?: number;
  className?: string;
}

function formatVotes(votes?: number): string | null {
  if (!votes || votes <= 0) return null;
  if (votes >= 100_000_000) return `${(votes / 100_000_000).toFixed(1)}亿`;
  if (votes >= 10_000) return `${(votes / 10_000).toFixed(1)}万`;
  if (votes >= 1_000) return `${(votes / 1_000).toFixed(1)}千`;
  return String(votes);
}

function TomatoIcon({ score }: { score: number }) {
  if (score >= 60) {
    return (
      <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="13.5" r="8" fill="#fa320a" />
        <ellipse
          cx="9.2"
          cy="11.2"
          rx="2.1"
          ry="1.2"
          transform="rotate(-25 9.2 11.2)"
          fill="rgba(255,255,255,0.38)"
        />
        <path
          d="M12 6.2C11.4 4.2 9.4 3.4 8 4.2C9.5 4.8 10.4 5.7 10.6 6.8C9 6.3 7.5 6.8 6.8 7.8C8.6 7.5 10.2 7.8 11.4 8.5C12.6 7.7 14.3 7.4 16.4 7.7C15.5 6.6 14 6.2 12.9 6.6C13.4 5.2 14.5 4.4 16 3.9C14.1 3.5 12.6 4.4 12 6.2Z"
          fill="#22c55e"
        />
      </svg>
    );
  }
  return (
    <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 4.5C13.6 4.5 14.3 6.7 16 6.8C17.8 6.9 19.7 5.8 20.1 7.6C20.5 9.4 18.2 10.5 18.7 12.4C19.2 14.2 21.1 15.1 19.9 16.7C18.7 18.3 16.5 16.8 15 17.8C13.6 18.8 13.7 21 11.8 20.8C9.9 20.6 10.1 18.4 8.6 17.7C7.1 17 4.9 18.1 4.1 16.4C3.3 14.8 5.4 13.6 5.2 11.8C5 10.1 3.1 8.8 4.4 7.4C5.7 6 7.7 7.4 9.2 6.7C10.5 6.1 10.6 4.5 12 4.5Z"
        fill="#65a30d"
      />
      <circle cx="9.8" cy="11.8" r="1.3" fill="#bef264" opacity="0.6" />
    </svg>
  );
}

function PopcornIcon({ score }: { score: number }) {
  const fill = score >= 60 ? '#fbbf24' : '#94a3b8';
  return (
    <svg className="h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6.5 10.5H17.5L16.1 20.5H7.9L6.5 10.5Z" fill="#ef4444" stroke="#fca5a5" strokeWidth="1" />
      <path d="M9.8 10.5L10.3 20.5M14.2 10.5L13.7 20.5" stroke="#fff" strokeWidth="1.4" opacity="0.85" />
      <circle cx="8.5" cy="8.2" r="2.5" fill={fill} />
      <circle cx="12" cy="6.8" r="2.8" fill={fill} />
      <circle cx="15.5" cy="8.2" r="2.5" fill={fill} />
    </svg>
  );
}

function LetterboxdIcon() {
  return (
    <svg className="h-3 w-5 shrink-0" viewBox="0 0 36 14" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="5.5" fill="#ff8000" />
      <circle cx="18" cy="7" r="5.5" fill="#00e054" fillOpacity="0.92" />
      <circle cx="29" cy="7" r="5.5" fill="#40bcf4" fillOpacity="0.92" />
    </svg>
  );
}

function buildTooltip(item: ExternalRatingItem): string {
  const parts: string[] = [];
  if (item.source === 'rotten_tomatoes') {
    const status = item.certified ? '新鲜认证' : item.score >= 60 ? '新鲜' : '烂番茄';
    parts.push(`烂番茄影评人 ${item.displayScore}（${status}）`);
    if (item.audienceScore !== undefined) {
      parts.push(`观众爆米花 ${item.audienceScore}%`);
    }
  } else {
    parts.push(`${item.label} ${item.displayScore}/${item.scale}`);
  }
  const votesText = formatVotes(item.votes);
  if (votesText) parts.push(`${votesText}人评分`);
  parts.push(item.isDirectUrl === false ? `点击前往 ${item.label} 搜索` : `点击前往 ${item.label} 详情页`);
  return parts.join(' · ');
}

function RatingBadge({ item, compact }: { item: ExternalRatingItem; compact?: boolean }) {
  const votesText = compact ? null : formatVotes(item.votes);
  const title = buildTooltip(item);

  const hoverClassBySource: Record<ExternalRatingItem['source'], string> = {
    tmdb: 'hover:border-sky-400/50 hover:bg-sky-400/12',
    imdb: 'hover:border-amber-400/55 hover:bg-amber-400/12',
    douban: 'hover:border-emerald-400/55 hover:bg-emerald-400/12',
    rotten_tomatoes: 'hover:border-rose-400/55 hover:bg-rose-400/12',
    metacritic: 'hover:border-yellow-400/50 hover:bg-yellow-400/12',
    letterboxd: 'hover:border-emerald-400/50 hover:bg-emerald-400/12',
    bangumi: 'hover:border-pink-400/55 hover:bg-pink-400/12',
    anilist: 'hover:border-cyan-400/55 hover:bg-cyan-400/12',
  };

  const renderInner = () => {
    switch (item.source) {
      case 'tmdb':
        return (
          <>
            <span className="inline-flex items-center rounded bg-gradient-to-br from-[#90cea1] to-[#01b4e4] px-1 py-0.5 text-[9px] font-extrabold leading-none text-[#032541]">
              TMDB
            </span>
            <span className="text-[13px] font-bold tabular-nums text-sky-300">{item.displayScore}</span>
          </>
        );
      case 'imdb':
        return (
          <>
            <span className="inline-flex items-center rounded bg-[#f5c518] px-1 py-0.5 text-[9.5px] font-black leading-none tracking-tight text-zinc-950">
              IMDb
            </span>
            <span className="text-[13px] font-bold tabular-nums text-[#f5c518]">{item.displayScore}</span>
            {votesText && <span className="text-[11px] tabular-nums text-zinc-400">{votesText}</span>}
          </>
        );
      case 'douban':
        return (
          <>
            <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-[#00b51d] text-[10px] font-bold leading-none text-white">
              豆
            </span>
            <span className="text-[13px] font-bold tabular-nums text-emerald-400">
              {item.displayScore}
            </span>
            {votesText && <span className="text-[11px] tabular-nums text-zinc-400">{votesText}</span>}
          </>
        );
      case 'rotten_tomatoes': {
        const isFresh = item.score >= 60;
        return (
          <>
            <TomatoIcon score={item.score} />
            <span
              className={`text-[13px] font-bold tabular-nums ${
                isFresh ? 'text-rose-400' : 'text-lime-400'
              }`}
            >
              {item.displayScore}
            </span>
            {item.audienceScore !== undefined && (
              <>
                <span className="h-0.5 w-0.5 rounded-full bg-white/30" />
                <PopcornIcon score={item.audienceScore} />
                <span className="text-[12.5px] font-bold tabular-nums text-amber-300">
                  {item.audienceScore}%
                </span>
              </>
            )}
          </>
        );
      }
      case 'metacritic': {
        const boxTone =
          item.score >= 61
            ? 'bg-emerald-500 text-zinc-950'
            : item.score >= 40
              ? 'bg-amber-400 text-zinc-950'
              : 'bg-rose-500 text-white';
        return (
          <>
            <span
              className={`inline-flex min-w-[20px] items-center justify-center rounded px-1 py-0.5 text-[10.5px] font-extrabold leading-none tabular-nums ${boxTone}`}
            >
              {item.displayScore}
            </span>
            <span className="text-[11.5px] font-medium text-zinc-200">MTC</span>
          </>
        );
      }
      case 'letterboxd':
        return (
          <>
            <LetterboxdIcon />
            <span className="text-[13px] font-bold tabular-nums text-zinc-100">{item.displayScore}</span>
            <span className="text-[10.5px] text-zinc-500">/5</span>
          </>
        );
      case 'bangumi':
        return (
          <>
            <span className="inline-flex items-center rounded bg-[#f09199] px-1 py-0.5 text-[9px] font-extrabold leading-none text-zinc-950">
              BGM
            </span>
            <span className="text-[13px] font-bold tabular-nums text-pink-300">{item.displayScore}</span>
            {votesText && <span className="text-[11px] tabular-nums text-zinc-400">{votesText}</span>}
          </>
        );
      case 'anilist':
        return (
          <>
            <span className="inline-flex items-center rounded bg-[#02a9ff] px-1 py-0.5 text-[9px] font-extrabold leading-none text-white">
              AL
            </span>
            <span className="text-[13px] font-bold tabular-nums text-cyan-300">{item.displayScore}</span>
          </>
        );
    }
  };

  if (compact) {
    return <span className="inline-flex items-center gap-1" aria-label={`${item.label} ${item.displayScore}`}>{renderInner()}</span>;
  }

  return (
    <a
      href={item.url}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      className={`group inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.045] px-2.5 text-zinc-100 backdrop-blur-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 sm:h-7 ${hoverClassBySource[item.source]}`}
    >
      {renderInner()}
      <ExternalLink className="h-3 w-3 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-200 sm:h-2.5 sm:w-2.5" />
    </a>
  );
}

export function MultiRatingBar({
  meta,
  compact,
  fallbackTitle,
  fallbackYear,
  fallbackRating,
  className = '',
}: MultiRatingBarProps) {
  const queryTitle = (meta?.title || fallbackTitle || '').trim();
  const queryYear = meta?.releaseDate?.slice(0, 4) || fallbackYear?.slice(0, 4);

  const { data, isFetching } = useQuery({
    queryKey: [
      'external-ratings',
      meta?.mediaType ?? 'any',
      meta?.tmdbID ?? 0,
      meta?.imdbId ?? '',
      queryTitle,
      queryYear ?? '',
      (meta?.genreIds ?? []).join(','),
    ],
    queryFn: () =>
      api.getExternalRatings({
        mediaType: meta?.mediaType,
        tmdbId: meta?.tmdbID,
        imdbId: meta?.imdbId,
        title: queryTitle,
        originalTitle: meta?.originalTitle,
        year: queryYear,
        genres: meta?.genres,
        genreIds: meta?.genreIds,
        originalLanguage: meta?.originalLanguage,
      }),
    enabled: Boolean(queryTitle || meta?.tmdbID || meta?.imdbId),
    staleTime: 30 * 60_000,
    retry: false,
  });

  const score = meta?.rating || (compact ? fallbackRating : undefined);
  const tmdbItem: ExternalRatingItem | null =
    meta && score && score > 0
      ? {
          source: 'tmdb',
          label: 'TMDB',
          displayScore: score.toFixed(1),
          score,
          scale: 10,
          votes: meta.voteCount,
          url: `https://www.themoviedb.org/${meta.mediaType}/${meta.tmdbID}`,
          isDirectUrl: true,
        }
      : null;

  const externalItems = data?.items ?? [];
  const hasAny = Boolean(tmdbItem || externalItems.length > 0 || fallbackRating || isFetching);

  if (!hasAny) return null;

  if (compact) {
    return (
      <div className="pv-score">
        {tmdbItem && <RatingBadge item={tmdbItem} compact />}
        {externalItems.slice(0, 3).map(item => <RatingBadge key={item.source} item={item} compact />)}
      </div>
    );
  }

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      {tmdbItem ? (
        <RatingBadge item={tmdbItem} />
      ) : fallbackRating && fallbackRating > 0 ? (
        <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/20 bg-emerald-400/12 px-2.5 py-1 text-xs font-semibold text-emerald-300">
          <Star className="h-3 w-3 fill-current" />
          {fallbackRating.toFixed(1)}
        </span>
      ) : null}

      {externalItems.map(item => (
        <RatingBadge key={item.source} item={item} />
      ))}

      {isFetching && externalItems.length === 0 && (
        <span className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 text-[11px] text-zinc-500">
          获取多平台评分…
        </span>
      )}
    </div>
  );
}
