import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Copy,
  Download,
  Loader2,
  Radio,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { LiveShell } from '../components/live/LiveShell';
import { SportsGuide } from '../components/live/SportsGuide';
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
  prefetchJrskanChannels,
  prefetchSportsWebSignal,
  readClientZhiboHtmlCache,
  readSportsRelayHint,
  readSportsScheduleSwr,
  SPORTS_CATEGORY_META,
  sportsApi,
  writeClientZhiboHtmlCache,
  writeSportsScheduleSwr,
  type SportCategory,
  type SportsConfig,
  type SportsMatch,
  type SportsExternalSignal,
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
  return 'basketball';
}

export function LiveSportsPage() {
  useDocumentTitle('体育赛事 · 直播大厅');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const account = currentAccount();
  const canManageConfig = !account || account.role !== 'member';

  const [activeSport, setActiveSport] = useState<SportCategory>(readInitialSport);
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

  const canUseExt = extInstalled && !extNeedsUpdate;

  // 统一极速赛程拉取：
  // 1) 若已知服务端拉取 90zhibo 不通，则「服务端 365Scores/JRS直播」与「浏览器侧 90zhibo 兜底」完全并行起跑，不串行傻等；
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
  const [formJrskanBaseUrl, setFormJrskanBaseUrl] = useState('');
  const [formRelayUrl, setFormRelayUrl] = useState('');
  const [formRelayToken, setFormRelayToken] = useState('');
  const [formEnable90, setFormEnable90] = useState(true);
  const [formEnableJrskan, setFormEnableJrskan] = useState(true);
  const [formEnable365, setFormEnable365] = useState(true);

  useEffect(() => {
    if (configQuery.data) {
      setFormBaseUrl(configQuery.data.zhibo90BaseUrl || 'https://www.90zhibo.com');
      setFormJrskanBaseUrl(configQuery.data.jrskanBaseUrl || '');
      setFormRelayUrl(configQuery.data.relayUrl || '');
      setFormRelayToken(configQuery.data.relayToken || '');
      setFormEnable90(configQuery.data.enableZhibo90);
      setFormEnableJrskan(configQuery.data.enableJrskan ?? true);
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
      cacheSportsMatchesInSession(mergedMatches.filter(m => m.externalSignals.length > 0));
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
      for (const m of liveWithWeb.slice(0, 2)) {
        const jrskanSig = m.externalSignals.find(s => s.provider === 'jrskan');
        if (jrskanSig) {
          prefetchJrskanChannels(jrskanSig.rawId);
        }
        const z90Sig = m.externalSignals.find(s => s.provider === '90zhibo');
        if (z90Sig && (relayUrl || canUseExt)) {
          prefetchSportsWebSignal(z90Sig.rawId, {
            baseUrl,
            relayUrl,
            canUseExtension: canUseExt,
          });
        }
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [mergedMatches, scheduleCfg?.relayUrl, scheduleCfg?.zhibo90BaseUrl, canUseExt]);

  const prewarmMatchCard = useCallback(
    (match: SportsMatch) => {
      if (match.externalSignals.length === 0) return;
      void loadHls().catch(() => {});
      const jrskanSig = match.externalSignals.find(s => s.provider === 'jrskan');
      if (jrskanSig) {
        prefetchJrskanChannels(jrskanSig.rawId);
      }
      const z90Sig = match.externalSignals.find(s => s.provider === '90zhibo');
      if (z90Sig) {
        prefetchSportsWebSignal(z90Sig.rawId, {
          baseUrl: scheduleCfg?.zhibo90BaseUrl,
          relayUrl: scheduleCfg?.relayUrl,
          canUseExtension: canUseExt,
        });
      }
    },
    [canUseExt, scheduleCfg?.relayUrl, scheduleCfg?.zhibo90BaseUrl],
  );

  const handleSelectSport = (sp: SportCategory) => {
    setActiveSport(sp);
    try {
      localStorage.setItem(SPORT_PREF_KEY, sp);
    } catch {
      // ignore
    }
  };

  const openMatchRoom = (match: SportsMatch, siblings: SportsMatch[], signal?: SportsExternalSignal) => {
    cacheSportsMatchesInSession([match]);
    navigate(`/live/sports/watch/${encodeURIComponent(match.id)}?sport=${match.sport}`, {
      state: { match, siblingMatches: siblings.slice(0, 40), preferredSignal: signal },
    });
  };

  const zhiboStatus = scheduleQuery.data?.status.zhibo90;
  const jrskanStatus = scheduleQuery.data?.status.jrskan;
  const scoresStatus = scheduleQuery.data?.status.scores365;

  const channels = (
    <div className="flex flex-col gap-3 text-xs leading-relaxed">
      {jrskanStatus && (
        <>
          {!jrskanStatus.enabled ? (
            <span className="inline-flex items-center gap-1.5 text-zinc-500">
              <span className="h-2 w-2 rounded-full bg-zinc-600" />
              JRS 直播 · 已关闭
            </span>
          ) : jrskanStatus.ok ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              JRS 直播 · 在线（{jrskanStatus.count} 场{jrskanStatus.stale ? ' · 缓存' : ''}）
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-amber-300">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              JRS 直播 · {jrskanStatus.error || '暂不可达'}
            </span>
          )}
        </>
      )}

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
      ) : zhiboStatus && !zhiboStatus.enabled ? (
        <span className="inline-flex items-center gap-1.5 text-zinc-500">
          <span className="h-2 w-2 rounded-full bg-zinc-600" />
          90zhibo · 已关闭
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

      <span className="text-zinc-400">
        365Scores · {!scoresStatus?.enabled ? '未启用' : scoresStatus.ok
          ? `在线（${scoresStatus.count} 场）` : scoresStatus.error || '待同步'}
      </span>
    </div>
  );

  return (
    <LiveShell fullBleed>
      <SportsGuide
        sport={activeSport}
        schedule={scheduleQuery.data}
        loading={scheduleQuery.isPending}
        refreshing={refreshMut.isPending || scheduleQuery.isFetching}
        error={scheduleQuery.isError || refreshMut.isError}
        channels={channels}
        onSettings={canManageConfig ? () => setSettingsOpen(true) : undefined}
        onRefresh={() => refreshMut.mutate()}
        onSport={handleSelectSport}
        onPrefetch={prefetchSportTab}
        onPrewarm={prewarmMatchCard}
        onWatch={openMatchRoom}
      />

      {/* 源与通道设置弹窗 */}
      {settingsOpen && (
        <div
          className="pv-live-modal fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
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
                  JRS 直播播放节点覆盖（可选，留空自动发现可用 HTTPS 节点）
                </label>
                <input
                  type="url"
                  value={formJrskanBaseUrl}
                  onChange={e => setFormJrskanBaseUrl(e.target.value)}
                  placeholder="留空自动发现（如 https://play.sportsteam356.com）"
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#0b0d14] px-3 font-mono text-xs text-zinc-100 focus:border-amber-400/50 focus:outline-none"
                />
              </div>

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

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.08] bg-[#0d1018] px-3 py-2.5">
                  <span className="text-zinc-200">启用 JRS 直播 (jrskan.com)</span>
                  <input
                    type="checkbox"
                    checked={formEnableJrskan}
                    onChange={e => setFormEnableJrskan(e.target.checked)}
                    className="h-4 w-4 accent-emerald-400"
                  />
                </label>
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
                    jrskanBaseUrl: formJrskanBaseUrl,
                    relayUrl: formRelayUrl,
                    relayToken: formRelayToken,
                    enableZhibo90: formEnable90,
                    enableJrskan: formEnableJrskan,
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
