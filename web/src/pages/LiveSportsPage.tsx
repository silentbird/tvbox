import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Copy,
  Download,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { LiveShell } from '../components/live/LiveShell';
import { currentAccount } from '../lib/accountSession';
import {
  triggerExtensionDownloadAndCopy,
  useDirectPlayExtension,
} from '../lib/directPlayExtension';
import { copyTextToClipboard } from '../lib/mobile';
import { loadHls } from '../lib/loadMediaEngines';
import {
  cacheSportsMatchesInSession,
  CF_WORKER_RELAY_SNIPPET,
  clearClientZhiboHtmlCache,
  fetchZhibo90HtmlClientFallback,
  prefetchSportsWebSignal,
  readClientZhiboHtmlCache,
  readSportsRelayHint,
  readSportsScheduleSwr,
  SPORT_LABEL_MAP,
  SPORTS_CATEGORY_META,
  sportsApi,
  writeClientZhiboHtmlCache,
  writeSportsScheduleSwr,
  type SportCategory,
  type SportsConfig,
  type SportsMatch,
} from '../lib/sportsApi';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const SPORT_PREF_KEY = 'cinebox:sports:active-sport';

function readInitialSport(): SportCategory {
  try {
    const saved = localStorage.getItem(SPORT_PREF_KEY) as SportCategory | null;
    if (saved && SPORTS_CATEGORY_META.some(c => c.id === saved)) return saved;
  } catch {
    // ignore
  }
  return 'all';
}

