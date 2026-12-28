import { isPreview } from '../lib/preview';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlignJustify,
  ArrowDown,
  ArrowLeft,
  Bookmark,
  Check,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  Copy,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  MessageSquareOff,
  Minimize2,
  Monitor,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { IptvWatchSidebar } from '../components/live/IptvWatchSidebar';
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
import { LivePlayer, type LivePlayerHandle } from '../components/live/LivePlayer';
import { LiveShell } from '../components/live/LiveShell';
import { PipMiniHud, PipStagePlaceholder } from '../components/PipMiniHud';
import { proxyImageUrl } from '../lib/api';
import { copyTextToClipboard, isIosDevice, isMobileDevice } from '../lib/mobile';
import { liveApi, subscribeLiveDanmaku } from '../lib/liveApi';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import {
  addRoomToMultiSlots,
  assignDualSlot,
  formatOnlineCount,
  PLATFORM_META,
  type LiveDanmakuEvent,
  type LiveFavoriteItem,
  type LivePlatform,
  type LiveRoomCard,
  type WebLivePlatform,
} from '../lib/liveTypes';
import { useDanmakuPip } from '../lib/useDanmakuPip';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useMobileLandscapeFullscreen } from '../lib/useMobileLandscapeFullscreen';
import { LiveChatBuffer, type LiveChatRow } from '../lib/liveChatBuffer';
import { isTvShell } from '../lib/tvRemote';

const CHAT_USER_PALETTE = [
  '#67c2ff',
  '#f5b841',
  '#a78bfa',
  '#34d399',
  '#fb7185',
  '#38bdf8',
  '#fbbf24',
  '#f472b6',
];

function hashUserColor(name?: string): string {
  if (!name) return '#939bb0';
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return CHAT_USER_PALETTE[h % CHAT_USER_PALETTE.length];
}

function formatChatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function normalizeChatTextColor(raw?: string): string {
  if (!raw) return '#ebeff7';
  const trimmed = raw.trim();
  const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!hex) return trimmed || '#ebeff7';
  const body = hex[1];
  const r = parseInt(body.length === 3 ? body[0] + body[0] : body.slice(0, 2), 16);
  const g = parseInt(body.length === 3 ? body[1] + body[1] : body.slice(2, 4), 16);
  const b = parseInt(body.length === 3 ? body[2] + body[2] : body.slice(4, 6), 16);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (lum < 70) return '#ebeff7';
  return trimmed;
}

const ChatMessageRow = memo(function ChatMessageRow({
  m, compactChat, showTimestamps, setChatFilter, setBlockedUsers, showToast,
}: {
  m: LiveDanmakuEvent;
  compactChat: boolean;
  showTimestamps: boolean;
  setChatFilter: (name: string) => void;
  setBlockedUsers: Dispatch<SetStateAction<string[]>>;
  showToast: (message: string) => void;
}) {
  if (m.type === 'superchat') {
    return (
      <LiveSuperchatChatCard
        platform={m.platform}
        user={m.user}
        text={m.text}
        segments={m.segments}
        price={m.price}
        scLabel={m.scLabel}
        scPriority={m.scPriority}
        compact={compactChat}
      />
    );
  }
  const uColor = hashUserColor(m.user);
  return (
    <div
      className={`group/msg relative break-words rounded-md transition-colors hover:bg-white/[0.045] ${
        compactChat
          ? 'px-2 py-0.5 text-[12px] leading-[1.42]'
          : 'px-2 py-1 text-[12.5px] leading-[1.52]'
      }`}
    >
      {showTimestamps && (
        <span className="mr-1.5 font-mono text-[10px] tabular-nums text-zinc-500">
          {formatChatTime(m.receivedAt)}
        </span>
      )}
      <span
        className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-[1px] opacity-85"
        style={{ backgroundColor: uColor }}
      />
      {m.user && (
        <>
          <button
            type="button"
            onClick={() => setChatFilter(m.user || '')}
            title={`点击只看 ${m.user}`}
            className="mr-1 font-semibold hover:underline"
            style={{ color: uColor }}
          >
            {m.user}
          </button>
          <span className="mr-1.5 text-zinc-600">:</span>
        </>
      )}
      <span style={{ color: normalizeChatTextColor(m.color) }}>
        <LiveDanmakuContent
          text={m.text}
          segments={m.segments}
          compact={compactChat}
        />
      </span>

      {m.user && (
        <span className="absolute right-1 top-0.5 hidden items-center gap-0.5 rounded-md border border-white/12 bg-[#10121a]/95 px-1 py-0.5 shadow-md group-hover/msg:inline-flex">
          <button
            type="button"
            onClick={() => {
              setChatFilter(m.user || '');
              showToast(`已筛选用户：${m.user}`);
            }}
            className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-300 hover:bg-white/10 hover:text-white"
          >
            只看
          </button>
          <button
            type="button"
            onClick={() => {
              const uname = m.user!;
              setBlockedUsers(prev =>
                prev.includes(uname) ? prev : [...prev, uname],
              );
              showToast(`已屏蔽 ${uname} 的弹幕`);
            }}
            className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-400 hover:bg-white/10 hover:text-rose-300"
          >
            屏蔽
          </button>
        </span>
      )}
    </div>
  );
});

