import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Calendar,
  ExternalLink,
  Film,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  Star,
  User,
  X,
} from 'lucide-react';
import { navigateWithPosterTransition } from '../lib/viewTransition';
import { api, tmdbImageUrl } from '../lib/api';
import {
  cancelHoverIntent,
  prefetchTmdbDetail,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { formatDepartment, formatJob, isDirectorJob } from '../lib/personLabels';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  buildWatchStatusIndex,
  lookupWatchFavorite,
  WATCH_STATUS_META,
} from '../lib/watchStatus';
import type {
  FavoriteItem,
  TMDBMediaType,
  TMDBPersonCredit,
  TMDBPersonSearchItem,
  TMDBSearchItem,
  WatchStatus,
} from '../lib/types';

type RoleTab = 'all' | 'directed' | 'cast' | 'crew';
type SortMode = 'popular' | 'newest' | 'rating';

interface MergedCredit extends TMDBPersonCredit {
  sortIndex: number;
}

function calcAge(birthday?: string, deathday?: string): number | null {
  if (!birthday) return null;
  const bm = birthday.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!bm) return null;
  const by = Number(bm[1]);
  const bmo = Number(bm[2]);
  const bd = Number(bm[3]);
  const endDate = deathday ? new Date(`${deathday}T00:00:00Z`) : new Date();
  if (Number.isNaN(endDate.getTime())) return null;
  const ey = endDate.getUTCFullYear();
  const emo = endDate.getUTCMonth() + 1;
  const ed = endDate.getUTCDate();
  let age = ey - by;
  if (emo < bmo || (emo === bmo && ed < bd)) age -= 1;
  return age >= 0 && age < 150 ? age : null;
}

function formatCreditSubtitle(credit: TMDBPersonCredit, roleTab: RoleTab): string {
  const parts: string[] = [];
  if (credit.year) parts.push(credit.year);

  const jobLabels = (credit.jobs ?? [])
    .slice(0, 2)
    .map(formatJob);

  if (roleTab === 'directed' || roleTab === 'crew') {
    if (jobLabels.length > 0) parts.push(jobLabels.join(' / '));
  } else if (roleTab === 'cast') {
    if (credit.character) {
      parts.push(`饰 ${credit.character}`);
    } else if (credit.episodeCount) {
      parts.push(`参演 ${credit.episodeCount} 集`);
    }
  } else {
    if (jobLabels.length > 0) parts.push(jobLabels.join(' / '));
    if (credit.character) parts.push(`饰 ${credit.character}`);
  }

  return parts.join(' · ') || (credit.mediaType === 'tv' ? '剧集' : '电影');
}

