import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Ban,
  CheckCircle2,
  Loader2,
  Pin,
  Search,
  Square,
  XCircle,
} from 'lucide-react';
import { api, subscribeSiteProbe } from '../lib/api';
import type { SiteBean } from '../lib/types';

interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  count: number;
  error?: string;
}

type SiteFilterTab = 'all' | 'enabled' | 'disabled' | 'pinned' | 'failed' | 'unsupported';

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
  const [saving, setSaving] = useState(false);

  const [probing, setProbing] = useState(false);
  const [probeProgress, setProbeProgress] = useState({ finished: 0, total: 0 });
  const [probeMap, setProbeMap] = useState<Record<string, ProbeResult>>({});
  const unsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
    };
  }, []);

  const failedKeys = useMemo(
    () =>
      Object.entries(probeMap)
        .filter(([, r]) => !r.ok)
        .map(([k]) => k),
    [probeMap],
  );

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    const pool = filterTab === 'unsupported' ? unsupportedSites : manageableSites;
    return pool.filter(site => {
      if (
        q &&
        !site.name.toLowerCase().includes(q) &&
        !site.key.toLowerCase().includes(q) &&
        !(site.fromSubscriptions ?? []).some(sub => sub.toLowerCase().includes(q))
      ) {
        return false;
      }
      if (filterTab === 'enabled') return !disabledSet.has(site.key);
      if (filterTab === 'disabled') return disabledSet.has(site.key);
      if (filterTab === 'pinned') return pinnedSet.has(site.key);
      if (filterTab === 'failed') return probeMap[site.key]?.ok === false;
      return true;
    });
  }, [manageableSites, unsupportedSites, search, filterTab, disabledSet, pinnedSet, probeMap]);

  if (manageableSites.length === 0 && unsupportedSites.length === 0) return null;

  const persistPrefs = async (nextDisabled: string[], nextPinned: string[]) => {
    setSaving(true);
    try {
      await api.updateSitePrefs({ disabledKeys: nextDisabled, pinnedKeys: nextPinned });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
    } finally {
      setSaving(false);
    }
  };

  const toggleDisable = (key: string) => {
    const next = disabledSet.has(key)
      ? disabledKeys.filter(k => k !== key)
      : [...disabledKeys, key];
    void persistPrefs(next, pinnedKeys);
  };

  const togglePin = (key: string) => {
    const next = pinnedSet.has(key)
      ? pinnedKeys.filter(k => k !== key)
      : [key, ...pinnedKeys];
    void persistPrefs(disabledKeys, next);
  };

  const disableAllFailed = () => {
    if (failedKeys.length === 0) return;
    const merged = Array.from(new Set([...disabledKeys, ...failedKeys]));
    void persistPrefs(merged, pinnedKeys);
  };

  const enableAll = () => {
    void persistPrefs([], pinnedKeys);
  };

  const startProbe = () => {
    unsubRef.current?.();
    setProbeMap({});
    setProbeProgress({ finished: 0, total: manageableSites.length });
    setProbing(true);

    unsubRef.current = subscribeSiteProbe(
      evt => {
        if (evt.type === 'start') {
          setProbeProgress({ finished: 0, total: evt.total });
        } else if (evt.type === 'site') {
          setProbeProgress({ finished: evt.finished, total: evt.total });
          setProbeMap(prev => ({
            ...prev,
            [evt.key]: {
              ok: evt.ok,
              latencyMs: evt.latencyMs,
              count: evt.count,
              error: evt.error,
            },
          }));
        } else if (evt.type === 'done') {
          setProbeProgress({ finished: evt.finished, total: evt.total });
          setProbing(false);
          unsubRef.current = null;
        }
      },
      () => {
        setProbing(false);
        unsubRef.current = null;
      },
    );
  };

  const stopProbe = () => {
    unsubRef.current?.();
    unsubRef.current = null;
    setProbing(false);
  };

  const enabledCount = manageableSites.filter(s => !disabledSet.has(s.key)).length;
  const disabledCount = manageableSites.length - enabledCount;
  const pinnedCount = manageableSites.filter(s => pinnedSet.has(s.key)).length;

  return (
    <section id="sec-sites" className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-amber-400" />
          <div>
            <h2 className="text-base font-medium text-white">站点管理与健康度体检</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Web 可执行 {manageableSites.length} 个 · 启用 {enabledCount} · 置顶 {pinnedCount} · 禁用{' '}
              {disabledCount}
              {unsupportedSites.length > 0 ? ` · 仅安卓/不可用 ${unsupportedSites.length}` : ''}
              （禁用后首页与聚合搜索自动跳过）
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {probing ? (
            <button
              type="button"
              onClick={stopProbe}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
            >
              <Square className="h-3 w-3 fill-current" />
              停止测速 ({probeProgress.finished}/{probeProgress.total})
            </button>
          ) : (
            <button
              type="button"
              onClick={startProbe}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400/15 px-3.5 py-1.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/30 hover:bg-amber-400/25"
            >
              <Activity className="h-3.5 w-3.5" />
              一键测速体检
            </button>
          )}

          {failedKeys.length > 0 && (
            <button
              type="button"
              disabled={saving}
              onClick={disableAllFailed}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
            >
              <Ban className="h-3 w-3" />
              禁用 {failedKeys.length} 个异常站
            </button>
          )}

          {disabledCount > 0 && (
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

      {/* 测速进度条 */}
      {probing && probeProgress.total > 0 && (
        <div className="mb-3 space-y-1">
          <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
              正在并发检测站点首页响应...
            </span>
            <span>
              {probeProgress.finished} / {probeProgress.total}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-amber-400 transition-all duration-200"
              style={{
                width: `${Math.min(100, Math.round((probeProgress.finished / probeProgress.total) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* 搜索与筛选标签 */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="过滤站点名称或 key..."
            className="w-full rounded-xl border border-white/10 bg-black/30 py-1.5 pl-8 pr-3 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
          />
        </div>
        <div className="scroll-fade-r no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto pr-4 sm:flex-wrap sm:pr-0">
          {(
            [
              { id: 'all', label: `可执行 (${manageableSites.length})` },
              { id: 'enabled', label: `启用 (${enabledCount})` },
              { id: 'pinned', label: `置顶 (${pinnedCount})` },
              { id: 'disabled', label: `禁用 (${disabledCount})` },
              ...(failedKeys.length > 0 ? [{ id: 'failed' as const, label: `异常 (${failedKeys.length})` }] : []),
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

      {/* 站点列表（移动端避免嵌套滚动陷阱，桌面端固定高度内滚） */}
      <div className="divide-y divide-white/6 rounded-xl border border-white/8 bg-black/20 sm:max-h-[380px] sm:overflow-y-auto">
        {filteredSites.length === 0 ? (
          <p className="py-8 text-center text-xs text-zinc-500">没有符合条件的站点</p>
        ) : (
          filteredSites.map(site => {
            const isExec = isManageableSite(site);
            const isDisabled = disabledSet.has(site.key);
            const isPinned = pinnedSet.has(site.key);
            const probe = probeMap[site.key];
            const badge = getRuntimeBadge(site);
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
                    {site.fromSubscriptions && site.fromSubscriptions.length > 0 && (
                      <span
                        title={`来源订阅：${site.fromSubscriptions.join('、')}`}
                        className="max-w-[180px] truncate rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-zinc-400"
                      >
                        {site.fromSubscriptions.length > 1
                          ? `${site.fromSubscriptions[0]} +${site.fromSubscriptions.length - 1}`
                          : site.fromSubscriptions[0]}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">
                    {!isExec && site.unavailableReason ? site.unavailableReason : site.key}
                  </p>
                  {probe && !probe.ok && probe.error && (
                    <p className="mt-1 break-words text-[11px] text-rose-300/90">
                      异常原因：{probe.error}
                    </p>
                  )}
                </div>

                {isExec ? (
                  <div className="flex shrink-0 items-center justify-end gap-2">
                    {probe && (
                      <span
                        title={probe.error || `返回 ${probe.count} 条分类/视频`}
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] tabular-nums sm:py-0.5 ${
                          probe.ok
                            ? probe.latencyMs < 1500
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-amber-500/15 text-amber-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {probe.ok ? (
                          <>
                            <CheckCircle2 className="h-3 w-3" />
                            {probe.latencyMs}ms
                          </>
                        ) : (
                          <>
                            <XCircle className="h-3 w-3" />
                            异常
                          </>
                        )}
                      </span>
                    )}

                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => togglePin(site.key)}
                      title={isPinned ? '取消置顶' : '置顶此站点（首页与搜索优先）'}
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
          })
        )}
      </div>
    </section>
  );
}