function getShanghaiDateOffset(days: number): string {
  const d = new Date(Date.now() + days * 86400_000);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function LiveSportsPage() {
  useDocumentTitle('体育赛事 · 直播大厅');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const account = currentAccount();
  const canManageConfig = !account || account.role !== 'member';

  const [activeSport, setActiveSport] = useState<SportCategory>(readInitialSport);
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | 'tomorrow'>('all');
  const [liveOnly, setLiveOnly] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copiedWorker, setCopiedWorker] = useState(false);
  const [clientFallbackState, setClientFallbackState] = useState<{
    loading: boolean;
    usedVia?: 'relay' | 'extension';
    error?: string;
  }>({ loading: false });

  const {
    installed: extInstalled,
    version: extVersion,
    needsUpdate: extNeedsUpdate,
    latestVersion: extLatestVersion,
    extensionSupported,
  } = useDirectPlayExtension();

  const todayIso = useMemo(() => getShanghaiDateOffset(0), []);
  const tomorrowIso = useMemo(() => getShanghaiDateOffset(1), []);
  const canUseExt = extInstalled && !extNeedsUpdate;

  // 统一极速赛程拉取：
  // 1) 若已知服务端拉取 90zhibo 不通，则「服务端 365Scores/IPTV」与「浏览器侧 90zhibo 兜底」完全并行起跑，不串行傻等；
  // 2) 浏览器抓回的 HTML 写入 3 分钟 session 缓存，定时刷新/切 Tab 秒级复用，不再把 90zhibo 链接冲掉；
  // 3) 结果写入 localStorage SWR 缓存，下次打开与切分类 0ms 首帧直出。
  const fetchScheduleForSport = useCallback(
    async (sport: SportCategory, forceRefresh: boolean) => {
      const hint = readSportsRelayHint();
      const cachedHtml = !forceRefresh ? readClientZhiboHtmlCache(sport) : null;

      // 若已有本地 HTML 缓存且已知服务端不通，直接并行拉服务端 + 用缓存 HTML 融合（<150ms）
      if (cachedHtml && hint?.serverUnreachable) {
        try {
          const merged = await sportsApi.ingestClientHtml(sport, cachedHtml.html, cachedHtml.via);
          writeSportsScheduleSwr(sport, merged);
          if (sport === activeSport) {
            setClientFallbackState({ loading: false, usedVia: cachedHtml.via });
          }
          return merged;
        } catch {
          // fall through
        }
      }

      // 若已知服务端不通且需要新鲜拉取，与服务端请求并行发起浏览器侧抓取
      const parallelClientPromise =
        hint?.serverUnreachable && (hint.relayUrl || canUseExt)
          ? fetchZhibo90HtmlClientFallback(sport, hint.baseUrl, hint.relayUrl, canUseExt)
          : null;

      const data = await sportsApi.getSchedule(sport, forceRefresh);
      const st = data.status.zhibo90;
      if (!st.enabled || (st.ok && st.count > 0)) {
        writeSportsScheduleSwr(sport, data);
        if (sport === activeSport) setClientFallbackState({ loading: false });
        return data;
      }

      const relayUrl = data.configSummary.relayUrl || '';
      const baseUrl = data.configSummary.zhibo90BaseUrl || 'https://www.90zhibo.com';
      if (!relayUrl && !canUseExt) {
        writeSportsScheduleSwr(sport, data);
        if (sport === activeSport) setClientFallbackState({ loading: false });
        return data;
      }

      // 若刚才没走快速路径但有未过期本地 HTML，直接复用
      if (cachedHtml) {
        try {
          const merged = await sportsApi.ingestClientHtml(sport, cachedHtml.html, cachedHtml.via);
          writeSportsScheduleSwr(sport, merged);
          if (sport === activeSport) {
            setClientFallbackState({ loading: false, usedVia: cachedHtml.via });
          }
          return merged;
        } catch {
          // fall through
        }
      }

      if (sport === activeSport) setClientFallbackState({ loading: true });
      const fetched = parallelClientPromise
        ? await parallelClientPromise
        : await fetchZhibo90HtmlClientFallback(sport, baseUrl, relayUrl, canUseExt);

      if (fetched.ok && fetched.html && fetched.via) {
        writeClientZhiboHtmlCache(sport, fetched.html, fetched.via);
        try {
          const merged = await sportsApi.ingestClientHtml(sport, fetched.html, fetched.via);
          writeSportsScheduleSwr(sport, merged);
          if (sport === activeSport) {
            setClientFallbackState({ loading: false, usedVia: fetched.via });
          }
          return merged;
        } catch (err) {
          if (sport === activeSport) {
            setClientFallbackState({
              loading: false,
              error: err instanceof Error ? err.message : '回传赛程融合失败',
            });
          }
          writeSportsScheduleSwr(sport, data);
          return data;
        }
      }

      if (sport === activeSport) {
        setClientFallbackState({ loading: false, error: fetched.error });
      }
      writeSportsScheduleSwr(sport, data);
      return data;
    },
    [activeSport, canUseExt],
  );

  const swrSeed = useMemo(() => readSportsScheduleSwr(activeSport) ?? undefined, [activeSport]);

  const scheduleQuery = useQuery({
    queryKey: ['sports', 'schedule', activeSport, canUseExt],
    queryFn: () => fetchScheduleForSport(activeSport, false),
    placeholderData: swrSeed,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
  });

  const configQuery = useQuery({
    queryKey: ['sports', 'config'],
    queryFn: sportsApi.getConfig,
    enabled: settingsOpen,
    staleTime: 30_000,
  });

  const [formBaseUrl, setFormBaseUrl] = useState('https://www.90zhibo.com');
  const [formRelayUrl, setFormRelayUrl] = useState('');
  const [formRelayToken, setFormRelayToken] = useState('');
  const [formEnable90, setFormEnable90] = useState(true);
  const [formEnable365, setFormEnable365] = useState(true);

  useEffect(() => {
    if (configQuery.data) {
      setFormBaseUrl(configQuery.data.zhibo90BaseUrl || 'https://www.90zhibo.com');
      setFormRelayUrl(configQuery.data.relayUrl || '');
      setFormRelayToken(configQuery.data.relayToken || '');
      setFormEnable90(configQuery.data.enableZhibo90);
      setFormEnable365(configQuery.data.enable365Scores);
    }
  }, [configQuery.data]);

  const saveConfigMut = useMutation({
    mutationFn: (patch: Partial<SportsConfig>) => sportsApi.updateConfig(patch),
    onSuccess: () => {
      clearClientZhiboHtmlCache();
      void queryClient.invalidateQueries({ queryKey: ['sports'] });
      setSettingsOpen(false);
    },
  });

  const refreshMut = useMutation({
    mutationFn: () => {
      clearClientZhiboHtmlCache(activeSport);
      return fetchScheduleForSport(activeSport, true);
    },
    onSuccess: data => {
      queryClient.setQueryData(['sports', 'schedule', activeSport, canUseExt], data);
    },
  });

  const runClientFallback = useCallback(async () => {
    clearClientZhiboHtmlCache(activeSport);
    const data = await fetchScheduleForSport(activeSport, true);
    queryClient.setQueryData(['sports', 'schedule', activeSport, canUseExt], data);
  }, [activeSport, canUseExt, fetchScheduleForSport, queryClient]);

  const prefetchSportTab = useCallback(
    (sp: SportCategory) => {
      if (sp === activeSport) return;
      void queryClient.prefetchQuery({
        queryKey: ['sports', 'schedule', sp, canUseExt],
        queryFn: () => fetchScheduleForSport(sp, false),
        staleTime: 30_000,
      });
    },
    [activeSport, canUseExt, fetchScheduleForSport, queryClient],
  );

  const mergedMatches = useMemo<SportsMatch[]>(
    () => scheduleQuery.data?.matches || [],
    [scheduleQuery.data?.matches],
  );

  useEffect(() => {
    if (mergedMatches.length > 0) {
      cacheSportsMatchesInSession(mergedMatches);
    }
  }, [mergedMatches]);

  // 后台静默预热 HLS 引擎与前 2 场「直播中」热门赛事的主信号，点开直播间实现 0ms 解析秒开
  const scheduleCfg = scheduleQuery.data?.configSummary;
  useEffect(() => {
    const liveWithWeb = mergedMatches.filter(
      m => m.status === 'live' && m.externalSignals.length > 0,
    );
    if (liveWithWeb.length === 0) return;
    const timer = window.setTimeout(() => {
      void loadHls().catch(() => {});
      const relayUrl = scheduleCfg?.relayUrl ?? readSportsRelayHint()?.relayUrl ?? '';
      const baseUrl = scheduleCfg?.zhibo90BaseUrl ?? readSportsRelayHint()?.baseUrl;
      if (!relayUrl && !canUseExt) return;
      for (const m of liveWithWeb.slice(0, 2)) {
        prefetchSportsWebSignal(m.externalSignals[0].rawId, {
          baseUrl,
          relayUrl,
          canUseExtension: canUseExt,
        });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [mergedMatches, scheduleCfg?.relayUrl, scheduleCfg?.zhibo90BaseUrl, canUseExt]);

  const prewarmMatchCard = useCallback(
    (match: SportsMatch) => {
      const first = match.externalSignals[0];
      if (!first) return;
      void loadHls().catch(() => {});
      prefetchSportsWebSignal(first.rawId, {
        baseUrl: scheduleCfg?.zhibo90BaseUrl,
        relayUrl: scheduleCfg?.relayUrl,
        canUseExtension: canUseExt,
      });
    },
    [canUseExt, scheduleCfg?.relayUrl, scheduleCfg?.zhibo90BaseUrl],
  );

  const filteredMatches = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return mergedMatches.filter(m => {
      if (activeSport !== 'all' && m.sport !== activeSport) return false;
      if (dateFilter === 'today' && m.date !== todayIso) return false;
      if (dateFilter === 'tomorrow' && m.date !== tomorrowIso) return false;
      if (liveOnly && m.status !== 'live') return false;
      if (q) {
        const hay = `${m.title} ${m.league} ${m.home} ${m.away} ${m.stage || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mergedMatches, activeSport, dateFilter, liveOnly, searchInput, todayIso, tomorrowIso]);

  const groupedMatches = useMemo(() => {
    const groups = new Map<string, { label: string; items: SportsMatch[] }>();
    for (const m of filteredMatches) {
      const key = m.date || 'unknown';
      if (!groups.has(key)) {
        const suffix =
          key === todayIso ? '（今日）' : key === tomorrowIso ? '（明日）' : '';
        groups.set(key, { label: `${m.dateLabel || key}${suffix}`, items: [] });
      }
      groups.get(key)!.items.push(m);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filteredMatches, todayIso, tomorrowIso]);

  const liveTotalCount = useMemo(
    () => mergedMatches.filter(m => m.status === 'live').length,
    [mergedMatches],
  );

  const handleSelectSport = (sp: SportCategory) => {
    setActiveSport(sp);
    try {
      localStorage.setItem(SPORT_PREF_KEY, sp);
    } catch {
      // ignore
    }
  };

  const openMatchRoom = (match: SportsMatch) => {
    cacheSportsMatchesInSession([match]);
    navigate(`/live/sports/watch/${encodeURIComponent(match.id)}?sport=${match.sport}`, {
      state: { match, siblingMatches: filteredMatches.slice(0, 40) },
    });
  };

  const zhiboStatus = scheduleQuery.data?.status.zhibo90;
  const scoresStatus = scheduleQuery.data?.status.scores365;

  return (
    <LiveShell
      rightSlot={
        <div className="flex items-center gap-2">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              aria-label="搜索选手、球队或赛事"
              placeholder="搜选手 / 球队 / 赛事…"
              className="h-8 w-40 rounded-lg border border-white/[0.08] bg-[#141720] pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none sm:w-52"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="absolute right-2 text-zinc-500 hover:text-zinc-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            aria-pressed={liveOnly}
            onClick={() => setLiveOnly(v => !v)}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              liveOnly
                ? 'border-rose-400/45 bg-rose-500/15 text-rose-300'
                : 'border-white/[0.08] bg-[#141720] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                liveOnly ? 'animate-pulse bg-rose-400' : 'bg-zinc-500'
              }`}
            />
            <span>仅看直播中</span>
            {liveTotalCount > 0 && (
              <span className="font-mono text-[11px] tabular-nums opacity-80">
                {liveTotalCount}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={refreshMut.isPending || scheduleQuery.isFetching}
            onClick={() => refreshMut.mutate()}
            title="强制刷新赛程与实时比分"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141720] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-[#1d212e] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                refreshMut.isPending || scheduleQuery.isFetching ? 'animate-spin' : ''
              }`}
            />
            <span className="hidden md:inline">刷新</span>
          </button>

          {canManageConfig && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141720] px-2.5 text-xs text-zinc-200 transition-colors hover:bg-[#1d212e]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">源与通道</span>
            </button>
          )}
        </div>
      }
    >
      {/* 通道状态条 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#12151e] px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {clientFallbackState.usedVia && zhiboStatus?.ok ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              90zhibo 赛程源 ·{' '}
              {clientFallbackState.usedVia === 'extension' ? '直连扩展接管成功' : '浏览器直连中继成功'}
              （{zhiboStatus?.count || 0} 场已融合）
            </span>
          ) : zhiboStatus?.ok ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              90zhibo 赛程源 ·{' '}
              {zhiboStatus.via === 'relay' ? '服务端中继在线' : '服务端直连在线'}（
              {zhiboStatus.count} 场）
            </span>
          ) : zhiboStatus && !zhiboStatus.ok ? (
            <span className="inline-flex flex-wrap items-center gap-2 text-amber-300">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>
                {zhiboStatus.error || '90zhibo 赛程源暂不可达（当前展示 365Scores 实时赛程）'}
              </span>
              {(extInstalled && !extNeedsUpdate) || scheduleQuery.data?.configSummary.relayUrl ? (
                <button
                  type="button"
                  disabled={clientFallbackState.loading}
                  onClick={() => void runClientFallback()}
                  className="rounded-md border border-amber-400/40 bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25"
                >
                  {clientFallbackState.loading ? '浏览器拉取中…' : '用浏览器本地兜底拉取'}
                </button>
              ) : null}
              <span className="inline-flex items-center gap-1.5">
                {canManageConfig && (
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="rounded-md border border-amber-400/40 bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25"
                  >
                    源与通道设置
                  </button>
                )}
                {extensionSupported && (!extInstalled || extNeedsUpdate) && (
                  <button
                    type="button"
                    onClick={() => void triggerExtensionDownloadAndCopy()}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-400/12 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-400/20"
                  >
                    <Download className="h-3 w-3" />
                    {extInstalled
                      ? `更新扩展至 v${extLatestVersion}`
                      : `安装直连扩展 v${extLatestVersion}`}
                  </button>
                )}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <Radio className="h-3.5 w-3.5" />
              赛程同步中…
            </span>
          )}

          <span className="hidden text-white/15 sm:inline">|</span>
          <span className="text-zinc-400">
            实时比分（365Scores）：
            {scoresStatus?.ok ? (
              <span className="text-zinc-200">在线（{scoresStatus.count} 场）</span>
            ) : (
              <span className="text-zinc-500">待同步</span>
            )}
          </span>
        </div>

        <span className="text-[11px] text-zinc-500">
          点击任意比赛卡片直接进入站内直播间切换线路
        </span>
      </div>

      {/* 运动分类 + 日期切换 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {SPORTS_CATEGORY_META.map(cat => {
            const active = activeSport === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => handleSelectSport(cat.id)}
                onPointerEnter={() => prefetchSportTab(cat.id)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'border-amber-400/45 bg-amber-400/15 text-amber-200'
                    : 'border-white/[0.08] bg-[#141720] text-zinc-400 hover:border-white/15 hover:text-zinc-200'
                }`}
              >
                <span>{cat.icon}</span>
                <span>{cat.label}</span>
              </button>
            );
          })}
        </div>

        <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#141720] p-0.5 text-xs">
          {(
            [
              ['all', '全部日期'],
              ['today', '今天'],
              ['tomorrow', '明天'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setDateFilter(val)}
              className={`h-7 rounded-md px-2.5 transition-colors ${
                dateFilter === val
                  ? 'bg-[#232838] font-medium text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 赛程主体 */}
      {scheduleQuery.isError && mergedMatches.length === 0 ? (
        <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-6 py-14 text-center">
          <p className="text-sm font-medium text-rose-200">
            赛程加载失败：
            {scheduleQuery.error instanceof Error ? scheduleQuery.error.message : '未知错误'}
          </p>
          <button
            type="button"
            onClick={() => void scheduleQuery.refetch()}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.08] px-3.5 py-1.5 text-xs text-zinc-100 hover:bg-white/[0.14]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试加载
          </button>
        </div>
      ) : scheduleQuery.isLoading && mergedMatches.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-20 text-zinc-400">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
          <span className="text-xs">正在拉取最新体育赛程与实时比分…</span>
        </div>
      ) : groupedMatches.length === 0 ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#12151e] px-6 py-16 text-center">
          <p className="text-sm font-medium text-zinc-300">当前筛选条件下暂无赛事</p>
          <p className="mt-1.5 text-xs text-zinc-500">
            可以尝试切换「全部」项目、取消「仅看直播中」，或在右上角配置中继/更新扩展获取完整 90zhibo 赛程。
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {groupedMatches.map(([dateKey, group]) => (
            <section key={dateKey}>
              <div className="mb-2.5 flex items-center gap-2.5 text-xs font-semibold text-zinc-400">
                <span>{group.label}</span>
                <div className="h-px flex-1 bg-white/[0.07]" />
                <span className="font-mono text-[11px] font-normal tabular-nums text-zinc-500">
                  {group.items.length} 场
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {group.items.map(match => {
                  const sp = SPORT_LABEL_MAP[match.sport] || SPORT_LABEL_MAP.other;
                  const isLive = match.status === 'live';
                  const isEnded = match.status === 'ended';
                  const hasExclusiveSignal = match.externalSignals.length > 0;

                  return (
                    <div
                      key={match.id}
                      role="button"
                      tabIndex={0}
                      onPointerEnter={() => prewarmMatchCard(match)}
                      onTouchStart={() => prewarmMatchCard(match)}
                      onFocus={() => prewarmMatchCard(match)}
                      onClick={() => openMatchRoom(match)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openMatchRoom(match);
                        }
                      }}
                      className={`group grid cursor-pointer grid-cols-1 items-center gap-3 rounded-xl border px-4 py-3 transition-all md:grid-cols-[88px_minmax(0,1fr)_auto] ${
                        isLive
                          ? 'border-rose-500/30 bg-gradient-to-r from-rose-500/[0.07] via-[#12151e] to-[#12151e] hover:border-amber-400/50'
                          : 'border-white/[0.08] bg-[#12151e] hover:border-amber-400/40 hover:bg-[#161a26]'
                      }`}
                    >
                      {/* 时间与状态 */}
                      <div className="flex items-center gap-2.5 md:flex-col md:items-start md:gap-1">
                        <span className="font-mono text-[15px] font-bold tabular-nums text-zinc-100">
                          {match.time}
                        </span>
                        {isLive ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-rose-300">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-400" />
                            直播中
                          </span>
                        ) : match.status === 'upcoming' ? (
                          <span className="inline-flex items-center rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10.5px] text-zinc-400">
                            未开赛
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-white/[0.06] bg-white/[0.02] px-2 py-0.5 text-[10.5px] text-zinc-500">
                            已结束
                          </span>
                        )}
                      </div>

                      {/* 赛事与实时比分 */}
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                          <span className="inline-flex items-center gap-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">
                            <span>{sp.icon}</span>
                            <span>{sp.label}</span>
                          </span>
                          <span className="truncate font-medium text-zinc-400">{match.league}</span>
                          {match.stage && (
                            <span className="font-mono text-[11px] text-amber-300/90">
                              · {match.stage}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14.5px] font-semibold text-zinc-100 group-hover:text-white">
                            {match.title}
                          </span>
                          {match.score && (
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-xs font-bold tabular-nums ${
                                isLive
                                  ? 'border-rose-500/30 bg-rose-500/15 text-rose-200'
                                  : 'border-white/[0.08] bg-white/[0.05] text-zinc-300'
                              }`}
                            >
                              {match.score.homeScore} : {match.score.awayScore}
                            </span>
                          )}
                          {match.score?.summary && (
                            <span className="font-mono text-[11.5px] tabular-nums text-zinc-400">
                              {match.score.summary}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* 右侧操作入口 */}
                      <div className="flex items-center justify-end">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                            isEnded
                              ? 'border-white/[0.08] bg-white/[0.03] text-zinc-400 group-hover:border-white/15 group-hover:text-zinc-200'
                              : isLive || hasExclusiveSignal
                                ? 'border-amber-400/35 bg-amber-400/15 text-amber-200 group-hover:bg-amber-400/25 group-hover:text-white'
                                : 'border-white/[0.1] bg-white/[0.05] text-zinc-200 group-hover:border-amber-400/35 group-hover:text-white'
                          }`}
                        >
                          {!isEnded && <Play className="h-3.5 w-3.5 fill-current" />}
                          <span>{isEnded ? '查看赛况' : '进入直播间'}</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* 源与通道设置弹窗 */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            className="max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-2xl border border-white/[0.1] bg-[#12151e] p-5 shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-amber-400" />
                <h2 className="text-sm font-semibold text-zinc-100">体育赛程源 & 双通道抓取设置</h2>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 text-xs">
              <div>
                <label className="mb-1 block text-zinc-400">
                  90zhibo 主站域名（若换域名可随时修改）
                </label>
                <input
                  type="url"
                  value={formBaseUrl}
                  onChange={e => setFormBaseUrl(e.target.value)}
                  placeholder="https://www.90zhibo.com"
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#0b0d14] px-3 font-mono text-xs text-zinc-100 focus:border-amber-400/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">
                  服务端中继地址（推荐填免费 Cloudflare Worker URL，解决国内 VPS 403）
                </label>
                <input
                  type="url"
                  value={formRelayUrl}
                  onChange={e => setFormRelayUrl(e.target.value)}
                  placeholder="https://sports-relay.your-name.workers.dev"
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#0b0d14] px-3 font-mono text-xs text-zinc-100 focus:border-amber-400/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">中继密钥（可选，对应 Worker 的 RELAY_TOKEN）</label>
                <input
                  type="password"
                  value={formRelayToken}
                  onChange={e => setFormRelayToken(e.target.value)}
                  placeholder="留空则不校验 X-Relay-Token"
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#0b0d14] px-3 font-mono text-xs text-zinc-100 focus:border-amber-400/50 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.08] bg-[#0d1018] px-3 py-2.5">
                  <span className="text-zinc-200">启用 90zhibo 赛程与信号</span>
                  <input
                    type="checkbox"
                    checked={formEnable90}
                    onChange={e => setFormEnable90(e.target.checked)}
                    className="h-4 w-4 accent-amber-400"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.08] bg-[#0d1018] px-3 py-2.5">
                  <span className="text-zinc-200">启用 365Scores 实时比分</span>
                  <input
                    type="checkbox"
                    checked={formEnable365}
                    onChange={e => setFormEnable365(e.target.checked)}
                    className="h-4 w-4 accent-amber-400"
                  />
                </label>
              </div>

              {/* 双通道说明 + 一键复制 Worker 脚本 */}
              <div className="rounded-xl border border-white/[0.08] bg-[#0c0e15] p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="font-medium text-zinc-200">
                    Cloudflare Worker 免费中继脚本（10万次/天）
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await copyTextToClipboard(CF_WORKER_RELAY_SNIPPET);
                      setCopiedWorker(true);
                      setTimeout(() => setCopiedWorker(false), 2000);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-amber-400/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25"
                  >
                    {copiedWorker ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedWorker ? '已复制代码' : '一键复制 Worker 代码'}
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed text-zinc-400">
                  在 Cloudflare Dashboard 新建 Worker，粘贴代码并部署（已内置 CORS 头）。
                  <strong className="text-amber-300">
                    注意：国内 VPS 无法直连默认 <code className="text-amber-200">*.workers.dev</code> 域名
                  </strong>
                  ，建议在 Worker 的 <strong>Settings → Domains &amp; Routes</strong> 绑定你自己的子域名（如{' '}
                  <code className="text-zinc-200">sports-relay.flyo.fun</code>）即可全端稳定直连；
                  也可直接依赖新版 Worker CORS 头（浏览器有代理时自动兜底）或安装/更新至{' '}
                  <strong className="text-emerald-300">CineBox 直连扩展 v{extLatestVersion}</strong>{' '}
                  （当前：{extInstalled ? `v${extVersion}` : '未安装'}）。
                </p>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="h-8 rounded-lg border border-white/[0.08] px-3 text-xs text-zinc-300 hover:bg-white/[0.05]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saveConfigMut.isPending}
                onClick={() =>
                  saveConfigMut.mutate({
                    zhibo90BaseUrl: formBaseUrl,
                    relayUrl: formRelayUrl,
                    relayToken: formRelayToken,
                    enableZhibo90: formEnable90,
                    enable365Scores: formEnable365,
                  })
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-60"
              >
                {saveConfigMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存配置
              </button>
            </div>
          </div>
        </div>
      )}
    </LiveShell>
  );
}
