import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  BarChart3,
  Check,
  Copy,
  ExternalLink,
  List,
  Loader2,
  MessageSquare,
  MonitorPlay,
  PictureInPicture2,
  Plus,
  RefreshCw,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { LiveDanmakuContent } from '../components/live/LiveDanmakuContent';
import { LivePlayer, type LivePlayerHandle } from '../components/live/LivePlayer';
import { LiveShell } from '../components/live/LiveShell';
import { useDirectPlayExtension } from '../lib/directPlayExtension';
import { liveApi, subscribeLiveDanmaku } from '../lib/liveApi';
import { copyTextToClipboard } from '../lib/mobile';
import {
  assignDualSlot,
  formatOnlineCount,
  PLATFORM_META,
  type IptvChannel,
  type LiveDanmakuEvent,
  type LiveRoomCard,
} from '../lib/liveTypes';
import {
  cacheSportsMatchesInSession,
  loadCachedSportsMatch,
  resolveZhibo90ClientFallback,
  SPORT_LABEL_MAP,
  sportsApi,
  type SportCategory,
  type SportsMatch,
} from '../lib/sportsApi';
import { useDocumentTitle } from '../lib/useDocumentTitle';

type WatchLine =
  | {
      key: string;
      kind: 'web';
      label: string;
      badge: string;
      rawId: string;
      fallbackUrl: string;
    }
  | {
      key: string;
      kind: 'iptv';
      label: string;
      badge: string;
      channelId: string;
      program?: string;
    }
  | {
      key: string;
      kind: 'room';
      label: string;
      badge: string;
      room: LiveRoomCard;
    };

