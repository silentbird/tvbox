import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Ban,
  CheckCircle2,
  Clock,
  Flame,
  Loader2,
  Pin,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  XCircle,
  Zap,
} from 'lucide-react';
import { api, subscribeSiteProbe } from '../lib/api';
import type {
  SiteBean,
  SiteCleanAction,
  SiteHealthRecord,
  SiteProbeJobSummary,
  SiteProbeMode,
  SiteProbeScope,
  SiteSearchPolicy,
} from '../lib/types';

type SiteFilterTab =
  | 'all'
  | 'enabled'
  | 'healthy'
  | 'pinned'
  | 'disabled'
  | 'cooldown'
  | 'failed'
  | 'low_quality'
  | 'slow'
  | 'empty_search'
  | 'unsupported';

type SiteSortMode = 'default' | 'score' | 'quality' | 'coverage' | 'freshness' | 'latency' | 'failed';

const DEFAULT_POLICY: SiteSearchPolicy = {
  curatedFirst: false,
  curatedLimit: 120,
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownHours: 72,
  autoProbeEnabled: false,
  autoProbeIntervalHours: 72,
  autoProbeHour: 4,
  autoProbeMode: 'deep',
  autoProbeScope: 'enabled',
  autoProbeAutoDisableFailed: false,
};

function formatScheduledTime(ts: number | null | undefined): string {
  if (!ts) return '';
  const now = Date.now();
  if (ts <= now + 90_000) return '即将执行';
  const target = new Date(ts);
  const today = new Date(now);
  const hh = String(target.getHours()).padStart(2, '0');
  const mm = String(target.getMinutes()).padStart(2, '0');
  const dayDiff = Math.floor(
    (new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime() -
      new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) /
      86_400_000,
  );
  if (dayDiff === 0) return `今天 ${hh}:${mm}`;
  if (dayDiff === 1) return `明天 ${hh}:${mm}`;
  if (dayDiff === 2) return `后天 ${hh}:${mm}`;
  return `${target.getMonth() + 1}-${target.getDate()} ${hh}:${mm}`;
}

const SLOW_LATENCY_MS = 3_000;
const PAGE_SIZE = 80;

function isManageableSite(site: SiteBean): boolean {
  if (typeof site.executable === 'boolean') return site.executable;
  if (site.type === 8) {
    return Boolean(site.catNodeApi) && site.websiteBundleType !== 4;
  }
  return site.type === 1 || site.type === 0 || site.type === 4;
}

function getRuntimeBadge(site: SiteBean): { label: string; cls: string } {
  const rt = site.runtime ?? (site.type === 8 ? 'catnode' : site.type === 1 ? 'cms-json' : 'unsupported');
  switch (rt) {
    case 'catnode':
      return { label: 'CatNode', cls: 'bg-sky-500/15 text-sky-300' };
    case 'cms-json':
      return { label: 'JSON', cls: 'bg-emerald-500/15 text-emerald-300' };
    case 'cms-xml':
      return { label: 'XML', cls: 'bg-teal-500/15 text-teal-300' };
    case 'xbpq':
      return { label: 'XBPQ', cls: 'bg-amber-500/15 text-amber-300' };
    case 'python':
      return { label: 'Python', cls: 'bg-violet-500/15 text-violet-300' };
    case 'drpy-js':
      return { label: 'JS/DRPY', cls: 'bg-yellow-500/15 text-yellow-300' };
    case 'remote-http':
      return { label: '远程HTTP', cls: 'bg-cyan-500/15 text-cyan-300' };
    case 'android-jar':
      return site.executable
        ? { label: '安卓JAR', cls: 'bg-orange-500/15 text-orange-300' }
        : { label: '仅安卓JAR', cls: 'bg-zinc-700/60 text-zinc-400' };
    default:
      return { label: `type=${site.type}`, cls: 'bg-white/8 text-zinc-400' };
  }
}

function getEffectiveLatency(rec?: SiteHealthRecord): number | null {
  if (!rec) return null;
  return rec.avgLatencyMs ?? rec.lastProbeSearchLatencyMs ?? rec.lastProbeHomeLatencyMs ?? null;
}

function isRecordFailed(rec?: SiteHealthRecord): boolean {
  if (!rec) return false;
  if (rec.cooldownUntil && rec.cooldownUntil > Date.now()) return true;
  if (rec.lastProbeHomeOk === false && (!rec.lastSearchAt || (rec.lastProbeAt ?? 0) >= rec.lastSearchAt)) {
    return true;
  }
  if (rec.lastProbeSearchOk === false && (!rec.lastSearchAt || (rec.lastProbeAt ?? 0) >= rec.lastSearchAt)) {
    return true;
  }
  if (rec.lastSearchOk === false && rec.consecutiveFailures >= 2) {
    return true;
  }
  return false;
}

function isRecordEmptySearch(rec?: SiteHealthRecord): boolean {
  if (!rec) return false;
  return (
    rec.lastProbeHomeOk === true &&
    rec.lastProbeSearchOk === true &&
    rec.lastProbeSearchCount === 0 &&
    rec.probeKeywordsHit === 0 &&
    rec.searchHits === 0
  );
}

function formatCooldownLeft(until: number): string {
  const diffMs = Math.max(0, until - Date.now());
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours >= 24) return `${Math.ceil(hours / 24)}天`;
  return `${Math.max(1, hours)}h`;
}

