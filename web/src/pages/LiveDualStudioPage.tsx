import { isPreview } from '../lib/preview';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Bookmark,
  Check,
  Crop,
  Eye,
  EyeOff,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Save,
  Sliders,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { LiveDanmakuContent } from '../components/live/LiveDanmakuContent';
import { LiveSuperchatOverlay } from '../components/live/LiveSuperchatOverlay';
import {
  LiveSuperchatChatCard,
  LiveSuperchatPinnedBar,
} from '../components/live/LiveSuperchatPinnedBar';
import {
  removeSuperchatsByIds,
  toActiveSuperchatItem,
  upsertSuperchatList,
  type ActiveSuperchatItem,
} from '../lib/liveSuperchat';
import {
  LiveDanmakuOverlay,
  LiveDanmakuSettingsPopover,
  useLiveDanmakuSettings,
  type LiveDanmakuOverlayHandle,
} from '../components/live/LiveDanmakuOverlay';
import { LiveFavoritesPanel } from '../components/live/LiveFavoritesPanel';
import { LivePlayer, type LivePlayerHandle } from '../components/live/LivePlayer';
import { LiveShell } from '../components/live/LiveShell';
import { isIosDevice, isMobileDevice } from '../lib/mobile';
import { liveApi, subscribeLiveDanmaku } from '../lib/liveApi';
import { useMobileLandscapeFullscreen } from '../lib/useMobileLandscapeFullscreen';
import {
  ChatDelayQueue,
  clamp,
  computeDelays,
  playoutStep,
  shiftPlayout,
  type PlayoutState,
} from '../lib/liveSync';
import {
  DEFAULT_DUAL_MIX,
  FULL_CROP,
  loadDualDraft,
  saveDualDraft,
  type LiveCropRect,
  type LiveDanmakuEvent,
  type LiveDanmakuSegment,
  type LiveDualMixState,
  type LiveDualPreset,
  type LiveResolvedRoom,
  type LiveSourceRef,
  type WebLivePlatform,
} from '../lib/liveTypes';
import { useDocumentTitle } from '../lib/useDocumentTitle';

interface MergedChatRow {
  key: string;
  id?: string;
  platform: WebLivePlatform;
  source: 'a' | 'b';
  user: string;
  text: string;
  segments?: LiveDanmakuSegment[];
  color?: string;
  type: 'message' | 'superchat';
  price?: number;
  scLabel?: string;
  scPriority?: number;
  count: number;
  at: number;
}

function sourceToInput(ref: LiveSourceRef | null): string {
  if (!ref) return '';
  if (ref.platform === 'bilibili') return ref.roomId;
  if (ref.platform === 'huya') return `https://www.huya.com/${ref.roomId}`;
  if (ref.platform === 'douyu') return `https://www.douyu.com/${ref.roomId}`;
  if (ref.platform === 'douyin') return `https://live.douyin.com/${ref.roomId}`;
  if (ref.platform === 'iptv') return `iptv:${ref.roomId}`;
  return ref.roomId;
}

