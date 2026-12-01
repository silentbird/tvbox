import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  Globe,
  Loader2,
  MessageSquareText,
  Play,
  RefreshCw,
  SkipForward,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { api, proxyImageUrl } from '../lib/api';
import { buildAbsoluteUrl, getExternalPlayerLinks } from '../lib/player';
import { ArtPlayerView } from '../components/ArtPlayerView';
import { DanmakuModal } from '../components/DanmakuModal';
import type { DanmakuItem, DanmakuSettings, MediaProbeInfo, PlayResolveResponse } from '../lib/types';

type PlaybackMode = 'direct' | 'browser' | 'remux' | 'videotoolbox';

function canUseBrowserDirect(res: PlayResolveResponse | null): boolean {
  if (!res?.rawUrl) return false;
  if (res.hasCustomHeaders) return false;
  try {
    const u = new URL(res.rawUrl);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return false;
    // HTTPS 页面下浏览器会拦截 HTTP 视频流（Mixed Content），这类流直接走服务端代理
    if (window.location.protocol === 'https:' && u.protocol === 'http:') return false;
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function PlayPage() {
  const { siteKey = '', vodId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const decodedSiteKey = decodeURIComponent(siteKey);
  const decodedVodId = decodeURIComponent(vodId);

  const sourceIdx = Math.max(0, Number(searchParams.get('source') ?? 0));
  const epIdx = Math.max(0, Number(searchParams.get('ep') ?? 0));

  const { data: detailData, isLoading: detailLoading } = useQuery({
    queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
    queryFn: () => api.spiderDetail(decodedSiteKey, decodedVodId),
    enabled: Boolean(decodedSiteKey && decodedVodId),
  });

  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
  });

  const { data: serverDanmakuSettings } = useQuery({
    queryKey: ['danmaku', 'settings'],
    queryFn: api.getDanmakuSettings,
    staleTime: 60_000,
  });

  const [danmakuSettings, setDanmakuSettings] = useState<DanmakuSettings>({
    enabled: true,
    opacity: 0.85,
    fontSize: 22,
    speed: 7,
    area: 50,
    apiBase: '',
  });
  const [danmakuItems, setDanmakuItems] = useState<DanmakuItem[]>([]);
  const [danmakuSourceLabel, setDanmakuSourceLabel] = useState<string | null>(null);
  const [danmakuLoading, setDanmakuLoading] = useState(false);
  const [showDanmakuModal, setShowDanmakuModal] = useState(false);
  const [selectedParseName, setSelectedParseName] = useState<string>('');
  const danmakuEnabledRef = useRef<boolean>(true);
  danmakuEnabledRef.current = danmakuSettings.enabled;

  useEffect(() => {
    if (serverDanmakuSettings) {
      setDanmakuSettings(serverDanmakuSettings);
    }
  }, [serverDanmakuSettings]);

  const handleUpdateDanmakuSettings = useCallback(
    (patch: Partial<DanmakuSettings>) => {
      setDanmakuSettings(prev => {
        const next = { ...prev, ...patch };
        void api
          .updateDanmakuSettings(patch)
          .then(() => queryClient.invalidateQueries({ queryKey: ['danmaku', 'settings'] }))
          .catch(() => {
            // ignore
          });
        return next;
      });
    },
    [queryClient],
  );

  const info = detailData?.info;
  const siteName = config?.sites.find(s => s.key === decodedSiteKey)?.name || decodedSiteKey;
  const currentSource = info?.sources[sourceIdx];
  const currentEpisode = currentSource?.episodes[epIdx];
  const currentSourceFlag = currentSource?.flag ?? '';
  const currentEpisodeUrl = currentEpisode?.url ?? '';
  const currentEpisodeName = currentEpisode?.name ?? '';

  const [resolved, setResolved] = useState<PlayResolveResponse | null>(null);
  const [probeInfo, setProbeInfo] = useState<MediaProbeInfo | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [mode, setMode] = useState<PlaybackMode>('browser');
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [transcodeOffset, setTranscodeOffset] = useState<number>(0);
  const [switchingMode, setSwitchingMode] = useState(false);
  const [playerNotice, setPlayerNotice] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [triedAutoFallback, setTriedAutoFallback] = useState(false);
  const [copied, setCopied] = useState(false);

  const currentProgressRef = useRef<number>(0);
  const knownDurationRef = useRef<number>(0);
  const transcodeOffsetRef = useRef<number>(0);
  transcodeOffsetRef.current = transcodeOffset;
  const modeRef = useRef<PlaybackMode>('browser');
  modeRef.current = mode;
  const activeJobIdRef = useRef<string | null>(null);
  activeJobIdRef.current = activeJobId;

  const initialTime = useMemo(() => {
    const h = detailData?.history;
    if (h && h.sourceIndex === sourceIdx && h.episodeIndex === epIdx && h.progress > 5) {
      // 已看完的剧集再次点开时从头播放，而不是跳到片尾结束处
      if (h.duration > 0 && h.progress >= h.duration * 0.95) {
        return 0;
      }
      return h.progress;
    }
    return 0;
  }, [detailData?.history, sourceIdx, epIdx]);

  useEffect(() => {
    const h = detailData?.history;
    if (h && h.sourceIndex === sourceIdx && h.episodeIndex === epIdx && h.duration > 0) {
      knownDurationRef.current = Math.max(knownDurationRef.current, h.duration);
    }
  }, [detailData?.history, sourceIdx, epIdx]);

  const stopCurrentTranscode = useCallback(async () => {
    const jobId = activeJobIdRef.current;
    if (jobId) {
      activeJobIdRef.current = null;
      setActiveJobId(null);
      try {
        await api.stopTranscode(jobId);
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    const flushOnLeave = () => {
      const jobId = activeJobIdRef.current;
      if (jobId) {
        activeJobIdRef.current = null;
        navigator.sendBeacon?.(`/api/transcode/${encodeURIComponent(jobId)}/stop`);
      }
      if (info && currentSourceFlag && currentEpisodeName && currentProgressRef.current > 3) {
        const payload = {
          siteKey: decodedSiteKey,
          siteName,
          vodId: info.vod_id,
          vodName: info.vod_name,
          vodPic: info.vod_pic,
          sourceIndex: sourceIdx,
          episodeIndex: epIdx,
          playFlag: currentSourceFlag,
          episodeName: currentEpisodeName,
          progress: currentProgressRef.current,
          duration: knownDurationRef.current,
        };
        navigator.sendBeacon?.(
          '/api/history',
          new Blob([JSON.stringify(payload)], { type: 'application/json' }),
        );
      }
    };
    window.addEventListener('pagehide', flushOnLeave);
    return () => {
      window.removeEventListener('pagehide', flushOnLeave);
      void stopCurrentTranscode();
    };
  }, [
    stopCurrentTranscode,
    info,
    decodedSiteKey,
    siteName,
    sourceIdx,
    epIdx,
    currentSourceFlag,
    currentEpisodeName,
  ]);

  // 解析当前剧集的播放地址（仅依赖稳定的 flag 与 url，避免 detail 刷新导致播放器中断重载）
  useEffect(() => {
    if (!currentSourceFlag || !currentEpisodeUrl) return;
    let cancelled = false;

    const run = async () => {
      await stopCurrentTranscode();
      setResolving(true);
      setResolveError(null);
      setPlayerNotice(null);
      setFatalError(null);
      setTriedAutoFallback(false);
      setProbeInfo(null);
      setTranscodeOffset(0);
      transcodeOffsetRef.current = 0;
      currentProgressRef.current = 0;
      knownDurationRef.current = 0;
      setDanmakuItems([]);
      setDanmakuSourceLabel(null);
      setMode('browser');
      setActiveUrl('');

      try {
        const res = await api.resolvePlay(
          decodedSiteKey,
          currentSourceFlag,
          currentEpisodeUrl,
          false,
          selectedParseName || undefined,
        );
        if (cancelled) return;
        setResolved(res);
        // 默认优先浏览器直连（省 VPS 带宽且避开服务端风控）；带自定义 Header / 本地代理流 / 混合内容则自动走服务端代理
        if (canUseBrowserDirect(res)) {
          setMode('browser');
          setActiveUrl(res.rawUrl);
        } else {
          setMode('direct');
          setActiveUrl(res.proxyUrl);
        }

        // 加载弹幕：优先源站自带 danmaku，否则若已开启弹幕则自动从 CatNode 内置弹幕库/弹幕 API 匹配
        const loadEpisodeDanmaku = async () => {
          if (!danmakuEnabledRef.current) return;
          setDanmakuLoading(true);
          try {
            if (res.danmaku) {
              const dm = await api.fetchDanmakuUrl(res.danmaku);
              if (!cancelled && dm.items.length > 0) {
                setDanmakuItems(dm.items);
                setDanmakuSourceLabel('源站自带弹幕');
                return;
              }
            }
            if (info?.vod_name) {
              const autoDm = await api.autoDanmaku(info.vod_name, currentEpisodeName);
              if (!cancelled && autoDm.items.length > 0) {
                setDanmakuItems(autoDm.items);
                setDanmakuSourceLabel(autoDm.sourceLabel || '自动匹配弹幕');
              }
            }
          } catch {
            // 弹幕加载失败不影响正常播放
          } finally {
            if (!cancelled) setDanmakuLoading(false);
          }
        };
        void loadEpisodeDanmaku();

        // 后台异步探测格式，如发现 MKV / AC3 / DTS 提示用户一键转封装
        void api
          .probePlay(res.sessionId)
          .then(probe => {
            if (cancelled) return;
            setProbeInfo(probe);
            if (probe.duration && probe.duration > 0) {
              knownDurationRef.current = Math.max(knownDurationRef.current, probe.duration);
            }
            if (probe.recommendedMode !== 'direct' && probe.reason) {
              setPlayerNotice(probe.reason);
            }
          })
          .catch(() => {
            // ignore
          });
      } catch (err) {
        if (!cancelled) {
          setResolveError(err instanceof Error ? err.message : '解析播放地址失败');
        }
      } finally {
        if (!cancelled) setResolving(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [decodedSiteKey, currentSourceFlag, currentEpisodeUrl, selectedParseName, stopCurrentTranscode]);

  const switchMode = useCallback(
    async (targetMode: PlaybackMode) => {
      if (!resolved) return;
      setSwitchingMode(true);
      setPlayerNotice(null);
      setFatalError(null);
      try {
        await stopCurrentTranscode();
        if (targetMode === 'direct') {
          setTranscodeOffset(0);
          transcodeOffsetRef.current = 0;
          setMode('direct');
          setActiveUrl(resolved.proxyUrl);
        } else if (targetMode === 'browser') {
          setTranscodeOffset(0);
          transcodeOffsetRef.current = 0;
          setMode('browser');
          setActiveUrl(resolved.rawUrl);
        } else {
          const startAt = Math.floor(currentProgressRef.current || initialTime || 0);
          const job = await api.startTranscode(resolved.sessionId, targetMode, startAt);
          setActiveJobId(job.jobId);
          setTranscodeOffset(startAt);
          transcodeOffsetRef.current = startAt;
          setMode(targetMode);
          setActiveUrl(job.playlistUrl);
        }
      } catch (err) {
        setFatalError(err instanceof Error ? err.message : '切换播放模式失败');
      } finally {
        setSwitchingMode(false);
      }
    },
    [resolved, stopCurrentTranscode, initialTime],
  );

  const handleFatalError = useCallback(
    (msg: string) => {
      // 默认浏览器直连若遇到跨域 CORS 或防盗链失败，自动回退一次服务端代理直连
      if (mode === 'browser' && !triedAutoFallback && resolved) {
        setTriedAutoFallback(true);
        setPlayerNotice('浏览器直连失败（可能存在跨域 CORS 或防盗链），已自动切换为服务端代理播放...');
        setMode('direct');
        setActiveUrl(resolved.proxyUrl);
        return;
      }
      // 反向兜底：手动切代理失败时如支持浏览器直连也自动试一次
      if (mode === 'direct' && !triedAutoFallback && canUseBrowserDirect(resolved)) {
        setTriedAutoFallback(true);
        setPlayerNotice('服务端代理被视频源拒绝，已自动切换为浏览器直连尝试播放...');
        setMode('browser');
        setActiveUrl(resolved!.rawUrl);
        return;
      }
      setFatalError(msg);
    },
    [mode, triedAutoFallback, resolved],
  );

  const handleProgress = useCallback(
    (time: number, duration: number) => {
      const isTranscode = modeRef.current === 'remux' || modeRef.current === 'videotoolbox';
      const offset = isTranscode ? transcodeOffsetRef.current : 0;
      const effectiveTime = offset + time;
      const candidateDuration = duration > 0 ? offset + duration : 0;
      const effectiveDuration = Math.max(candidateDuration, knownDurationRef.current);

      currentProgressRef.current = effectiveTime;
      if (effectiveDuration > 0) {
        knownDurationRef.current = effectiveDuration;
      }

      if (!info || !currentSourceFlag || !currentEpisodeName) return;
      void api
        .saveHistory({
          siteKey: decodedSiteKey,
          siteName,
          vodId: info.vod_id,
          vodName: info.vod_name,
          vodPic: info.vod_pic,
          sourceIndex: sourceIdx,
          episodeIndex: epIdx,
          playFlag: currentSourceFlag,
          episodeName: currentEpisodeName,
          progress: effectiveTime,
          duration: effectiveDuration,
        })
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['history'] });
        })
        .catch(() => {
          // ignore
        });
    },
    [info, currentSourceFlag, currentEpisodeName, decodedSiteKey, siteName, sourceIdx, epIdx, queryClient],
  );

  const hasNext = Boolean(currentSource && epIdx + 1 < currentSource.episodes.length);

  const goToEpisode = useCallback(
    (sIdx: number, eIdx: number) => {
      setSelectedParseName('');
      setSearchParams({ source: String(sIdx), ep: String(eIdx) }, { replace: true });
    },
    [setSearchParams],
  );

  const switchToSourceIndex = useCallback(
    (nextSourceIdx: number) => {
      if (!info || !info.sources[nextSourceIdx]) return;
      const targetEps = info.sources[nextSourceIdx].episodes;
      // 尽量按同名集对齐
      const sameNameIdx = currentEpisode
        ? targetEps.findIndex(e => e.name === currentEpisode.name)
        : -1;
      const nextEpIdx = sameNameIdx >= 0 ? sameNameIdx : Math.min(epIdx, Math.max(0, targetEps.length - 1));
      goToEpisode(nextSourceIdx, nextEpIdx);
    },
    [info, currentEpisode, epIdx, goToEpisode],
  );

  const switchToNextSource = useCallback(() => {
    if (!info || info.sources.length <= 1) return;
    const nextIdx = (sourceIdx + 1) % info.sources.length;
    switchToSourceIndex(nextIdx);
  }, [info, sourceIdx, switchToSourceIndex]);

  const handleEnded = useCallback(() => {
    if (hasNext) {
      goToEpisode(sourceIdx, epIdx + 1);
    }
  }, [hasNext, goToEpisode, sourceIdx, epIdx]);

  const externalLinks = useMemo(
    () => (resolved ? getExternalPlayerLinks(resolved.proxyUrl) : []),
    [resolved],
  );

  const streamKind = useMemo<'auto' | 'hls' | 'flv' | 'native'>(() => {
    if (mode === 'remux' || mode === 'videotoolbox') return 'hls';
    if (resolved?.streamType === 'hls' || resolved?.streamType === 'flv') {
      return resolved.streamType;
    }
    const raw = (resolved?.rawUrl || '').toLowerCase();
    if (raw.includes('.m3u8') || resolved?.format?.toLowerCase().includes('hls')) return 'hls';
    if (raw.includes('.flv')) return 'flv';
    return 'auto';
  }, [mode, resolved]);

  if (detailLoading || !info) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-zinc-400">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <p className="text-sm">正在准备播放页...</p>
      </div>
    );
  }

  const allowBrowserDirect = canUseBrowserDirect(resolved);

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-16 pt-4 sm:px-6">
      {/* 顶部标题条 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to={`/detail/${encodeURIComponent(decodedSiteKey)}/${encodeURIComponent(decodedVodId)}`}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-zinc-300 hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold text-white sm:text-lg">
              {info.vod_name}
              {currentEpisode && (
                <span className="ml-2 text-sm font-normal text-amber-300">
                  {currentEpisode.name}
                </span>
              )}
            </h1>
            <p className="truncate text-xs text-zinc-400">
              {siteName} · {currentSource?.flag}
              {probeInfo?.videoCodec && (
                <span className="ml-2 text-zinc-500">
                  {probeInfo.width && probeInfo.height ? `${probeInfo.width}×${probeInfo.height} · ` : ''}
                  {probeInfo.videoCodec.toUpperCase()}
                  {probeInfo.audioCodec ? ` / ${probeInfo.audioCodec.toUpperCase()}` : ''}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {info.sources.length > 1 && (
            <button
              type="button"
              onClick={switchToNextSource}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.06] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-white/12"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              换下一条线路
            </button>
          )}
          {hasNext && (
            <button
              type="button"
              onClick={() => goToEpisode(sourceIdx, epIdx + 1)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.06] px-3.5 py-2 text-xs font-medium text-zinc-100 hover:bg-white/12"
            >
              <SkipForward className="h-3.5 w-3.5" />
              下一集
            </button>
          )}
        </div>
      </div>

      {/* 主布局：左侧播放器 + 控制工具条，右侧选集面板 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <div className="relative">
            {resolving || switchingMode ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl bg-black ring-1 ring-white/10">
                <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
                <p className="text-sm text-zinc-300">
                  {switchingMode
                    ? '正在启动 Mac mini FFmpeg 实时转封装流...'
                    : '正在解析视频直链...'}
                </p>
              </div>
            ) : resolveError ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl bg-zinc-950 p-6 text-center ring-1 ring-rose-500/30">
                <AlertTriangle className="h-8 w-8 text-rose-400" />
                <p className="text-sm text-rose-300">{resolveError}</p>
                {info.sources.length > 1 && (
                  <button
                    type="button"
                    onClick={switchToNextSource}
                    className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
                  >
                    切换下一条线路试试
                  </button>
                )}
              </div>
            ) : activeUrl ? (
              <ArtPlayerView
                key={`${activeUrl}_${mode}`}
                url={activeUrl}
                streamKind={streamKind}
                title={`${info.vod_name} - ${currentEpisode?.name || ''}`}
                poster={proxyImageUrl(info.vod_pic)}
                initialTime={
                  mode === 'direct' || mode === 'browser'
                    ? Math.floor(currentProgressRef.current || initialTime)
                    : 0
                }
                timeOffset={mode === 'remux' || mode === 'videotoolbox' ? transcodeOffset : 0}
                subs={resolved?.subs ?? []}
                danmaku={danmakuItems}
                danmakuSettings={danmakuSettings}
                onReady={() => setFatalError(null)}
                onProgress={handleProgress}
                onEnded={handleEnded}
                onFatalError={handleFatalError}
              />
            ) : null}

            {/* 播放失败可视化浮层：绝不让用户对着黑屏发呆 */}
            {fatalError && !resolving && !switchingMode && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-2xl bg-black/85 p-6 text-center backdrop-blur-sm">
                <AlertTriangle className="h-9 w-9 text-amber-400" />
                <p className="max-w-md text-sm font-medium text-white">{fatalError}</p>
                <p className="max-w-md text-xs text-zinc-400">
                  部分采集线路可能已失效或拒绝非原生客户端连接，建议直接切换其他线路，或尝试无损转封装。
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {info.sources.length > 1 && (
                    <button
                      type="button"
                      onClick={switchToNextSource}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      切换下一条线路 ({info.sources[(sourceIdx + 1) % info.sources.length]?.flag})
                    </button>
                  )}
                  {mode !== 'remux' && (
                    <button
                      type="button"
                      onClick={() => void switchMode('remux')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/15"
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      尝试无损转封装
                    </button>
                  )}
                  {mode === 'browser' && (
                    <button
                      type="button"
                      onClick={() => void switchMode('direct')}
                      className="rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-xs text-zinc-200 hover:bg-white/15"
                    >
                      切回代理直连
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 播放兼容提示 */}
          {playerNotice && !fatalError && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/25 bg-amber-400/[0.08] px-4 py-3 text-xs text-amber-200">
              <span>{playerNotice}</span>
              {(mode === 'direct' || mode === 'browser') && resolved && (
                <button
                  type="button"
                  onClick={() => void switchMode('remux')}
                  className="shrink-0 rounded-lg bg-amber-400 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-300"
                >
                  一键无损转封装修复
                </button>
              )}
            </div>
          )}

          {/* 播放引擎模式 + 外置播放器工具栏 */}
          {resolved && (
            <div className="flex flex-col gap-3 rounded-2xl border border-white/8 bg-white/[0.025] p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-1 text-xs text-zinc-500">播放模式</span>
                {allowBrowserDirect && (
                  <button
                    type="button"
                    onClick={() => void switchMode('browser')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      mode === 'browser'
                        ? 'bg-amber-400 text-zinc-950'
                        : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                    }`}
                    title="由浏览器直接拉取公开视频流，不消耗 VPS 带宽，可绕过部分 CDN 444 防爬"
                  >
                    <Globe className="h-3 w-3" />
                    浏览器直连
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void switchMode('direct')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    mode === 'direct'
                      ? 'bg-amber-400 text-zinc-950'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                >
                  <Play className="h-3 w-3" />
                  代理直连
                </button>
                <button
                  type="button"
                  onClick={() => void switchMode('remux')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    mode === 'remux'
                      ? 'bg-amber-400 text-zinc-950'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                  title="视频无损直通，仅将 AC3/DTS 音频转为 AAC 并转封装 HLS，解决 MKV 黑屏或无声"
                >
                  <Wrench className="h-3 w-3" />
                  无损转封装
                </button>
                <button
                  type="button"
                  onClick={() => void switchMode('videotoolbox')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    mode === 'videotoolbox'
                      ? 'bg-amber-400 text-zinc-950'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                  title="调用 Mac mini VideoToolbox 硬件编码器实时转 H.264"
                >
                  <Cpu className="h-3 w-3" />
                  硬件转码
                </button>
                <button
                  type="button"
                  onClick={() => setShowDanmakuModal(true)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    danmakuItems.length > 0 && danmakuSettings.enabled
                      ? 'border border-amber-400/40 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                  title="弹幕显示设置、在线搜索或加载 XML 弹幕"
                >
                  {danmakuLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                  ) : (
                    <MessageSquareText className="h-3 w-3" />
                  )}
                  弹幕
                  {danmakuLoading ? (
                    <span className="text-[11px] opacity-80">匹配中...</span>
                  ) : danmakuItems.length > 0 ? (
                    <span className="tabular-nums text-[11px] opacity-85">
                      ({danmakuItems.length})
                    </span>
                  ) : (
                    <span className="text-[11px] text-zinc-500">(0)</span>
                  )}
                </button>
                {(resolved.availableParses?.length ?? 0) > 0 && (
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1 text-xs text-zinc-300">
                    <Sparkles className="h-3 w-3 text-amber-400" />
                    <span className="text-zinc-500">解析</span>
                    <select
                      value={selectedParseName}
                      onChange={e => setSelectedParseName(e.target.value)}
                      className="bg-transparent text-xs text-zinc-200 focus:outline-none"
                      title="切换 TVBox 配置中的 JSON 解析接口"
                    >
                      <option value="" className="bg-zinc-900">
                        {resolved.usedParseName ? `自动 (${resolved.usedParseName})` : '自动解析'}
                      </option>
                      {resolved.availableParses!.map(pName => (
                        <option key={pName} value={pName} className="bg-zinc-900">
                          {pName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs text-zinc-500">外部播放器</span>
                {externalLinks.map(link => (
                  <a
                    key={link.name}
                    href={link.href}
                    title={link.hint}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-amber-400/40 hover:text-white"
                  >
                    {link.name.split(' ')[0]}
                    <ExternalLink className="h-3 w-3 text-zinc-500" />
                  </a>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(buildAbsoluteUrl(resolved.proxyUrl));
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-zinc-300 transition hover:bg-white/10 hover:text-white"
                >
                  {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  {copied ? '已复制' : '复制直链'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 右侧选集 & 线路面板 */}
        <aside className="flex max-h-[680px] flex-col rounded-2xl border border-white/8 bg-white/[0.025] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">选集与线路</h2>
            <span className="text-xs text-zinc-500">
              共 {currentSource?.episodes.length ?? 0} 集
            </span>
          </div>

          <div className="no-scrollbar mb-3 flex gap-1.5 overflow-x-auto pb-1">
            {info.sources.map((src, idx) => (
              <button
                key={`${src.flag}_${idx}`}
                type="button"
                onClick={() => switchToSourceIndex(idx)}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  idx === sourceIdx
                    ? 'bg-amber-400 text-zinc-950'
                    : 'bg-white/[0.05] text-zinc-300 hover:bg-white/10'
                }`}
              >
                {src.flag}
              </button>
            ))}
          </div>

          <div className="grid flex-1 auto-rows-max content-start grid-cols-3 gap-2 overflow-y-auto pr-1 sm:grid-cols-4 lg:grid-cols-3">
            {currentSource?.episodes.map((ep, idx) => {
              const active = idx === epIdx;
              return (
                <button
                  key={`${ep.name}_${idx}`}
                  type="button"
                  onClick={() => goToEpisode(sourceIdx, idx)}
                  title={ep.name}
                  className={`truncate rounded-xl border px-2.5 py-2 text-center text-xs font-medium transition ${
                    active
                      ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                      : 'border-white/8 bg-white/[0.04] text-zinc-300 hover:border-white/20 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {ep.name}
                </button>
              );
            })}
          </div>
        </aside>
      </div>

      <DanmakuModal
        open={showDanmakuModal}
        defaultQuery={info.vod_name}
        defaultUrl={resolved?.danmaku || ''}
        loadedCount={danmakuItems.length}
        sourceLabel={danmakuSourceLabel}
        settings={danmakuSettings}
        onClose={() => setShowDanmakuModal(false)}
        onUpdateSettings={handleUpdateDanmakuSettings}
        onLoadDanmaku={(items, label) => {
          setDanmakuItems(items);
          setDanmakuSourceLabel(label);
        }}
        onClearDanmaku={() => {
          setDanmakuItems([]);
          setDanmakuSourceLabel(null);
        }}
      />
    </div>
  );
}