export function LiveSportsWatchPage() {
  const { matchId: rawMatchId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const matchId = decodeURIComponent(rawMatchId);
  const sportHint = (searchParams.get('sport') as SportCategory) || 'all';

  const navState = location.state as {
    match?: SportsMatch;
    siblingMatches?: SportsMatch[];
  } | null;

  const initialMatch = useMemo(
    () => navState?.match || loadCachedSportsMatch(matchId),
    [navState?.match, matchId],
  );

  const [selectedLineKey, setSelectedLineKey] = useState<string>('');
  const [activeSubSourceIdx, setActiveSubSourceIdx] = useState(0);
  const [muted, setMuted] = useState(false);
  const [copiedWebUrl, setCopiedWebUrl] = useState(false);
  const [forceEmbedIframe, setForceEmbedIframe] = useState(false);
  const [iframeReloadSeq, setIframeReloadSeq] = useState(0);
  const [sideTab, setSideTab] = useState<'score' | 'chat' | 'list'>('score');
  const [manualIptvIds, setManualIptvIds] = useState<string[]>([]);
  const [iptvPickerOpen, setIptvPickerOpen] = useState(false);
  const [iptvSearch, setIptvSearch] = useState('');
  const [danmakuItems, setDanmakuItems] = useState<LiveDanmakuEvent[]>([]);
  const [danmakuRoom, setDanmakuRoom] = useState<LiveRoomCard | null>(null);
  const playerRef = useRef<LivePlayerHandle | null>(null);

  const { installed: extInstalled, needsUpdate: extNeedsUpdate } = useDirectPlayExtension();

  // 实时拉取该场次与最新 365Scores 比分（每 25s 静默更新，不打断播放器）
  const matchQuery = useQuery({
    queryKey: ['sports', 'match', matchId, sportHint],
    queryFn: () => sportsApi.getMatch(matchId, sportHint, false).then(r => r.match),
    initialData: initialMatch || undefined,
    retry: 1,
    refetchInterval: 25_000,
    staleTime: 15_000,
  });

  const match = matchQuery.data || initialMatch;

  useDocumentTitle(match ? `${match.title} · 体育直播间` : '体育比赛直播间');

  // 同项目赛程（用于右侧「换场比赛」）
  const siblingQuery = useQuery({
    queryKey: ['sports', 'schedule', match?.sport || sportHint],
    queryFn: () => sportsApi.getSchedule(match?.sport || sportHint, false),
    staleTime: 45_000,
  });

  const siblingMatches = useMemo(() => {
    const fromServer = siblingQuery.data?.matches || [];
    if (fromServer.length > 0) return fromServer;
    return navState?.siblingMatches || [];
  }, [siblingQuery.data?.matches, navState?.siblingMatches]);

  // 检索相关平台解说房（B站 / 虎牙 / 斗鱼 / 抖音）
  const roomSearchKeyword = useMemo(() => {
    if (!match) return '';
    const candidate = [match.home, match.away].find(
      s => s && /[\u4e00-\u9fa5]{2,}/.test(s) && s.length <= 8,
    );
    if (candidate) return candidate;
    if (match.league && /[\u4e00-\u9fa5]{2,}/.test(match.league)) return match.league;
    return match.home || match.title.split(' ')[0] || '';
  }, [match]);

  const roomsQuery = useQuery({
    queryKey: ['sports', 'rooms', roomSearchKeyword],
    queryFn: () => sportsApi.searchRooms(roomSearchKeyword),
    enabled: Boolean(roomSearchKeyword),
    staleTime: 60_000,
  });

  // IPTV 全频道列表（仅展开手动选台时加载）
  const iptvAllQuery = useQuery({
    queryKey: ['iptv', 'channels', 'sports-picker'],
    queryFn: () => liveApi.getIptvChannels({ httpsOnly: false }),
    enabled: iptvPickerOpen || manualIptvIds.length > 0,
    staleTime: 120_000,
  });

  // 组装统一线路列表：外部网页源 + 自动/手动 IPTV + 站内解说房
  const lines = useMemo<WatchLine[]>(() => {
    if (!match) return [];
    const list: WatchLine[] = [];

    match.externalSignals.forEach((sig, i) => {
      list.push({
        key: `web:${sig.rawId}:${i}`,
        kind: 'web',
        label: sig.label,
        badge: '外链直达',
        rawId: sig.rawId,
        fallbackUrl: sig.fallbackUrl,
      });
    });

    const addedIptv = new Set<string>();
    for (const ch of match.iptvSignals) {
      addedIptv.add(ch.channelId);
      list.push({
        key: `iptv:${ch.channelId}`,
        kind: 'iptv',
        label: ch.name,
        badge: ch.program ? 'IPTV · EPG' : 'IPTV',
        channelId: ch.channelId,
        program: ch.program,
      });
    }

    const allIptvMap = new Map<string, IptvChannel>(
      (iptvAllQuery.data?.channels || []).map(c => [c.id, c]),
    );
    for (const cid of manualIptvIds) {
      if (addedIptv.has(cid)) continue;
      const ch = allIptvMap.get(cid);
      if (!ch) continue;
      addedIptv.add(cid);
      list.push({
        key: `iptv:${ch.id}`,
        kind: 'iptv',
        label: ch.name,
        badge: '自选 IPTV',
        channelId: ch.id,
        program: ch.currentProgram?.title,
      });
    }

    const liveRooms = (roomsQuery.data?.items || []).filter(r => r.isLive).slice(0, 6);
    for (const room of liveRooms) {
      const pLabel = PLATFORM_META[room.platform]?.short || room.platform;
      list.push({
        key: `room:${room.platform}:${room.roomId}`,
        kind: 'room',
        label: `${pLabel} · ${room.anchorName}`,
        badge: '解说+弹幕',
        room,
      });
    }

    return list;
  }, [match, manualIptvIds, iptvAllQuery.data?.channels, roomsQuery.data?.items]);

  // 切换比赛时重置选中线路
  useEffect(() => {
    setSelectedLineKey('');
    setActiveSubSourceIdx(0);
    setForceEmbedIframe(false);
    setCopiedWebUrl(false);
    setDanmakuItems([]);
    setDanmakuRoom(null);
  }, [matchId]);

  const activeLine = useMemo(() => {
    if (lines.length === 0) return null;
    return lines.find(l => l.key === selectedLineKey) || lines[0];
  }, [lines, selectedLineKey]);

  // 当选中「网页源」时，懒解析最新 wikisport.cc/live/browse?token=...（服务端 403 时自动走扩展本地解析）
  const [webResolveState, setWebResolveState] = useState<{
    loading: boolean;
    url: string;
    fallbackUrl: string;
    via?: string;
    error?: string;
  }>({ loading: false, url: '', fallbackUrl: '' });

  const resolveActiveWebLine = useCallback(async () => {
    if (!activeLine || activeLine.kind !== 'web') return;
    setWebResolveState({
      loading: true,
      url: '',
      fallbackUrl: activeLine.fallbackUrl,
    });
    try {
      const serverRes = await sportsApi.resolveExternalLink(activeLine.rawId);
      if (serverRes.ok && serverRes.url) {
        setWebResolveState({
          loading: false,
          url: serverRes.url,
          fallbackUrl: serverRes.fallbackUrl,
          via: serverRes.via,
        });
        return;
      }
      if (!serverRes.ok) {
        const cfg = siblingQuery.data?.configSummary;
        const baseUrl = cfg?.zhibo90BaseUrl || 'https://www.90zhibo.com';
        const relayUrl = cfg?.relayUrl || '';
        const canUseExt = extInstalled && !extNeedsUpdate;
        if (relayUrl || canUseExt) {
          const clientRes = await resolveZhibo90ClientFallback(
            activeLine.rawId,
            baseUrl,
            relayUrl,
            canUseExt,
          );
          if (clientRes.ok) {
            setWebResolveState({
              loading: false,
              url: clientRes.url,
              fallbackUrl: clientRes.fallbackUrl,
              via: clientRes.via,
            });
            return;
          }
        }
      }
      setWebResolveState({
        loading: false,
        url: serverRes.fallbackUrl,
        fallbackUrl: serverRes.fallbackUrl,
        via: serverRes.via,
        error: serverRes.error,
      });
    } catch (err) {
      setWebResolveState({
        loading: false,
        url: activeLine.fallbackUrl,
        fallbackUrl: activeLine.fallbackUrl,
        error: err instanceof Error ? err.message : '解析失败，已回退原中转页',
      });
    }
  }, [activeLine, extInstalled, extNeedsUpdate, siblingQuery.data?.configSummary.zhibo90BaseUrl]);

  useEffect(() => {
    if (activeLine?.kind === 'web') {
      void resolveActiveWebLine();
    }
  }, [activeLine?.key, iframeReloadSeq, resolveActiveWebLine]);

  // 当选中「IPTV」或「解说房」时，复用现有 liveApi.resolveRoom 拉取播放流
  const resolveRoomQuery = useQuery({
    queryKey: [
      'sports',
      'watch-resolve',
      activeLine?.kind,
      activeLine?.kind === 'iptv'
        ? activeLine.channelId
        : activeLine?.kind === 'room'
          ? `${activeLine.room.platform}:${activeLine.room.roomId}`
          : '',
    ],
    queryFn: () => {
      if (!activeLine || activeLine.kind === 'web') return null;
      if (activeLine.kind === 'iptv') {
        return liveApi.resolveRoom('iptv', activeLine.channelId);
      }
      return liveApi.resolveRoom(activeLine.room.platform, activeLine.room.roomId);
    },
    enabled: Boolean(activeLine && activeLine.kind !== 'web'),
    staleTime: 20_000,
    retry: 1,
  });

  useEffect(() => {
    setActiveSubSourceIdx(0);
  }, [activeLine?.key]);

  // 订阅右侧实时弹幕（当前选解说房则直接跟该房，否则可挂载检索到的第一个在播解说房）
  const activeDanmakuTarget = useMemo(() => {
    if (activeLine?.kind === 'room') return activeLine.room;
    if (danmakuRoom) return danmakuRoom;
    const firstRoom = (roomsQuery.data?.items || []).find(r => r.isLive);
    return firstRoom || null;
  }, [activeLine, danmakuRoom, roomsQuery.data?.items]);

  useEffect(() => {
    if (!activeDanmakuTarget) {
      setDanmakuItems([]);
      return;
    }
    setDanmakuItems([]);
    const close = subscribeLiveDanmaku(
      activeDanmakuTarget.platform,
      activeDanmakuTarget.roomId,
      ev => {
        if (ev.type === 'message' || ev.type === 'superchat') {
          setDanmakuItems(prev => [...prev.slice(-79), ev]);
        }
      },
    );
    return () => close();
  }, [activeDanmakuTarget?.platform, activeDanmakuTarget?.roomId]);

  const handleOpenDualStudio = () => {
    const iptvLine = lines.find(l => l.kind === 'iptv');
    const roomLine =
      activeLine?.kind === 'room'
        ? activeLine
        : lines.find(l => l.kind === 'room');
    if (iptvLine && iptvLine.kind === 'iptv') {
      assignDualSlot('a', {
        platform: 'iptv',
        roomId: iptvLine.channelId,
        anchorName: iptvLine.label,
        title: match?.title,
      });
    }
    if (roomLine && roomLine.kind === 'room') {
      assignDualSlot('b', {
        platform: roomLine.room.platform,
        roomId: roomLine.room.roomId,
        anchorName: roomLine.room.anchorName,
        avatar: roomLine.room.avatar,
        title: roomLine.room.title,
      });
    }
    navigate('/live/studio');
  };

  const pickerChannels = useMemo(() => {
    const all = iptvAllQuery.data?.channels || [];
    const q = iptvSearch.trim().toLowerCase();
    return all
      .filter(ch => {
        if (q) {
          return (
            ch.name.toLowerCase().includes(q) ||
            ch.group.toLowerCase().includes(q) ||
            (ch.currentProgram?.title || '').toLowerCase().includes(q)
          );
        }
        return /体育|sport|cctv-?5|tennis|网球|nba|足球|五星|劲爆/i.test(`${ch.name} ${ch.group}`);
      })
      .slice(0, 40);
  }, [iptvAllQuery.data?.channels, iptvSearch]);

  if (!match && matchQuery.isLoading) {
    return (
      <LiveShell fullBleed hideSubbarOnMobile>
        <div className="flex flex-col items-center justify-center gap-2 py-24 text-zinc-400">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
          <span className="text-xs">正在进入比赛直播间…</span>
        </div>
      </LiveShell>
    );
  }

  if (!match) {
    return (
      <LiveShell fullBleed>
        <div className="mx-auto max-w-lg px-4 py-20 text-center">
          <p className="text-sm font-medium text-zinc-200">未找到该场比赛</p>
          <p className="mt-1.5 text-xs text-zinc-500">赛程可能已刷新或过期，请返回体育大厅重新选择。</p>
          <button
            type="button"
            onClick={() => navigate('/live/sports')}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回体育赛程大厅
          </button>
        </div>
      </LiveShell>
    );
  }

  const sp = SPORT_LABEL_MAP[match.sport] || SPORT_LABEL_MAP.other;
  const hasIptvLine = lines.some(l => l.kind === 'iptv');
  const hasRoomLine = lines.some(l => l.kind === 'room');
  const resolvedSources = resolveRoomQuery.data?.sources || [];

  return (
    <LiveShell fullBleed hideSubbarOnMobile>
      {/* 顶部实时比分条 */}
      <div className="border-b border-white/[0.08] bg-[#10131c]">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => navigate('/live/sports')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#171b27] px-2.5 text-xs text-zinc-200 hover:bg-[#1f2536]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>赛程</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-zinc-300">
                {sp.icon} {match.league}
              </span>
              <span className="text-sm font-bold text-white sm:text-[15px]">{match.title}</span>
              {match.score && (
                <span className="rounded-md border border-rose-500/35 bg-rose-500/15 px-2.5 py-0.5 font-mono text-sm font-extrabold tabular-nums text-rose-200">
                  {match.score.homeScore} : {match.score.awayScore}
                </span>
              )}
              {(match.stage || match.score?.summary) && (
                <span className="rounded-md border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 font-mono text-[11px] text-amber-200">
                  {[match.stage, match.score?.summary].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-zinc-400">
            <span>{match.date} {match.time}</span>
            <button
              type="button"
              onClick={() => void matchQuery.refetch()}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#171b27] px-2 text-zinc-300 hover:text-white"
              title="立即刷新实时比分"
            >
              <RefreshCw className={`h-3 w-3 ${matchQuery.isFetching ? 'animate-spin' : ''}`} />
              <span>刷新比分</span>
            </button>
          </div>
        </div>
      </div>

      {/* 主区域：左播放器 + 右侧三合一侧栏 */}
      <div className="mx-auto grid max-w-[1600px] grid-cols-1 lg:grid-cols-[minmax(0,1fr)_330px]">
        {/* 左侧：线路切换栏 + 播放区 + 工具栏 */}
        <div className="flex min-w-0 flex-col border-b border-white/[0.08] lg:border-b-0 lg:border-r">
          {/* 统一线路切换栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#111520] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {lines.map((line, idx) => {
                const isSelected = activeLine?.key === line.key;
                const activeCls =
                  line.kind === 'iptv'
                    ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-200'
                    : line.kind === 'room'
                      ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                      : 'border-amber-400/50 bg-amber-400/15 text-amber-200';
                return (
                  <button
                    key={line.key}
                    type="button"
                    onClick={() => setSelectedLineKey(line.key)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                      isSelected
                        ? activeCls
                        : 'border-white/[0.08] bg-[#171b27] text-zinc-400 hover:border-white/15 hover:text-zinc-200'
                    }`}
                  >
                    <span>
                      信号{idx + 1} · {line.label}
                    </span>
                    <span className="rounded bg-white/[0.08] px-1 py-0.5 text-[10px] opacity-85">
                      {line.badge}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setIptvPickerOpen(v => !v)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-dashed border-white/15 bg-transparent px-2.5 text-xs text-zinc-400 hover:border-emerald-400/40 hover:text-emerald-300"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>自选 IPTV 台</span>
              </button>
            </div>

            {hasIptvLine && hasRoomLine && (
              <button
                type="button"
                onClick={handleOpenDualStudio}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-400/12 px-2.5 text-xs font-medium text-emerald-300 hover:bg-emerald-400/20"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
                <span>一键双房合流</span>
              </button>
            )}
          </div>

          {/* 手动选 IPTV 台快速面板 */}
          {iptvPickerOpen && (
            <div className="border-b border-white/[0.08] bg-[#0e121c] px-4 py-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <input
                  type="text"
                  value={iptvSearch}
                  onChange={e => setIptvSearch(e.target.value)}
                  placeholder="搜索任意 IPTV 频道（如 CCTV5、Tennis、五星体育、广东体育）…"
                  className="h-8 flex-1 rounded-lg border border-white/[0.1] bg-[#141824] px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-400/50 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setIptvPickerOpen(false)}
                  className="rounded-lg border border-white/[0.08] px-2.5 py-1 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  收起
                </button>
              </div>
              <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                {iptvAllQuery.isLoading ? (
                  <span className="text-xs text-zinc-500">加载 IPTV 频道中…</span>
                ) : pickerChannels.length === 0 ? (
                  <span className="text-xs text-zinc-500">未找到匹配的 IPTV 频道</span>
                ) : (
                  pickerChannels.map(ch => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => {
                        setManualIptvIds(prev => (prev.includes(ch.id) ? prev : [...prev, ch.id]));
                        setSelectedLineKey(`iptv:${ch.id}`);
                        setIptvPickerOpen(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#171b27] px-2.5 py-1 text-xs text-zinc-200 hover:border-emerald-400/40 hover:text-emerald-200"
                    >
                      <Tv className="h-3 w-3 text-emerald-400" />
                      <span>{ch.name}</span>
                      {ch.currentProgram?.title && (
                        <span className="max-w-[140px] truncate text-[10px] text-zinc-500">
                          · {ch.currentProgram.title}
                        </span>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {/* 播放视口 */}
          <div className="relative aspect-video w-full bg-black">
            {!activeLine ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-zinc-400">
                <p className="text-sm font-medium text-zinc-200">该场次暂未匹配到现成直播信号</p>
                <p className="text-xs text-zinc-500">
                  可点击上方「+ 自选 IPTV 台」播放体育电视频道，或先在体育大厅配置 CF Worker 中继 / 安装直连扩展以拉取 90zhibo 信号。
                </p>
              </div>
            ) : activeLine.kind === 'web' ? (
              webResolveState.loading ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-300">
                  <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
                  <span className="text-xs">正在实时解析最新直播直达地址…</span>
                </div>
              ) : forceEmbedIframe ? (
                <iframe
                  key={`${activeLine.key}-${iframeReloadSeq}-${webResolveState.url}`}
                  src={webResolveState.url || sportsApi.getGoUrl(activeLine.rawId)}
                  title={`${match.title} - ${activeLine.label}`}
                  className="h-full w-full border-0 bg-black"
                  allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                  allowFullScreen
                  referrerPolicy="no-referrer-when-downgrade"
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center bg-gradient-to-b from-[#131826] via-[#0c101a] to-[#080a10] px-6 text-center">
                  <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/35 bg-amber-400/12 text-amber-300 shadow-lg shadow-amber-500/10">
                    <MonitorPlay className="h-7 w-7" />
                  </div>
                  <h3 className="text-base font-semibold text-zinc-100">
                    {match.title} · {activeLine.label}
                  </h3>
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-400">
                    已解析到最新 <code className="text-amber-300">wikisport.cc</code> 直达播放地址。
                    该目标站内置跨源框架拦截脚本（<code className="text-zinc-300">DisableDevtool</code> 访问父窗口会报错卡在 Fetching），
                    需在独立窗口或新标签页打开才能正常出画面。
                  </p>

                  {webResolveState.error && (
                    <p className="mt-2 rounded-md border border-amber-400/25 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-200">
                      {webResolveState.error}
                    </p>
                  )}

                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        const target = webResolveState.url || sportsApi.getGoUrl(activeLine.rawId);
                        window.open(
                          target,
                          'cinebox_sports_player',
                          'width=1160,height=700,resizable=yes,scrollbars=yes',
                        );
                      }}
                      className="inline-flex h-10 items-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-semibold text-zinc-950 shadow-lg shadow-amber-500/20 transition-colors hover:bg-amber-300"
                    >
                      <MonitorPlay className="h-4 w-4" />
                      <span>独立小窗播放</span>
                    </button>

                    <a
                      href={webResolveState.url || sportsApi.getGoUrl(activeLine.rawId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.07] px-4 text-sm font-medium text-zinc-100 transition-colors hover:bg-white/[0.12]"
                    >
                      <ExternalLink className="h-4 w-4" />
                      <span>新标签页直开</span>
                    </a>

                    <button
                      type="button"
                      onClick={async () => {
                        const target = webResolveState.url || activeLine.fallbackUrl;
                        await copyTextToClipboard(target);
                        setCopiedWebUrl(true);
                        setTimeout(() => setCopiedWebUrl(false), 2000);
                      }}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-[#141824] px-3.5 text-xs font-medium text-zinc-300 hover:bg-[#1c2233] hover:text-white"
                    >
                      {copiedWebUrl ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedWebUrl ? '已复制链接' : '复制直达链接'}</span>
                    </button>
                  </div>

                  {webResolveState.url && (
                    <div className="mt-4 max-w-lg truncate rounded-lg border border-white/[0.06] bg-black/40 px-3 py-1.5 font-mono text-[10.5px] text-zinc-500">
                      {webResolveState.url}
                    </div>
                  )}

                  {(hasIptvLine || hasRoomLine) && (
                    <p className="mt-4 text-[11px] text-emerald-300/90">
                      提示：点击上方 <strong>IPTV / 解说房</strong> 线路标签可直接在站内播放、切清晰度与看弹幕。
                    </p>
                  )}
                </div>
              )
            ) : resolveRoomQuery.isLoading ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-zinc-300">
                <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
                <span className="text-xs">正在连接 {activeLine.label} 直播流…</span>
              </div>
            ) : resolvedSources.length > 0 ? (
              <LivePlayer
                ref={playerRef}
                sources={resolvedSources}
                activeSourceIndex={activeSubSourceIdx}
                muted={muted}
                label={activeLine.label}
                autoFallbackTimeoutMs={12_000}
                className="h-full w-full"
                onActiveSourceChange={setActiveSubSourceIdx}
                onRequestRefreshSources={() => void resolveRoomQuery.refetch()}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-zinc-400">
                <p className="text-sm text-zinc-200">
                  {resolveRoomQuery.error instanceof Error
                    ? resolveRoomQuery.error.message
                    : '该线路暂无可用直播流'}
                </p>
                <button
                  type="button"
                  onClick={() => void resolveRoomQuery.refetch()}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重试解析
                </button>
              </div>
            )}
          </div>

          {/* 播放器底部控制与子线路栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0e111a] px-4 py-2.5 text-xs text-zinc-400">
            {activeLine?.kind === 'web' ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    {webResolveState.via
                      ? `解析通道：${webResolveState.via === 'extension' ? '直连扩展' : webResolveState.via === 'relay' ? '中继解析' : '服务端直连'} · token 每次打开自动保鲜`
                      : '点击上方按钮在独立窗口或新标签页播放（跳过 90zhibo 中转广告）'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIframeReloadSeq(s => s + 1)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#171b27] px-2.5 text-zinc-200 hover:bg-[#1f2536]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新 token
                  </button>
                  <button
                    type="button"
                    onClick={() => setForceEmbedIframe(v => !v)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#171b27] px-2.5 text-zinc-300 hover:bg-[#1f2536]"
                  >
                    {forceEmbedIframe ? '返回直达面板' : '尝试站内嵌入'}
                  </button>
                  <a
                    href={webResolveState.url || sportsApi.getGoUrl(activeLine.rawId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-400/35 bg-amber-400/15 px-2.5 font-medium text-amber-200 hover:bg-amber-400/25"
                  >
                    <ExternalLink className="h-3 w-3" />
                    新窗口直开
                  </a>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  {resolvedSources.length > 1 &&
                    resolvedSources.map((src, idx) => (
                      <button
                        key={`${src.url}-${idx}`}
                        type="button"
                        onClick={() => setActiveSubSourceIdx(idx)}
                        className={`h-7 rounded-md border px-2 text-[11px] ${
                          activeSubSourceIdx === idx
                            ? 'border-emerald-400/45 bg-emerald-400/15 text-emerald-200'
                            : 'border-white/[0.08] bg-[#171b27] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {src.line || `备用线 ${idx + 1}`}
                      </button>
                    ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMuted(v => !v)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#171b27] px-2.5 text-zinc-200 hover:bg-[#1f2536]"
                  >
                    {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    {muted ? '取消静音' : '静音'}
                  </button>
                  <button
                    type="button"
                    onClick={() => playerRef.current?.reload()}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#171b27] px-2.5 text-zinc-200 hover:bg-[#1f2536]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    重连流
                  </button>
                  {activeLine?.kind === 'room' && (
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/live/watch/${activeLine.room.platform}/${encodeURIComponent(activeLine.room.roomId)}`,
                        )
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-sky-400/35 bg-sky-400/12 px-2.5 text-sky-200 hover:bg-sky-400/20"
                    >
                      进入完整弹幕房
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* 右侧三合一侧栏 */}
        <aside className="flex flex-col bg-[#0f121b] lg:min-h-[540px]">
          <div className="grid grid-cols-3 border-b border-white/[0.08] text-xs">
            {(
              [
                ['score', '实时赛况', BarChart3],
                ['chat', '弹幕聊球', MessageSquare],
                ['list', '换场比赛', List],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSideTab(id)}
                className={`flex h-10 items-center justify-center gap-1.5 border-b-2 font-medium transition-colors ${
                  sideTab === id
                    ? 'border-amber-400 bg-white/[0.02] text-zinc-100'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {/* Tab 1: 实时赛况 */}
          {sideTab === 'score' && (
            <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
              {match.score && match.score.periods.length > 0 ? (
                <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#131722]">
                  <table className="w-full border-collapse text-center font-mono text-xs">
                    <thead>
                      <tr className="border-b border-white/[0.08] text-[11px] text-zinc-500">
                        <th className="px-2.5 py-2 text-left font-sans font-medium">对阵</th>
                        {match.score.periods.map(p => (
                          <th key={p.label} className="px-2 py-2 font-medium">
                            {p.label}
                          </th>
                        ))}
                        <th className="px-2.5 py-2 font-semibold text-amber-300">总分</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-white/[0.06]">
                        <td className="max-w-[110px] truncate px-2.5 py-2 text-left font-sans font-semibold text-zinc-100">
                          {match.home}
                        </td>
                        {match.score.periods.map(p => (
                          <td key={`h-${p.label}`} className="px-2 py-2 tabular-nums text-zinc-300">
                            {p.home}
                          </td>
                        ))}
                        <td className="px-2.5 py-2 font-bold tabular-nums text-amber-300">
                          {match.score.homeScore}
                        </td>
                      </tr>
                      <tr>
                        <td className="max-w-[110px] truncate px-2.5 py-2 text-left font-sans font-semibold text-zinc-100">
                          {match.away || '-'}
                        </td>
                        {match.score.periods.map(p => (
                          <td key={`a-${p.label}`} className="px-2 py-2 tabular-nums text-zinc-300">
                            {p.away}
                          </td>
                        ))}
                        <td className="px-2.5 py-2 font-bold tabular-nums text-amber-300">
                          {match.score.awayScore}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="rounded-lg border border-white/[0.08] bg-[#131722] p-3 text-zinc-400">
                  {match.status === 'upcoming'
                    ? '比赛尚未开打，开赛后将自动同步 365Scores 实时比分。'
                    : '暂无分段比分明细（每 25 秒自动轮询更新）。'}
                </div>
              )}

              <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-[#131722] p-3 text-[11.5px] text-zinc-400">
                <div className="flex justify-between">
                  <span>赛事</span>
                  <span className="text-zinc-200">{match.league}</span>
                </div>
                <div className="flex justify-between">
                  <span>开赛时间</span>
                  <span className="font-mono text-zinc-200">
                    {match.date} {match.time}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>数据来源</span>
                  <span className="text-zinc-200">{match.sources.join(' + ')}</span>
                </div>
                <div className="flex justify-between">
                  <span>可用信号</span>
                  <span className="text-zinc-200">{lines.length} 路</span>
                </div>
              </div>

              {(roomsQuery.data?.items || []).filter(r => r.isLive).length > 0 && (
                <div>
                  <div className="mb-2 text-[11px] font-semibold text-zinc-400">
                    在播二路解说房（点击可切换观看）
                  </div>
                  <div className="space-y-1.5">
                    {(roomsQuery.data?.items || [])
                      .filter(r => r.isLive)
                      .slice(0, 5)
                      .map(r => (
                        <button
                          key={`${r.platform}:${r.roomId}`}
                          type="button"
                          onClick={() => setSelectedLineKey(`room:${r.platform}:${r.roomId}`)}
                          className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#131722] px-2.5 py-2 text-left hover:border-sky-400/40"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-zinc-100">
                              {r.title || r.anchorName}
                            </div>
                            <div className="mt-0.5 text-[11px] text-zinc-500">
                              {PLATFORM_META[r.platform]?.short} · {r.anchorName}
                            </div>
                          </div>
                          {typeof r.online === 'number' && r.online > 0 && (
                            <span className="shrink-0 font-mono text-[11px] text-zinc-400">
                              {formatOnlineCount(r.online)}
                            </span>
                          )}
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: 弹幕聊球 */}
          {sideTab === 'chat' && (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="border-b border-white/[0.06] px-3 py-2 text-[11px] text-zinc-400">
                {activeDanmakuTarget ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      弹幕来源：{PLATFORM_META[activeDanmakuTarget.platform]?.short} ·{' '}
                      <strong className="text-zinc-200">{activeDanmakuTarget.anchorName}</strong>
                    </span>
                    {(roomsQuery.data?.items || []).filter(r => r.isLive).length > 1 && (
                      <select
                        aria-label="切换弹幕源"
                        value={`${activeDanmakuTarget.platform}:${activeDanmakuTarget.roomId}`}
                        onChange={e => {
                          const found = (roomsQuery.data?.items || []).find(
                            r => `${r.platform}:${r.roomId}` === e.target.value,
                          );
                          if (found) setDanmakuRoom(found);
                        }}
                        className="rounded border border-white/10 bg-[#171b27] px-1.5 py-0.5 text-[11px] text-zinc-200"
                      >
                        {(roomsQuery.data?.items || [])
                          .filter(r => r.isLive)
                          .slice(0, 6)
                          .map(r => (
                            <option
                              key={`${r.platform}:${r.roomId}`}
                              value={`${r.platform}:${r.roomId}`}
                            >
                              {PLATFORM_META[r.platform]?.short} · {r.anchorName}
                            </option>
                          ))}
                      </select>
                    )}
                  </div>
                ) : (
                  <span>暂未匹配到可挂载弹幕的在播解说房</span>
                )}
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto p-3 text-xs">
                {danmakuItems.length === 0 ? (
                  <p className="py-10 text-center text-zinc-500">
                    {activeDanmakuTarget ? '已连接弹幕通道，等待新弹幕…' : '暂无弹幕源'}
                  </p>
                ) : (
                  danmakuItems.map((ev, i) => (
                    <div key={ev.id || i} className="leading-relaxed">
                      <span className="mr-1.5 font-medium text-sky-300">
                        {ev.user || '观众'}:
                      </span>
                      <span className="text-zinc-200">
                        <LiveDanmakuContent text={ev.text} segments={ev.segments} compact />
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Tab 3: 换场比赛 */}
          {sideTab === 'list' && (
            <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
              {siblingMatches.length === 0 ? (
                <p className="py-10 text-center text-xs text-zinc-500">暂无其他同项目场次</p>
              ) : (
                siblingMatches.slice(0, 40).map(item => {
                  const isCurrent = item.id === match.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        cacheSportsMatchesInSession([item]);
                        navigate(
                          `/live/sports/watch/${encodeURIComponent(item.id)}?sport=${item.sport}`,
                          { state: { match: item, siblingMatches } },
                        );
                      }}
                      className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                        isCurrent
                          ? 'border-amber-400/45 bg-amber-400/10'
                          : 'border-white/[0.07] bg-[#131722] hover:border-white/15 hover:bg-[#181d2b]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate text-zinc-400">{item.league}</span>
                        <span
                          className={`shrink-0 font-mono ${
                            item.status === 'live' ? 'font-semibold text-rose-300' : 'text-zinc-500'
                          }`}
                        >
                          {item.score
                            ? `${item.score.homeScore}:${item.score.awayScore}`
                            : item.time}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-xs font-medium text-zinc-100">
                        {item.title}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </aside>
      </div>
    </LiveShell>
  );
}