export function PersonDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const preview = (location.state as { personPreview?: TMDBPersonSearchItem } | null)?.personPreview;

  const personId = Number.parseInt(id || '', 10);
  const validId = Number.isFinite(personId) && personId > 0;

  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['tmdb', 'person', personId],
    queryFn: () => api.tmdbPerson(personId),
    enabled: validId,
    staleTime: 10 * 60 * 1000,
  });

  const cachedFavs = readSwrCache<{
    items: FavoriteItem[];
    counts: Record<WatchStatus, number>;
  }>('home:favorites');
  const { data: favoritesData } = useQuery({
    queryKey: ['favorites'],
    queryFn: wrapSwrQuery('home:favorites', () => api.getFavorites()),
    staleTime: 30_000,
    initialData: cachedFavs?.data,
    initialDataUpdatedAt: cachedFavs?.savedAt,
  });

  const watchStatusIndex = useMemo(
    () => buildWatchStatusIndex(favoritesData?.items ?? []),
    [favoritesData?.items],
  );

  const person = data?.person;
  useDocumentTitle(person?.name || preview?.name || '影人详情');

  const [roleTab, setRoleTab] = useState<RoleTab>('all');
  const [roleInitializedForId, setRoleInitializedForId] = useState<number | null>(null);
  const [mediaFilter, setMediaFilter] = useState<TMDBMediaType | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>('popular');
  const [filterText, setFilterText] = useState('');
  const [bioExpanded, setBioExpanded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(60);

  useEffect(() => {
    setMediaFilter(null);
    setSortMode('popular');
    setFilterText('');
    setBioExpanded(false);
    setVisibleCount(60);
    setRoleInitializedForId(null);
  }, [personId]);

  const { allCredits, directedCredits, castCredits, otherCrewCredits } = useMemo(() => {
    if (!person) {
      return {
        allCredits: [] as MergedCredit[],
        directedCredits: [] as MergedCredit[],
        castCredits: [] as MergedCredit[],
        otherCrewCredits: [] as MergedCredit[],
      };
    }

    const castList: MergedCredit[] = person.castCredits.map((c, idx) => ({
      ...c,
      sortIndex: idx,
    }));

    const directedList: MergedCredit[] = person.crewCredits
      .filter(c => (c.jobs ?? []).some(isDirectorJob))
      .map((c, idx) => ({ ...c, sortIndex: idx }));

    const otherCrewList: MergedCredit[] = person.crewCredits
      .filter(c => !(c.jobs ?? []).every(isDirectorJob) && (c.jobs?.length ?? 0) > 0)
      .map((c, idx) => ({ ...c, sortIndex: idx }));

    const mergedMap = new Map<string, MergedCredit>();
    const preferCrewFirst = person.knownForDepartment === 'Directing';
    const orderedSources = preferCrewFirst
      ? [person.crewCredits, person.castCredits]
      : [person.castCredits, person.crewCredits];

    let idx = 0;
    for (const source of orderedSources) {
      for (const c of source) {
        const key = `${c.mediaType}_${c.tmdbID}`;
        const existing = mergedMap.get(key);
        if (existing) {
          if (!existing.character && c.character) existing.character = c.character;
          if (!existing.episodeCount && c.episodeCount) existing.episodeCount = c.episodeCount;
          if (c.jobs && c.jobs.length > 0) {
            existing.jobs = Array.from(new Set([...(existing.jobs ?? []), ...c.jobs]));
          }
          if (c.departments && c.departments.length > 0) {
            existing.departments = Array.from(
              new Set([...(existing.departments ?? []), ...c.departments]),
            );
          }
        } else {
          mergedMap.set(key, {
            ...c,
            jobs: c.jobs ? [...c.jobs] : undefined,
            departments: c.departments ? [...c.departments] : undefined,
            sortIndex: idx++,
          });
        }
      }
    }

    return {
      allCredits: Array.from(mergedMap.values()),
      directedCredits: directedList,
      castCredits: castList,
      otherCrewCredits: otherCrewList,
    };
  }, [person]);

  useEffect(() => {
    if (!person || roleInitializedForId === person.id) return;
    if (person.knownForDepartment === 'Directing' && directedCredits.length > 0) {
      setRoleTab('directed');
    } else if (castCredits.length > 0) {
      setRoleTab('cast');
    } else if (directedCredits.length > 0) {
      setRoleTab('directed');
    } else if (otherCrewCredits.length > 0) {
      setRoleTab('crew');
    } else {
      setRoleTab('all');
    }
    setRoleInitializedForId(person.id);
  }, [person, roleInitializedForId, directedCredits.length, castCredits.length, otherCrewCredits.length]);

  const roleTabs = useMemo(() => {
    const tabs: Array<{ key: RoleTab; label: string; count: number }> = [];
    if (directedCredits.length > 0) {
      tabs.push({ key: 'directed', label: '执导', count: directedCredits.length });
    }
    if (castCredits.length > 0) {
      tabs.push({ key: 'cast', label: '参演', count: castCredits.length });
    }
    if (otherCrewCredits.length > 0) {
      tabs.push({ key: 'crew', label: '幕后', count: otherCrewCredits.length });
    }
    if (tabs.length >= 2 || tabs.length === 0) {
      tabs.unshift({ key: 'all', label: '全部作品', count: allCredits.length });
    }
    return tabs;
  }, [allCredits.length, directedCredits.length, castCredits.length, otherCrewCredits.length]);

  const activeRoleList = useMemo(() => {
    if (roleTab === 'directed') return directedCredits;
    if (roleTab === 'cast') return castCredits;
    if (roleTab === 'crew') return otherCrewCredits;
    return allCredits;
  }, [roleTab, directedCredits, castCredits, otherCrewCredits, allCredits]);

  const mediaCounts = useMemo(() => {
    let movie = 0;
    let tv = 0;
    for (const c of activeRoleList) {
      if (c.mediaType === 'movie') movie++;
      else tv++;
    }
    return { all: activeRoleList.length, movie, tv };
  }, [activeRoleList]);

  const displayedCredits = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const filtered = activeRoleList.filter(c => {
      if (mediaFilter && c.mediaType !== mediaFilter) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        (c.originalTitle?.toLowerCase().includes(q) ?? false) ||
        (c.character?.toLowerCase().includes(q) ?? false) ||
        (c.year?.includes(q) ?? false)
      );
    });

    if (sortMode === 'popular') {
      return [...filtered].sort((a, b) => a.sortIndex - b.sortIndex);
    }

    if (sortMode === 'newest') {
      return [...filtered].sort((a, b) => {
        const da = a.releaseDate || '';
        const db = b.releaseDate || '';
        if (da !== db) return db.localeCompare(da);
        return a.sortIndex - b.sortIndex;
      });
    }

    // sortMode === 'rating'
    return [...filtered].sort((a, b) => {
      const aQualified = (a.voteCount ?? 0) >= 10 ? 1 : 0;
      const bQualified = (b.voteCount ?? 0) >= 10 ? 1 : 0;
      if (aQualified !== bQualified) return bQualified - aQualified;
      const ra = a.rating ?? 0;
      const rb = b.rating ?? 0;
      if (ra !== rb) return rb - ra;
      return (b.voteCount ?? 0) - (a.voteCount ?? 0);
    });
  }, [activeRoleList, mediaFilter, filterText, sortMode]);

  const openWork = (credit: TMDBPersonCredit, button: HTMLButtonElement) => {
    const searchItem: TMDBSearchItem = {
      tmdbID: credit.tmdbID,
      mediaType: credit.mediaType,
      title: credit.title,
      originalTitle: credit.originalTitle,
      year: credit.year,
      posterPath: credit.posterPath,
      backdropPath: credit.backdropPath,
      overview: credit.overview,
      rating: credit.rating,
      voteCount: credit.voteCount,
      genreIds: credit.genreIds,
      imageBase: credit.imageBase,
    };
    navigateWithPosterTransition(navigate, `/tmdb/${credit.mediaType}/${credit.tmdbID}`,
      { state: { searchItem } }, button.querySelector('[data-poster-key]'));
  };

  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/search');
    }
  };

  if (!validId) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-16 text-center sm:px-6">
        <p className="text-sm text-zinc-400">无效的影人 ID</p>
        <button
          type="button"
          onClick={() => navigate('/search')}
          className="mt-4 h-9 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300"
        >
          返回搜索
        </button>
      </div>
    );
  }

  if (isLoading) {
    if (preview) {
      const previewAvatar = tmdbImageUrl(preview.imageBase, preview.profilePath, 'w342');
      return (
        <div className="mx-auto max-w-[1440px] px-4 pb-16 pt-4 sm:px-6 sm:pt-6">
          <div className="pv-work-nav mb-5 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleBack}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-200 hover:bg-white/10"
            >
              <ArrowLeft className="h-4 w-4" />
              返回
            </button>
            <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
              正在加载作品列表…
            </span>
          </div>
          <div className="flex flex-col gap-5 rounded-2xl border border-white/8 bg-[#12141a] p-5 sm:flex-row sm:items-center sm:gap-6 sm:p-6">
            <div className="h-28 w-28 shrink-0 overflow-hidden rounded-full bg-zinc-900 ring-1 ring-white/12 sm:h-36 sm:w-36">
              {previewAvatar ? (
                <img src={previewAvatar} alt={preview.name} className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-zinc-600">
                  <User className="h-10 w-10" strokeWidth={1.5} />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight text-white">{preview.name}</h1>
                {preview.knownForDepartment && (
                  <span className="rounded-md border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-xs font-medium text-amber-200">
                    {formatDepartment(preview.knownForDepartment)}
                  </span>
                )}
              </div>
              <div className="h-4 w-2/3 animate-pulse rounded bg-white/8" />
              <div className="h-4 w-1/2 animate-pulse rounded bg-white/[0.05]" />
            </div>
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {Array.from({ length: 12 }).map((_, i) => (
              <div
                key={i}
                className="aspect-[2/3] animate-pulse rounded-xl border border-white/6 bg-[#12141a]"
              />
            ))}
          </div>
        </div>
      );
    }
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-[1440px] flex-col items-center justify-center gap-3 px-4 text-zinc-400">
        <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
        <p className="text-sm">正在加载影人资料…</p>
      </div>
    );
  }

  if (isError || !person) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6">
        <button
          type="button"
          onClick={handleBack}
          className="mb-6 inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-200 hover:bg-white/10"
        >
          <ArrowLeft className="h-4 w-4" />
          返回
        </button>
        <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 p-8 text-center">
          <p className="text-sm text-rose-200">
            加载影人资料失败：{error instanceof Error ? error.message : '未找到该影人信息'}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </button>
        </div>
      </div>
    );
  }

  const profileUrl = tmdbImageUrl(person.imageBase, person.profilePath, 'w342');
  const heroBackdropPath =
    allCredits.find(c => c.backdropPath)?.backdropPath ??
    directedCredits.find(c => c.backdropPath)?.backdropPath ??
    castCredits.find(c => c.backdropPath)?.backdropPath;
  const heroBackdropUrl = tmdbImageUrl(person.imageBase, heroBackdropPath, 'w1280');
  const age = calcAge(person.birthday, person.deathday);
  const deptLabel = formatDepartment(person.knownForDepartment);
  const aliasPreview = [
    preview?.matchedAlias && preview.matchedAlias !== person.name ? preview.matchedAlias : null,
    ...person.alsoKnownAs,
  ]
    .filter((v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i)
    .slice(0, 4);

  const visibleCredits = displayedCredits.slice(0, visibleCount);
  const remainingCount = displayedCredits.length - visibleCredits.length;

  return (
    <div className="pv-person relative min-h-[70vh] pb-14">
      {/* 顶部柔和背景氛围 */}
      {heroBackdropUrl && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[360px] overflow-hidden sm:h-[420px]">
          <img
            src={heroBackdropUrl}
            alt=""
            aria-hidden="true"
            className="h-full w-full scale-105 object-cover opacity-22 blur-md"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-[#0b0c10]/55 via-[#0b0c10]/82 to-[#0b0c10]" />
        </div>
      )}

      <div className="pv-work-body relative mx-auto max-w-[1440px] px-4 pt-4 sm:px-6 sm:pt-6">
        {/* 返回栏 */}
        <div className="pv-work-nav mb-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#12141a]/85 px-3.5 text-xs font-medium text-zinc-200 backdrop-blur-md transition-colors hover:bg-white/12 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            返回
          </button>

          {person.imdbId && (
            <a
              href={`https://www.imdb.com/name/${person.imdbId}/`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#12141a]/85 px-3 text-xs font-medium text-zinc-300 backdrop-blur-md transition-colors hover:border-amber-400/40 hover:text-amber-300"
            >
              <span>IMDb</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        {/* 影人档案头 */}
        <section className="flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-7">
          <div className="mx-auto w-36 shrink-0 overflow-hidden rounded-2xl bg-[#16181f] shadow-2xl ring-1 ring-white/12 sm:mx-0 sm:w-44 md:w-48">
            <div className="aspect-[2/3] w-full">
              {profileUrl ? (
                <img
                  src={profileUrl}
                  alt={person.name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-zinc-600">
                  <User className="h-14 w-14" strokeWidth={1.3} />
                </div>
              )}
            </div>
          </div>

          <div className="min-w-0 flex-1 text-center sm:text-left">
            <div className="flex flex-wrap items-center justify-center gap-2.5 sm:justify-start">
              <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
                {person.name}
              </h1>
              <span className="rounded-lg border border-amber-400/30 bg-amber-400/12 px-2.5 py-0.5 text-xs font-medium text-amber-200">
                {deptLabel}
              </span>
            </div>

            {aliasPreview.length > 0 && (
              <p className="mt-1.5 text-xs text-zinc-400">
                又名：{aliasPreview.join(' / ')}
              </p>
            )}

            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-zinc-300 sm:justify-start">
              {person.birthday && (
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5 text-zinc-500" />
                  <span>
                    {person.birthday}
                    {person.deathday ? ` ~ ${person.deathday}` : ''}
                    {age !== null ? `（${age} 岁）` : ''}
                  </span>
                </span>
              )}
              {person.placeOfBirth && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-zinc-500" />
                  <span>{person.placeOfBirth}</span>
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 text-zinc-400 tabular-nums">
                <Film className="h-3.5 w-3.5 text-zinc-500" />
                <span>共 {allCredits.length} 部相关作品</span>
              </span>
            </div>

            {person.biography && (
              <div className="mt-4 max-w-3xl text-left">
                <p
                  className={`whitespace-pre-line text-sm leading-6 text-zinc-300/90 ${
                    bioExpanded ? '' : 'line-clamp-4'
                  }`}
                >
                  {person.biography}
                </p>
                {person.biography.length > 140 && (
                  <button
                    type="button"
                    onClick={() => setBioExpanded(v => !v)}
                    className="mt-1.5 text-xs font-medium text-amber-300 transition-colors hover:text-amber-200"
                  >
                    {bioExpanded ? '收起简介' : '展开全部简介'}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        {/* 作品筛选与排序栏 */}
        <section className="mt-8 sm:mt-10">
          <div className="flex flex-col gap-3 border-b border-white/8 pb-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* 角色/身份 Tabs */}
              <div className="flex flex-wrap items-center gap-2">
                {roleTabs.map(tab => {
                  const selected = roleTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        setRoleTab(tab.key);
                        setMediaFilter(null);
                        setVisibleCount(60);
                      }}
                      className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors sm:h-8 ${
                        selected
                          ? 'bg-amber-400 text-zinc-950'
                          : 'border border-white/10 bg-[#12141a] text-zinc-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`rounded px-1 text-[10px] tabular-nums ${
                          selected ? 'bg-black/15 text-zinc-950' : 'bg-white/10 text-zinc-400'
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* 排序 + 关键词筛选 */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-white/10 bg-[#12141a] p-0.5">
                  {(
                    [
                      { key: 'popular', label: '按热度' },
                      { key: 'newest', label: '最新上映' },
                      { key: 'rating', label: '最高评分' },
                    ] as const
                  ).map(opt => {
                    const active = sortMode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setSortMode(opt.key)}
                        className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors ${
                          active
                            ? 'bg-white/14 text-white'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 次级筛选：全部 / 电影 / 剧集 + 作品内搜索 */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { label: '全部类型', value: null, count: mediaCounts.all },
                    { label: '电影', value: 'movie', count: mediaCounts.movie },
                    { label: '剧集', value: 'tv', count: mediaCounts.tv },
                  ] as const
                )
                  .filter(item => item.value === null || item.count > 0)
                  .map(chip => {
                    const selected = mediaFilter === chip.value;
                    return (
                      <button
                        key={chip.label}
                        type="button"
                        onClick={() => {
                          setMediaFilter(chip.value);
                          setVisibleCount(60);
                        }}
                        className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs transition-colors ${
                          selected
                            ? 'bg-white/14 font-medium text-white'
                            : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                        }`}
                      >
                        <span>{chip.label}</span>
                        <span className="text-[11px] text-zinc-500 tabular-nums">{chip.count}</span>
                      </button>
                    );
                  })}
              </div>

              {activeRoleList.length > 10 && (
                <div className="relative w-full sm:w-56">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={filterText}
                    onChange={e => {
                      setFilterText(e.target.value);
                      setVisibleCount(60);
                    }}
                    placeholder="筛选片名、角色或年份"
                    className="h-8 w-full rounded-lg border border-white/10 bg-[#12141a] pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
                  />
                  {filterText && (
                    <button
                      type="button"
                      aria-label="清空筛选"
                      onClick={() => setFilterText('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 作品海报墙 */}
          {displayedCredits.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-white/8 bg-[#12141a] p-10 text-center text-sm text-zinc-400">
              {filterText ? `没有找到包含「${filterText}」的作品` : '暂无符合条件的作品'}
            </div>
          ) : (
            <>
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {visibleCredits.map(credit => {
                  const poster = tmdbImageUrl(credit.imageBase, credit.posterPath, 'w342');
                  const fav = lookupWatchFavorite(watchStatusIndex, {
                    tmdbType: credit.mediaType,
                    tmdbId: credit.tmdbID,
                    title: credit.title,
                  });
                  const subtitle = formatCreditSubtitle(credit, roleTab);
                  return (
                    <button
                      key={`${credit.mediaType}_${credit.tmdbID}`}
                      type="button"
                      onPointerEnter={e =>
                        scheduleHoverIntent(e.currentTarget, () =>
                          prefetchTmdbDetail(queryClient, credit.mediaType, credit.tmdbID),
                        )
                      }
                      onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                      onPointerDown={() =>
                        prefetchTmdbDetail(queryClient, credit.mediaType, credit.tmdbID)
                      }
                      onClick={event => openWork(credit, event.currentTarget)}
                      className="group flex flex-col rounded-xl text-left transition-transform duration-150 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
                    >
                      <div data-poster-key={`person-${credit.mediaType}_${credit.tmdbID}`} className="relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/10 transition-colors duration-150 group-hover:ring-amber-400/50">
                        {poster ? (
                          <img
                            src={poster}
                            alt={credit.title}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-3 text-center text-zinc-600">
                            <Film className="h-8 w-8" strokeWidth={1.5} />
                            <span className="line-clamp-2 text-xs">{credit.title}</span>
                          </div>
                        )}

                        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />

                        <span className="absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200 backdrop-blur-sm">
                          {credit.mediaType === 'tv' ? '剧集' : '电影'}
                        </span>

                        {fav && (
                          <span
                            className={`absolute right-2 top-2 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${WATCH_STATUS_META[fav.status].badgeClass}`}
                          >
                            {WATCH_STATUS_META[fav.status].shortLabel}
                          </span>
                        )}

                        {credit.rating !== undefined && credit.rating > 0 && (
                          <span className="absolute bottom-2 right-2 inline-flex items-center gap-0.5 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 backdrop-blur-sm tabular-nums">
                            <Star className="h-2.5 w-2.5 fill-amber-300 text-amber-300" />
                            <span>{credit.rating.toFixed(1)}</span>
                          </span>
                        )}
                      </div>

                      <h3 className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100 transition-colors group-hover:text-amber-300">
                        {credit.title}
                      </h3>
                      <p className="mt-0.5 line-clamp-1 text-xs text-zinc-500" title={subtitle}>
                        {subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>

              {remainingCount > 0 && (
                <div className="mt-8 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setVisibleCount(v => v + 60)}
                    className="h-10 rounded-xl border border-white/12 bg-[#12141a] px-6 text-xs font-medium text-zinc-200 transition-colors hover:border-amber-400/40 hover:bg-white/10 hover:text-white"
                  >
                    加载更多（剩余 {remainingCount} 部）
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
