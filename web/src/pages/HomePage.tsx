import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Compass, Loader2, RefreshCw, Settings2, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { MovieCard } from '../components/MovieCard';
import type { SiteBean } from '../lib/types';

function isContentSite(site: SiteBean): boolean {
  if (site.type === 8) {
    return Boolean(site.catNodeApi) && site.websiteBundleType !== 4;
  }
  return site.type === 1;
}

export function HomePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: config, isLoading: configLoading } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
  });

  const contentSites = useMemo(() => {
    const disabled = new Set(config?.disabledSiteKeys ?? []);
    return (config?.sites ?? []).filter(s => isContentSite(s) && !disabled.has(s.key));
  }, [config?.sites, config?.disabledSiteKeys]);

  const activeSiteKey = config?.currentSiteKey ?? null;
  const activeSite = contentSites.find(s => s.key === activeSiteKey) ?? null;

  // 豆瓣状态
  const [doubanCat, setDoubanCat] = useState('hot');
  const [doubanPage, setDoubanPage] = useState(1);

  // 站点分类与筛选状态
  const [selectedTid, setSelectedTid] = useState<string>('');
  const [catPage, setCatPage] = useState(1);
  const [extendFilters, setExtendFilters] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelectedTid('');
    setCatPage(1);
    setExtendFilters({});
  }, [activeSiteKey]);

  const { data: doubanCats } = useQuery({
    queryKey: ['douban', 'categories'],
    queryFn: api.doubanCategories,
    enabled: !activeSite,
    staleTime: 30 * 60_000,
  });

  const {
    data: doubanData,
    isLoading: doubanLoading,
    error: doubanError,
    refetch: refetchDouban,
  } = useQuery({
    queryKey: ['douban', 'list', doubanCat, doubanPage],
    queryFn: () => api.doubanList(doubanCat, doubanPage),
    enabled: !activeSite,
    staleTime: 10 * 60_000,
  });

  const {
    data: siteHome,
    isLoading: siteHomeLoading,
    error: siteHomeError,
    refetch: refetchSiteHome,
  } = useQuery({
    queryKey: ['spider', 'home', activeSite?.key],
    queryFn: () => api.spiderHome(activeSite!.key),
    enabled: Boolean(activeSite),
    staleTime: 5 * 60_000,
  });

  const {
    data: siteCategory,
    isLoading: siteCatLoading,
    error: siteCatError,
    refetch: refetchSiteCategory,
  } = useQuery({
    queryKey: ['spider', 'category', activeSite?.key, selectedTid, catPage, extendFilters],
    queryFn: () => api.spiderCategory(activeSite!.key, selectedTid, catPage, extendFilters),
    enabled: Boolean(activeSite && selectedTid),
    staleTime: 3 * 60_000,
  });

  const handleSelectSite = async (siteKey: string | null) => {
    await api.setCurrentSite(siteKey);
    await queryClient.invalidateQueries({ queryKey: ['config'] });
  };

  const activeFilters = selectedTid ? siteHome?.filters?.[selectedTid] ?? [] : [];
  const videos = activeSite
    ? selectedTid
      ? siteCategory?.videos ?? []
      : siteHome?.videos ?? []
    : doubanData?.items ?? [];

  const isLoading = configLoading || (activeSite ? (selectedTid ? siteCatLoading : siteHomeLoading) : doubanLoading);
  const activeError = activeSite ? (selectedTid ? siteCatError : siteHomeError) : doubanError;

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-16 pt-6 sm:px-6">
      {/* 未配置提示条 */}
      {!configLoading && (!config?.apiUrl || contentSites.length === 0) && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] px-5 py-4">
          <div className="flex items-start gap-3">
            <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <p className="text-sm font-medium text-amber-100">尚未导入 TVBox 视频源</p>
              <p className="mt-0.5 text-xs text-zinc-400">
                当前正在浏览豆瓣热门榜单。导入你的 CatNode 配置包（index.js.md5）或 JSON 配置源后即可搜索并直接观看。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300"
          >
            <Settings2 className="h-3.5 w-3.5" />
            去配置视频源
          </button>
        </div>
      )}

      {/* 站点切换栏 */}
      <section className="mb-5">
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => void handleSelectSite(null)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium transition ${
              !activeSite
                ? 'bg-amber-400 text-zinc-950 shadow-lg shadow-amber-400/15'
                : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            豆瓣热门
          </button>

          {contentSites.map(site => (
            <button
              key={site.key}
              type="button"
              onClick={() => void handleSelectSite(site.key)}
              className={`shrink-0 rounded-full px-4 py-1.5 text-sm font-medium transition ${
                activeSite?.key === site.key
                  ? 'bg-white text-zinc-950 shadow-lg'
                  : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
              }`}
            >
              {site.name}
            </button>
          ))}
        </div>
      </section>

      {/* 二级分类栏：豆瓣频道 OR 站点分类 */}
      {!activeSite ? (
        <div className="no-scrollbar mb-6 flex items-center gap-2 overflow-x-auto pb-1">
          {(doubanCats?.categories ?? []).map(cat => (
            <button
              key={cat.id}
              type="button"
              onClick={() => {
                setDoubanCat(cat.id);
                setDoubanPage(1);
              }}
              className={`shrink-0 rounded-xl px-3.5 py-1.5 text-xs font-medium transition ${
                doubanCat === cat.id
                  ? 'bg-white/15 text-white ring-1 ring-white/20'
                  : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      ) : (
        siteHome && siteHome.categories.length > 0 && (
          <div className="mb-5 space-y-3">
            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => {
                  setSelectedTid('');
                  setCatPage(1);
                  setExtendFilters({});
                }}
                className={`shrink-0 rounded-xl px-3.5 py-1.5 text-xs font-medium transition ${
                  selectedTid === ''
                    ? 'bg-white/15 text-white ring-1 ring-white/20'
                    : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                }`}
              >
                推荐
              </button>
              {siteHome.categories.map(cat => (
                <button
                  key={cat.type_id}
                  type="button"
                  onClick={() => {
                    setSelectedTid(cat.type_id);
                    setCatPage(1);
                    setExtendFilters({});
                  }}
                  className={`shrink-0 rounded-xl px-3.5 py-1.5 text-xs font-medium transition ${
                    selectedTid === cat.type_id
                      ? 'bg-white/15 text-white ring-1 ring-white/20'
                      : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                  }`}
                >
                  {cat.type_name}
                </button>
              ))}
            </div>

            {/* 筛选行 */}
            {activeFilters.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-white/8 bg-white/[0.025] p-3.5">
                {activeFilters.map(filter => (
                  <div key={filter.key} className="flex items-start gap-3">
                    <span className="mt-1 w-12 shrink-0 text-xs text-zinc-500">{filter.name}</span>
                    <div className="flex flex-wrap gap-1.5">
                      {filter.value.map(opt => {
                        const selected = (extendFilters[filter.key] ?? '') === opt.v;
                        return (
                          <button
                            key={`${filter.key}_${opt.v}`}
                            type="button"
                            onClick={() => {
                              setCatPage(1);
                              setExtendFilters(prev => {
                                const next = { ...prev };
                                if (!opt.v) {
                                  delete next[filter.key];
                                } else {
                                  next[filter.key] = opt.v;
                                }
                                return next;
                              });
                            }}
                            className={`rounded-lg px-2.5 py-1 text-xs transition ${
                              selected
                                ? 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/40'
                                : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
                            }`}
                          >
                            {opt.n}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      )}

      {/* 内容网格 */}
      {isLoading ? (
        <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 text-zinc-400">
          <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
          <p className="text-sm">正在加载片单...</p>
        </div>
      ) : activeError ? (
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-8 text-center">
          <p className="text-sm text-rose-300">
            {activeError instanceof Error ? activeError.message : '加载失败'}
          </p>
          <button
            type="button"
            onClick={() => {
              if (!activeSite) void refetchDouban();
              else if (selectedTid) void refetchSiteCategory();
              else void refetchSiteHome();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/8 px-4 py-2 text-xs font-medium text-white hover:bg-white/14"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </button>
        </div>
      ) : videos.length === 0 ? (
        <div className="flex min-h-[280px] flex-col items-center justify-center rounded-2xl border border-white/8 bg-white/[0.02] p-8 text-center text-sm text-zinc-400">
          当前分类暂无内容，请切换其他分类或站点试试。
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {videos.map((item, idx) => (
              <MovieCard
                key={`${item.sourceKey || activeSite?.key || 'douban'}_${item.vod_id}_${idx}`}
                title={item.vod_name}
                pic={item.vod_pic}
                remarks={item.vod_remarks}
                subtitle={!activeSite ? '点击聚合搜索片源' : item.vod_year || item.type_name}
                onClick={() => {
                  if (!activeSite) {
                    navigate(`/search?q=${encodeURIComponent(item.vod_name)}`);
                  } else {
                    navigate(
                      `/detail/${encodeURIComponent(activeSite.key)}/${encodeURIComponent(item.vod_id)}`,
                    );
                  }
                }}
              />
            ))}
          </div>

          {/* 分页控件 */}
          {(!activeSite || selectedTid) && (
            <div className="mt-8 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={activeSite ? catPage <= 1 : doubanPage <= 1}
                onClick={() => {
                  if (activeSite) setCatPage(p => Math.max(1, p - 1));
                  else setDoubanPage(p => Math.max(1, p - 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                上一页
              </button>
              <span className="text-xs text-zinc-400">
                第 {activeSite ? catPage : doubanPage} 页
                {activeSite && siteCategory?.pageCount && siteCategory.pageCount > 1
                  ? ` / ${siteCategory.pageCount}`
                  : ''}
              </span>
              <button
                type="button"
                disabled={Boolean(activeSite && siteCategory && catPage >= siteCategory.pageCount)}
                onClick={() => {
                  if (activeSite) setCatPage(p => p + 1);
                  else setDoubanPage(p => p + 1);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
