import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Dices,
  EyeOff,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  buildYearOptions,
  countDoubanActiveFilters,
  countTmdbActiveFilters,
  DEFAULT_DOUBAN_FILTER,
  DEFAULT_TMDB_FILTER,
  DOUBAN_FORMS,
  DOUBAN_GENRES,
  DOUBAN_PRESETS,
  DOUBAN_REGIONS,
  DOUBAN_SORT_OPTIONS,
  getTmdbGenreLabel,
  isSameDoubanFilter,
  isSameTmdbFilter,
  RATING_OPTIONS,
  remapTmdbGenres,
  TMDB_MOVIE_GENRES,
  TMDB_PRESETS,
  TMDB_REGIONS,
  TMDB_SORT_OPTIONS,
  TMDB_TV_GENRES,
  type DoubanFilterState,
  type TMDBFilterState,
} from '../lib/discoverFilters';

interface TMDBFilterPanelProps {
  mode: 'tmdb';
  value: TMDBFilterState;
  onChange: (next: TMDBFilterState) => void;
  totalResults?: number;
  pickingRandom: boolean;
  onPickRandom: () => void;
  hideWatched?: boolean;
  watchedCount?: number;
  onToggleHideWatched?: () => void;
}

interface DoubanFilterPanelProps {
  mode: 'douban';
  value: DoubanFilterState;
  onChange: (next: DoubanFilterState) => void;
  totalResults?: number;
  pickingRandom: boolean;
  onPickRandom: () => void;
  hideWatched?: boolean;
  watchedCount?: number;
  onToggleHideWatched?: () => void;
}

export type DiscoverFilterPanelProps = TMDBFilterPanelProps | DoubanFilterPanelProps;

function pillClass(active: boolean): string {
  return active
    ? 'inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-amber-400/18 px-3 text-xs font-medium text-amber-300 ring-1 ring-amber-400/35 transition-colors sm:h-8'
    : 'inline-flex h-9 shrink-0 items-center gap-1 rounded-lg px-3 text-xs text-zinc-400 transition-colors hover:bg-white/8 hover:text-zinc-200 sm:h-8';
}