function formatRelativeTime(ts: number | null | undefined): string {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

function getQualityBadgeStyle(rec: SiteHealthRecord): string {
  const t = rec.qualityTierAvg ?? 20;
  if (rec.qualitySource === 'probe') {
    if (t >= 50) return 'bg-fuchsia-500/20 text-fuchsia-200 ring-1 ring-fuchsia-400/30';
    if (t >= 38) return 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30';
    if (t >= 28) return 'bg-teal-500/18 text-teal-200 ring-1 ring-teal-400/25';
    return 'bg-rose-500/18 text-rose-200';
  }
  if (rec.qualitySource === 'size') {
    if (t >= 50) return 'bg-fuchsia-500/18 text-fuchsia-200 ring-1 ring-fuchsia-400/25';
    if (t >= 38) return 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/30';
    if (t >= 28) return 'bg-cyan-500/15 text-cyan-200';
    return 'bg-rose-500/18 text-rose-200';
  }
  if (t <= 16) return 'bg-rose-500/18 text-rose-200';
  return 'bg-white/6 text-zinc-400';
}

function formatQualityBadgeLabel(rec: SiteHealthRecord): { text: string; title: string } | null {
  if (!rec.bestQualityLabel) return null;
  if (rec.qualitySource === 'probe') {
    return {
      text: `实测 ${rec.bestQualityLabel}`,
      title: '经 256KB 媒体头实测真实像素分辨率',
    };
  }
  if (rec.qualitySource === 'size') {
    return {
      text: `推算 ${rec.bestQualityLabel}`,
      title: '按网盘单集文件体积与片长（GB/小时）推算清晰度',
    };
  }
  if ((rec.qualityTierAvg ?? 20) <= 16) {
    return {
      text: rec.bestQualityLabel,
      title: '低画质 / 枪版降权标记',
    };
  }
  return {
    text: `旧标 ${rec.bestQualityLabel}`,
    title: '历史标题估算值，重跑深度体检后将替换为 256KB 实测或网盘体积推算结果',
  };
}

export function SiteManagerSection({
  sites,
  disabledKeys,
  pinnedKeys,
}: {
  sites: SiteBean[];
  disabledKeys: string[];
  pinnedKeys: string[];
}) {
  const queryClient = useQueryClient();
  const manageableSites = useMemo(() => sites.filter(isManageableSite), [sites]);
  const unsupportedSites = useMemo(
    () => sites.filter(s => !isManageableSite(s) && s.websiteBundleType !== 4),
    [sites],
  );
  const disabledSet = useMemo(() => new Set(disabledKeys), [disabledKeys]);
  const pinnedSet = useMemo(() => new Set(pinnedKeys), [pinnedKeys]);

  const [search, setSearch] = useState('');
  const [filterTab, setFilterTab] = useState<SiteFilterTab>('all');
  const [sortMode, setSortMode] = useState<SiteSortMode>('default');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [saving, setSaving] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // 体检配置：默认使用四维深度体检（自动从 TMDB 挑当季热播 + 经典长剧 + 热门电影，并抽样详情测画质）
  const [probeMode, setProbeMode] = useState<SiteProbeMode>('deep');
  const [probeScope, setProbeScope] = useState<SiteProbeScope>('enabled');
  const [probeKeyword, setProbeKeyword] = useState('');

  const [probeJob, setProbeJob] = useState<SiteProbeJobSummary | null>(null);
  const [healthMap, setHealthMap] = useState<Record<string, SiteHealthRecord>>({});
  const unsubRef = useRef<(() => void) | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data: healthData } = useQuery({
    queryKey: ['sites', 'health'],
    queryFn: () => api.getSiteHealth(SLOW_LATENCY_MS),
    staleTime: 10_000,
  });

  const policy: SiteSearchPolicy = healthData?.searchPolicy ?? DEFAULT_POLICY;

  const showNotice = (msg: string) => {
    setActionNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setActionNotice(null), 5_500);
  };

  const attachProbeStream = () => {
    unsubRef.current?.();
    unsubRef.current = subscribeSiteProbe(
      evt => {
        if (evt.type === 'snapshot' || evt.type === 'start') {
          setProbeJob(evt.job);
        } else if (evt.type === 'site') {
          setProbeJob(evt.job);
          setHealthMap(prev => ({
            ...prev,
            [evt.key]: evt.record,
          }));
        } else if (evt.type === 'done' || evt.type === 'cancelled' || evt.type === 'error') {
          setProbeJob(evt.job);
          unsubRef.current = null;
          void queryClient.invalidateQueries({ queryKey: ['sites', 'health'] });
          if (evt.type === 'done') {
            showNotice(
              `后台体检完成：正常 ${evt.job.okCount} 个，异常 ${evt.job.failedCount} 个${
                evt.job.emptySearchCount > 0 ? `，搜索为空 ${evt.job.emptySearchCount} 个` : ''
              }`,
            );
          }
        }
      },
      () => {
        unsubRef.current = null;
      },
    );
  };

  useEffect(() => {
    if (!healthData) return;
    setHealthMap(prev => ({ ...healthData.records, ...prev }));
    if (healthData.probeJob) {
      setProbeJob(healthData.probeJob);
      if (healthData.probeJob.state === 'running' && !unsubRef.current) {
        attachProbeStream();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [healthData]);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [search, filterTab, sortMode]);

  const probing = probeJob?.state === 'running';

  const stats = useMemo(() => {
    let enabled = 0;
    let healthy = 0;
    let cooldown = 0;
    let failed = 0;
    let lowQuality = 0;
    let slow = 0;
    let emptySearch = 0;
    let enabledFailed = 0;
    let enabledLowQuality = 0;
    let enabledSlow = 0;
    let enabledEmptySearch = 0;

    for (const site of manageableSites) {
      const isEnabled = !disabledSet.has(site.key);
      if (isEnabled) enabled += 1;
      const rec = healthMap[site.key];
      if (!rec) continue;

      const inCooldown = Boolean(rec.cooldownUntil && rec.cooldownUntil > Date.now());
      if (inCooldown) cooldown += 1;

      const isFailed = isRecordFailed(rec);
      const isEmpty = !isFailed && isRecordEmptySearch(rec);
      const lat = getEffectiveLatency(rec);
      const isSlow = !isFailed && lat !== null && lat > SLOW_LATENCY_MS;
      const isLowQ = !isFailed && (rec.lowQuality || rec.staleSite);

      if (isFailed) {
        failed += 1;
        if (isEnabled && !pinnedSet.has(site.key)) enabledFailed += 1;
      } else {
        if (isLowQ) {
          lowQuality += 1;
          if (isEnabled && !pinnedSet.has(site.key)) enabledLowQuality += 1;
        }
        if (isEmpty) {
          emptySearch += 1;
          if (isEnabled && !pinnedSet.has(site.key)) enabledEmptySearch += 1;
        }
        if (isSlow) {
          slow += 1;
          if (isEnabled && !pinnedSet.has(site.key)) enabledSlow += 1;
        }
        if (!isEmpty && !isSlow && !isLowQ && rec.score >= 60) {
          healthy += 1;
        }
      }
    }

    return {
      enabled,
      disabled: manageableSites.length - enabled,
      pinned: manageableSites.filter(s => pinnedSet.has(s.key)).length,
      healthy,
      cooldown,
      failed,
      lowQuality,
      slow,
      emptySearch,
      enabledFailed,
      enabledLowQuality,
      enabledSlow,
      enabledEmptySearch,
    };
  }, [manageableSites, disabledSet, pinnedSet, healthMap]);

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    const pool = filterTab === 'unsupported' ? unsupportedSites : manageableSites;
    const matched = pool.filter(site => {
      if (
        q &&
        !site.name.toLowerCase().includes(q) &&
        !site.key.toLowerCase().includes(q) &&
        !(site.fromSubscriptions ?? []).some(sub => sub.toLowerCase().includes(q))
      ) {
        return false;
      }
      const rec = healthMap[site.key];
      if (filterTab === 'enabled') return !disabledSet.has(site.key);
      if (filterTab === 'disabled') return disabledSet.has(site.key);
      if (filterTab === 'pinned') return pinnedSet.has(site.key);
      if (filterTab === 'cooldown') return Boolean(rec?.cooldownUntil && rec.cooldownUntil > Date.now());
      if (filterTab === 'failed') return isRecordFailed(rec);
      if (filterTab === 'low_quality') return !isRecordFailed(rec) && Boolean(rec?.lowQuality || rec?.staleSite);
      if (filterTab === 'empty_search') return !isRecordFailed(rec) && isRecordEmptySearch(rec);
      if (filterTab === 'slow') {
        const lat = getEffectiveLatency(rec);
        return !isRecordFailed(rec) && lat !== null && lat > SLOW_LATENCY_MS;
      }
      if (filterTab === 'healthy') {
        const lat = getEffectiveLatency(rec);
        return (
          Boolean(rec) &&
          !isRecordFailed(rec) &&
          !isRecordEmptySearch(rec) &&
          !rec.lowQuality &&
          !rec.staleSite &&
          (lat === null || lat <= SLOW_LATENCY_MS) &&
          rec.score >= 60
        );
      }
      return true;
    });

    if (filterTab === 'unsupported' || sortMode === 'default') return matched;

    return [...matched].sort((a, b) => {
      const ra = healthMap[a.key];
      const rb = healthMap[b.key];
      if (sortMode === 'score') {
        const sa = ra?.score ?? 50;
        const sb = rb?.score ?? 50;
        if (sa !== sb) return sb - sa;
      } else if (sortMode === 'quality') {
        const qa = ra?.qualityScore ?? 15;
        const qb = rb?.qualityScore ?? 15;
        if (qa !== qb) return qb - qa;
        return (rb?.score ?? 50) - (ra?.score ?? 50);
      } else if (sortMode === 'coverage') {
        const ca = ra?.coverageScore ?? 12;
        const cb = rb?.coverageScore ?? 12;
        if (ca !== cb) return cb - ca;
        return (rb?.score ?? 50) - (ra?.score ?? 50);
      } else if (sortMode === 'freshness') {
        const fa = ra?.freshnessScore ?? 10;
        const fb = rb?.freshnessScore ?? 10;
        if (fa !== fb) return fb - fa;
        return (rb?.score ?? 50) - (ra?.score ?? 50);
      } else if (sortMode === 'latency') {
        const la = getEffectiveLatency(ra) ?? 999_999;
        const lb = getEffectiveLatency(rb) ?? 999_999;
        if (la !== lb) return la - lb;
      } else if (sortMode === 'failed') {
        const fa = isRecordFailed(ra) ? 1 : 0;
        const fb = isRecordFailed(rb) ? 1 : 0;
        if (fa !== fb) return fb - fa;
        return (ra?.score ?? 50) - (rb?.score ?? 50);
      }
      return 0;
    });
  }, [manageableSites, unsupportedSites, search, filterTab, sortMode, disabledSet, pinnedSet, healthMap]);

  if (manageableSites.length === 0 && unsupportedSites.length === 0) return null;

  const persistPrefs = async (patch: {
    disabledKeys?: string[];
    pinnedKeys?: string[];
    searchPolicy?: SiteSearchPolicy;
  }) => {
    setSaving(true);
    try {
      await api.updateSitePrefs(patch);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['config'] }),
        queryClient.invalidateQueries({ queryKey: ['sites', 'health'] }),
      ]);
    } finally {
      setSaving(false);
    }
  };

  const updatePolicy = (partial: Partial<SiteSearchPolicy>) => {
    void persistPrefs({ searchPolicy: { ...policy, ...partial } }).then(() => {
      showNotice('智能检索策略已保存');
    });
  };

  const toggleDisable = (key: string) => {
    const next = disabledSet.has(key)
      ? disabledKeys.filter(k => k !== key)
      : [...disabledKeys, key];
    void persistPrefs({ disabledKeys: next });
  };

  const togglePin = (key: string) => {
    const next = pinnedSet.has(key)
      ? pinnedKeys.filter(k => k !== key)
      : [key, ...pinnedKeys];
    void persistPrefs({ pinnedKeys: next });
  };

  const enableAll = () => {
    void persistPrefs({ disabledKeys: [] }).then(() => {
      showNotice('已恢复启用全部站点');
    });
  };

  const runCleanAction = async (
    action: SiteCleanAction,
    extra?: { maxLatencyMs?: number; topN?: number; keys?: string[] },
  ) => {
    setSaving(true);
    try {
      const res = await api.cleanSites({ action, ...extra });
      setHealthMap(res.records);
      showNotice(res.message);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['config'] }),
        queryClient.invalidateQueries({ queryKey: ['sites', 'health'] }),
      ]);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSaving(false);
    }
  };

  const startProbe = async () => {
    try {
      const { job } = await api.startSiteProbe({
        mode: probeMode,
        scope: probeScope,
        keyword: probeKeyword.trim() || undefined,
      });
      setProbeJob(job);
      attachProbeStream();
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '启动后台体检失败');
    }
  };

  const stopProbe = async () => {
    try {
      const { job } = await api.cancelSiteProbe();
      setProbeJob(job);
      unsubRef.current?.();
      unsubRef.current = null;
      showNotice('已停止后台体检（已测结果已自动保存）');
    } catch {
      // ignore
    }
  };

  const visibleSites = filteredSites.slice(0, visibleLimit);
  const hasMoreSites = filteredSites.length > visibleLimit;
  const lastProbeText = formatRelativeTime(healthData?.overview.lastProbeFinishedAt);
  const schedule = healthData?.schedule;
  const scopeCounts = healthData?.scopeCounts;
  const activeProbeTotal = scopeCounts
    ? scopeCounts.webTotal + (scopeCounts.jarReady ? scopeCounts.jarTotal : 0)
    : manageableSites.length;
  const activeProbeEnabled = scopeCounts
    ? scopeCounts.webEnabled + (scopeCounts.jarReady ? scopeCounts.jarEnabled : 0)
    : stats.enabled;

  return (
    <section id="sec-sites" className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
      {/* 标题与主统计 */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <Activity className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <h2 className="text-base font-medium text-white">站点管理、四维质量评分与智能体检</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              按「资源品质 30 + 片库全度 25 + 更新速度 20 + 稳速 25」综合打分 ·{' '}
              {scopeCounts ? (
                <>
                  Web {scopeCounts.webTotal}（启用 {scopeCounts.webEnabled}）
                  {scopeCounts.jarTotal > 0
                    ? ` · JAR ${scopeCounts.jarTotal}（${scopeCounts.jarReady ? '已就绪' : '未启动'}）`
                    : ''}
                </>
              ) : (
                <>可执行 {manageableSites.length} · 启用 {stats.enabled}</>
              )}
              {' · '}禁用 {stats.disabled}
              {stats.cooldown > 0 ? ` · 熔断 ${stats.cooldown}` : ''}
              {lastProbeText ? ` · 上次体检 ${lastProbeText}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {probing ? (
            <button
              type="button"
              onClick={() => void stopProbe()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
            >
              <Square className="h-3 w-3 fill-current" />
              停止体检 ({probeJob.finished}/{probeJob.total})
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void startProbe()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400/15 px-3.5 py-1.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/30 hover:bg-amber-400/25"
            >
              <Activity className="h-3.5 w-3.5" />
              开始后台体检
            </button>
          )}

          {stats.disabled > 0 && (
            <button
              type="button"
              disabled={saving}
              onClick={enableAll}
              className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              全部启用
            </button>
          )}
        </div>
      </div>

      {/* 智能检索策略卡片（仅搜已启用 + 自动熔断） */}
      <div className="mb-3.5 grid grid-cols-1 gap-2.5 rounded-xl border border-white/8 bg-black/25 p-3 text-xs lg:grid-cols-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
            <Zap className="h-3.5 w-3.5 text-amber-400" />
            影视检索范围
          </span>
          <span className="text-zinc-400">
            仅搜索全部已启用线路（当前 <span className="font-medium text-emerald-300 tabular-nums">{stats.enabled}</span> 站，按健康分优先并发）
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/6 pt-2.5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-3">
          <span className="inline-flex items-center gap-1 font-medium text-zinc-200">
            <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
            死站自动熔断
          </span>
          <div className="flex flex-wrap items-center gap-1.5 text-zinc-400">
            <span>连败</span>
            <select
              disabled={saving}
              value={policy.circuitBreakerThreshold}
              onChange={e => updatePolicy({ circuitBreakerThreshold: Number(e.target.value) })}
              className="rounded-lg border border-white/10 bg-[#181b24] px-2 py-1 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none"
            >
              <option value={0}>关闭</option>
              <option value={2}>2 次</option>
              <option value={3}>3 次</option>
              <option value={5}>5 次</option>
            </select>
            {policy.circuitBreakerThreshold > 0 && (
              <>
                <span>冷却</span>
                <select
                  disabled={saving}
                  value={policy.circuitBreakerCooldownHours}
                  onChange={e => updatePolicy({ circuitBreakerCooldownHours: Number(e.target.value) })}
                  className="rounded-lg border border-white/10 bg-[#181b24] px-2 py-1 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none"
                >
                  <option value={24}>24 小时</option>
                  <option value={72}>3 天</option>
                  <option value={168}>7 天</option>
                  <option value={336}>14 天</option>
                </select>
              </>
            )}
          </div>
        </div>

        {/* 定期自动健康体检 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/6 pt-2.5 lg:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-zinc-200">
              <input
                type="checkbox"
                disabled={saving}
                checked={policy.autoProbeEnabled}
                onChange={e => updatePolicy({ autoProbeEnabled: e.target.checked })}
                className="h-3.5 w-3.5 accent-amber-400"
              />
              <span className="inline-flex items-center gap-1 font-medium">
                <Clock className="h-3.5 w-3.5 text-amber-400" />
                定期自动体检
              </span>
            </label>

            <select
              disabled={saving || !policy.autoProbeEnabled}
              value={policy.autoProbeIntervalHours}
              onChange={e => updatePolicy({ autoProbeIntervalHours: Number(e.target.value) })}
              className="rounded-lg border border-white/10 bg-[#181b24] px-2 py-1 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none disabled:opacity-45"
            >
              <option value={24}>每天一次</option>
              <option value={72}>每 3 天</option>
              <option value={168}>每周一次</option>
              <option value={336}>每两周</option>
            </select>

            <select
              disabled={saving || !policy.autoProbeEnabled}
              value={policy.autoProbeHour}
              onChange={e => updatePolicy({ autoProbeHour: Number(e.target.value) })}
              className="rounded-lg border border-white/10 bg-[#181b24] px-2 py-1 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none disabled:opacity-45"
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </select>

            <select
              disabled={saving || !policy.autoProbeEnabled}
              value={policy.autoProbeMode}
              onChange={e => updatePolicy({ autoProbeMode: e.target.value as SiteProbeMode })}
              className="rounded-lg border border-white/10 bg-[#181b24] px-2 py-1 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none disabled:opacity-45"
            >
              <option value="deep">深度体检</option>
              <option value="quick">标准体检</option>
              <option value="home">仅测首页</option>
            </select>

            <select
              disabled={saving || !policy.autoProbeEnabled}
              value={policy.autoProbeScope}
              onChange={e => updatePolicy({ autoProbeScope: e.target.value as SiteProbeScope })}
              className="rounded-lg border border-white/10 bg-[#181b24] px-2 py-1 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none disabled:opacity-45"
            >
              <option value="enabled">仅已启用站</option>
              <option value="all">全部可测站(含寻复活)</option>
            </select>

            <label
              title="开启后，定时体检结束时会自动禁用本次检测异常的非置顶站点"
              className={`inline-flex cursor-pointer items-center gap-1.5 text-zinc-300 ${
                !policy.autoProbeEnabled ? 'opacity-45' : ''
              }`}
            >
              <input
                type="checkbox"
                disabled={saving || !policy.autoProbeEnabled}
                checked={policy.autoProbeAutoDisableFailed}
                onChange={e => updatePolicy({ autoProbeAutoDisableFailed: e.target.checked })}
                className="h-3.5 w-3.5 accent-amber-400"
              />
              <span>自动禁用异常站</span>
            </label>
          </div>

          <div className="text-[11px] text-zinc-400 tabular-nums">
            {policy.autoProbeEnabled && schedule?.nextRunAt ? (
              <span>
                下次执行：<strong className="font-medium text-amber-300">{formatScheduledTime(schedule.nextRunAt)}</strong>
                {schedule.lastAutoSummary ? ` · 上次自动：${schedule.lastAutoSummary}` : ''}
              </span>
            ) : (
              <span className="text-zinc-500">开启后将在设定时段后台自动刷新四维评分</span>
            )}
          </div>
        </div>
      </div>

      {/* 后台体检参数与进度条 */}
      <div className="mb-3.5 rounded-xl border border-white/8 bg-black/20 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <select
              disabled={probing}
              value={probeMode}
              onChange={e => setProbeMode(e.target.value as SiteProbeMode)}
              className="rounded-lg border border-white/10 bg-[#181b24] px-2.5 py-1 text-xs text-zinc-200 focus:border-amber-400/60 focus:outline-none disabled:opacity-50"
            >
              <option value="deep">综合深度体检（256KB多节点实测 + 网盘体积推算 + 豆瓣新片 · 推荐）</option>
              <option value="quick">标准体检（首页新片度 + 单词搜索）</option>
              <option value="home">极速体检（仅测首页连通与新片度）</option>
            </select>
            <select
              disabled={probing}
              value={probeScope}
              onChange={e => setProbeScope(e.target.value as SiteProbeScope)}
              className="rounded-lg border border-white/10 bg-[#181b24] px-2.5 py-1 text-xs text-zinc-200 focus:border-amber-400/60 focus:outline-none disabled:opacity-50"
            >
              <option value="enabled">
                仅测当前已启用 ({activeProbeEnabled}
                {scopeCounts && scopeCounts.jarTotal > 0 && !scopeCounts.jarReady ? ' Web' : ''})
              </option>
              <option value="all">
                测全部可测站点 ({activeProbeTotal}
                {scopeCounts && scopeCounts.jarTotal > 0 && !scopeCounts.jarReady
                  ? ' · 不含未启动JAR'
                  : ''}
                )
              </option>
              {scopeCounts && scopeCounts.jarTotal > 0 && (
                <option value="jar">
                  仅测 JAR 站点 ({scopeCounts.jarTotal}
                  {scopeCounts.jarReady ? ' · 已就绪' : ' · 需先启动桥接'})
                </option>
              )}
            </select>
            {probeMode !== 'home' && (
              <div className="inline-flex items-center gap-1.5">
                <span className="text-zinc-500">测试词</span>
                <input
                  type="text"
                  disabled={probing}
                  value={probeKeyword}
                  onChange={e => setProbeKeyword(e.target.value)}
                  placeholder={probeMode === 'deep' ? '留空自动(热播+经典,可逗号分隔)' : '庆余年'}
                  className="w-52 rounded-lg border border-white/10 bg-[#181b24] px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none disabled:opacity-50"
                />
              </div>
            )}
          </div>
          <span className="text-[11px] text-zinc-500">
            站点健康度仅通过本页健康体检更新，日常搜片、看片与播放测速均不会改动评分
          </span>
        </div>

        {probing && probeJob && probeJob.total > 0 && (
          <div className="mt-3 space-y-1.5 border-t border-white/6 pt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-300 tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                {probeJob.mode === 'deep'
                  ? `深度体检（${probeJob.keyword || '豆瓣热播新片'} + 256KB多节点画质实测）`
                  : probeJob.mode === 'quick'
                    ? `标准体检（${probeJob.keyword || '庆余年'}）`
                    : '首页连通与新片体检'}
                · 正常 <strong className="text-emerald-300">{probeJob.okCount}</strong>
                · 异常 <strong className="text-rose-300">{probeJob.failedCount}</strong>
                {probeJob.emptySearchCount > 0 && (
                  <>
                    {' '}· 搜索为空 <strong className="text-amber-300">{probeJob.emptySearchCount}</strong>
                  </>
                )}
              </span>
              <span>
                {probeJob.finished} / {probeJob.total} (
                {Math.min(100, Math.round((probeJob.finished / probeJob.total) * 100))}%)
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-amber-400 transition-all duration-200"
                style={{
                  width: `${Math.min(100, Math.round((probeJob.finished / probeJob.total) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* 一键清洗操作栏 */}
      <div className="mb-3.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={saving || stats.healthy === 0}
          onClick={() => void runCleanAction('keep_healthy')}
          title={
            stats.healthy > 0
              ? '启用全部优质线路（含置顶站），其余站点一键禁用'
              : '暂无已评定的优质线路，请先运行一次健康体检'
          }
          className="inline-flex items-center gap-1 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-400/20 disabled:opacity-50"
        >
          <Sparkles className="h-3 w-3" />
          启用所有优质线路 ({stats.healthy})
        </button>

        {(healthData?.overview?.enabledDuplicateCount ?? 0) > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void runCleanAction('disable_duplicates')}
            title={`将已启用的 ${healthData?.overview?.enabledDuplicateGroupCount ?? 0} 组同站马甲（如多个玩偶/多多/木偶/量子等跨协议或跨 JAR 重复）按健康分择优保留最强 1 条，禁用其余 ${healthData?.overview?.enabledDuplicateCount ?? 0} 个冗余站`}
            className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" />
            同站择优去重 (-{healthData?.overview?.enabledDuplicateCount})
          </button>
        )}

        {(healthData?.overview?.enabledNonVodCount ?? 0) > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void runCleanAction('disable_non_vod')}
            title="一键禁用已启用的课堂/教育/儿童启蒙/音乐/听书/戏曲/体育直播/推送等非影视杂项（置顶站不受影响）"
            className="inline-flex items-center gap-1 rounded-xl border border-indigo-400/30 bg-indigo-500/10 px-3 py-1.5 text-xs text-indigo-200 hover:bg-indigo-500/20 disabled:opacity-50"
          >
            <Ban className="h-3 w-3" />
            禁用非影视杂项 ({healthData?.overview?.enabledNonVodCount})
          </button>
        )}

        {stats.enabledFailed > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void runCleanAction('disable_failed')}
            className="inline-flex items-center gap-1 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
          >
            <Ban className="h-3 w-3" />
            禁用异常站 ({stats.enabledFailed})
          </button>
        )}

        {stats.enabledLowQuality > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void runCleanAction('disable_low_quality')}
            title="一键禁用枪版/标清/带广告/长期停更旧站与音乐听书等非影视站点"
            className="inline-flex items-center gap-1 rounded-xl border border-fuchsia-400/30 bg-fuchsia-500/10 px-3 py-1.5 text-xs text-fuchsia-200 hover:bg-fuchsia-500/20 disabled:opacity-50"
          >
            <Ban className="h-3 w-3" />
            禁用低品质/停更站 ({stats.enabledLowQuality})
          </button>
        )}

        {stats.enabledSlow > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void runCleanAction('disable_slow', { maxLatencyMs: SLOW_LATENCY_MS })}
            className="inline-flex items-center gap-1 rounded-xl border border-orange-400/30 bg-orange-500/10 px-3 py-1.5 text-xs text-orange-200 hover:bg-orange-500/20 disabled:opacity-50"
          >
            <Clock className="h-3 w-3" />
            禁用慢站 &gt;3s ({stats.enabledSlow})
          </button>
        )}

        {stats.enabledEmptySearch > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void runCleanAction('disable_empty_search')}
            className="inline-flex items-center gap-1 rounded-xl border border-yellow-400/30 bg-yellow-500/10 px-3 py-1.5 text-xs text-yellow-200 hover:bg-yellow-500/20 disabled:opacity-50"
          >
            <Ban className="h-3 w-3" />
            禁用空搜索站 ({stats.enabledEmptySearch})
          </button>
        )}

        {stats.cooldown > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void runCleanAction('clear_cooldown')}
            className="inline-flex items-center gap-1 rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" />
            解除全部熔断 ({stats.cooldown})
          </button>
        )}
      </div>

      {actionNotice && (
        <div className="mb-3 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
          {actionNotice}
        </div>
      )}

      {/* 搜索、排序与筛选标签 */}
      <div className="mb-3 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="过滤站点名称、key 或来源订阅..."
              className="w-full rounded-xl border border-white/10 bg-black/30 py-1.5 pl-8 pr-3 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
            />
          </div>
          <select
            value={sortMode}
            onChange={e => setSortMode(e.target.value as SiteSortMode)}
            className="rounded-xl border border-white/10 bg-black/30 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-400/60 focus:outline-none"
          >
            <option value="default">排序：置顶优先</option>
            <option value="score">排序：综合总分最高</option>
            <option value="quality">排序：资源品质最高</option>
            <option value="coverage">排序：片库最全</option>
            <option value="freshness">排序：更新最快</option>
            <option value="latency">排序：响应最快</option>
            <option value="failed">排序：异常优先</option>
          </select>
        </div>

        <div className="scroll-fade-r no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto pr-4 sm:flex-wrap sm:pr-0">
          {(
            [
              { id: 'all', label: `全部 (${manageableSites.length})` },
              { id: 'enabled', label: `启用 (${stats.enabled})` },
              ...(stats.healthy > 0 ? [{ id: 'healthy' as const, label: `优质 (${stats.healthy})` }] : []),
              { id: 'pinned', label: `置顶 (${stats.pinned})` },
              { id: 'disabled', label: `禁用 (${stats.disabled})` },
              ...(stats.lowQuality > 0 ? [{ id: 'low_quality' as const, label: `低品质/停更 (${stats.lowQuality})` }] : []),
              ...(stats.cooldown > 0 ? [{ id: 'cooldown' as const, label: `熔断冷却 (${stats.cooldown})` }] : []),
              ...(stats.failed > 0 ? [{ id: 'failed' as const, label: `异常 (${stats.failed})` }] : []),
              ...(stats.slow > 0 ? [{ id: 'slow' as const, label: `慢站 (${stats.slow})` }] : []),
              ...(stats.emptySearch > 0 ? [{ id: 'empty_search' as const, label: `空搜索 (${stats.emptySearch})` }] : []),
              ...(unsupportedSites.length > 0
                ? [{ id: 'unsupported' as const, label: `仅安卓/不可用 (${unsupportedSites.length})` }]
                : []),
            ] as Array<{ id: SiteFilterTab; label: string }>
          ).map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterTab(tab.id)}
              className={`h-8 shrink-0 rounded-lg px-2.5 text-xs transition ${
                filterTab === tab.id
                  ? 'bg-white/15 font-medium text-white'
                  : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 站点列表 */}
      <div className="divide-y divide-white/6 rounded-xl border border-white/8 bg-black/20 sm:max-h-[440px] sm:overflow-y-auto">
        {visibleSites.length === 0 ? (
          <p className="py-8 text-center text-xs text-zinc-500">没有符合条件的站点</p>
        ) : (
          <>
            {visibleSites.map(site => {
              const isExec = isManageableSite(site);
              const isDisabled = disabledSet.has(site.key);
              const isPinned = pinnedSet.has(site.key);
              const rec = healthMap[site.key];
              const badge = getRuntimeBadge(site);
              const lat = getEffectiveLatency(rec);
              const inCooldown = Boolean(rec?.cooldownUntil && rec.cooldownUntil > Date.now());
              const failed = isRecordFailed(rec);
              const emptySearch = !failed && isRecordEmptySearch(rec);

              return (
                <div
                  key={site.key}
                  className={`flex flex-col gap-2 px-3.5 py-2.5 text-xs transition sm:flex-row sm:items-center sm:justify-between sm:gap-3 ${
                    isDisabled || !isExec ? 'opacity-60' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium text-zinc-100">{site.name}</span>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {isPinned && (
                        <span className="shrink-0 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                          置顶
                        </span>
                      )}
                      {(() => {
                        const qBadge = rec ? formatQualityBadgeLabel(rec) : null;
                        if (!qBadge || !rec) return null;
                        return (
                          <span
                            title={qBadge.title}
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${getQualityBadgeStyle(rec)}`}
                          >
                            {qBadge.text}
                          </span>
                        );
                      })()}
                      {rec &&
                        !rec.hasPan &&
                        (rec.probedRoutesTested ?? 0) > 0 &&
                        (rec.probedRoutesAlive ?? 0) === 0 &&
                        (rec.probedRoutesDead ?? 0) > 0 && (
                          <span
                            title="抽测该站点的播放流地址全部返回 404/不可播，已自动降权并归入低品质站"
                            className="shrink-0 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300"
                          >
                            流全失效 (0/{rec.probedRoutesTested})
                          </span>
                        )}
                      {rec?.hasPan && (
                        <span className="shrink-0 rounded bg-indigo-500/18 px-1.5 py-0.5 text-[10px] text-indigo-200">
                          {rec.panLabels && rec.panLabels.length > 0 ? rec.panLabels.slice(0, 2).join('/') : '网盘'}
                        </span>
                      )}
                      {rec?.freshKeywordHit === true && (
                        <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          追新快
                        </span>
                      )}
                      {rec?.staleSite && (
                        <span className="shrink-0 rounded bg-orange-500/20 px-1.5 py-0.5 text-[10px] text-orange-200">
                          停更旧站{rec.newestYear ? `(${rec.newestYear})` : ''}
                        </span>
                      )}
                      {rec?.hasAdWarning && (
                        <span className="shrink-0 rounded bg-rose-500/18 px-1.5 py-0.5 text-[10px] text-rose-200">
                          含广告
                        </span>
                      )}
                      {rec?.isNonVideo && (
                        <span className="shrink-0 rounded bg-zinc-600/35 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          非影视
                        </span>
                      )}
                      {inCooldown && rec?.cooldownUntil && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void runCleanAction('clear_cooldown', { keys: [site.key] })}
                          title="连续失败触发自动熔断，点击立即解除冷却"
                          className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/30"
                        >
                          <Flame className="h-2.5 w-2.5" />
                          熔断剩 {formatCooldownLeft(rec.cooldownUntil)} · 点此恢复
                        </button>
                      )}
                      {emptySearch && (
                        <span className="shrink-0 rounded bg-yellow-500/15 px-1.5 py-0.5 text-[10px] text-yellow-300">
                          搜索为空
                        </span>
                      )}
                      {site.fromSubscriptions && site.fromSubscriptions.length > 0 && (
                        <span
                          title={`来源订阅：${site.fromSubscriptions.join('、')}`}
                          className="max-w-[150px] truncate rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-zinc-400"
                        >
                          {site.fromSubscriptions.length > 1
                            ? `${site.fromSubscriptions[0]} +${site.fromSubscriptions.length - 1}`
                            : site.fromSubscriptions[0]}
                        </span>
                      )}
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-zinc-500">
                      <span className="max-w-[220px] truncate font-mono">
                        {!isExec && site.unavailableReason ? site.unavailableReason : site.key}
                      </span>
                      {rec && (
                        <span className="tabular-nums text-zinc-400">
                          品质 {rec.qualityScore}/30 · 全度 {rec.coverageScore}/25 · 更新 {rec.freshnessScore}/20 · 稳速 {rec.stabilityScore}/25
                        </span>
                      )}
                      {rec && rec.probeKeywordsTested > 0 && (
                        <span className="tabular-nums text-zinc-400">
                          体检命中 {rec.probeKeywordsHit}/{rec.probeKeywordsTested}
                        </span>
                      )}
                      {rec && rec.recentYearRatio !== null && (
                        <span className="tabular-nums text-zinc-400">
                          新片 {Math.round(rec.recentYearRatio * 100)}%
                        </span>
                      )}
                      {rec && rec.avgSourceFlags !== null && rec.avgSourceFlags >= 1 && (
                        <span className="tabular-nums text-zinc-400">
                          约 {rec.avgSourceFlags.toFixed(1)} 线路
                        </span>
                      )}
                      {rec && !rec.hasPan && (rec.probedRoutesTested ?? 0) > 0 && (
                        <span
                          className={`tabular-nums ${
                            (rec.probedRoutesAlive ?? 0) === 0 && (rec.probedRoutesDead ?? 0) > 0
                              ? 'text-rose-300'
                              : 'text-emerald-300/90'
                          }`}
                        >
                          节点 {rec.probedRoutesAlive ?? 0}/{rec.probedRoutesTested}可用
                          {rec.bestProbedFlag ? ` · 最优 ${rec.bestProbedFlag}` : ''}
                          {rec.probeStreamLatencyMs ? ` · 流 ${rec.probeStreamLatencyMs}ms` : ''}
                        </span>
                      )}
                      {rec && rec.playAttempts > 0 && (
                        <span className="tabular-nums text-zinc-400">
                          播放 {rec.playSuccesses}/{rec.playAttempts}
                        </span>
                      )}
                    </div>

                    {rec && (rec.lastProbeError || rec.lastSearchError) && failed && (
                      <p className="mt-1 break-words text-[11px] text-rose-300/90">
                        最近异常：{rec.lastProbeError || rec.lastSearchError}
                      </p>
                    )}
                  </div>

                  {isExec ? (
                    <div className="flex shrink-0 items-center justify-end gap-1.5">
                      {rec && (
                        <>
                          <span
                            title={`综合总分 ${rec.score}/100（品质 ${rec.qualityScore}/30 · 片库全度 ${rec.coverageScore}/25 · 更新速度 ${rec.freshnessScore}/20 · 稳速 ${rec.stabilityScore}/25）`}
                            className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${
                              rec.score >= 72
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : rec.score >= 48
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {rec.score}分
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] tabular-nums ${
                              failed
                                ? 'bg-rose-500/15 text-rose-300'
                                : lat !== null && lat < 1500
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {failed ? (
                              <>
                                <XCircle className="h-3 w-3" />
                                异常
                              </>
                            ) : lat !== null ? (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                {lat}ms
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                正常
                              </>
                            )}
                          </span>
                        </>
                      )}

                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => togglePin(site.key)}
                        title={isPinned ? '取消置顶' : '置顶此站点（始终优先搜索且不被自动熔断）'}
                        aria-label={isPinned ? '取消置顶' : '置顶此站点'}
                        className={`inline-flex h-9 w-9 items-center justify-center rounded-lg transition sm:h-7 sm:w-7 ${
                          isPinned
                            ? 'bg-amber-400/20 text-amber-300 hover:bg-amber-400/30'
                            : 'text-zinc-500 hover:bg-white/10 hover:text-zinc-200'
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => toggleDisable(site.key)}
                        className={`h-9 rounded-lg px-3 text-xs font-medium transition sm:h-7 sm:px-2.5 sm:text-[11px] ${
                          isDisabled
                            ? 'border border-white/10 bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-white'
                            : 'bg-emerald-500/15 text-emerald-300 hover:bg-rose-500/20 hover:text-rose-200'
                        }`}
                      >
                        {isDisabled ? '已禁用' : '已启用'}
                      </button>
                    </div>
                  ) : (
                    <span className="shrink-0 rounded-lg border border-white/8 bg-white/[0.03] px-2 py-1 text-[10px] text-zinc-500">
                      已留档去重
                    </span>
                  )}
                </div>
              );
            })}

            {hasMoreSites && (
              <div className="flex items-center justify-center py-2.5">
                <button
                  type="button"
                  onClick={() => setVisibleLimit(v => v + PAGE_SIZE)}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-4 py-1.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white"
                >
                  展开更多（已显示 {visibleSites.length} / {filteredSites.length}）
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