export function LiveDualStudioPage() {
  useDocumentTitle('双房合并工作台');
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const initialDraft = useMemo(() => loadDualDraft(), []);

  const [roomA, setRoomA] = useState<LiveSourceRef | null>(initialDraft.roomA);
  const [roomB, setRoomB] = useState<LiveSourceRef | null>(initialDraft.roomB);
  const [inputA, setInputA] = useState(() => sourceToInput(initialDraft.roomA));
  const [inputB, setInputB] = useState(() => sourceToInput(initialDraft.roomB));
  const [offset, setOffsetState] = useState(initialDraft.offset);
  const [baseBuffer, setBaseBuffer] = useState<3 | 5 | 8>(initialDraft.baseBuffer);
  const [chatOffset, setChatOffset] = useState(initialDraft.chatOffset);
  const [mix, setMix] = useState<LiveDualMixState>(initialDraft.mix);
  const [miniCrop, setMiniCrop] = useState<{ a: LiveCropRect; b: LiveCropRect }>(
    initialDraft.miniCrop,
  );
  const [miniTransparency, setMiniTransparency] = useState(initialDraft.miniTransparency);

  const [resolvedA, setResolvedA] = useState<LiveResolvedRoom | null>(null);
  const [resolvedB, setResolvedB] = useState<LiveResolvedRoom | null>(null);
  const [running, setRunning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [paused, setPaused] = useState(false);
  const [mutedAll, setMutedAll] = useState(false);
  const [playStatus, setPlayStatus] = useState('待连接');
  const [errorMsg, setErrorMsg] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  // Mini window geometry & interactive crop editor
  const [miniPos, setMiniPos] = useState({ left: -1, top: -1, width: 264 });
  const [cleanMini, setCleanMini] = useState(false);
  const [editingCrop, setEditingCrop] = useState(false);
  const [draftCrop, setDraftCrop] = useState<LiveCropRect | null>(null);

  // Danmaku state
  const [chatRows, setChatRows] = useState<MergedChatRow[]>([]);
  const [activeSuperchats, setActiveSuperchats] = useState<ActiveSuperchatItem[]>([]);
  const {
    settings: danmakuSettings,
    updateSettings: updateDanmakuSettings,
    resetSettings: resetDanmakuSettings,
  } = useLiveDanmakuSettings();
  const showStageScRef = useRef(danmakuSettings.showStageSc);
  showStageScRef.current = danmakuSettings.showStageSc;
  const [chatStatusA, setChatStatusA] = useState('未连接');
  const [chatStatusB, setChatStatusB] = useState('未连接');
  const [blockWord, setBlockWord] = useState('');
  const [blockedWords, setBlockedWords] = useState<string[]>([]);

  // Save preset dialog & favorites picker
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [favPickerOpen, setFavPickerOpen] = useState(() => !initialDraft.roomA || !initialDraft.roomB);

  // Refs for sync engine & DOM
  const stageRef = useRef<HTMLDivElement | null>(null);
  const miniRef = useRef<HTMLDivElement | null>(null);
  const cropAreaRef = useRef<HTMLDivElement | null>(null);
  const playerARef = useRef<LivePlayerHandle | null>(null);
  const playerBRef = useRef<LivePlayerHandle | null>(null);
  const danmakuOverlayRef = useRef<LiveDanmakuOverlayHandle | null>(null);
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const chatContentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);

  const playoutARef = useRef<PlayoutState>({});
  const playoutBRef = useRef<PlayoutState>({});
  const queueARef = useRef(new ChatDelayQueue<LiveDanmakuEvent>());
  const queueBRef = useRef(new ChatDelayQueue<LiveDanmakuEvent>());
  const pauseStartedRef = useRef(0);
  const pauseLagRef = useRef(0);

  // Keep latest values in refs for 100ms sync tick
  const offsetRef = useRef(offset);
  const baseBufferRef = useRef(baseBuffer);
  const chatOffsetRef = useRef(chatOffset);
  const pausedRef = useRef(paused);
  const runningRef = useRef(running);
  const mixRef = useRef(mix);
  const blockedWordsRef = useRef(blockedWords);

  offsetRef.current = offset;
  baseBufferRef.current = baseBuffer;
  chatOffsetRef.current = chatOffset;
  pausedRef.current = paused;
  runningRef.current = running;
  mixRef.current = mix;
  blockedWordsRef.current = blockedWords;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(curr => (curr === msg ? null : curr)), 2400);
  }, []);

  const {
    data: favData,
    isFetching: favRefreshing,
    refetch: refetchFavs,
  } = useQuery({
    queryKey: ['live', 'favorites', 'status'],
    queryFn: () => liveApi.getFavorites(true, false),
    staleTime: 25_000,
  });

  const { data: presetsData } = useQuery({
    queryKey: ['live', 'presets', 'dual'],
    queryFn: liveApi.getDualPresets,
    staleTime: 30_000,
  });

  const savePresetMut = useMutation({
    mutationFn: (name: string) => {
      if (!roomA || !roomB) throw new Error('请先配置 A 路与 B 路直播间');
      return liveApi.saveDualPreset({
        name,
        roomA,
        roomB,
        offset,
        baseBuffer,
        chatOffset,
        mix,
        miniCrop,
        miniTransparency,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'presets', 'dual'] });
      setSaveModalOpen(false);
      setPresetName('');
      showToast('双房组合预设已保存');
    },
    onError: err => {
      showToast(err instanceof Error ? err.message : '保存失败');
    },
  });

  // Persist working draft automatically
  useEffect(() => {
    saveDualDraft({
      roomA,
      roomB,
      offset,
      baseBuffer,
      chatOffset,
      mix,
      miniCrop,
      miniTransparency,
    });
  }, [roomA, roomB, offset, baseBuffer, chatOffset, mix, miniCrop, miniTransparency]);

  // Apply ?preset=id from lobby
  const applyPreset = useCallback(
    (preset: LiveDualPreset) => {
      setRoomA(preset.roomA);
      setRoomB(preset.roomB);
      setInputA(sourceToInput(preset.roomA));
      setInputB(sourceToInput(preset.roomB));
      setOffsetState(preset.offset);
      setBaseBuffer(preset.baseBuffer);
      setChatOffset(preset.chatOffset);
      setMix({ ...DEFAULT_DUAL_MIX, ...preset.mix });
      setMiniCrop(preset.miniCrop);
      setMiniTransparency(preset.miniTransparency);
      showToast(`已载入组合：${preset.name}`);
    },
    [showToast],
  );

  useEffect(() => {
    const presetId = searchParams.get('preset');
    if (!presetId || !presetsData?.items?.length) return;
    const found = presetsData.items.find(p => p.id === presetId);
    if (found) {
      applyPreset(found);
      const next = new URLSearchParams(searchParams);
      next.delete('preset');
      setSearchParams(next, { replace: true });
    }
  }, [presetsData?.items, searchParams, setSearchParams, applyPreset]);

  // Offset update with monotonic playout shift (FreeCast style)
  const updateOffset = useCallback((nextVal: number) => {
    const clamped = Math.round(clamp(nextVal, -60, 60) * 10) / 10;
    const prevDelays = computeDelays(offsetRef.current, 0);
    const nextDelays = computeDelays(clamped, 0);
    shiftPlayout(playoutARef.current, nextDelays.a - prevDelays.a);
    shiftPlayout(playoutBRef.current, nextDelays.b - prevDelays.b);
    setOffsetState(clamped);
  }, []);

  // Connect both A & B rooms
  const handleConnect = useCallback(
    async (overrideA?: string, overrideB?: string, overrideQA?: number, overrideQB?: number) => {
      const rawA = (overrideA ?? inputA).trim();
      const rawB = (overrideB ?? inputB).trim();
      if (!rawA || !rawB) {
        setErrorMsg('请同时填写 A 路与 B 路直播间号或链接');
        return;
      }

      setConnecting(true);
      setErrorMsg('');
      setPlayStatus('正在解析两路直播…');

      try {
        const [parsedA, parsedB] = await Promise.all([
          liveApi.parseInput(rawA),
          liveApi.parseInput(rawB),
        ]);
        const [resA, resB] = await Promise.all([
          liveApi.resolveRoom(parsedA.platform, parsedA.roomId, overrideQA ?? mixRef.current.qualityA),
          liveApi.resolveRoom(parsedB.platform, parsedB.roomId, overrideQB ?? mixRef.current.qualityB),
        ]);

        if (!resA.isLive || !resA.sources.length) {
          throw new Error(`A 路（${resA.anchorName}）当前未开播或暂无可用流`);
        }
        if (!resB.isLive || !resB.sources.length) {
          throw new Error(`B 路（${resB.anchorName}）当前未开播或暂无可用流`);
        }

        playoutARef.current = {};
        playoutBRef.current = {};
        queueARef.current.clear();
        queueBRef.current.clear();
        pauseLagRef.current = 0;

        setRoomA({
          platform: resA.platform,
          roomId: resA.roomId,
          anchorName: resA.anchorName,
          avatar: resA.avatar,
          title: resA.title,
        });
        setRoomB({
          platform: resB.platform,
          roomId: resB.roomId,
          anchorName: resB.anchorName,
          avatar: resB.avatar,
          title: resB.title,
        });
        setResolvedA(resA);
        setResolvedB(resB);
        setChatRows([]);
        setActiveSuperchats([]);
        danmakuOverlayRef.current?.clear();
        setPaused(false);
        setRunning(true);
        setFavPickerOpen(false);
        setPlayStatus('缓冲对齐中…');
        showToast('两路已连接，可按 ← / → 键以 0.1s 微调偏移');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '连接两路直播失败');
        setPlayStatus('连接失败');
      } finally {
        setConnecting(false);
      }
    },
    [inputA, inputB, showToast],
  );

  const handleDisconnect = useCallback(() => {
    setRunning(false);
    setPaused(false);
    setResolvedA(null);
    setResolvedB(null);
    playoutARef.current = {};
    playoutBRef.current = {};
    queueARef.current.clear();
    queueBRef.current.clear();
    pauseLagRef.current = 0;
    setChatRows([]);
    setActiveSuperchats([]);
    danmakuOverlayRef.current?.clear();
    setChatStatusA('未连接');
    setChatStatusB('未连接');
    setPlayStatus('已断开');
  }, []);

  const togglePauseBoth = useCallback(() => {
    if (!runningRef.current) return;
    const now = performance.now();
    if (!pausedRef.current) {
      pauseStartedRef.current = now;
      playerARef.current?.getVideo()?.pause();
      playerBRef.current?.getVideo()?.pause();
      setPaused(true);
      setPlayStatus('已暂停 · 两路保持同一观看位置');
    } else {
      const elapsed = (now - pauseStartedRef.current) / 1000;
      pauseLagRef.current += elapsed;
      if (pauseLagRef.current > 90) {
        pauseLagRef.current = 0;
        queueARef.current.clear();
        queueBRef.current.clear();
        showToast('暂停超过 90 秒，已回到当前设定延迟');
      }
      setPaused(false);
    }
  }, [showToast]);

  // Append ready danmaku messages with spam collapse & keyword filter
  const pushMergedMessages = useCallback(
    (incoming: Array<{ source: 'a' | 'b'; ev: LiveDanmakuEvent }>) => {
      if (!incoming.length) return;
      const blocked = blockedWordsRef.current;
      const filtered = incoming.filter(({ ev }) => {
        if (!ev.text) return false;
        if (blocked.length && blocked.some(w => ev.text.includes(w))) return false;
        return true;
      });
      if (!filtered.length) return;

      const now = Date.now();
      const scIncoming = filtered.filter(({ ev }) => ev.type === 'superchat');
      if (scIncoming.length > 0) {
        setActiveSuperchats(prev => {
          let next = prev;
          for (const { source, ev } of scIncoming) {
            next = upsertSuperchatList(next, toActiveSuperchatItem(ev, source), now);
          }
          return next;
        });
      }

      setChatRows(prev => {
        const next = [...prev];
        for (const { source, ev } of filtered) {
          if (
            ev.type === 'superchat' &&
            ev.id &&
            next.some(r => r.type === 'superchat' && r.source === source && r.id === ev.id)
          ) {
            continue;
          }
          // 8 秒内同源相同文本合并计数 ×N（FreeCast 刷屏合并）
          let merged = false;
          if (ev.type === 'message') {
            for (let i = next.length - 1; i >= Math.max(0, next.length - 16); i--) {
              const row = next[i];
              if (row.source === source && row.text === ev.text && now - row.at < 8000) {
                next[i] = { ...row, count: row.count + 1, at: now };
                merged = true;
                break;
              }
            }
          }
          if (!merged) {
            next.push({
              key: `${source}_${now}_${Math.random().toString(36).slice(2, 7)}`,
              id: ev.id,
              platform: ev.platform,
              source,
              user: ev.user || '观众',
              text: ev.text,
              segments: ev.segments,
              color:
                source === 'a' ? mixRef.current.danmakuColorA : mixRef.current.danmakuColorB,
              type: ev.type === 'superchat' ? 'superchat' : 'message',
              price: ev.price,
              scLabel: ev.scLabel,
              scPriority: ev.scPriority,
              count: 1,
              at: now,
            });
          }
        }
        return next.length > 180 ? next.slice(-180) : next;
      });

      if (mixRef.current.showStageDanmaku && !document.hidden) {
        const stageBullets = filtered
          .filter(({ ev }) => ev.type !== 'superchat' || !showStageScRef.current)
          .slice(-8)
          .map(({ source, ev }) => ({
            text: ev.text,
            segments: ev.segments,
            color: source === 'a' ? mixRef.current.danmakuColorA : mixRef.current.danmakuColorB,
            isSuperchat: ev.type === 'superchat',
            price: ev.price,
          }));
        if (stageBullets.length > 0) {
          danmakuOverlayRef.current?.pushBatch(stageBullets);
        }
      }
    },
    [],
  );

  // Subscribe A & B danmaku streams when running & enabled
  useEffect(() => {
    if (!running || !resolvedA || !mix.chatA) {
      setChatStatusA(running ? '已关闭' : '未连接');
      return;
    }
    if (
      resolvedA.platform !== 'bilibili' &&
      resolvedA.platform !== 'huya' &&
      resolvedA.platform !== 'douyu' &&
      resolvedA.platform !== 'douyin'
    ) {
      setChatStatusA('无弹幕');
      return;
    }
    return subscribeLiveDanmaku(resolvedA.platform as WebLivePlatform, resolvedA.roomId, ev => {
      if (ev.type === 'status') {
        setChatStatusA(ev.text);
        return;
      }
      if (ev.type === 'superchat_delete') {
        if (ev.deleteIds?.length) {
          setActiveSuperchats(prev =>
            removeSuperchatsByIds(prev, ev.platform, ev.roomId, ev.deleteIds!, 'a'),
          );
        }
        return;
      }
      const edge = playerARef.current?.getEdge(performance.now());
      if (edge !== null && edge !== undefined) {
        queueARef.current.push(ev, edge);
      } else {
        pushMergedMessages([{ source: 'a', ev }]);
      }
    });
  }, [running, resolvedA, mix.chatA, pushMergedMessages]);

  useEffect(() => {
    if (!running || !resolvedB || !mix.chatB) {
      setChatStatusB(running ? '已关闭' : '未连接');
      return;
    }
    if (
      resolvedB.platform !== 'bilibili' &&
      resolvedB.platform !== 'huya' &&
      resolvedB.platform !== 'douyu' &&
      resolvedB.platform !== 'douyin'
    ) {
      setChatStatusB('无弹幕');
      return;
    }
    return subscribeLiveDanmaku(resolvedB.platform as WebLivePlatform, resolvedB.roomId, ev => {
      if (ev.type === 'status') {
        setChatStatusB(ev.text);
        return;
      }
      if (ev.type === 'superchat_delete') {
        if (ev.deleteIds?.length) {
          setActiveSuperchats(prev =>
            removeSuperchatsByIds(prev, ev.platform, ev.roomId, ev.deleteIds!, 'b'),
          );
        }
        return;
      }
      const edge = playerBRef.current?.getEdge(performance.now());
      if (edge !== null && edge !== undefined) {
        queueBRef.current.push(ev, edge);
      } else {
        pushMergedMessages([{ source: 'b', ev }]);
      }
    });
  }, [running, resolvedB, mix.chatB, pushMergedMessages]);

  // 100ms Monotonic Playout Sync Loop (FreeCast core)
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      if (!runningRef.current) return;
      const now = performance.now();
      const baseD = computeDelays(offsetRef.current, baseBufferRef.current);
      const delays = {
        a: baseD.a + pauseLagRef.current,
        b: baseD.b + pauseLagRef.current,
      };

      const handles = { a: playerARef.current, b: playerBRef.current };
      const states = { a: playoutARef.current, b: playoutBRef.current };
      let buffering = false;

      for (const key of ['a', 'b'] as const) {
        const handle = handles[key];
        const video = handle?.getVideo();
        if (!handle || !video) continue;
        const ranges = handle.getBufferedRanges();
        const edge = handle.getEdge(now);
        if (pausedRef.current) continue;

        const action = playoutStep(states[key], {
          now,
          current: video.currentTime,
          ranges,
          edge,
          delay: delays[key],
          ready: video.readyState,
          seeking: video.seeking,
        });

        if (action.wait) {
          if (!video.paused) video.pause();
          buffering = true;
          continue;
        }
        if (action.seek !== null && !video.seeking) {
          video.currentTime = action.seek;
        }
        if (Math.abs(video.playbackRate - action.rate) > 0.001) {
          video.playbackRate = action.rate;
        }
        if (video.paused) {
          void video.play().catch(() => {});
        }
        if (video.readyState < 3) buffering = true;
      }

      if (!pausedRef.current) {
        setPlayStatus(buffering ? '缓冲对齐中…' : '同步锁相中 · 偏移保持');

        const readyBatch: Array<{ source: 'a' | 'b'; ev: LiveDanmakuEvent }> = [];
        for (const key of ['a', 'b'] as const) {
          const enabled = key === 'a' ? mixRef.current.chatA : mixRef.current.chatB;
          const video = handles[key]?.getVideo();
          if (!enabled || !video || video.paused || video.seeking || video.readyState < 3) {
            continue;
          }
          const q = key === 'a' ? queueARef.current : queueBRef.current;
          const ready = q.take(video.currentTime, chatOffsetRef.current);
          for (const ev of ready.slice(-10)) {
            readyBatch.push({ source: key, ev });
          }
        }
        if (readyBatch.length) {
          pushMergedMessages(readyBatch);
        }
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [running, pushMergedMessages]);

  const scrollChatToBottom = useCallback(() => {
    const el = chatListRef.current;
    if (!el || el.clientHeight === 0) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  // Auto-scroll merged chat synchronously when sticking to bottom
  useLayoutEffect(() => {
    const el = chatListRef.current;
    if (!el || el.clientHeight === 0) return;
    if (stickToBottomRef.current) {
      scrollChatToBottom();
    } else {
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (gap <= 24) {
        stickToBottomRef.current = true;
      }
      lastScrollTopRef.current = el.scrollTop;
    }
  }, [chatRows, scrollChatToBottom]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const listEl = chatListRef.current;
    const contentEl = chatContentRef.current;
    if (!listEl) return;
    const ro = new ResizeObserver(() => {
      if (listEl.clientHeight === 0) return;
      if (stickToBottomRef.current) {
        scrollChatToBottom();
      } else {
        lastScrollTopRef.current = listEl.scrollTop;
      }
    });
    ro.observe(listEl);
    if (contentEl) ro.observe(contentEl);
    return () => ro.disconnect();
  }, [scrollChatToBottom]);

  // Keyboard shortcuts: Space pause/resume, ArrowLeft/Right ±0.1s
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input,select,textarea,button')) return;
      if (e.code === 'Space' && runningRef.current) {
        e.preventDefault();
        togglePauseBoth();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        updateOffset(offsetRef.current - 0.1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        updateOffset(offsetRef.current + 0.1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePauseBoth, updateOffset]);

  // Mini window pointer drag
  const miniDragRef = useRef<{
    pointerId: number;
    ox: number;
    oy: number;
    w: number;
    h: number;
    sw: number;
    sh: number;
  } | null>(null);

  const onMiniPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (editingCrop) return;
    if ((e.target as HTMLElement).closest('button,input')) return;
    const stage = stageRef.current;
    const mini = miniRef.current;
    if (!stage || !mini) return;
    const sr = stage.getBoundingClientRect();
    const mr = mini.getBoundingClientRect();
    miniDragRef.current = {
      pointerId: e.pointerId,
      ox: e.clientX - mr.left,
      oy: e.clientY - mr.top,
      w: mr.width,
      h: mr.height,
      sw: sr.width,
      sh: sr.height,
    };
    mini.setPointerCapture(e.pointerId);
  };

  const onMiniPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = miniDragRef.current;
    const stage = stageRef.current;
    if (!d || d.pointerId !== e.pointerId || !stage) return;
    const sr = stage.getBoundingClientRect();
    const left = clamp(e.clientX - sr.left - d.ox, 8, Math.max(8, sr.width - d.w - 8));
    const top = clamp(e.clientY - sr.top - d.oy, 8, Math.max(8, sr.height - d.h - 8));
    setMiniPos(prev => ({ ...prev, left, top }));
  };

  const onMiniPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (miniDragRef.current?.pointerId === e.pointerId) {
      miniDragRef.current = null;
    }
  };

  // Interactive drag-to-crop inside mini window
  const cropDragStartRef = useRef<{ x: number; y: number } | null>(null);
  const onCropPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const area = cropAreaRef.current;
    if (!area) return;
    e.stopPropagation();
    const r = area.getBoundingClientRect();
    const x = clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1);
    const y = clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1);
    cropDragStartRef.current = { x, y };
    setDraftCrop({ enabled: true, x, y, w: 0, h: 0 });
    area.setPointerCapture(e.pointerId);
  };

  const onCropPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = cropDragStartRef.current;
    const area = cropAreaRef.current;
    if (!start || !area) return;
    e.stopPropagation();
    const r = area.getBoundingClientRect();
    const px = clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1);
    const py = clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1);
    setDraftCrop({
      enabled: true,
      x: Math.min(start.x, px),
      y: Math.min(start.y, py),
      w: Math.abs(px - start.x),
      h: Math.abs(py - start.y),
    });
  };

  const onCropPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!cropDragStartRef.current) return;
    e.stopPropagation();
    cropDragStartRef.current = null;
  };

  const visibleChannels = (['a', 'b'] as const).filter(k =>
    k === 'a' ? mix.videoA : mix.videoB,
  );
  const mainKey: 'a' | 'b' | null = visibleChannels.includes(mix.main)
    ? mix.main
    : (visibleChannels[0] ?? null);
  const miniKey: 'a' | 'b' | null = visibleChannels.find(k => k !== mainKey) ?? null;

  const activeMiniCrop = miniKey ? miniCrop[miniKey] : FULL_CROP;

  const buildMiniCropVideoStyle = (crop: LiveCropRect): CSSProperties | undefined => {
    if (editingCrop || !crop.enabled || crop.w <= 0.02 || crop.h <= 0.02) return undefined;
    const scaleX = 1 / crop.w;
    const scaleY = 1 / crop.h;
    const scale = Math.min(scaleX, scaleY);
    const tx = -crop.x * 100;
    const ty = -crop.y * 100;
    return {
      transformOrigin: 'top left',
      transform: `scale(${scale}) translate(${tx}%, ${ty}%)`,
      clipPath: `inset(${crop.y * 100}% ${Math.max(0, 1 - crop.x - crop.w) * 100}% ${Math.max(0, 1 - crop.y - crop.h) * 100}% ${crop.x * 100}%)`,
    };
  };

  const volA = (mix.masterVolume / 100) * (mix.volumeA / 100);
  const volB = (mix.masterVolume / 100) * (mix.volumeB / 100);
  const muteA = mutedAll || !mix.audioA;
  const muteB = mutedAll || !mix.audioB;

  const swapMainAndMini = () => {
    setMix(prev => ({ ...prev, main: prev.main === 'a' ? 'b' : 'a' }));
    setEditingCrop(false);
    setDraftCrop(null);
  };

  const [isFullscreen, setIsFullscreen] = useState(false);
  const webFs = useMobileLandscapeFullscreen();
  const isWebFullscreen = webFs.active && !isFullscreen;

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const handleWebFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      if (!webFs.active) {
        webFs.enter();
      }
      return;
    }
    webFs.toggle();
  }, [webFs]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === 'w') {
        handleWebFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleWebFullscreen]);

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    const orientation = (
      screen as Screen & {
        orientation?: { lock?: (mode: string) => Promise<void>; unlock?: () => void };
      }
    ).orientation;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      try {
        orientation?.unlock?.();
      } catch {
        // ignore
      }
      return;
    }
    // 移动端统一使用带双路画中画与合并弹幕的网页模拟横屏全屏，不调起原生播放器
    if (isMobileDevice()) {
      if (webFs.active) {
        webFs.exit();
      } else {
        webFs.enter();
      }
      return;
    }
    if (typeof el.requestFullscreen === 'function') {
      if (webFs.active) {
        webFs.exit();
      }
      void el.requestFullscreen().catch(() => {
        webFs.enter();
      });
      return;
    }
    if (webFs.active) {
      webFs.exit();
      return;
    }
    webFs.enter();
  };

  const iosDevice = isIosDevice();

  const renderChannelVideo = (key: 'a' | 'b', isMiniSlot: boolean) => {
    const isA = key === 'a';
    const resolved = isA ? resolvedA : resolvedB;
    const refObj = isA ? playerARef : playerBRef;
    const cropStyle = isMiniSlot ? buildMiniCropVideoStyle(miniCrop[key]) : undefined;
    return (
      <LivePlayer
        ref={refObj}
        sources={resolved?.sources ?? []}
        muted={isA ? muteA : muteB}
        volume={isA ? volA : volB}
        paused={paused}
        syncManaged
        label={`${key.toUpperCase()} 路`}
        videoStyle={cropStyle}
        onRequestRefreshSources={() => {
          if (runningRef.current) void handleConnect();
        }}
      />
    );
  };

  const miniAspect =
    !editingCrop && activeMiniCrop.enabled && activeMiniCrop.h > 0.02
      ? (16 * activeMiniCrop.w) / (9 * activeMiniCrop.h)
      : 16 / 9;

  return (
    <LiveShell
      fullBleed
      rightSlot={
        <div className="flex items-center gap-2">
          <span className="hidden font-mono text-xs text-zinc-500 md:inline">{playStatus}</span>
          <button
            type="button"
            onClick={swapMainAndMini}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-200 hover:bg-[#212530]"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>互换主副</span>
          </button>
          <button
            type="button"
            disabled={!roomA || !roomB}
            onClick={() => {
              setPresetName(
                `${roomA?.anchorName || 'A'} + ${roomB?.anchorName || 'B'}`,
              );
              setSaveModalOpen(true);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-medium text-[#0b0c10] transition-colors hover:bg-amber-300 disabled:opacity-40"
          >
            <Bookmark className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>收藏组合</span>
          </button>
        </div>
      }
    >
      <div className="pv-dual mx-auto max-w-[1600px]">
        {/* 顶部双源配置条 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] bg-[#0b0c10] px-4 py-2.5">
          {/* A 路输入 */}
          <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-white/[0.08] bg-[#12141a] px-2.5 py-1">
            <span className="inline-flex h-5 shrink-0 items-center rounded border border-[#5bb8f5]/30 bg-[#5bb8f5]/15 px-1.5 font-mono text-[11px] font-semibold text-[#5bb8f5]">
              A
            </span>
            <input
              type="text"
              value={inputA}
              onChange={e => setInputA(e.target.value)}
              aria-label="A 路直播链接或房间号"
              placeholder={isPreview ? '副画面或解说链接' : 'A 路（如二路解说：B站房间号或抖音/虎牙/斗鱼链接）'}
              className="h-7 w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
            />
          </div>

          {/* B 路输入 */}
          <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-white/[0.08] bg-[#12141a] px-2.5 py-1">
            <span className="inline-flex h-5 shrink-0 items-center rounded border border-amber-400/30 bg-amber-400/15 px-1.5 font-mono text-[11px] font-semibold text-amber-400">
              B
            </span>
            <input
              type="text"
              value={inputB}
              onChange={e => setInputB(e.target.value)}
              aria-label="B 路直播链接或房间号"
              placeholder={isPreview ? '主画面或赛事链接' : 'B 路（如官方赛事流：B站房间号或抖音/虎牙/斗鱼链接）'}
              className="h-7 w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
            />
          </div>

          {(favData?.items ?? []).length > 0 && (
            <button
              type="button"
              onClick={() => setFavPickerOpen(v => !v)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                favPickerOpen
                  ? 'border-amber-400/40 bg-amber-400/12 text-amber-300'
                  : 'border-white/[0.08] bg-[#12141a] text-zinc-200 hover:bg-[#191c24]'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>{favPickerOpen ? '收起收藏' : '从收藏选房'}</span>
            </button>
          )}

          {/* 快捷载入预设 */}
          {(presetsData?.items ?? []).length > 0 && (
            <select
              aria-label="载入已保存的双房组合"
              value=""
              onChange={e => {
                const found = presetsData?.items.find(p => p.id === e.target.value);
                if (found) applyPreset(found);
              }}
              className="h-9 rounded-lg border border-white/[0.08] bg-[#12141a] px-2.5 text-xs text-zinc-300 focus:outline-none"
            >
              <option value="">组合预设</option>
              {presetsData?.items.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.offset > 0 ? `+${p.offset}s` : `${p.offset}s`})
                </option>
              ))}
            </select>
          )}

          {/* 连接 / 暂停 / 断开 */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleConnect()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 text-xs font-medium text-[#0b0c10] transition-colors hover:bg-white disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{connecting ? '连接中…' : running ? '重新连接' : '连接两路'}</span>
            </button>
            {running && (
              <>
                <button
                  type="button"
                  onClick={togglePauseBoth}
                  className="inline-flex h-9 items-center gap-1 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-200 hover:bg-[#212530]"
                  title="双路同步暂停/继续（空格键）"
                >
                  {paused ? (
                    <Play className="h-3.5 w-3.5" strokeWidth={1.5} />
                  ) : (
                    <Pause className="h-3.5 w-3.5" strokeWidth={1.5} />
                  )}
                  <span>{paused ? '继续' : '暂停'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-[#191c24] text-zinc-400 hover:bg-[#212530] hover:text-red-400"
                  title="断开两路"
                  aria-label="断开两路"
                >
                  <Square className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </>
            )}
          </div>
        </div>

        {favPickerOpen && (favData?.items ?? []).length > 0 && (
          <div className="border-b border-white/[0.08] bg-[#0b0c10] p-3">
            <LiveFavoritesPanel
              mode="dual"
              favorites={favData?.items ?? []}
              statuses={favData?.statuses}
              isRefreshing={favRefreshing}
              onRefresh={async () => {
                await liveApi.getFavorites(true, true);
                await refetchFavs();
                showToast('已刷新收藏主播开播状态');
              }}
              dualKeyA={roomA ? `${roomA.platform}:${roomA.roomId}` : undefined}
              dualKeyB={roomB ? `${roomB.platform}:${roomB.roomId}` : undefined}
              onAssignDual={(slot, ref) => {
                if (slot === 'a') {
                  setRoomA(ref);
                  setInputA(sourceToInput(ref));
                } else {
                  setRoomB(ref);
                  setInputB(sourceToInput(ref));
                }
                showToast(`已将 ${ref.anchorName} 填入 ${slot.toUpperCase()} 路`);
              }}
              collapsedLimit={8}
            />
          </div>
        )}

        {errorMsg && (
          <div className="border-b border-red-500/20 bg-red-500/10 px-4 py-2 text-xs text-red-300">
            {errorMsg}
          </div>
        )}

        {/* 主体：左侧舞台 + 控制导播台，右侧双路合并弹幕 */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex flex-col border-b border-white/[0.08] lg:border-b-0 lg:border-r">
            {/* 模拟横屏全屏沉浸黑幕 */}
            {webFs.active && !isFullscreen && (
              <div
                aria-hidden="true"
                className={`fixed inset-0 z-[58] bg-black transition-opacity duration-200 ${
                  webFs.entered && !webFs.leaving ? 'opacity-100' : 'opacity-0'
                }`}
              />
            )}

            {/* 合并舞台 */}
            <div
              ref={stageRef}
              style={webFs.active && !isFullscreen ? webFs.stageStyle : undefined}
              className={
                webFs.active && !isFullscreen
                  ? 'overflow-hidden bg-[#06070a] select-none'
                  : 'cb-live-stage relative aspect-video w-full overflow-hidden bg-[#06070a]'
              }
            >
              {!running ? (
                <div className="pv-studio-empty flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  {isPreview && <Monitor size={32} strokeWidth={1.5} />}
                  <p className="text-sm font-medium text-zinc-200">
                    {isPreview ? '双房合并' : '双直播间音画合并工作台'}
                  </p>
                  <p className="max-w-md text-xs leading-5 text-zinc-500">
                    {isPreview ? '选择两间直播，点击「连接两路」。连接后可对齐声音、调整画中画位置。'
                      : '在上方填入 A 路（如二路解说）与 B 路（如官方赛事主画面），点击「连接两路」即可自由混音、框选裁切小窗摄像头、并以 0.1 秒精度平滑对齐两路延迟。'}
                  </p>
                </div>
              ) : (
                <>
                  {/* 主画面槽 */}
                  {mainKey && (
                    <div className="absolute inset-0">
                      {renderChannelVideo(mainKey, false)}
                    </div>
                  )}

                  {/* 主画面左上角通道标（手机端限宽避免压到右上角全屏按钮） */}
                  {mainKey && (
                    <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 flex max-w-[calc(100%-60px)] items-center gap-1.5 sm:left-3 sm:top-3 sm:gap-2">
                      <div className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-white/12 bg-[#08090d]/80 px-2 text-xs text-zinc-100 sm:gap-2 sm:px-2.5">
                        <span
                          className={`inline-flex h-4 shrink-0 items-center rounded px-1 font-mono text-[10px] font-semibold ${
                            mainKey === 'a'
                              ? 'bg-[#5bb8f5]/20 text-[#5bb8f5]'
                              : 'bg-amber-400/20 text-amber-400'
                          }`}
                        >
                          {mainKey.toUpperCase()}
                        </span>
                        <span className="max-w-[96px] truncate sm:max-w-[200px]">
                          {mainKey === 'a' ? resolvedA?.anchorName : resolvedB?.anchorName}
                        </span>
                      </div>
                      <div className="inline-flex h-7 shrink-0 items-center rounded-md border border-white/12 bg-[#08090d]/80 px-2 font-mono text-[11px] tabular-nums text-amber-400">
                        偏移 {offset > 0 ? `+${offset.toFixed(1)}s` : `${offset.toFixed(1)}s`}
                      </div>
                    </div>
                  )}

                  {/* 右上角全屏与旋转按钮 */}
                  <div className="absolute right-2.5 top-2.5 z-10 flex items-center gap-1.5 sm:right-3 sm:top-3">
                    {webFs.isRotated && (
                      <button
                        type="button"
                        onClick={webFs.flipOrientation}
                        aria-label="翻转横屏方向"
                        title="翻转横屏方向"
                        className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-white/12 bg-[#08090d]/80 text-zinc-200 hover:bg-[#191c24] sm:h-8 sm:w-8"
                      >
                        <RotateCw className="h-3.5 w-3.5" strokeWidth={1.6} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleWebFullscreen}
                      aria-label={isWebFullscreen ? '退出窗口内全屏' : '窗口内全屏'}
                      title={isWebFullscreen ? '退出窗口内全屏 (W / Esc)' : '窗口内全屏 (W)'}
                      className={`hidden h-8 w-8 items-center justify-center rounded-md border transition-colors sm:inline-flex ${
                        isWebFullscreen
                          ? 'border-amber-400/45 bg-amber-400/20 text-amber-300'
                          : 'border-white/12 bg-[#08090d]/80 text-zinc-200 hover:bg-[#191c24]'
                      }`}
                    >
                      <Monitor className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                    <button
                      type="button"
                      onClick={handleFullscreen}
                      aria-label={
                        isFullscreen || (isMobileDevice() && isWebFullscreen)
                          ? '退出全屏'
                          : '全屏舞台'
                      }
                      title={
                        isFullscreen || (isMobileDevice() && isWebFullscreen)
                          ? '退出全屏'
                          : '全屏舞台'
                      }
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-white/12 bg-[#08090d]/80 text-zinc-200 hover:bg-[#191c24] sm:h-8 sm:w-8"
                    >
                      {isFullscreen || (isMobileDevice() && isWebFullscreen) ? (
                        <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      ) : (
                        <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      )}
                    </button>
                  </div>

                  {/* Canvas 高清防重叠合并弹幕层 */}
                  <LiveDanmakuOverlay
                    ref={danmakuOverlayRef}
                    enabled={mix.showStageDanmaku}
                    settings={danmakuSettings}
                    topPadding={44}
                  />

                  {/* 左下角双房合并 SC 停留卡片（按金额降序 + A/B 标识 + 防遮挡折叠） */}
                  <LiveSuperchatOverlay
                    items={activeSuperchats}
                    enabled={mix.showStageDanmaku && danmakuSettings.showStageSc}
                    maxVisible={2}
                    bottomOffsetClass="bottom-3"
                    showSourceBadge
                    showPlatformBadge
                  />

                  {/* 可拖拽 + 可框选裁切 + 可调透明度的画中画小窗（手机端自动限宽防超出 16:9 舞台） */}
                  {miniKey && (
                    <div
                      ref={miniRef}
                      onPointerDown={onMiniPointerDown}
                      onPointerMove={onMiniPointerMove}
                      onPointerUp={onMiniPointerUp}
                      onPointerCancel={onMiniPointerUp}
                      onDoubleClick={() => {
                        if (cleanMini) setCleanMini(false);
                      }}
                      style={{
                        width: editingCrop
                          ? 'min(82%, 520px)'
                          : `min(${miniPos.width}px, 46%)`,
                        opacity: editingCrop ? 1 : 1 - miniTransparency / 100,
                        ...(editingCrop
                          ? { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }
                          : miniPos.left >= 0
                            ? { left: `${miniPos.left}px`, top: `${miniPos.top}px` }
                            : { right: '10px', bottom: '10px' }),
                      }}
                      className={`absolute z-20 touch-none overflow-hidden rounded-[10px] border border-white/20 bg-[#08090d] shadow-2xl ${
                        editingCrop ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
                      }`}
                    >
                      {cleanMini && (
                        <button
                          type="button"
                          onPointerDown={e => e.stopPropagation()}
                          onClick={e => {
                            e.stopPropagation();
                            setCleanMini(false);
                          }}
                          className="absolute right-1 top-1 z-30 rounded bg-black/75 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-black"
                        >
                          恢复框
                        </button>
                      )}
                      {!cleanMini && (
                        <div className="flex h-7 items-center justify-between border-b border-white/[0.08] bg-[#0b0c10]/95 px-2 text-[11px]">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`inline-flex h-4 items-center rounded px-1 font-mono text-[10px] font-semibold ${
                                miniKey === 'a'
                                  ? 'bg-[#5bb8f5]/20 text-[#5bb8f5]'
                                  : 'bg-amber-400/20 text-amber-400'
                              }`}
                            >
                              {miniKey.toUpperCase()}
                            </span>
                            <span className="truncate text-zinc-200">
                              {miniKey === 'a' ? resolvedA?.anchorName : resolvedB?.anchorName}
                            </span>
                          </div>
                          <span className="hidden font-mono text-[10px] text-zinc-500 sm:inline">
                            {editingCrop ? '拖动框选保留区域' : '拖动移动'}
                          </span>
                        </div>
                      )}

                      <div
                        ref={cropAreaRef}
                        onPointerDown={editingCrop ? onCropPointerDown : undefined}
                        onPointerMove={editingCrop ? onCropPointerMove : undefined}
                        onPointerUp={editingCrop ? onCropPointerUp : undefined}
                        className="relative w-full touch-none overflow-hidden bg-black"
                        style={{ aspectRatio: String(miniAspect) }}
                      >
                        {renderChannelVideo(miniKey, true)}

                        {editingCrop && draftCrop && draftCrop.w > 0.01 && (
                          <div
                            className="pointer-events-none absolute border-2 border-[#5bb8f5] bg-[#5bb8f5]/15"
                            style={{
                              left: `${draftCrop.x * 100}%`,
                              top: `${draftCrop.y * 100}%`,
                              width: `${draftCrop.w * 100}%`,
                              height: `${draftCrop.h * 100}%`,
                            }}
                          />
                        )}
                      </div>

                      {!cleanMini && (
                        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/[0.08] bg-[#0b0c10]/95 px-2 py-1.5">
                          {editingCrop ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  if (miniKey && draftCrop && draftCrop.w > 0.05 && draftCrop.h > 0.05) {
                                    setMiniCrop(prev => ({ ...prev, [miniKey]: { ...draftCrop, enabled: true } }));
                                  }
                                  setEditingCrop(false);
                                  setDraftCrop(null);
                                }}
                                className="inline-flex h-6 items-center gap-1 rounded bg-amber-400 px-2 text-[11px] font-medium text-[#0b0c10]"
                              >
                                <Check className="h-3 w-3" strokeWidth={2} />
                                <span>应用裁切</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (miniKey) {
                                    setMiniCrop(prev => ({ ...prev, [miniKey]: { ...FULL_CROP } }));
                                  }
                                  setEditingCrop(false);
                                  setDraftCrop(null);
                                }}
                                className="h-6 rounded border border-white/10 bg-[#191c24] px-2 text-[11px] text-zinc-300"
                              >
                                还原全画
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCrop(false);
                                  setDraftCrop(null);
                                }}
                                className="h-6 rounded px-1.5 text-[11px] text-zinc-400 hover:text-zinc-200"
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setDraftCrop(activeMiniCrop.enabled ? { ...activeMiniCrop } : null);
                                  setEditingCrop(true);
                                }}
                                className={`inline-flex h-6 items-center gap-1 rounded border px-1.5 text-[11px] ${
                                  activeMiniCrop.enabled
                                    ? 'border-[#5bb8f5]/40 bg-[#5bb8f5]/15 text-[#5bb8f5]'
                                    : 'border-white/10 bg-[#191c24] text-zinc-300 hover:bg-[#212530]'
                                }`}
                              >
                                <Crop className="h-3 w-3" strokeWidth={1.5} />
                                <span>{activeMiniCrop.enabled ? '重裁' : '裁切'}</span>
                              </button>

                              <label className="flex items-center gap-1 text-[10px] text-zinc-400">
                                <span>宽</span>
                                <input
                                  type="range"
                                  min={160}
                                  max={460}
                                  value={miniPos.width}
                                  onChange={e =>
                                    setMiniPos(prev => ({ ...prev, width: Number(e.target.value) }))
                                  }
                                  className="h-1 w-12 accent-zinc-200"
                                />
                              </label>

                              <label className="flex items-center gap-1 text-[10px] text-zinc-400">
                                <span>透</span>
                                <input
                                  type="range"
                                  min={0}
                                  max={80}
                                  value={miniTransparency}
                                  onChange={e => setMiniTransparency(Number(e.target.value))}
                                  className="h-1 w-12 accent-zinc-200"
                                />
                              </label>

                              <button
                                type="button"
                                onClick={() => {
                                  setCleanMini(true);
                                  showToast('已隐藏小窗边框，双击小窗恢复');
                                }}
                                className="h-6 rounded px-1.5 text-[11px] text-zinc-400 hover:bg-[#191c24] hover:text-zinc-200"
                                title="隐藏小窗边框（双击小窗恢复）"
                              >
                                无框
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 若某一路被关闭视频，隐藏容器保持音频不断 */}
                  {(['a', 'b'] as const)
                    .filter(k => k !== mainKey && k !== miniKey)
                    .map(hiddenKey => (
                      <div key={hiddenKey} className="pointer-events-none fixed -left-[9999px] h-1 w-1 opacity-0">
                        {renderChannelVideo(hiddenKey, false)}
                      </div>
                    ))}
                </>
              )}
            </div>

            {/* 底部导播控制面板：时间轴对齐 + 双路混音 */}
            <div className="grid grid-cols-1 gap-4 bg-[#0b0c10] p-4 xl:grid-cols-[1.3fr_1fr]">
              {/* 时间轴对齐 */}
              <div className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-[#12141a] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
                    <span>时间轴对齐</span>
                    <span className="font-mono text-[11px] text-zinc-500">单调时钟锁相</span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs text-zinc-500">A 相对 B</span>
                    <span className="font-mono text-lg font-medium tabular-nums text-amber-400">
                      {offset > 0 ? `+${offset.toFixed(1)}s` : `${offset.toFixed(1)}s`}
                    </span>
                  </div>
                </div>

                <div>
                  <input
                    type="range"
                    min={-60}
                    max={60}
                    step={0.1}
                    value={offset}
                    onChange={e => updateOffset(Number(e.target.value))}
                    aria-label="A 相对 B 时间偏移"
                    className="h-1.5 w-full cursor-pointer accent-amber-400"
                  />
                  <div className="mt-1.5 flex justify-between font-mono text-[11px] text-zinc-500">
                    <span>-60s (B 更慢)</span>
                    <span>0.0s</span>
                    <span>+60s (A 更慢)</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[-1, -0.5, -0.1].map(step => (
                      <button
                        key={step}
                        type="button"
                        onClick={() => updateOffset(offset + step)}
                        className="h-8 rounded-md border border-white/[0.08] bg-[#191c24] px-2.5 font-mono text-xs text-zinc-200 hover:bg-[#212530] sm:h-7 sm:px-2"
                      >
                        {step}s
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        pauseLagRef.current = 0;
                        updateOffset(0);
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-300 hover:bg-[#212530] sm:h-7 sm:px-2"
                    >
                      <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
                      <span>归零</span>
                    </button>
                    {[0.1, 0.5, 1].map(step => (
                      <button
                        key={step}
                        type="button"
                        onClick={() => updateOffset(offset + step)}
                        className="h-8 rounded-md border border-white/[0.08] bg-[#191c24] px-2.5 font-mono text-xs text-zinc-200 hover:bg-[#212530] sm:h-7 sm:px-2"
                      >
                        +{step}s
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 text-xs text-zinc-400">
                    <span>基础缓冲</span>
                    <select
                      value={baseBuffer}
                      onChange={e => setBaseBuffer(Number(e.target.value) as 3 | 5 | 8)}
                      aria-label="基础缓冲"
                      className="no-mobile-zoom-guard h-8 rounded-md border border-white/[0.08] bg-[#191c24] px-2 font-mono text-xs text-zinc-200 focus:outline-none sm:h-7"
                    >
                      <option value={3}>3s</option>
                      <option value={5}>5s</option>
                      <option value={8}>8s</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* 双路独立混音与画面开关 */}
              <div className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-[#12141a] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
                    <Sliders className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
                    <span>双路混音与信号</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setMutedAll(m => !m)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-[#191c24] px-2 text-xs text-zinc-300 hover:bg-[#212530]"
                    >
                      {mutedAll ? (
                        <VolumeX className="h-3.5 w-3.5 text-red-400" strokeWidth={1.5} />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      )}
                      <span>总音 {mutedAll ? '静音' : `${mix.masterVolume}%`}</span>
                    </button>
                    {!iosDevice && (
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={mix.masterVolume}
                        onChange={e =>
                          setMix(prev => ({ ...prev, masterVolume: Number(e.target.value) }))
                        }
                        aria-label="总音量"
                        className="h-1 w-16 accent-amber-400"
                      />
                    )}
                  </div>
                </div>

                {/* Channel A & B mixer rows */}
                {(['a', 'b'] as const).map(key => {
                  const isA = key === 'a';
                  const resolved = isA ? resolvedA : resolvedB;
                  const roomRef = isA ? roomA : roomB;
                  const videoOn = isA ? mix.videoA : mix.videoB;
                  const audioOn = isA ? mix.audioA : mix.audioB;
                  const volume = isA ? mix.volumeA : mix.volumeB;
                  const qVal = isA ? mix.qualityA : mix.qualityB;

                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 py-2 sm:flex-nowrap sm:gap-2.5"
                    >
                      <span
                        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded font-mono text-[11px] font-semibold ${
                          isA
                            ? 'border border-[#5bb8f5]/30 bg-[#5bb8f5]/15 text-[#5bb8f5]'
                            : 'border border-amber-400/30 bg-amber-400/15 text-amber-400'
                        }`}
                      >
                        {key.toUpperCase()}
                      </span>

                      <div className="min-w-[120px] flex-1">
                        <div className="truncate text-xs font-medium text-zinc-100">
                          {resolved?.anchorName || roomRef?.anchorName || `未选择 ${key.toUpperCase()} 路`}
                        </div>
                        {resolved && resolved.qualities.length > 0 && (
                          <select
                            aria-label={`${key.toUpperCase()} 路画质`}
                            value={qVal}
                            onChange={e => {
                              const nextQ = Number(e.target.value);
                              setMix(prev =>
                                isA ? { ...prev, qualityA: nextQ } : { ...prev, qualityB: nextQ },
                              );
                              if (running) {
                                void handleConnect(
                                  undefined,
                                  undefined,
                                  isA ? nextQ : mix.qualityA,
                                  isA ? mix.qualityB : nextQ,
                                );
                              }
                            }}
                            className="no-mobile-zoom-guard mt-1 h-7 rounded bg-[#12141a] px-1.5 font-mono text-[11px] text-zinc-300 focus:outline-none sm:mt-0.5 sm:h-5 sm:px-1 sm:text-[10px] sm:text-zinc-400"
                          >
                            {resolved.qualities.map(q => (
                              <option key={q.value} value={q.value}>
                                {q.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {!iosDevice && (
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={volume}
                          onChange={e => {
                            const v = Number(e.target.value);
                            setMix(prev => (isA ? { ...prev, volumeA: v } : { ...prev, volumeB: v }));
                          }}
                          aria-label={`${key.toUpperCase()} 路音量`}
                          className="h-1 w-20 accent-zinc-200"
                        />
                      )}

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setMix(prev =>
                              isA ? { ...prev, videoA: !prev.videoA } : { ...prev, videoB: !prev.videoB },
                            )
                          }
                          title={`${key.toUpperCase()} 路画面开关`}
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-md border ${
                            videoOn
                              ? 'border-white/15 bg-[#212530] text-zinc-100'
                              : 'border-white/[0.06] bg-[#12141a] text-zinc-500'
                          }`}
                        >
                          {videoOn ? (
                            <Eye className="h-3.5 w-3.5" strokeWidth={1.5} />
                          ) : (
                            <EyeOff className="h-3.5 w-3.5" strokeWidth={1.5} />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setMix(prev =>
                              isA ? { ...prev, audioA: !prev.audioA } : { ...prev, audioB: !prev.audioB },
                            )
                          }
                          title={`${key.toUpperCase()} 路声音开关`}
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-md border ${
                            audioOn
                              ? 'border-white/15 bg-[#212530] text-zinc-100'
                              : 'border-white/[0.06] bg-[#12141a] text-zinc-500'
                          }`}
                        >
                          {audioOn ? (
                            <Volume2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          ) : (
                            <VolumeX className="h-3.5 w-3.5" strokeWidth={1.5} />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 右侧：双路合并实时弹幕栏 */}
          <aside className="flex h-[520px] flex-col bg-[#0b0c10] lg:h-[calc(100dvh-160px)]">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
              <span className="text-sm font-medium text-zinc-100">合并弹幕</span>
              <span className="font-mono text-[11px] text-[#4cc38a]">随播放轴同步出队</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.08] px-3 py-2">
              <button
                type="button"
                onClick={() => setMix(prev => ({ ...prev, chatA: !prev.chatA }))}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs ${
                  mix.chatA
                    ? 'border-[#5bb8f5]/40 bg-[#5bb8f5]/15 text-[#5bb8f5]'
                    : 'border-white/[0.08] bg-[#12141a] text-zinc-500'
                }`}
              >
                <span>A 弹幕</span>
              </button>
              <button
                type="button"
                onClick={() => setMix(prev => ({ ...prev, chatB: !prev.chatB }))}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs ${
                  mix.chatB
                    ? 'border-amber-400/40 bg-amber-400/15 text-amber-400'
                    : 'border-white/[0.08] bg-[#12141a] text-zinc-500'
                }`}
              >
                <span>B 弹幕</span>
              </button>
              <div className="ml-auto flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setMix(prev => ({ ...prev, showStageDanmaku: !prev.showStageDanmaku }))
                  }
                  className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs ${
                    mix.showStageDanmaku
                      ? 'border-white/15 bg-[#191c24] text-zinc-100'
                      : 'border-white/[0.08] bg-[#12141a] text-zinc-500'
                  }`}
                >
                  <MessageSquare className="h-3 w-3" strokeWidth={1.5} />
                  <span>画内</span>
                </button>
                <LiveDanmakuSettingsPopover
                  settings={danmakuSettings}
                  onChange={updateDanmakuSettings}
                  onReset={resetDanmakuSettings}
                  align="right"
                  compact
                />
              </div>
            </div>

            {/* 顶部双房 SC 倒计时置顶条（按金额降序） */}
            <LiveSuperchatPinnedBar
              items={activeSuperchats}
              showSourceBadge
              showPlatformBadge
            />

            {/* 弹幕流列表 */}
            <div
              ref={chatListRef}
              onScroll={e => {
                const el = e.currentTarget;
                if (el.clientHeight === 0) return;
                const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
                const prevTop = lastScrollTopRef.current;
                lastScrollTopRef.current = el.scrollTop;
                if (gap <= 24) {
                  stickToBottomRef.current = true;
                } else if (el.scrollTop < prevTop - 1) {
                  stickToBottomRef.current = false;
                }
              }}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              <div
                ref={chatContentRef}
                className="flex min-h-full flex-col gap-2 px-3 py-3 text-[13px] leading-5"
              >
              {chatRows.length === 0 ? (
                <div className="my-auto text-center text-xs text-zinc-500">
                  <div>A：{chatStatusA}</div>
                  <div className="mt-1">B：{chatStatusB}</div>
                </div>
              ) : (
                chatRows.map(row =>
                  row.type === 'superchat' ? (
                    <LiveSuperchatChatCard
                      key={row.key}
                      platform={row.platform}
                      source={row.source}
                      user={row.user}
                      text={row.text}
                      segments={row.segments}
                      price={row.price}
                      scLabel={row.scLabel}
                      scPriority={row.scPriority}
                      compact
                    />
                  ) : (
                    <div key={row.key} className="flex items-baseline gap-1.5 break-words">
                      <span
                        className={`inline-flex h-4 shrink-0 items-center rounded px-1 font-mono text-[10px] font-semibold ${
                          row.source === 'a'
                            ? 'bg-[#5bb8f5]/15 text-[#5bb8f5]'
                            : 'bg-amber-400/15 text-amber-400'
                        }`}
                      >
                        {row.source.toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <span className="mr-1.5 font-medium text-zinc-400">{row.user}</span>
                        <span style={{ color: row.color || '#eef0f5' }}>
                          <LiveDanmakuContent text={row.text} segments={row.segments} compact />
                        </span>
                        {row.count > 1 && (
                          <span className="ml-1.5 rounded border border-white/15 bg-[#191c24] px-1 font-mono text-[10px] text-zinc-300">
                            ×{row.count}
                          </span>
                        )}
                      </div>
                    </div>
                  ),
                )
              )}
              </div>
            </div>

            {/* 弹幕微调与关键词屏蔽 */}
            <div className="space-y-2 border-t border-white/[0.08] p-3">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>弹幕延迟微调</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={-10}
                    max={30}
                    step={0.5}
                    value={chatOffset}
                    onChange={e => setChatOffset(clamp(Number(e.target.value) || 0, -10, 30))}
                    className="h-6 w-14 rounded border border-white/[0.08] bg-[#12141a] px-1.5 text-right font-mono text-xs text-zinc-100 focus:outline-none"
                  />
                  <span className="font-mono text-[11px] text-zinc-500">s</span>
                </div>
              </div>

              <form
                onSubmit={e => {
                  e.preventDefault();
                  const w = blockWord.trim();
                  if (!w || blockedWords.includes(w)) return;
                  setBlockedWords(prev => [...prev, w].slice(0, 30));
                  setBlockWord('');
                }}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  value={blockWord}
                  onChange={e => setBlockWord(e.target.value)}
                  placeholder="添加屏蔽关键词"
                  className="h-7 flex-1 rounded-md border border-white/[0.08] bg-[#12141a] px-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="h-7 rounded-md border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-300 hover:bg-[#212530]"
                >
                  屏蔽
                </button>
              </form>

              {blockedWords.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {blockedWords.map(w => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setBlockedWords(prev => prev.filter(x => x !== w))}
                      className="inline-flex items-center gap-1 rounded border border-white/10 bg-[#191c24] px-1.5 py-0.5 text-[11px] text-zinc-300 hover:text-red-300"
                    >
                      <span>{w}</span>
                      <X className="h-2.5 w-2.5" strokeWidth={1.5} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>

      {/* 保存组合弹窗 */}
      {saveModalOpen && (
        <div className="pv-live-modal fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-sm rounded-xl border border-white/12 bg-[#12141a] p-5">
            <h2 className="text-sm font-medium text-zinc-100">收藏双房组合预设</h2>
            <p className="mt-1 text-xs text-zinc-400">
              将保存当前 A/B 房间、时间偏移（{offset > 0 ? `+${offset}s` : `${offset}s`}）、音量与小窗裁切位置。
            </p>
            <form
              onSubmit={e => {
                e.preventDefault();
                if (!presetName.trim()) return;
                savePresetMut.mutate(presetName.trim());
              }}
              className="mt-4 space-y-3"
            >
              <input
                type="text"
                autoFocus
                value={presetName}
                onChange={e => setPresetName(e.target.value)}
                placeholder="例如：姿态二路 + LPL 官方"
                className="h-9 w-full rounded-lg border border-white/12 bg-[#191c24] px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSaveModalOpen(false)}
                  className="h-8 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs text-zinc-300"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savePresetMut.isPending}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-medium text-[#0b0c10] hover:bg-amber-300 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>保存</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {toast && (
        <div className="safe-toast-play fixed left-1/2 z-50 -translate-x-1/2 rounded-lg border border-white/15 bg-[#191c24] px-3.5 py-2 text-xs text-zinc-100 shadow-lg">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