export function LiveWatchPage() {
  const { platform: rawPlatform = 'bilibili', roomId: rawRoomId = '' } = useParams();
  const platform = rawPlatform as LivePlatform;
  const roomId = decodeURIComponent(rawRoomId);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const previewRoom = (location.state as { previewRoom?: LiveRoomCard } | null)?.previewRoom;

  const returnToList = () => {
    if (isPreview && location.state?.fromLobby && window.history.state?.idx > 0) navigate(-1);
    else navigate(platform === 'iptv' ? '/live/iptv' : '/live');
  };

  const playerRef = useRef<LivePlayerHandle | null>(null);
  const danmakuOverlayRef = useRef<LiveDanmakuOverlayHandle | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const liveMediaSlotRef = useRef<HTMLDivElement | null>(null);
  const liveMediaHostRef = useRef<HTMLDivElement | null>(null);
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const chatContentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const hudPopRootRef = useRef<HTMLDivElement | null>(null);
  const hudHideTimerRef = useRef<number | null>(null);

  const [quality, setQuality] = useState<number | undefined>(undefined);
  const [line, setLine] = useState<string>('');
  const [sourceIdx, setSourceIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(85);
  const [playerState, setPlayerState] = useState<'loading' | 'playing' | 'error' | 'idle'>('idle');
  const [latencySec, setLatencySec] = useState<number | null>(null);
  const [reloading, setReloading] = useState(false);

  const [theaterMode, setTheaterMode] = useState(false);
  const [webFsChatOpen, setWebFsChatOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [activePopover, setActivePopover] = useState<'quality' | 'line' | null>(null);
  const [dmPopoverOpen, setDmPopoverOpen] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);

  const [showStageDanmaku, setShowStageDanmaku] = useState(true);
  const {
    settings: danmakuSettings,
    updateSettings: updateDanmakuSettings,
    resetSettings: resetDanmakuSettings,
  } = useLiveDanmakuSettings();

  const [danmakuStatus, setDanmakuStatus] = useState('未连接');
  const [chat] = useState(() => new LiveChatBuffer());
  const [messages, setMessages] = useState<LiveChatRow[]>([]);
  const pendingUnreadRef = useRef(0);
  const [activeSuperchats, setActiveSuperchats] = useState<ActiveSuperchatItem[]>([]);
  const [chatFilter, setChatFilter] = useState('');
  const [onlySc, setOnlySc] = useState(false);
  const [scrollLocked, setScrollLocked] = useState(false);
  const [showTimestamps, setShowTimestamps] = useState(false);
  const [compactChat, setCompactChat] = useState(false);
  const [blockedUsers, setBlockedUsers] = useState<string[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [danmakuRate, setDanmakuRate] = useState(0);
  const scrollLockedRef = useRef(scrollLocked);
  scrollLockedRef.current = scrollLocked;
  const showStageScRef = useRef(danmakuSettings.showStageSc);
  showStageScRef.current = danmakuSettings.showStageSc;

  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(curr => (curr === msg ? null : curr)), 2200);
  }, []);

  const {
    data: resolved,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['live', 'resolve', platform, roomId, quality, line],
    queryFn: () => liveApi.resolveRoom(platform, roomId, quality, line || undefined),
    enabled: Boolean(platform && roomId),
    staleTime: 10_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const cachedLiveFavs = readSwrCache<{ items: LiveFavoriteItem[] }>('live:favorites');
  const { data: favData } = useQuery({
    queryKey: ['live', 'favorites'],
    queryFn: wrapSwrQuery('live:favorites', () => liveApi.getFavorites(false)),
    staleTime: 30_000,
    initialData: cachedLiveFavs?.data,
    initialDataUpdatedAt: cachedLiveFavs?.savedAt,
  });

  const displayAnchorName = resolved?.anchorName || previewRoom?.anchorName || roomId;
  const displayAvatar = resolved?.avatar || previewRoom?.avatar || '';
  const displayTitle = resolved?.title || previewRoom?.title || '';
  const displayIsLive = resolved?.isLive ?? previewRoom?.isLive ?? false;
  const displayOnline = resolved?.online ?? previewRoom?.online ?? 0;

  const favId = `${platform}:${resolved?.roomId || roomId}`;
  const isFav = useMemo(
    () => (favData?.items ?? []).some(f => f.id === favId),
    [favData?.items, favId],
  );

  useDocumentTitle(
    displayAnchorName && displayAnchorName !== roomId ? `${displayAnchorName} · 直播` : '直播间',
  );

  const toggleFavMut = useMutation({
    mutationFn: async () => {
      if (isFav) {
        await liveApi.removeFavorite(favId);
        return false;
      }
      await liveApi.addFavorite({
        platform,
        roomId: resolved?.roomId || roomId,
        anchorName: resolved?.anchorName || roomId,
        avatar: resolved?.avatar || '',
        title: resolved?.title || '',
      });
      return true;
    },
    onSuccess: added => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'favorites'] });
      showToast(added ? '已收藏该主播' : '已取消收藏');
    },
  });

  const flushChat = useCallback(() => {
    if (document.hidden || !chatListRef.current) return;
    const unread = pendingUnreadRef.current;
    pendingUnreadRef.current = 0;
    setMessages(chat.snapshot());
    if (unread && (scrollLockedRef.current || !stickToBottomRef.current)) {
      setUnreadCount(c => c + unread);
    }
  }, [chat]);

  const clearChat = useCallback(() => {
    stickToBottomRef.current = true;
    lastScrollTopRef.current = 0;
    pendingUnreadRef.current = 0;
    chat.clear();
    setMessages([]);
    setActiveSuperchats([]);
    setUnreadCount(0);
  }, [chat]);

  // Subscribe live danmaku via SSE
  useEffect(() => {
    clearChat();
    chat.reset();
    setScrollLocked(false);
    scrollLockedRef.current = false;
    setDanmakuRate(0);
    danmakuOverlayRef.current?.clear();

    if (
      platform !== 'bilibili' &&
      platform !== 'huya' &&
      platform !== 'douyu' &&
      platform !== 'douyin'
    ) {
      setDanmakuStatus('该来源无弹幕');
      return;
    }
    const targetRoomId = resolved?.roomId || roomId;
    if (!targetRoomId) return;

    let timer: number | undefined;
    document.addEventListener('visibilitychange', flushChat);
    const unsub = subscribeLiveDanmaku(platform as WebLivePlatform, targetRoomId, ev => {
      if (ev.type === 'status') {
        setDanmakuStatus(ev.text);
        return;
      }
      if (ev.type === 'superchat_delete') {
        if (ev.deleteIds?.length) {
          setActiveSuperchats(prev =>
            removeSuperchatsByIds(prev, ev.platform, ev.roomId, ev.deleteIds!),
          );
        }
        return;
      }
      const now = Date.now();
      if (ev.type === 'superchat') {
        const scItem = toActiveSuperchatItem(ev);
        setActiveSuperchats(prev => upsertSuperchatList(prev, scItem, now));
      }
      chat.push(ev, now);
      if (scrollLockedRef.current || !stickToBottomRef.current) pendingUnreadRef.current++;
      // 画内弹幕仍即时入队。聊天区最多每 80ms 提交一次，隐藏或收起时只维护最近 260 行。
      if (timer === undefined && !document.hidden && chatListRef.current) {
        timer = window.setTimeout(() => {
          timer = undefined;
          flushChat();
        }, 80);
      }
      // 开启画内停留 SC 卡片时，SC 在左下角稳定停留，不重复作为滚动弹幕飘过
      if (ev.type !== 'superchat' || !showStageScRef.current) {
        danmakuOverlayRef.current?.push({
          text: ev.text,
          segments: ev.segments,
          color: ev.color,
          isSuperchat: ev.type === 'superchat',
          price: ev.price,
        });
      }
    });

    return () => {
      unsub();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', flushChat);
    };
  }, [platform, resolved?.roomId, roomId, chat, clearChat, flushChat]);

  // Periodically compute danmaku rate (messages in last 60s) & live edge latency
  useEffect(() => {
    const timer = window.setInterval(() => {
      setDanmakuRate(chat.rate(Date.now()));

      const video = playerRef.current?.getVideo();
      const ranges = playerRef.current?.getBufferedRanges() ?? [];
      if (video && ranges.length > 0 && !video.paused) {
        const edge = ranges[ranges.length - 1][1];
        const lag = Math.max(0, edge - video.currentTime);
        setLatencySec(Number.isFinite(lag) ? lag : null);
      } else {
        setLatencySec(null);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [chat]);

  const scrollToBottomInstant = useCallback(() => {
    const el = chatListRef.current;
    if (!el || el.clientHeight === 0) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  // Close quality/line popover or mobile sheet on outside pointerdown / Escape
  useEffect(() => {
    if (!activePopover && !mobileSheetOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (activePopover && hudPopRootRef.current && !hudPopRootRef.current.contains(e.target as Node)) {
        setActivePopover(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePopover(null);
        setMobileSheetOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [activePopover, mobileSheetOpen]);

  // Track fullscreen state
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, []);

  const pinnedHud =
    paused ||
    playerState !== 'playing' ||
    activePopover !== null ||
    dmPopoverOpen ||
    mobileSheetOpen ||
    Boolean(error) ||
    Boolean(resolved && !resolved.isLive);

  const revealHud = useCallback(
    (autoHideMs = 2800) => {
      setHudVisible(true);
      if (hudHideTimerRef.current !== null) {
        window.clearTimeout(hudHideTimerRef.current);
        hudHideTimerRef.current = null;
      }
      if (!pinnedHud) {
        hudHideTimerRef.current = window.setTimeout(() => {
          setHudVisible(false);
          hudHideTimerRef.current = null;
        }, autoHideMs);
      }
    },
    [pinnedHud],
  );

  useEffect(() => {
    if (pinnedHud) {
      setHudVisible(true);
      if (hudHideTimerRef.current !== null) {
        window.clearTimeout(hudHideTimerRef.current);
        hudHideTimerRef.current = null;
      }
    } else {
      revealHud(2600);
    }
    return () => {
      if (hudHideTimerRef.current !== null) {
        window.clearTimeout(hudHideTimerRef.current);
        hudHideTimerRef.current = null;
      }
    };
  }, [pinnedHud, revealHud]);

  const webFs = useMobileLandscapeFullscreen({
    onEnter: () => {
      setMobileSheetOpen(false);
      revealHud(3600);
    },
    onExit: () => revealHud(2600),
  });
  const isWebFullscreen = webFs.active && !isFullscreen;
  const isAnyFullscreen = isFullscreen || webFs.active;
  const showWebFsChat = isWebFullscreen && !webFs.isRotated && webFsChatOpen;
  const chatPanelMounted = (!theaterMode || showWebFsChat) && platform !== 'iptv';

  useEffect(() => {
    if (chatPanelMounted) flushChat();
  }, [chatPanelMounted, flushChat]);

  // Keep chat list pinned to bottom synchronously on new messages / layout changes
  useLayoutEffect(() => {
    if (!chatPanelMounted) return;
    const el = chatListRef.current;
    if (!el || el.clientHeight === 0) return;
    if (!scrollLocked && stickToBottomRef.current) {
      scrollToBottomInstant();
      setUnreadCount(0);
    } else {
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (gap <= 24) {
        stickToBottomRef.current = true;
        if (!scrollLocked) setUnreadCount(0);
      }
      lastScrollTopRef.current = el.scrollTop;
    }
  }, [
    chatPanelMounted,
    messages,
    scrollLocked,
    chatFilter,
    onlySc,
    blockedUsers,
    compactChat,
    showTimestamps,
    scrollToBottomInstant,
  ]);

  // Keep pinned when container or content resizes (pinned SC bar, images, window resize)
  useEffect(() => {
    if (!chatPanelMounted || typeof ResizeObserver === 'undefined') return;
    const listEl = chatListRef.current;
    const contentEl = chatContentRef.current;
    if (!listEl) return;
    const ro = new ResizeObserver(() => {
      if (listEl.clientHeight === 0) return;
      if (!scrollLockedRef.current && stickToBottomRef.current) {
        scrollToBottomInstant();
      } else {
        lastScrollTopRef.current = listEl.scrollTop;
      }
    });
    ro.observe(listEl);
    if (contentEl) ro.observe(contentEl);
    return () => ro.disconnect();
  }, [chatPanelMounted, scrollToBottomInstant]);
  const effectiveStageStyle = useMemo<CSSProperties | undefined>(() => {
    if (!isWebFullscreen) return undefined;
    if (webFs.isRotated) return webFs.stageStyle;
    return {
      ...webFs.stageStyle,
      ...(showWebFsChat
        ? {
            right: '344px',
            width: 'calc(100vw - 344px)',
          }
        : {}),
      transition:
        'width 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out',
    };
  }, [isWebFullscreen, showWebFsChat, webFs.isRotated, webFs.stageStyle]);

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

  const handleFullscreen = useCallback(() => {
    const el = stageContainerRef.current;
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
    // 移动端统一使用带弹幕与水平重力感应旋转的网页模拟横屏全屏，不调起原生播放器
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
  }, [webFs]);

  const {
    isPip,
    pipMode,
    canPip,
    pipWindow,
    pipHudContainer,
    togglePip: rawTogglePip,
    exitPip,
  } = useDanmakuPip({
    mediaHostRef: liveMediaHostRef,
    mediaSlotRef: liveMediaSlotRef,
    getVideo: () => playerRef.current?.getVideo() ?? null,
    getDanmakuCanvas: () => danmakuOverlayRef.current?.getCanvas() ?? null,
    onCompositeTick: now => danmakuOverlayRef.current?.stepFrame(now),
    onRemotePlay: () => setPaused(false),
    onRemotePause: () => setPaused(true),
    title: resolved?.anchorName
      ? `${resolved.anchorName} · ${(PLATFORM_META[platform] || PLATFORM_META.direct).name}`
      : undefined,
    onNotice: msg => showToast(msg),
  });

  const handleTogglePip = useCallback(() => {
    if (!isPip && webFs.active) {
      webFs.exit();
    }
    void rawTogglePip();
  }, [isPip, rawTogglePip, webFs]);

  const handleRefreshStream = useCallback(() => {
    setReloading(true);
    setPaused(false);
    playerRef.current?.reload();
    void refetch().finally(() => {
      window.setTimeout(() => setReloading(false), 500);
    });
    showToast('已刷新直播流并对齐最新画面');
  }, [refetch, showToast]);

  // Keyboard shortcuts on desktop (ignored while typing in inputs)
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
      const key = e.key.toLowerCase();
      if (key === ' ') {
        e.preventDefault();
        setPaused(p => !p);
        revealHud();
      } else if (key === 'm') {
        setMuted(m => !m);
        revealHud();
      } else if (key === 'f') {
        handleFullscreen();
      } else if (key === 'w') {
        if (!isPip) handleWebFullscreen();
      } else if (key === 't') {
        if (isWebFullscreen && !webFs.isRotated) {
          setWebFsChatOpen(v => !v);
        } else {
          setTheaterMode(v => !v);
        }
      } else if (key === 'd') {
        setShowStageDanmaku(v => !v);
        revealHud();
      } else if (key === 'p' && canPip) {
        e.preventDefault();
        void handleTogglePip();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canPip,
    handleFullscreen,
    handleTogglePip,
    handleWebFullscreen,
    isPip,
    isWebFullscreen,
    revealHud,
    webFs.isRotated,
  ]);

  const meta = PLATFORM_META[platform] || PLATFORM_META.direct;
  const currentRef = {
    platform,
    roomId: resolved?.roomId || roomId,
    anchorName: resolved?.anchorName || roomId,
    avatar: resolved?.avatar || '',
    title: resolved?.title || '',
  };

  const iosDevice = isIosDevice();

  const activeSource = resolved?.sources?.[sourceIdx] ?? resolved?.sources?.[0];
  const currentQualityValue = quality ?? resolved?.requestedQuality;
  const currentQualityLabel = useMemo(() => {
    if (!resolved?.qualities?.length) return '';
    return (
      resolved.qualities.find(q => q.value === currentQualityValue)?.label ||
      resolved.qualities[0]?.label ||
      ''
    );
  }, [resolved?.qualities, currentQualityValue]);

  const currentLineValue =
    platform === 'douyu' ? line || resolved?.line || '' : String(sourceIdx);
  const currentLineLabel = useMemo(() => {
    if (!resolved?.lines?.length) return '';
    return (
      resolved.lines.find(l => l.value === currentLineValue)?.label ||
      resolved.lines[0]?.label ||
      ''
    );
  }, [resolved?.lines, currentLineValue]);

  const blockedSet = useMemo(() => new Set(blockedUsers), [blockedUsers]);

  const visibleMessages = useMemo(() => {
    const kw = chatFilter.trim().toLowerCase();
    if (!blockedSet.size && !onlySc && !kw) return messages;
    return messages.filter(({ event: m }) => {
      if (m.user && blockedSet.has(m.user)) return false;
      if (onlySc && m.type !== 'superchat') return false;
      if (kw) {
        const hay = `${m.user || ''} ${m.text || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [messages, blockedSet, onlySc, chatFilter]);

  const danmakuConnected = danmakuStatus.includes('已连接');
  const effectiveHudVisible = hudVisible || pinnedHud;

  const jumpToBottom = useCallback(() => {
    stickToBottomRef.current = true;
    pendingUnreadRef.current = 0;
    scrollLockedRef.current = false;
    setScrollLocked(false);
    setUnreadCount(0);
    scrollToBottomInstant();
  }, [scrollToBottomInstant]);

  return (
    <LiveShell
      fullBleed
      hideSubbarOnMobile
      leftSlot={
        <button
          type="button"
          onClick={returnToList}
          title={platform === 'iptv' ? '返回 IPTV 频道页' : '返回直播大厅'}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#171a24] px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/15 hover:bg-[#202433] hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>返回</span>
        </button>
      }
      rightSlot={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              addRoomToMultiSlots(currentRef);
              navigate('/live/multi');
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#171a24] px-2.5 text-xs text-zinc-200 transition-colors hover:border-white/15 hover:bg-[#202433]"
          >
            <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span className="hidden sm:inline">加入多屏</span>
          </button>
          <button
            type="button"
            onClick={() => {
              assignDualSlot(platform === 'iptv' ? 'b' : 'a', currentRef);
              navigate('/live/studio');
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#171a24] px-2.5 text-xs text-[#67c2ff] transition-colors hover:border-white/15 hover:bg-[#202433]"
            title={
              platform === 'iptv'
                ? '作为 B 路高清主画面进入双房合并'
                : '作为 A 路进入双房合并'
            }
          >
            <PictureInPicture2 className="h-3.5 w-3.5" strokeWidth={1.6} />
            <span className="hidden sm:inline">双房合并</span>
          </button>
          <button
            type="button"
            onClick={() => toggleFavMut.mutate()}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
              isFav
                ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                : 'border-white/[0.08] bg-[#171a24] text-zinc-200 hover:border-white/15 hover:bg-[#202433]'
            }`}
          >
            <Bookmark
              className="h-3.5 w-3.5"
              strokeWidth={1.6}
              fill={isFav ? 'currentColor' : 'none'}
            />
            <span>{isFav ? '已收藏' : '收藏'}</span>
          </button>
        </div>
      }
    >
      <div
        className={`pv-room-view mx-auto flex h-[100dvh] max-w-[1680px] flex-col overflow-hidden bg-[#08090c] sm:h-auto sm:overflow-visible lg:grid lg:h-[calc(100dvh-108px)] lg:min-h-[540px] lg:overflow-hidden ${
          theaterMode ? 'lg:grid-cols-1' : 'lg:grid-cols-[minmax(0,1fr)_344px]'
        }`}
      >
        {/* 左侧：一屏完整视频舞台（含悬浮磨砂播控 HUD） + 紧凑主播信息条 */}
        <section
          className={`flex shrink-0 flex-col bg-[#050608] lg:min-h-0 lg:min-w-0 lg:shrink ${
            theaterMode ? '' : 'border-b border-white/[0.08] lg:border-b-0 lg:border-r'
          }`}
        >
          {/* 手机竖屏顶部状态栏纯黑安全区（与沉浸式视频无缝衔接，杜绝刘海/灵动岛遮挡） */}
          {!isAnyFullscreen && (
            <div aria-hidden="true" className="safe-top shrink-0 bg-[#050608] sm:hidden" />
          )}

          {/* 直播模拟横屏全屏沉浸黑幕 */}
          {webFs.active && !isFullscreen && (
            <div
              aria-hidden="true"
              className={`fixed inset-0 z-[58] bg-black transition-opacity duration-200 ${
                webFs.entered && !webFs.leaving ? 'opacity-100' : 'opacity-0'
              }`}
            />
          )}

          {/* 直播画布舞台：手机竖屏锁定顶部 16:9，桌面端 flex-1 铺满视口剩余高度；全屏态丝滑旋转铺满 */}
          <div
            ref={stageContainerRef}
            tabIndex={isTvShell() ? 0 : undefined}
            data-tv-player={isTvShell() ? 'live' : undefined}
            data-tv-default={isTvShell() ? '' : undefined}
            onFocus={isTvShell() ? () => revealHud(3200) : undefined}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || !isTvShell() || event.key !== 'Enter') return;
              event.preventDefault();
              if (!event.repeat) setPaused(p => !p);
              revealHud(3200);
            }}
            style={effectiveStageStyle}
            onMouseMove={() => revealHud(2800)}
            onMouseLeave={() => {
              if (!pinnedHud) setHudVisible(false);
            }}
            onClick={e => {
              const target = e.target as HTMLElement;
              if (target.closest('[data-hud-interactive="true"]')) return;
              if (isMobileDevice()) {
                if (hudVisible && !pinnedHud) setHudVisible(false);
                else revealHud(3600);
              } else {
                revealHud(2800);
              }
            }}
            onDoubleClick={e => {
              const target = e.target as HTMLElement;
              if (target.closest('[data-hud-interactive="true"]')) return;
              if (isWebFullscreen) {
                webFs.exit();
                return;
              }
              handleFullscreen();
            }}
            className={
              webFs.active && !isFullscreen
                ? 'group overflow-hidden bg-[#050608] select-none'
                : 'cb-live-stage group relative aspect-video w-full shrink-0 overflow-hidden bg-[#050608] sm:sticky sm:top-[calc(3.75rem+max(env(safe-area-inset-top),var(--cb-safe-top-fallback,0px)))] sm:z-20 lg:relative lg:top-0 lg:aspect-auto lg:min-h-0 lg:flex-1'
            }
          >
            {/* 持久化媒体层容器（供 Document PiP 零断流搬移至置顶小窗，直播流与弹幕层不断连） */}
            <div ref={liveMediaSlotRef} className="absolute inset-0">
              <div ref={liveMediaHostRef} className="relative h-full w-full overflow-hidden">
                {!error && !(resolved && !resolved.isLive) && (
                  <LivePlayer
                    ref={playerRef}
                    sources={resolved?.sources ?? []}
                    activeSourceIndex={sourceIdx}
                    muted={muted}
                    volume={volume / 100}
                    paused={paused}
                    autoFallbackTimeoutMs={platform === 'iptv' ? 8000 : 0}
                    label={resolved?.anchorName}
                    onStateChange={state => setPlayerState(state)}
                    onActiveSourceChange={idx => setSourceIdx(idx)}
                    onRequestRefreshSources={() => void refetch()}
                  />
                )}

                {/* Canvas 高清防重叠画内弹幕层 */}
                <LiveDanmakuOverlay
                  ref={danmakuOverlayRef}
                  enabled={showStageDanmaku}
                  settings={danmakuSettings}
                  topPadding={44}
                  pipActive={isPip}
                  pipWindow={pipWindow}
                />

                {/* 左下角防遮挡 SC 停留卡片（最多 2 条 + 金额降序 + 折叠条 + 一键缩气泡） */}
                <LiveSuperchatOverlay
                  items={activeSuperchats}
                  enabled={showStageDanmaku && danmakuSettings.showStageSc}
                  maxVisible={2}
                  bottomOffsetClass={effectiveHudVisible ? 'bottom-16' : 'bottom-3'}
                  blockedUsers={blockedSet}
                />
              </div>
            </div>

            {error && (
              <div className="absolute inset-0 z-20 flex h-full flex-col items-center justify-center gap-3 bg-[#050608] px-6 pt-4 pb-12 text-center sm:pb-10">
                <p className="text-sm text-red-400">
                  {error instanceof Error ? error.message : '直播间解析失败'}
                </p>
                <button
                  type="button"
                  data-hud-interactive="true"
                  onClick={() => void refetch()}
                  className="h-8 rounded-lg border border-white/10 bg-[#171a24] px-3.5 text-xs text-zinc-200 hover:bg-[#202433]"
                >
                  重试解析
                </button>
              </div>
            )}

            {!error && resolved && !resolved.isLive && (
              <div className="absolute inset-0 z-20 flex h-full flex-col items-center justify-center gap-2 bg-[#050608] px-6 pt-4 pb-12 text-center sm:pb-10">
                <p className="text-sm font-medium text-zinc-200">主播当前未开播</p>
                <p className="text-xs text-zinc-500">
                  可先收藏该主播，开播后会在大厅「收藏主播」栏自动亮起绿点
                </p>
              </div>
            )}

            {/* Document PiP 开启时在主窗口展示置顶小窗占位引导 */}
            {pipMode === 'document' && (
              <PipStagePlaceholder
                danmakuEnabled={showStageDanmaku}
                onReturnToMain={() => void exitPip()}
              />
            )}

            {/* Document PiP / CineBox Desktop 原生置顶小窗内的精简直播播控 */}
            {(pipMode === 'document' || pipMode === 'desktop-mini') &&
              pipHudContainer &&
              createPortal(
                <PipMiniHud
                  kind="live"
                  title={resolved?.anchorName ? `${resolved.anchorName} · ${meta.name}` : meta.name}
                  paused={paused}
                  muted={muted}
                  volume={volume / 100}
                  danmakuEnabled={showStageDanmaku}
                  pipWindow={pipWindow}
                  desktopMini={pipMode === 'desktop-mini'}
                  isLive={Boolean(resolved?.isLive)}
                  reloading={reloading}
                  onTogglePlay={() => setPaused(p => !p)}
                  onToggleMute={() => setMuted(m => !m)}
                  onVolumeChange={v01 => {
                    const pct = Math.round(v01 * 100);
                    setVolume(pct);
                    if (pct > 0 && muted) setMuted(false);
                    if (pct === 0 && !muted) setMuted(true);
                  }}
                  onToggleDanmaku={() => setShowStageDanmaku(v => !v)}
                  onRefreshStream={handleRefreshStream}
                  onExitPip={() => void exitPip()}
                />,
                pipHudContainer,
              )}

            {/* 顶部轻浮状态条（随 HUD 显隐，移动端/全屏态提供左上角返回，剧场模式提供一键展开弹幕栏） */}
            <div
              style={webFs.active && !isFullscreen ? webFs.safePaddingStyle.topBar : undefined}
              className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/75 via-black/25 to-transparent pb-5 transition-opacity duration-200 sm:pb-6 ${
                webFs.active && !isFullscreen ? '' : 'px-2.5 pt-2 sm:px-4 sm:pt-3'
              } ${effectiveHudVisible ? 'opacity-100' : 'opacity-0'}`}
            >
              <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  data-hud-interactive="true"
                  onClick={() => {
                    if (isWebFullscreen) {
                      webFs.exit();
                    } else if (isFullscreen) {
                      handleFullscreen();
                    } else {
                      returnToList();
                    }
                  }}
                  aria-label={
                    isAnyFullscreen
                      ? isWebFullscreen
                        ? '退出窗口内全屏'
                        : '退出全屏'
                      : platform === 'iptv'
                        ? '返回 IPTV 频道页'
                        : '返回直播大厅'
                  }
                  className={`h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/12 bg-[#0a0c10]/65 text-zinc-100 backdrop-blur-md transition-colors hover:bg-white/15 ${
                    isAnyFullscreen ? 'inline-flex' : 'inline-flex md:hidden'
                  } ${effectiveHudVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}
                >
                  <ArrowLeft className="h-4 w-4" strokeWidth={2} />
                </button>
                <div className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-white/12 bg-[#0a0c10]/65 px-2 py-0.5 text-[10.5px] text-zinc-100 backdrop-blur-md sm:gap-2 sm:px-2.5 sm:py-1 sm:text-[11px]">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    resolved?.isLive
                      ? 'bg-red-500 shadow-[0_0_0_3px_rgba(239,68,68,0.28)]'
                      : 'bg-zinc-500'
                  }`}
                />
                <span className="font-mono font-semibold tracking-wide">
                  {resolved?.isLive ? 'LIVE' : isLoading ? 'LOADING' : 'OFFLINE'}
                </span>
                <span className="hidden text-white/25 sm:inline">|</span>
                <span className="hidden truncate text-zinc-200 sm:inline">{meta.name}</span>
                {activeSource?.type && (
                  <>
                    <span className="hidden text-white/25 sm:inline">·</span>
                    <span className="hidden font-mono uppercase text-zinc-300 sm:inline">
                      {activeSource.type}
                    </span>
                  </>
                )}
                {resolved?.isLive && (
                  <>
                    <span className="text-white/25">·</span>
                    <span className="font-mono tabular-nums text-zinc-300">
                      {formatOnlineCount(resolved.online)}
                    </span>
                  </>
                )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {webFs.isRotated && (
                  <button
                    type="button"
                    data-hud-interactive="true"
                    onClick={() => {
                      webFs.flipOrientation();
                      revealHud(3600);
                    }}
                    title="翻转横屏方向"
                    aria-label="翻转横屏方向"
                    className={`inline-flex h-8 items-center gap-1 rounded-full border border-white/14 bg-[#0a0c10]/70 px-2.5 text-[11px] font-medium text-zinc-100 backdrop-blur-md transition-colors hover:bg-white/15 ${
                      effectiveHudVisible ? 'pointer-events-auto' : 'pointer-events-none'
                    }`}
                  >
                    <RotateCw className="h-3.5 w-3.5" strokeWidth={1.8} />
                    <span>翻转</span>
                  </button>
                )}

                {theaterMode && !isAnyFullscreen && (
                  <button
                    type="button"
                    data-hud-interactive="true"
                    onClick={() => setTheaterMode(false)}
                    className="pointer-events-auto hidden items-center gap-1.5 rounded-lg border border-white/14 bg-[#0a0c10]/70 px-2.5 py-1 text-xs font-medium text-zinc-100 backdrop-blur-md transition-colors hover:border-white/25 hover:bg-[#171a24]/90 lg:inline-flex"
                  >
                    <PanelRightOpen className="h-3.5 w-3.5 text-amber-300" strokeWidth={1.7} />
                    <span>展开弹幕栏</span>
                  </button>
                )}
              </div>
            </div>

            {/* 窗口内全屏态：右侧边缘可展开/收起实时弹幕区拉手 */}
            {isWebFullscreen && !webFs.isRotated && (
              <button
                type="button"
                data-hud-interactive="true"
                onClick={e => {
                  e.stopPropagation();
                  setWebFsChatOpen(v => !v);
                }}
                onDoubleClick={e => e.stopPropagation()}
                aria-label={webFsChatOpen ? '收起右侧弹幕区' : '展开右侧弹幕区'}
                title={webFsChatOpen ? '收起右侧弹幕区 (T)' : '展开右侧弹幕区 (T)'}
                className={`group/tab absolute right-0 top-1/2 z-30 hidden h-20 w-5 -translate-y-1/2 items-center justify-center rounded-l-xl border border-r-0 border-white/14 bg-[#10121a]/75 text-zinc-300 shadow-lg backdrop-blur-md transition-all duration-200 hover:w-6 hover:border-amber-400/45 hover:bg-[#171a24]/95 hover:text-amber-300 md:flex ${
                  effectiveHudVisible || webFsChatOpen ? 'opacity-100' : 'opacity-30 hover:opacity-100'
                }`}
              >
                {webFsChatOpen ? (
                  <ChevronsRight className="h-3.5 w-3.5" strokeWidth={2} />
                ) : (
                  <ChevronsLeft className="h-3.5 w-3.5" strokeWidth={2} />
                )}
              </button>
            )}

            {/* 底部悬浮磨砂播控 HUD（手机竖屏采用极简单行渐变条，桌面端及横屏全屏保留完整磨砂胶囊） */}
            <div
              ref={hudPopRootRef}
              data-tv-transport=""
              data-hud-interactive="true"
              style={webFs.active && !isFullscreen ? webFs.safePaddingStyle.bottomBar : undefined}
              className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/90 via-black/55 to-transparent pt-8 transition-opacity duration-200 sm:pt-9 ${
                webFs.active && !isFullscreen ? '' : 'px-2 pb-1.5 sm:px-3.5 sm:pb-3'
              } ${
                effectiveHudVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
              }`}
            >
              {/* 手机竖屏单行精简播控条：杜绝双行折行遮挡视频，画质/线路/弹幕样式收入底部抽屉不裁切 */}
              {!webFs.isRotated && (
                <div className="flex h-9 items-center justify-between gap-1 sm:hidden">
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => setPaused(p => !p)}
                      aria-label={paused ? '继续播放' : '暂停'}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 active:bg-white/15"
                    >
                      {paused ? (
                        <Play className="ml-0.5 h-4 w-4 fill-current" />
                      ) : (
                        <Pause className="h-4 w-4 fill-current" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleRefreshStream}
                      aria-label="刷新流"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 active:bg-white/15"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${reloading ? 'animate-spin text-amber-300' : ''}`}
                        strokeWidth={1.8}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => setMuted(m => !m)}
                      aria-label={muted ? '取消静音' : '静音'}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 active:bg-white/15"
                    >
                      {muted || volume === 0 ? (
                        <VolumeX className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
                      ) : (
                        <Volume2 className="h-4 w-4" strokeWidth={1.75} />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    {platform !== 'iptv' && (
                      <button
                        type="button"
                        onClick={() => setShowStageDanmaku(v => !v)}
                        aria-label={showStageDanmaku ? '关闭画内弹幕' : '开启画内弹幕'}
                        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                          showStageDanmaku ? 'text-amber-300' : 'text-zinc-400'
                        }`}
                      >
                        {showStageDanmaku ? (
                          <MessageSquare className="h-4 w-4" strokeWidth={1.75} />
                        ) : (
                          <MessageSquareOff className="h-4 w-4" strokeWidth={1.75} />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setMobileSheetOpen(true)}
                      aria-label="画质、线路与播放设置"
                      className="inline-flex h-7 items-center gap-1 rounded-full border border-white/15 bg-black/55 px-2.5 text-[11px] font-medium text-zinc-100 backdrop-blur-md active:bg-white/15"
                    >
                      <SlidersHorizontal className="h-3 w-3 text-amber-300/90" strokeWidth={1.8} />
                      <span className="max-w-[72px] truncate">
                        {currentQualityLabel || currentLineLabel || '设置'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={handleFullscreen}
                      aria-label={isFullscreen || isWebFullscreen ? '退出全屏' : '全屏'}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 active:bg-white/15"
                    >
                      {isFullscreen || isWebFullscreen ? (
                        <Minimize2 className="h-4 w-4" strokeWidth={1.8} />
                      ) : (
                        <Maximize2 className="h-4 w-4" strokeWidth={1.8} />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div
                className={`items-center justify-between gap-2 rounded-xl border border-white/12 bg-[#10121a]/82 px-2.5 py-1.5 shadow-[0_10px_30px_rgba(0,0,0,0.5)] backdrop-blur-md ${
                  webFs.isRotated ? 'flex flex-nowrap' : 'hidden sm:flex sm:flex-nowrap'
                }`}
              >
                {/* 左侧：播放控制 + 低延迟状态 + 音量 */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPaused(p => !p)}
                    aria-label={paused ? '继续播放' : '暂停'}
                    title={paused ? '继续播放 (Space)' : '暂停画面 (Space)'}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 transition-colors hover:bg-white/10"
                  >
                    {paused ? (
                      <Play className="ml-0.5 h-4 w-4 fill-current" />
                    ) : (
                      <Pause className="h-4 w-4 fill-current" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleRefreshStream}
                    aria-label="刷新流"
                    title="刷新直播流并追到最新画面"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${reloading ? 'animate-spin text-amber-300' : ''}`}
                      strokeWidth={1.8}
                    />
                  </button>

                  {/* 实时追帧/状态指示胶囊 */}
                  <button
                    type="button"
                    onClick={handleRefreshStream}
                    title="点击刷新并对齐直播最新边缘"
                    className={`hidden h-6.5 items-center gap-1.5 rounded-md border px-2 font-mono text-[11px] tabular-nums transition-colors sm:inline-flex ${
                      paused
                        ? 'border-amber-400/30 bg-amber-400/12 text-amber-200'
                        : playerState === 'playing'
                          ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300 hover:bg-emerald-400/18'
                          : 'border-white/10 bg-white/[0.05] text-zinc-400'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        paused
                          ? 'bg-amber-400'
                          : playerState === 'playing'
                            ? 'animate-pulse bg-emerald-400'
                            : 'bg-zinc-500'
                      }`}
                    />
                    <span>
                      {paused
                        ? '已暂停'
                        : playerState === 'playing'
                          ? latencySec !== null
                            ? `LIVE · ${latencySec.toFixed(1)}s`
                            : 'LIVE'
                          : playerState === 'loading'
                            ? '缓冲中'
                            : '等待流'}
                    </span>
                  </button>

                  <div className="mx-1 hidden h-4 w-px bg-white/12 sm:block" />

                  {/* 音量 */}
                  <div className="flex items-center gap-1.5 pr-1">
                    <button
                      type="button"
                      onClick={() => setMuted(m => !m)}
                      aria-label={muted ? '取消静音' : '静音'}
                      title={muted ? '取消静音 (M)' : '静音 (M)'}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      {muted || volume === 0 ? (
                        <VolumeX className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
                      ) : (
                        <Volume2 className="h-4 w-4" strokeWidth={1.75} />
                      )}
                    </button>
                    {!iosDevice && (
                      <>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={muted ? 0 : volume}
                          onChange={e => {
                            const v = Number(e.target.value);
                            setVolume(v);
                            if (v > 0 && muted) setMuted(false);
                          }}
                          aria-label="音量"
                          className="h-1 w-16 cursor-pointer accent-amber-400 sm:w-20"
                        />
                        <span className="hidden w-7 text-right font-mono text-[10.5px] tabular-nums text-zinc-400 md:inline">
                          {muted ? 0 : volume}%
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* 右侧：画内弹幕 + 弹幕设置 + 画质 + 线路 + 剧场/PiP/全屏 */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowStageDanmaku(v => !v)}
                    title={showStageDanmaku ? '关闭画内弹幕 (D)' : '开启画内弹幕 (D)'}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                      showStageDanmaku
                        ? 'border-amber-400/35 bg-amber-400/15 text-amber-300'
                        : 'border-transparent bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                    }`}
                  >
                    {showStageDanmaku ? (
                      <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
                    ) : (
                      <MessageSquareOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                    )}
                    <span className="hidden sm:inline">弹幕</span>
                  </button>

                  <LiveDanmakuSettingsPopover
                    settings={danmakuSettings}
                    onChange={updateDanmakuSettings}
                    onReset={resetDanmakuSettings}
                    align="right"
                    variant="hud"
                    onOpenChange={setDmPopoverOpen}
                  />

                  {(Boolean(resolved?.qualities?.length) || (resolved?.lines?.length ?? 0) > 1) && (
                    <div className="mx-0.5 hidden h-4 w-px bg-white/12 sm:block" />
                  )}

                  {/* 画质选择浮层 */}
                  {resolved && resolved.qualities.length > 0 && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() =>
                          setActivePopover(curr => (curr === 'quality' ? null : 'quality'))
                        }
                        aria-expanded={activePopover === 'quality'}
                        className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                          activePopover === 'quality'
                            ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                            : 'border-white/10 bg-white/[0.06] text-zinc-100 hover:border-white/20 hover:bg-white/12'
                        }`}
                      >
                        <span className="max-w-[68px] truncate">{currentQualityLabel}</span>
                        <ChevronUp
                          className={`h-3 w-3 transition-transform ${
                            activePopover === 'quality' ? 'rotate-180' : ''
                          }`}
                          strokeWidth={2}
                        />
                      </button>

                      {activePopover === 'quality' && (
                        <div className="absolute bottom-[calc(100%+10px)] right-0 z-40 min-w-[144px] rounded-xl border border-white/14 bg-[#12141c]/96 p-1.5 text-xs shadow-2xl shadow-black/70 backdrop-blur-md">
                          <div className="mb-1 border-b border-white/[0.07] px-2.5 py-1 text-[11px] text-zinc-500">
                            画质选择
                          </div>
                          {resolved.qualities.map(q => {
                            const selected = q.value === currentQualityValue;
                            return (
                              <button
                                key={q.value}
                                type="button"
                                onClick={() => {
                                  setQuality(q.value);
                                  setSourceIdx(0);
                                  setActivePopover(null);
                                  showToast(`已切换画质：${q.label}`);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                                  selected
                                    ? 'bg-amber-400/15 font-medium text-amber-300'
                                    : 'text-zinc-200 hover:bg-white/8'
                                }`}
                              >
                                <span>{q.label}</span>
                                {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 线路选择浮层 */}
                  {resolved && resolved.lines.length > 1 && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setActivePopover(curr => (curr === 'line' ? null : 'line'))}
                        aria-expanded={activePopover === 'line'}
                        className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                          activePopover === 'line'
                            ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                            : 'border-white/10 bg-white/[0.06] text-zinc-100 hover:border-white/20 hover:bg-white/12'
                        }`}
                      >
                        <span className="max-w-[72px] truncate">{currentLineLabel}</span>
                        <ChevronUp
                          className={`h-3 w-3 transition-transform ${
                            activePopover === 'line' ? 'rotate-180' : ''
                          }`}
                          strokeWidth={2}
                        />
                      </button>

                      {activePopover === 'line' && (
                        <div className="absolute bottom-[calc(100%+10px)] right-0 z-40 min-w-[152px] rounded-xl border border-white/14 bg-[#12141c]/96 p-1.5 text-xs shadow-2xl shadow-black/70 backdrop-blur-md">
                          <div className="mb-1 border-b border-white/[0.07] px-2.5 py-1 text-[11px] text-zinc-500">
                            直播线路
                          </div>
                          {resolved.lines.map(l => {
                            const selected = l.value === currentLineValue;
                            return (
                              <button
                                key={l.value}
                                type="button"
                                onClick={() => {
                                  if (platform === 'douyu') {
                                    setLine(l.value);
                                  } else {
                                    setSourceIdx(Number(l.value));
                                  }
                                  setActivePopover(null);
                                  showToast(`已切换线路：${l.label}`);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                                  selected
                                    ? 'bg-amber-400/15 font-medium text-amber-300'
                                    : 'text-zinc-200 hover:bg-white/8'
                                }`}
                              >
                                <span className="truncate">{l.label}</span>
                                {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mx-0.5 hidden h-4 w-px bg-white/12 sm:block" />

                  {/* 剧场模式 / 窗口内全屏右侧弹幕区展开收起 */}
                  {(!isAnyFullscreen || (isWebFullscreen && !webFs.isRotated)) && (
                    <button
                      type="button"
                      onClick={() => {
                        if (isWebFullscreen && !webFs.isRotated) {
                          setWebFsChatOpen(v => !v);
                        } else {
                          setTheaterMode(v => !v);
                        }
                      }}
                      aria-label={
                        isWebFullscreen
                          ? webFsChatOpen
                            ? '收起右侧弹幕区'
                            : '展开右侧弹幕区'
                          : theaterMode
                            ? '展开右侧弹幕栏'
                            : '剧场模式（收起弹幕栏）'
                      }
                      title={
                        isWebFullscreen
                          ? webFsChatOpen
                            ? '收起右侧弹幕区 (T)'
                            : '展开右侧弹幕区 (T)'
                          : theaterMode
                            ? '展开右侧弹幕栏 (T)'
                            : '剧场模式：收起右侧弹幕栏 (T)'
                      }
                      className={`hidden h-8 w-8 items-center justify-center rounded-lg transition-colors md:inline-flex ${
                        (isWebFullscreen ? webFsChatOpen : theaterMode)
                          ? 'bg-amber-400/18 text-amber-300'
                          : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      {(isWebFullscreen ? !webFsChatOpen : theaterMode) ? (
                        <PanelRightOpen className="h-4 w-4" strokeWidth={1.75} />
                      ) : (
                        <PanelRightClose className="h-4 w-4" strokeWidth={1.75} />
                      )}
                    </button>
                  )}

                  {/* 浏览器画中画（支持带弹幕置顶） */}
                  {canPip && (
                    <button
                      type="button"
                      onClick={() => void handleTogglePip()}
                      aria-label={isPip ? '退出画中画' : '画中画'}
                      title={isPip ? '退出画中画 (P)' : '画中画小窗置顶（带弹幕）(P)'}
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                        isPip
                          ? 'bg-amber-400/18 text-amber-300'
                          : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
                    </button>
                  )}

                  {/* 窗口内全屏（铺满当前窗口，不占满整个显示器） */}
                  <button
                    type="button"
                    onClick={handleWebFullscreen}
                    aria-label={isWebFullscreen ? '退出窗口内全屏' : '窗口内全屏'}
                    title={isWebFullscreen ? '退出窗口内全屏 (W / Esc)' : '窗口内全屏 (W)'}
                    className={`hidden h-8 w-8 items-center justify-center rounded-lg transition-colors sm:inline-flex ${
                      isWebFullscreen
                        ? 'bg-amber-400/18 text-amber-300'
                        : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Monitor className="h-4 w-4" strokeWidth={1.75} />
                  </button>

                  {/* 全屏 */}
                  <button
                    type="button"
                    onClick={handleFullscreen}
                    aria-label={isFullscreen || (isMobileDevice() && isWebFullscreen) ? '退出全屏' : '全屏'}
                    title={
                      isFullscreen || (isMobileDevice() && isWebFullscreen)
                        ? '退出全屏 (F)'
                        : '全屏播放 (F)'
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 transition-colors hover:bg-white/10"
                  >
                    {isFullscreen || (isMobileDevice() && isWebFullscreen) ? (
                      <Minimize2 className="h-4 w-4" strokeWidth={1.8} />
                    ) : (
                      <Maximize2 className="h-4 w-4" strokeWidth={1.8} />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 紧凑主播信息条（位于画布下方，移动端集成收藏与更多设置，桌面端保留清晰流态胶囊） */}
          <div className="pv-room-caption flex shrink-0 items-center justify-between gap-2.5 border-t border-white/[0.08] bg-[#0f1117] px-3 py-2 sm:gap-3 sm:px-4 sm:py-2.5">
            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
              <div
                className="relative h-9 w-9 shrink-0 rounded-full p-[2px] sm:h-10 sm:w-10"
                style={{
                  background: resolved?.isLive
                    ? `linear-gradient(135deg, ${meta.dotColor}, #f5b841)`
                    : 'rgba(255,255,255,0.12)',
                }}
              >
                <div className="h-full w-full overflow-hidden rounded-full border-2 border-[#0f1117] bg-[#171a24]">
                  {displayAvatar ? (
                    <img
                      src={proxyImageUrl(displayAvatar)}
                      alt={displayAnchorName}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-amber-200">
                      {displayAnchorName.slice(0, 1)}
                    </div>
                  )}
                </div>
                {displayIsLive && (
                  <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 rounded border border-[#0f1117] bg-red-500 px-1 font-mono text-[8px] font-bold leading-tight text-white sm:text-[8.5px]">
                    LIVE
                  </span>
                )}
              </div>

              <div className="min-w-0">
                <h1 className="truncate text-[13.5px] font-semibold leading-snug text-zinc-100 sm:text-sm">
                  {displayTitle || `${meta.name} ${roomId}`}
                </h1>
                <div className="mt-0.5 flex items-center gap-x-1.5 text-[11.5px] text-zinc-400 sm:flex-wrap sm:gap-x-2 sm:text-xs">
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium sm:text-[11px]"
                    style={{
                      backgroundColor: `${meta.dotColor}22`,
                      color: meta.dotColor,
                    }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: meta.dotColor }}
                    />
                    {meta.name}
                  </span>
                  <span className="truncate font-medium text-zinc-200">
                    {displayAnchorName}
                  </span>
                  <span className="shrink-0 text-zinc-600">·</span>
                  <span className="shrink-0 font-mono tabular-nums text-zinc-400">
                    {displayIsLive
                      ? formatOnlineCount(displayOnline)
                      : isLoading
                        ? '解析中'
                        : '未开播'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void copyTextToClipboard(resolved?.roomId || roomId).then(() =>
                        showToast(`已复制房间号 ${resolved?.roomId || roomId}`),
                      );
                    }}
                    title="点击复制房间号"
                    className="hidden items-center gap-1 rounded px-1 py-0.5 font-mono text-[11px] tabular-nums text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-300 sm:inline-flex"
                  >
                    <span>房间 {resolved?.roomId || roomId}</span>
                    <Copy className="h-2.5 w-2.5" strokeWidth={1.7} />
                  </button>
                </div>
              </div>
            </div>

            {/* 右侧：移动端为收藏 + 更多抽屉；桌面端为直连状态胶囊 */}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <div className="hidden items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-zinc-400 md:inline-flex">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    playerState === 'playing'
                      ? 'bg-emerald-400'
                      : playerState === 'error'
                        ? 'bg-red-400'
                        : 'bg-amber-400'
                  }`}
                />
                <span>
                  {activeSource?.type ? activeSource.type.toUpperCase() : 'LIVE'}
                  {currentQualityLabel ? ` · ${currentQualityLabel}` : ''}
                  {currentLineLabel ? ` · ${currentLineLabel}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => toggleFavMut.mutate()}
                className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors md:hidden ${
                  isFav
                    ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                    : 'border-white/[0.08] bg-[#171a24] text-zinc-200 active:bg-[#202433]'
                }`}
              >
                <Bookmark
                  className="h-3.5 w-3.5"
                  strokeWidth={1.6}
                  fill={isFav ? 'currentColor' : 'none'}
                />
                <span>{isFav ? '已收藏' : '收藏'}</span>
              </button>
              <button
                type="button"
                onClick={() => setMobileSheetOpen(true)}
                aria-label="更多房间与播放选项"
                title="画质、线路、弹幕与更多操作"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-[#171a24] text-zinc-300 transition-colors active:bg-[#202433] md:hidden"
              >
                <MoreHorizontal className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </div>
          </div>
        </section>

        {/* 右侧：IPTV 显示节目单与快捷换台，网络直播显示导播级实时弹幕面板 */}
        {(!theaterMode || showWebFsChat) && (
          <aside
            className={
              showWebFsChat
                ? 'fixed inset-y-0 right-0 z-[61] hidden w-[344px] flex-col overflow-hidden border-l border-white/[0.08] bg-[#0f1117] shadow-2xl shadow-black/70 md:flex'
                : 'flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0f1117] sm:h-[420px] sm:flex-none lg:h-full lg:min-h-0'
            }
          >
            {platform === 'iptv' ? (
              <IptvWatchSidebar
                channelId={resolved?.roomId || roomId}
                showCloseButton={showWebFsChat}
                onClose={() => setWebFsChatOpen(false)}
              />
            ) : (
              <>
            {/* 弹幕顶栏：连接状态 + 弹幕速率 + 外观/收起 */}
            <div className="pv-chat-head flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-[13px] font-semibold text-zinc-100">实时弹幕</span>
                <span
                  title={danmakuStatus}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10.5px] tabular-nums ${
                    danmakuConnected
                      ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300'
                      : 'border-white/10 bg-white/[0.04] text-zinc-400'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      danmakuConnected ? 'bg-emerald-400' : 'bg-zinc-500'
                    }`}
                  />
                  <span>{danmakuConnected ? `${danmakuRate}/分` : danmakuStatus}</span>
                </span>
              </div>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setShowTimestamps(v => !v)}
                  title="显示/隐藏时间戳"
                  aria-label="显示或隐藏时间戳"
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
                    showTimestamps
                      ? 'border-amber-400/35 bg-amber-400/15 text-amber-300'
                      : 'border-transparent text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={() => setCompactChat(v => !v)}
                  title="切换紧凑/舒适排版"
                  aria-label="切换紧凑或舒适排版"
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
                    compactChat
                      ? 'border-amber-400/35 bg-amber-400/15 text-amber-300'
                      : 'border-transparent text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100'
                  }`}
                >
                  <AlignJustify className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (showWebFsChat) {
                      setWebFsChatOpen(false);
                    } else {
                      setTheaterMode(true);
                    }
                  }}
                  title={showWebFsChat ? '收起右侧弹幕区 (T)' : '收起弹幕栏（进入剧场模式 T）'}
                  aria-label="收起弹幕栏"
                  className={`h-7 w-7 items-center justify-center rounded-md border border-transparent text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 ${
                    showWebFsChat ? 'inline-flex' : 'hidden lg:inline-flex'
                  }`}
                >
                  <ChevronsRight className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              </div>
            </div>

            {/* 顶部醒目留言 (SC) 倒计时置顶条（按金额降序，到期自动退场） */}
            <LiveSuperchatPinnedBar
              items={activeSuperchats}
              blockedUsers={blockedSet}
            />

            {/* 消息滚动区 + 回到底部悬浮胶囊 */}
            <div className="relative flex min-h-0 flex-1 flex-col">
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
                    if (!scrollLockedRef.current) {
                      pendingUnreadRef.current = 0;
                      setUnreadCount(0);
                    }
                  } else if (el.scrollTop < prevTop - 1) {
                    stickToBottomRef.current = false;
                  }
                }}
                className="min-h-0 flex-1 overflow-y-auto"
              >
                <div
                  ref={chatContentRef}
                  className={`flex min-h-full flex-col px-2 py-2 ${
                    compactChat ? 'gap-0' : 'gap-0.5'
                  }`}
                >
                {visibleMessages.length === 0 ? (
                  <div className="pv-chat-empty my-auto px-4 text-center text-xs text-zinc-500">
                    {isPreview && <MessageSquare size={25} strokeWidth={1.6} />}
                    {chatFilter.trim()
                      ? '没有匹配当前筛选条件的弹幕'
                      : onlySc
                        ? '暂未收到醒目留言 (SC)'
                        : '等待实时弹幕消息…'}
                  </div>
                ) : (
                  visibleMessages.map(row => (
                    <ChatMessageRow
                      key={row.key}
                      m={row.event}
                      compactChat={compactChat}
                      showTimestamps={showTimestamps}
                      setChatFilter={setChatFilter}
                      setBlockedUsers={setBlockedUsers}
                      showToast={showToast}
                    />
                  ))
                )}
                </div>
              </div>

              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={jumpToBottom}
                  className="absolute bottom-2.5 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-amber-400/45 bg-[#14161f]/95 px-3 py-1 text-[11.5px] font-medium text-amber-300 shadow-lg shadow-black/50 backdrop-blur-md transition-colors hover:bg-[#1c1f2c]"
                >
                  <ArrowDown className="h-3 w-3" strokeWidth={2} />
                  <span className="tabular-nums">有 {unreadCount} 条新弹幕</span>
                </button>
              )}
            </div>

            {/* 底部只读实用工具坞：移动端单行紧凑排布适配底部安全区，桌面端完整两行 */}
            <div className="safe-bottom flex shrink-0 flex-col gap-1.5 border-t border-white/[0.08] bg-[#0c0e14] px-2.5 pt-2 pb-2 lg:gap-2 lg:py-2.5">
              {blockedUsers.length > 0 && (
                <div className="flex items-center justify-between lg:hidden">
                  <button
                    type="button"
                    onClick={() => {
                      setBlockedUsers([]);
                      showToast('已恢复全部被屏蔽用户');
                    }}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-rose-400/30 bg-rose-400/10 px-2 text-[11px] text-rose-300"
                  >
                    <span>已屏蔽 {blockedUsers.length} 人（点击恢复）</span>
                    <X className="h-2.5 w-2.5" />
                  </button>
                  <span className="font-mono text-[10.5px] tabular-nums text-zinc-500">
                    {visibleMessages.length} 条
                  </span>
                </div>
              )}

              {/* 移动端单行紧凑工具栏 */}
              <div className="flex items-center gap-1.5 lg:hidden">
                <div className="relative flex min-w-0 flex-1 items-center">
                  <Search
                    className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500"
                    strokeWidth={1.8}
                  />
                  <input
                    type="text"
                    value={chatFilter}
                    onChange={e => setChatFilter(e.target.value)}
                    placeholder="筛选弹幕…"
                    className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#171a24] pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/45 focus:outline-none"
                  />
                  {chatFilter && (
                    <button
                      type="button"
                      onClick={() => setChatFilter('')}
                      aria-label="清除筛选"
                      className="absolute right-1.5 inline-flex h-6 w-6 items-center justify-center rounded text-zinc-400 active:bg-white/10"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={2} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (scrollLocked) {
                      jumpToBottom();
                    } else {
                      setScrollLocked(true);
                    }
                  }}
                  aria-label={scrollLocked ? '恢复滚屏' : '锁定滚屏'}
                  title={scrollLocked ? '恢复滚屏' : '锁定滚屏'}
                  className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                    scrollLocked
                      ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                      : 'border-white/[0.08] bg-[#171a24] text-zinc-400 active:bg-white/10'
                  }`}
                >
                  {scrollLocked ? (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  ) : (
                    <Pause className="h-3.5 w-3.5 fill-current" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setOnlySc(v => !v)}
                  aria-label="仅看醒目留言"
                  className={`inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
                    onlySc
                      ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                      : 'border-white/[0.08] bg-[#171a24] text-zinc-400 active:bg-white/10'
                  }`}
                >
                  <Sparkles className="h-3 w-3" strokeWidth={1.8} />
                  <span>SC</span>
                </button>

                <button
                  type="button"
                  onClick={clearChat}
                  aria-label="清空弹幕"
                  title="清空当前弹幕列表"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#171a24] text-zinc-400 transition-colors active:bg-white/10"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              </div>

              {/* 桌面端完整两行工具栏 */}
              <div className="hidden lg:flex lg:flex-col lg:gap-2">
                <div className="relative flex items-center">
                  <Search
                    className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500"
                    strokeWidth={1.8}
                  />
                  <input
                    type="text"
                    value={chatFilter}
                    onChange={e => setChatFilter(e.target.value)}
                    placeholder="筛选弹幕关键词或用户名…"
                    className="h-8 w-full rounded-lg border border-white/[0.08] bg-[#171a24] pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/45 focus:outline-none"
                  />
                  {chatFilter && (
                    <button
                      type="button"
                      onClick={() => setChatFilter('')}
                      aria-label="清除筛选"
                      className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
                    >
                      <X className="h-3 w-3" strokeWidth={2} />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (scrollLocked) {
                          jumpToBottom();
                        } else {
                          setScrollLocked(true);
                        }
                      }}
                      className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors ${
                        scrollLocked
                          ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
                      }`}
                    >
                      {scrollLocked ? (
                        <>
                          <Play className="h-2.5 w-2.5 fill-current" />
                          <span>恢复滚屏</span>
                        </>
                      ) : (
                        <>
                          <Pause className="h-2.5 w-2.5 fill-current" />
                          <span>锁定滚屏</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setOnlySc(v => !v)}
                      className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors ${
                        onlySc
                          ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
                      }`}
                    >
                      <Sparkles className="h-2.5 w-2.5" strokeWidth={1.8} />
                      <span>仅看SC</span>
                    </button>

                    <button
                      type="button"
                      onClick={clearChat}
                      title="清空当前弹幕列表"
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-200"
                    >
                      <Trash2 className="h-2.5 w-2.5" strokeWidth={1.8} />
                      <span>清屏</span>
                    </button>

                    {blockedUsers.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setBlockedUsers([]);
                          showToast('已恢复全部被屏蔽用户');
                        }}
                        title="点击取消屏蔽全部用户"
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-rose-400/30 bg-rose-400/10 px-2 text-[11px] text-rose-300 transition-colors hover:bg-rose-400/20"
                      >
                        <span>已屏蔽 {blockedUsers.length}</span>
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>

                  <span className="font-mono text-[10.5px] tabular-nums text-zinc-500">
                    {visibleMessages.length} 条
                  </span>
                </div>
              </div>
            </div>
              </>
            )}
          </aside>
        )}
      </div>

      {mobileSheetOpen &&
        !webFs.isRotated &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[75] flex items-end justify-center bg-black/65 backdrop-blur-[2px] md:hidden"
            onClick={() => setMobileSheetOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="播放与房间设置"
              onClick={e => e.stopPropagation()}
              className="cb-sheet-in safe-bottom-sheet flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141c] text-zinc-100 shadow-2xl"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">播放与房间设置</span>
                  {activeSource?.type && (
                    <span className="rounded border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                      {activeSource.type}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setMobileSheetOpen(false)}
                  aria-label="关闭设置面板"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 active:bg-white/10"
                >
                  <X className="h-4 w-4" strokeWidth={2} />
                </button>
              </div>

              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
                {/* 快捷房间操作 */}
                <div className="space-y-2">
                  <div className="text-xs font-medium text-zinc-400">快捷操作</div>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMobileSheetOpen(false);
                        handleRefreshStream();
                      }}
                      className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2 py-2.5 text-xs text-zinc-200 active:bg-white/10"
                    >
                      <RefreshCw className="h-4 w-4 text-amber-300" strokeWidth={1.75} />
                      <span>刷新流</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileSheetOpen(false);
                        addRoomToMultiSlots(currentRef);
                        navigate('/live/multi');
                      }}
                      className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2 py-2.5 text-xs text-zinc-200 active:bg-white/10"
                    >
                      <LayoutGrid className="h-4 w-4 text-zinc-300" strokeWidth={1.75} />
                      <span>加入多屏</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileSheetOpen(false);
                        assignDualSlot(platform === 'iptv' ? 'b' : 'a', currentRef);
                        navigate('/live/studio');
                      }}
                      className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2 py-2.5 text-xs text-[#67c2ff] active:bg-white/10"
                    >
                      <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
                      <span>双房合并</span>
                    </button>
                    {canPip && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileSheetOpen(false);
                          void handleTogglePip();
                        }}
                        className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs active:bg-white/10 ${
                          isPip
                            ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                            : 'border-white/[0.08] bg-white/[0.04] text-zinc-200'
                        }`}
                      >
                        <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
                        <span>{isPip ? '退出画中画' : '画中画'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void copyTextToClipboard(resolved?.roomId || roomId).then(() => {
                          setMobileSheetOpen(false);
                          showToast(`已复制房间号 ${resolved?.roomId || roomId}`);
                        });
                      }}
                      className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2 py-2.5 text-xs text-zinc-200 active:bg-white/10"
                    >
                      <Copy className="h-4 w-4 text-zinc-300" strokeWidth={1.75} />
                      <span>复制房号</span>
                    </button>
                  </div>
                </div>

                {/* 画质选择 */}
                {resolved && resolved.qualities.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-zinc-400">画质选择</div>
                    <div className="flex flex-wrap gap-2">
                      {resolved.qualities.map(q => {
                        const selected = q.value === currentQualityValue;
                        return (
                          <button
                            key={q.value}
                            type="button"
                            onClick={() => {
                              setQuality(q.value);
                              setSourceIdx(0);
                              setMobileSheetOpen(false);
                              showToast(`已切换画质：${q.label}`);
                            }}
                            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                              selected
                                ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                                : 'border-white/[0.08] bg-white/[0.04] text-zinc-200 active:bg-white/10'
                            }`}
                          >
                            <span>{q.label}</span>
                            {selected && <Check className="h-3.5 w-3.5" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 直播线路 */}
                {resolved && resolved.lines.length > 1 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-zinc-400">直播线路</div>
                    <div className="flex flex-wrap gap-2">
                      {resolved.lines.map(l => {
                        const selected = l.value === currentLineValue;
                        return (
                          <button
                            key={l.value}
                            type="button"
                            onClick={() => {
                              if (platform === 'douyu') {
                                setLine(l.value);
                              } else {
                                setSourceIdx(Number(l.value));
                              }
                              setMobileSheetOpen(false);
                              showToast(`已切换线路：${l.label}`);
                            }}
                            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                              selected
                                ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                                : 'border-white/[0.08] bg-white/[0.04] text-zinc-200 active:bg-white/10'
                            }`}
                          >
                            <span className="max-w-[140px] truncate">{l.label}</span>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 画内弹幕样式 */}
                {platform !== 'iptv' && (
                  <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-zinc-200">画内弹幕样式</span>
                      <button
                        type="button"
                        onClick={resetDanmakuSettings}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 active:bg-white/10"
                      >
                        <RotateCcw className="h-3 w-3" strokeWidth={1.6} />
                        <span>重置</span>
                      </button>
                    </div>

                    <label className="block space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-zinc-400">字号</span>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {danmakuSettings.fontSize}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={16}
                        max={32}
                        step={1}
                        value={danmakuSettings.fontSize}
                        onChange={e => updateDanmakuSettings({ fontSize: Number(e.target.value) })}
                        className="h-1.5 w-full accent-amber-400"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-zinc-400">不透明度</span>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {Math.round(danmakuSettings.opacity * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={100}
                        step={5}
                        value={Math.round(danmakuSettings.opacity * 100)}
                        onChange={e =>
                          updateDanmakuSettings({ opacity: Number(e.target.value) / 100 })
                        }
                        className="h-1.5 w-full accent-amber-400"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-zinc-400">滚动速度</span>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {danmakuSettings.speed <= 3
                            ? '较慢'
                            : danmakuSettings.speed <= 6
                              ? '适中'
                              : '较快'}{' '}
                          ({danmakuSettings.speed})
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={10}
                        step={1}
                        value={danmakuSettings.speed}
                        onChange={e => updateDanmakuSettings({ speed: Number(e.target.value) })}
                        className="h-1.5 w-full accent-amber-400"
                      />
                    </label>

                    <div className="space-y-1.5">
                      <div className="text-[11.5px] text-zinc-400">显示区域</div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(
                          [
                            { value: 25, label: '1/4 屏' },
                            { value: 50, label: '半屏' },
                            { value: 75, label: '3/4 屏' },
                            { value: 100, label: '全屏' },
                          ] as const
                        ).map(opt => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => updateDanmakuSettings({ area: opt.value })}
                            className={`rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                              danmakuSettings.area === opt.value
                                ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                                : 'border-white/8 bg-white/[0.03] text-zinc-400'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[11.5px] text-zinc-400">画内 SC 停留卡片</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={danmakuSettings.showStageSc}
                        onClick={() =>
                          updateDanmakuSettings({ showStageSc: !danmakuSettings.showStageSc })
                        }
                        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                          danmakuSettings.showStageSc ? 'bg-amber-400' : 'bg-white/15'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-zinc-950 transition-transform ${
                            danmakuSettings.showStageSc ? 'translate-x-4.5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {toast && (
        <div className="safe-toast-play fixed left-1/2 z-[70] -translate-x-1/2 rounded-lg border border-amber-400/30 bg-[#14161f]/95 px-3.5 py-2 text-xs text-zinc-100 shadow-xl backdrop-blur-md">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