export function DiscoverFilterPanel(props: DiscoverFilterPanelProps) {
  const [collapsed, setCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 640,
  );
  const yearOptions = useMemo(() => buildYearOptions(), []);

  if (props.mode === 'tmdb') {
    const {
      value,
      onChange,
      totalResults,
      pickingRandom,
      onPickRandom,
      hideWatched = false,
      watchedCount = 0,
      onToggleHideWatched,
    } = props;
    const genreOptions = value.mediaType === 'tv' ? TMDB_TV_GENRES : TMDB_MOVIE_GENRES;
    const activeCount = countTmdbActiveFilters(value);
    const activePreset = TMDB_PRESETS.find(p => isSameTmdbFilter(p.state, value));

    const toggleGenre = (id: number) => {
      const exists = value.genres.includes(id);
      const nextGenres = exists
        ? value.genres.filter(g => g !== id)
        : [...value.genres, id];
      onChange({ ...value, genres: nextGenres });
    };

    const summaryTags: string[] = [
      value.mediaType === 'tv' ? '剧集' : '电影',
      ...value.genres.map(id => getTmdbGenreLabel(id) || String(id)),
      ...(value.region ? [TMDB_REGIONS.find(r => r.value === value.region)?.label || value.region] : []),
      ...(value.year ? [yearOptions.find(y => y.value === value.year)?.label || value.year] : []),
      ...(value.minRating > 0 ? [`${value.minRating}分+`] : []),
      ...(value.maxVotes > 0 ? ['冷门小众'] : []),
      TMDB_SORT_OPTIONS.find(s => s.value === value.sortBy)?.label || '热门优先',
    ];

    return (
      <div className="mb-6 rounded-2xl border border-white/8 bg-[#12141a] p-4">
        {/* 场景快捷预设行 + 顶部展开/收起按钮（手机端无需滑到底部收起） */}
        <div className="flex items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-zinc-300">
            <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
            <span>灵感</span>
          </div>
          <div className="scroll-fade-r no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-0.5 pr-4">
            {TMDB_PRESETS.map(preset => {
              const active = activePreset?.id === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.hint}
                  onClick={() => onChange({ ...preset.state, genres: [...preset.state.genres] })}
                  className={`h-9 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors sm:h-8 ${
                    active
                      ? 'bg-amber-400 text-zinc-950'
                      : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:border-amber-400/35 hover:bg-amber-400/10 hover:text-amber-200'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setCollapsed(v => !v)}
            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-white/10 sm:hidden"
          >
            {collapsed ? (
              <>
                筛选
                <ChevronDown className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                收起
                <ChevronUp className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>

        {/* 详细多维筛选条件：手机端单行横向滑动，桌面端自动换行 */}
        {!collapsed && (
          <div className="mt-4 space-y-2.5 border-t border-white/8 pt-4">
            <div className="flex items-center gap-3 sm:items-start">
              <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">片型</span>
              <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
                {(
                  [
                    { value: 'movie', label: '电影' },
                    { value: 'tv', label: '剧集' },
                  ] as const
                ).map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      if (value.mediaType === opt.value) return;
                      onChange({
                        ...value,
                        mediaType: opt.value,
                        genres: remapTmdbGenres(value.genres, opt.value),
                      });
                    }}
                    className={pillClass(value.mediaType === opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3 sm:items-start">
              <div className="flex w-12 shrink-0 flex-col sm:mt-1">
                <span className="text-xs text-zinc-500">题材</span>
                <span className="text-[10px] text-zinc-500 sm:text-[11px] sm:text-zinc-600">多选</span>
              </div>
              <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
                <button
                  type="button"
                  onClick={() => onChange({ ...value, genres: [] })}
                  className={pillClass(value.genres.length === 0)}
                >
                  全部
                </button>
                {genreOptions.map(opt => {
                  const selected = value.genres.includes(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => toggleGenre(opt.value)}
                      className={pillClass(selected)}
                    >
                      {selected && <Check className="h-3 w-3" />}
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-3 sm:items-start">
              <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">地区</span>
              <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
                {TMDB_REGIONS.map(opt => (
                  <button
                    key={opt.value || 'all'}
                    type="button"
                    onClick={() => onChange({ ...value, region: opt.value })}
                    className={pillClass(value.region === opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3 sm:items-start">
              <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">年代</span>
              <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
                {yearOptions.map(opt => (
                  <button
                    key={opt.value || 'all'}
                    type="button"
                    onClick={() => onChange({ ...value, year: opt.value })}
                    className={pillClass(value.year === opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3 sm:items-start">
              <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">评分</span>
              <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
                {RATING_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ ...value, minRating: opt.value })}
                    className={pillClass(value.minRating === opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3 sm:items-start">
              <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">排序</span>
              <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap">
                {TMDB_SORT_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ ...value, sortBy: opt.value })}
                    className={pillClass(value.sortBy === opt.value)}
                  >
                    {opt.value === 'release_date.desc' && value.mediaType === 'tv'
                      ? '最新开播'
                      : opt.label}
                  </button>
                ))}
                {value.maxVotes > 0 && (
                  <button
                    type="button"
                    onClick={() => onChange({ ...value, maxVotes: 0 })}
                    title="取消小众评价数限制"
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-sky-400/15 px-3 text-xs font-medium text-sky-300 ring-1 ring-sky-400/30 transition-colors hover:bg-sky-400/25"
                  >
                    小众佳作 (≤{value.maxVotes}人评)
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 底部摘要与快捷操作栏 */}
        <div className="mt-4 flex flex-col gap-3 border-t border-white/8 pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
            <span className="text-zinc-500">已选：</span>
            {summaryTags.map((tag, i) => (
              <span
                key={`${tag}_${i}`}
                className="rounded bg-white/[0.06] px-2 py-0.5 text-[11px] text-zinc-300"
              >
                {tag}
              </span>
            ))}
            {typeof totalResults === 'number' && totalResults > 0 && (
              <span className="ml-1 text-[11px] text-zinc-500 tabular-nums">
                共 {totalResults.toLocaleString()} 部
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onToggleHideWatched && (
              <button
                type="button"
                onClick={onToggleHideWatched}
                title="隐藏已标记为「已看」的影片（随机抽签也会自动跳过）"
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                  hideWatched
                    ? 'border-white/25 bg-white/14 text-white'
                    : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                隐藏已看
                {watchedCount > 0 && (
                  <span className="text-[11px] text-zinc-400 tabular-nums">{watchedCount}</span>
                )}
              </button>
            )}
            {activeCount > 0 && (
              <button
                type="button"
                onClick={() => onChange({ ...DEFAULT_TMDB_FILTER })}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                重置
              </button>
            )}
            <button
              type="button"
              onClick={() => setCollapsed(v => !v)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              {collapsed ? (
                <>
                  展开筛选
                  <ChevronDown className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  收起
                  <ChevronUp className="h-3.5 w-3.5" />
                </>
              )}
            </button>
            <button
              type="button"
              disabled={pickingRandom}
              onClick={onPickRandom}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400/18 px-3 text-xs font-medium text-amber-300 ring-1 ring-amber-400/35 transition-colors hover:bg-amber-400/28 disabled:opacity-50"
            >
              <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} strokeWidth={1.75} />
              随便挑一部
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ===== Douban mode =====
  const {
    value,
    onChange,
    pickingRandom,
    onPickRandom,
    hideWatched = false,
    watchedCount = 0,
    onToggleHideWatched,
  } = props;
  const activeCount = countDoubanActiveFilters(value);
  const activePreset = DOUBAN_PRESETS.find(p => isSameDoubanFilter(p.state, value));

  const toggleGenre = (g: string) => {
    const exists = value.genres.includes(g);
    const nextGenres = exists ? value.genres.filter(x => x !== g) : [...value.genres, g];
    onChange({ ...value, genres: nextGenres });
  };

  const summaryTags: string[] = [
    value.form || '全部形式',
    ...value.genres,
    ...(value.region ? [value.region] : []),
    ...(value.year ? [yearOptions.find(y => y.value === value.year)?.label || value.year] : []),
    ...(value.minRating > 0 ? [`${value.minRating}分+`] : []),
    DOUBAN_SORT_OPTIONS.find(s => s.value === value.sortBy)?.label || '近期热门',
  ];

  return (
    <div className="mb-6 rounded-2xl border border-white/8 bg-[#12141a] p-4">
      <div className="flex items-center gap-2.5">
        <div className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-zinc-300">
          <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
          <span>灵感</span>
        </div>
        <div className="scroll-fade-r no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-0.5 pr-4">
          {DOUBAN_PRESETS.map(preset => {
            const active = activePreset?.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                title={preset.hint}
                onClick={() => onChange({ ...preset.state, genres: [...preset.state.genres] })}
                className={`h-9 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors sm:h-8 ${
                  active
                    ? 'bg-amber-400 text-zinc-950'
                    : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:border-amber-400/35 hover:bg-amber-400/10 hover:text-amber-200'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => setCollapsed(v => !v)}
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-white/10 sm:hidden"
        >
          {collapsed ? (
            <>
              筛选
              <ChevronDown className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              收起
              <ChevronUp className="h-3.5 w-3.5" />
            </>
          )}
        </button>
      </div>

      {!collapsed && (
        <div className="mt-4 space-y-2.5 border-t border-white/8 pt-4">
          <div className="flex items-center gap-3 sm:items-start">
            <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">形式</span>
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
              {DOUBAN_FORMS.map(opt => (
                <button
                  key={opt.value || 'all'}
                  type="button"
                  onClick={() => onChange({ ...value, form: opt.value })}
                  className={pillClass(value.form === opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 sm:items-start">
            <div className="flex w-12 shrink-0 flex-col sm:mt-1">
              <span className="text-xs text-zinc-500">类型</span>
              <span className="text-[10px] text-zinc-500 sm:text-[11px] sm:text-zinc-600">多选</span>
            </div>
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
              <button
                type="button"
                onClick={() => onChange({ ...value, genres: [] })}
                className={pillClass(value.genres.length === 0)}
              >
                全部
              </button>
              {DOUBAN_GENRES.map(opt => {
                const selected = value.genres.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => toggleGenre(opt.value)}
                    className={pillClass(selected)}
                  >
                    {selected && <Check className="h-3 w-3" />}
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-3 sm:items-start">
            <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">地区</span>
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
              {DOUBAN_REGIONS.map(opt => (
                <button
                  key={opt.value || 'all'}
                  type="button"
                  onClick={() => onChange({ ...value, region: opt.value })}
                  className={pillClass(value.region === opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 sm:items-start">
            <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">年代</span>
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
              {yearOptions.map(opt => (
                <button
                  key={opt.value || 'all'}
                  type="button"
                  onClick={() => onChange({ ...value, year: opt.value })}
                  className={pillClass(value.year === opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 sm:items-start">
            <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">评分</span>
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
              {RATING_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChange({ ...value, minRating: opt.value })}
                  className={pillClass(value.minRating === opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3 sm:items-start">
            <span className="w-12 shrink-0 text-xs text-zinc-500 sm:mt-1.5">排序</span>
            <div className="no-scrollbar flex min-w-0 flex-1 flex-nowrap gap-1.5 overflow-x-auto sm:flex-wrap">
              {DOUBAN_SORT_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChange({ ...value, sortBy: opt.value })}
                  className={pillClass(value.sortBy === opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3 border-t border-white/8 pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
          <span className="text-zinc-500">已选：</span>
          {summaryTags.map((tag, i) => (
            <span
              key={`${tag}_${i}`}
              className="rounded bg-white/[0.06] px-2 py-0.5 text-[11px] text-zinc-300"
            >
              {tag}
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onToggleHideWatched && (
            <button
              type="button"
              onClick={onToggleHideWatched}
              title="隐藏已标记为「已看」的影片（随机抽签也会自动跳过）"
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                hideWatched
                  ? 'border-white/25 bg-white/14 text-white'
                  : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
              隐藏已看
              {watchedCount > 0 && (
                <span className="text-[11px] text-zinc-400 tabular-nums">{watchedCount}</span>
              )}
            </button>
          )}
          {activeCount > 0 && (
            <button
              type="button"
              onClick={() => onChange({ ...DEFAULT_DOUBAN_FILTER })}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
              重置
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(v => !v)}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            {collapsed ? (
              <>
                展开筛选
                <ChevronDown className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                收起
                <ChevronUp className="h-3.5 w-3.5" />
              </>
            )}
          </button>
          <button
            type="button"
            disabled={pickingRandom}
            onClick={onPickRandom}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400/18 px-3 text-xs font-medium text-amber-300 ring-1 ring-amber-400/35 transition-colors hover:bg-amber-400/28 disabled:opacity-50"
          >
            <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} strokeWidth={1.75} />
            随便挑一部
          </button>
        </div>
      </div>
    </div>
  );
}
