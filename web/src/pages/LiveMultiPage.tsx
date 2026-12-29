import { isPreview } from '../lib/preview';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  ExternalLink,
  Headphones,
  MessageSquareText,
  PictureInPicture2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  LiveDanmakuOverlay,
  LiveDanmakuSettingsPopover,
  useLiveDanmakuSettings,
  type LiveDanmakuOverlayHandle,
  type LiveDanmakuSettings,
} from '../components/live/LiveDanmakuOverlay';
import { LiveFavoritesPanel } from '../components/live/LiveFavoritesPanel';
import { LivePlayer, type LivePlayerHandle } from '../components/live/LivePlayer';
import { LiveShell } from '../components/live/LiveShell';
import { LiveSuperchatOverlay } from '../components/live/LiveSuperchatOverlay';
import { liveApi, subscribeLiveDanmakuMulti } from '../lib/liveApi';
import {
  removeSuperchatsByIds,
  toActiveSuperchatItem,
  upsertSuperchatList,
  type ActiveSuperchatItem,
} from '../lib/liveSuperchat';
import {
  assignDualSlot,
  loadMultiLayout,
  loadMultiSlots,
  PLATFORM_META,
  saveMultiLayout,
  saveMultiSlots,
  type LiveMultiLayout,
  type LivePlatform,
  type LiveSourceRef,
  type WebLivePlatform,
} from '../lib/liveTypes';
import { isIosDevice } from '../lib/mobile';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const DEFAULT_CELL_VOLUME = 85;
const EMPTY_SC_LIST: ActiveSuperchatItem[] = [];

function getSlotKey(slot: Pick<LiveSourceRef, 'platform' | 'roomId'>): string {
  return `${slot.platform}:${slot.roomId}`;
}

function isDanmakuSupportedPlatform(platform: LivePlatform): platform is WebLivePlatform {
  return (
    platform === 'bilibili' ||
    platform === 'huya' ||
    platform === 'douyu' ||
    platform === 'douyin'
  );
}

const LAYOUT_OPTIONS: Array<{ id: LiveMultiLayout; label: string; maxSlots: number }> = [
  { id: '1+1', label: '1+1 并排', maxSlots: 2 },
  { id: '1+3', label: '1 主 + 3 副', maxSlots: 4 },
  { id: '2x2', label: '2×2 四宫格', maxSlots: 4 },
  { id: '3x3', label: '3×3 九宫格', maxSlots: 9 },
];

interface MultiCellProps {
  slot: LiveSourceRef;
  index: number;
  compact?: boolean;
  isUnmuted: boolean;
  isSoloActive: boolean;
  showSolo: boolean;
  volume: number;
  iosDevice: boolean;
  isFav: boolean;
  danmakuSupported: boolean;
  danmakuEnabled: boolean;
  danmakuSettings: LiveDanmakuSettings;
  superchats: ActiveSuperchatItem[];
  onRegisterDanmakuOverlay: (slotKey: string, handle: LiveDanmakuOverlayHandle | null) => void;
  onResolvedRoomId: (slotKey: string, roomId: string) => void;
  onToggleDanmaku: () => void;
  onRefreshed: (anchorName: string) => void;
  onToggleMute: () => void;
  onVolumeChange: (volume: number) => void;
  onSolo: () => void;
  onToggleFav: () => void;
  onRemove: () => void;
  onOpenWatch: () => void;
}

function MultiViewCell({
  slot,
  index,
  compact = false,
  isUnmuted,
  isSoloActive,
  showSolo,
  volume,
  iosDevice,
  isFav,
  danmakuSupported,
  danmakuEnabled,
  danmakuSettings,
  superchats,
  onRegisterDanmakuOverlay,
  onResolvedRoomId,
  onToggleDanmaku,
  onRefreshed,
  onToggleMute,
  onVolumeChange,
  onSolo,
  onToggleFav,
  onRemove,
  onOpenWatch,
}: MultiCellProps) {
  const [quality, setQuality] = useState<number | undefined>(undefined);
  const [reloading, setReloading] = useState(false);
  const playerRef = useRef<LivePlayerHandle | null>(null);
  const danmakuOverlayRef = useRef<LiveDanmakuOverlayHandle | null>(null);
  const reloadTimerRef = useRef<number | null>(null);

  const slotKey = getSlotKey(slot);

  const { data: resolved, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['live', 'resolve', slot.platform, slot.roomId, quality],
    queryFn: () => liveApi.resolveRoom(slot.platform, slot.roomId, quality),
    retry: 1,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (resolved?.roomId) {
      onResolvedRoomId(slotKey, resolved.roomId);
    }
  }, [slotKey, resolved?.roomId, onResolvedRoomId]);

  useEffect(() => {
    if (!danmakuEnabled) {
      danmakuOverlayRef.current?.clear();
    }
  }, [danmakuEnabled]);

  useEffect(() => {
    return () => {
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
      }
      onRegisterDanmakuOverlay(slotKey, null);
    };
  }, [slotKey, onRegisterDanmakuOverlay]);

  const setOverlayRef = useCallback(
    (handle: LiveDanmakuOverlayHandle | null) => {
      danmakuOverlayRef.current = handle;
      onRegisterDanmakuOverlay(slotKey, handle);
    },
    [slotKey, onRegisterDanmakuOverlay],
  );

  const handleRefreshCell = () => {
    setReloading(true);
    danmakuOverlayRef.current?.clear();
    playerRef.current?.reload();
    onRefreshed(resolved?.anchorName || slot.anchorName);
    void refetch().finally(() => {
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
      }
      reloadTimerRef.current = window.setTimeout(() => {
        setReloading(false);
        reloadTimerRef.current = null;
      }, 450);
    });
  };

  const meta = PLATFORM_META[slot.platform] || PLATFORM_META.direct;
  const effectiveMuted = !isUnmuted || volume <= 0;
  const spinning = reloading || isFetching;

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border bg-[#12141a] transition-colors ${
        !effectiveMuted ? 'border-amber-400/70' : 'border-white/[0.08]'
      }`}
    >
      <div className="cb-live-stage relative aspect-video flex-1 overflow-hidden bg-[#06070a]">
        {error ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
            <p className="text-xs text-red-400">
              {error instanceof Error ? error.message : '加载失败'}
            </p>
            <button
              type="button"
              onClick={handleRefreshCell}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-[#191c24] px-2.5 text-xs text-zinc-200"
            >
              <RefreshCw className={`h-3 w-3 ${spinning ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              <span>重试</span>
            </button>
          </div>
        ) : resolved && !resolved.isLive ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 p-4 text-center">
            <span className="text-xs font-medium text-zinc-300">{resolved.anchorName}</span>
            <span className="text-[11px] text-zinc-500">当前未开播</span>
            <button
              type="button"
              onClick={handleRefreshCell}
              className="mt-1 inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-[#191c24] px-2.5 text-xs text-zinc-300 hover:text-zinc-100"
            >
              <RefreshCw className={`h-3 w-3 ${spinning ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              <span>刷新状态</span>
            </button>
          </div>
        ) : (
          <LivePlayer
            ref={playerRef}
            sources={resolved?.sources ?? []}
            muted={effectiveMuted}
            volume={volume / 100}
            label={slot.anchorName}
            onRequestRefreshSources={() => void refetch()}
          />
        )}

        {/* 画内弹幕层 */}
        {danmakuSupported && (
          <LiveDanmakuOverlay
            ref={setOverlayRef}
            enabled={danmakuEnabled}
            settings={danmakuSettings}
            topPadding={38}
          />
        )}

        {/* 多屏小窗精简 SC 停留卡片（最多 1 条 + 底部折叠条 + 一键缩气泡） */}
        {danmakuSupported && (
          <LiveSuperchatOverlay
            items={superchats}
            enabled={danmakuEnabled && danmakuSettings.showStageSc}
            maxVisible={1}
            compact
            bottomOffsetClass="bottom-2"
          />
        )}

        {/* 左上角克制信号标签 */}
        <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 flex items-center gap-1.5">
          <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-white/10 bg-[#08090d]/80 px-2 text-xs text-zinc-100">
            <span className="font-mono text-[10px] text-zinc-400">{index + 1}</span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: meta.dotColor }} />
            <span className="max-w-[120px] truncate">{resolved?.anchorName || slot.anchorName}</span>
          </span>
        </div>

        {/* 右上角快捷操作 */}
        <div className="absolute right-2 top-2 z-10 flex items-center gap-1.5 sm:right-2.5 sm:top-2.5 sm:gap-1">
          <button
            type="button"
            onClick={handleRefreshCell}
            title="刷新此直播间（卡顿或断流时重连）"
            aria-label="刷新此直播间"
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-[#08090d]/85 transition-colors hover:bg-[#191c24] sm:h-6 sm:w-6 ${
              spinning ? 'text-amber-300' : 'text-zinc-300 hover:text-white'
            }`}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 sm:h-3 sm:w-3 ${spinning ? 'animate-spin' : ''}`}
              strokeWidth={1.5}
            />
          </button>
          <button
            type="button"
            onClick={onOpenWatch}
            title="全屏单看此直播间"
            aria-label="全屏单看此直播间"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-[#08090d]/85 text-zinc-300 hover:bg-[#191c24] hover:text-white sm:h-6 sm:w-6"
          >
            <ExternalLink className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={onRemove}
            title="移除此屏"
            aria-label="移除此屏"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-[#08090d]/85 text-zinc-300 hover:bg-[#191c24] hover:text-red-400 sm:h-6 sm:w-6"
          >
            <X className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* 底部单格控制条 */}
      <div
        className={`flex flex-wrap items-center justify-between gap-1.5 border-t border-white/[0.08] bg-[#0b0c10] sm:flex-nowrap ${
          compact ? 'min-h-[38px] px-2 py-1' : 'min-h-[44px] gap-2 px-3 py-1.5'
        }`}
      >
        <div className="min-w-0 flex-1 truncate text-xs text-zinc-300">
          {resolved?.title || slot.title || (isLoading ? '正在获取直播流…' : slot.roomId)}
        </div>

        <div className={`flex shrink-0 items-center ${compact ? 'gap-1' : 'gap-1.5'}`}>
          {resolved && resolved.qualities.length > 1 && (
            <select
              aria-label="切换此屏画质"
              value={quality ?? resolved.requestedQuality}
              onChange={e => setQuality(Number(e.target.value))}
              className={`no-mobile-zoom-guard h-8 rounded border border-white/[0.08] bg-[#191c24] text-xs text-zinc-300 focus:outline-none sm:h-6 sm:text-[11px] ${
                compact ? 'max-w-[68px] px-1' : 'px-1.5'
              }`}
            >
              {resolved.qualities.map(q => (
                <option key={q.value} value={q.value}>
                  {q.label}
                </option>
              ))}
            </select>
          )}

          {!iosDevice && !effectiveMuted && (
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={e => onVolumeChange(Number(e.target.value))}
              title={`音量 ${volume}%`}
              aria-label={`调节 ${resolved?.anchorName || slot.anchorName} 音量`}
              className={`h-1 cursor-pointer accent-amber-400 ${
                compact ? 'w-11 xl:w-14' : 'w-14 sm:w-16'
              }`}
            />
          )}

          <button
            type="button"
            onClick={onToggleMute}
            title={effectiveMuted ? '开启此屏声音（可多屏同时播放）' : '静音此屏'}
            aria-label={effectiveMuted ? '开启此屏声音' : '静音此屏'}
            className={`inline-flex h-8 items-center justify-center gap-1 rounded-md border text-xs font-medium transition-colors sm:h-6 sm:text-[11px] ${
              compact ? 'w-8 px-0 sm:w-6 2xl:w-auto 2xl:px-2' : 'px-2'
            } ${
              !effectiveMuted
                ? 'border-transparent bg-amber-400 text-[#0b0c10] hover:bg-amber-300'
                : 'border-white/[0.08] bg-[#191c24] text-zinc-300 hover:border-white/15 hover:text-zinc-100'
            }`}
          >
            {effectiveMuted ? (
              <VolumeX className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.5} />
            ) : (
              <Volume2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.75} />
            )}
            <span className={compact ? 'hidden 2xl:inline' : ''}>
              {effectiveMuted ? '静音' : '有声'}
            </span>
          </button>

          {showSolo && (
            <button
              type="button"
              onClick={onSolo}
              title={isSoloActive ? '当前仅此屏发声' : '仅听此屏（静音其他画面）'}
              aria-label="仅听此屏"
              className={`inline-flex h-8 items-center justify-center gap-1 rounded-md border text-xs font-medium transition-colors sm:h-6 sm:text-[11px] ${
                compact ? 'w-8 px-0 sm:w-6 2xl:w-auto 2xl:px-2' : 'px-2'
              } ${
                isSoloActive
                  ? 'border-amber-400/35 bg-amber-400/12 text-amber-300'
                  : 'border-white/[0.08] bg-[#191c24] text-zinc-400 hover:border-white/15 hover:text-zinc-100'
              }`}
            >
              <Headphones className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.5} />
              <span className={compact ? 'hidden 2xl:inline' : ''}>独奏</span>
            </button>
          )}

          {danmakuSupported && (
            <button
              type="button"
              onClick={onToggleDanmaku}
              title={danmakuEnabled ? '关闭此屏弹幕' : '开启此屏弹幕'}
              aria-label={danmakuEnabled ? '关闭此屏弹幕' : '开启此屏弹幕'}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors sm:h-6 sm:w-6 ${
                danmakuEnabled
                  ? 'border-amber-400/35 bg-amber-400/12 text-amber-300 hover:bg-amber-400/20'
                  : 'border-white/[0.08] bg-[#191c24] text-zinc-500 hover:border-white/15 hover:text-zinc-200'
              }`}
            >
              <MessageSquareText className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.5} />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleFav}
            title={isFav ? '取消收藏' : '收藏主播'}
            aria-label={isFav ? '取消收藏' : '收藏主播'}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md border sm:h-6 sm:w-6 ${
              isFav
                ? 'border-amber-400/35 bg-amber-400/10 text-amber-400'
                : 'border-white/[0.08] bg-[#191c24] text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Bookmark
              className="h-3.5 w-3.5 sm:h-3 sm:w-3"
              strokeWidth={1.5}
              fill={isFav ? 'currentColor' : 'none'}
            />
          </button>
        </div>
      </div>
    </div>
  );
}

export function LiveMultiPage() {
  useDocumentTitle('多屏同看监视墙');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const iosDevice = useMemo(() => isIosDevice(), []);
  const {
    settings: danmakuSettings,
    updateSettings: updateDanmakuSettings,
    resetSettings: resetDanmakuSettings,
  } = useLiveDanmakuSettings();
  const [slots, setSlots] = useState<LiveSourceRef[]>(() => loadMultiSlots());
  const [layout, setLayout] = useState<LiveMultiLayout>(() => loadMultiLayout());
  const [unmutedKeys, setUnmutedKeys] = useState<Set<string>>(() => {
    const initial = loadMultiSlots();
    return initial.length > 0 ? new Set([getSlotKey(initial[0])]) : new Set();
  });
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [defaultDanmakuOn, setDefaultDanmakuOn] = useState(true);
  const [danmakuOverrides, setDanmakuOverrides] = useState<Record<string, boolean>>({});
  const [resolvedRoomIds, setResolvedRoomIds] = useState<Record<string, string>>({});
  const danmakuOverlayMapRef = useRef<Map<string, LiveDanmakuOverlayHandle>>(new Map());
  const [pickerOpen, setPickerOpen] = useState(() => loadMultiSlots().length < 2);
  const [addInput, setAddInput] = useState('');
  const [addError, setAddError] = useState('');
  const [saveOpen, setSaveOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(curr => (curr === msg ? null : curr)), 2200);
  };

  useEffect(() => {
    saveMultiSlots(slots);
  }, [slots]);

  useEffect(() => {
    saveMultiLayout(layout);
  }, [layout]);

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
    queryKey: ['live', 'presets', 'multi'],
    queryFn: liveApi.getMultiPresets,
    staleTime: 30_000,
  });

  const favSet = useMemo(() => new Set((favData?.items ?? []).map(f => f.id)), [favData?.items]);

  const toggleFavMut = useMutation({
    mutationFn: async (slot: LiveSourceRef) => {
      const id = `${slot.platform}:${slot.roomId}`;
      if (favSet.has(id)) {
        await liveApi.removeFavorite(id);
        return false;
      }
      await liveApi.addFavorite({
        platform: slot.platform,
        roomId: slot.roomId,
        anchorName: slot.anchorName,
        avatar: slot.avatar || '',
        title: slot.title || '',
      });
      return true;
    },
    onSuccess: added => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'favorites'] });
      showToast(added ? '已收藏主播' : '已取消收藏');
    },
  });

  const savePresetMut = useMutation({
    mutationFn: (name: string) => liveApi.saveMultiPreset({ name, layout, slots }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'presets', 'multi'] });
      setSaveOpen(false);
      setPresetName('');
      showToast('已保存多屏布局预设');
    },
  });

  const deletePresetMut = useMutation({
    mutationFn: (id: string) => liveApi.removeMultiPreset(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'presets', 'multi'] });
      showToast('已删除多屏预设');
    },
  });

  const handleAddByInput = async (e: FormEvent) => {
    e.preventDefault();
    const raw = addInput.trim();
    if (!raw) return;
    setAddError('');
    try {
      const parsed = await liveApi.parseInput(raw);
      const exists = slots.some(s => s.platform === parsed.platform && s.roomId === parsed.roomId);
      if (exists) {
        showToast('该直播间已在多屏列表中');
        setAddInput('');
        return;
      }
      const nextSlot: LiveSourceRef = {
        platform: parsed.platform,
        roomId: parsed.roomId,
        anchorName: `${PLATFORM_META[parsed.platform].short} ${parsed.roomId}`,
      };
      if (slots.length === 0) {
        setUnmutedKeys(new Set([getSlotKey(nextSlot)]));
      }
      setSlots(prev => [...prev, nextSlot].slice(0, 9));
      setAddInput('');
    } catch (err) {
      setAddError(err instanceof Error ? err.message : '无法解析该链接');
    }
  };

  const activeLayoutMeta = LAYOUT_OPTIONS.find(l => l.id === layout) ?? LAYOUT_OPTIONS[2];
  const visibleSlots = useMemo(
    () => slots.slice(0, activeLayoutMeta.maxSlots),
    [slots, activeLayoutMeta.maxSlots],
  );
  const selectedMultiKeys = useMemo(
    () => visibleSlots.map(s => getSlotKey(s)),
    [visibleSlots],
  );

  const isCellDanmakuOn = useCallback(
    (slot: LiveSourceRef) => {
      if (!isDanmakuSupportedPlatform(slot.platform)) return false;
      const key = getSlotKey(slot);
      return danmakuOverrides[key] ?? defaultDanmakuOn;
    },
    [danmakuOverrides, defaultDanmakuOn],
  );

  const danmakuSupportedVisible = useMemo(
    () => visibleSlots.filter(s => isDanmakuSupportedPlatform(s.platform)),
    [visibleSlots],
  );

  const activeDanmakuSubs = useMemo(() => {
    const subs: Array<{ slotKey: string; platform: WebLivePlatform; roomId: string }> = [];
    for (const slot of visibleSlots) {
      if (!isDanmakuSupportedPlatform(slot.platform)) continue;
      const slotKey = getSlotKey(slot);
      if (!(danmakuOverrides[slotKey] ?? defaultDanmakuOn)) continue;
      subs.push({
        slotKey,
        platform: slot.platform,
        roomId: resolvedRoomIds[slotKey] || slot.roomId,
      });
    }
    return subs;
  }, [visibleSlots, danmakuOverrides, defaultDanmakuOn, resolvedRoomIds]);

  const activeDanmakuCount = activeDanmakuSubs.length;
  const [cellSuperchats, setCellSuperchats] = useState<Record<string, ActiveSuperchatItem[]>>({});
  const showStageScRef = useRef(danmakuSettings.showStageSc);
  showStageScRef.current = danmakuSettings.showStageSc;
  const activeDanmakuSubsRef = useRef(activeDanmakuSubs);
  activeDanmakuSubsRef.current = activeDanmakuSubs;
  const activeDanmakuSig = activeDanmakuSubs
    .map(s => `${s.slotKey}=${s.platform}:${s.roomId}`)
    .join('|');

  useEffect(() => {
    const subs = activeDanmakuSubsRef.current;
    if (!activeDanmakuSig || subs.length === 0) return;

    const routeMap = new Map<string, string[]>();
    for (const sub of subs) {
      const targetKey = `${sub.platform}:${sub.roomId}`;
      const list = routeMap.get(targetKey);
      if (list) {
        list.push(sub.slotKey);
      } else {
        routeMap.set(targetKey, [sub.slotKey]);
      }
    }

    const unsub = subscribeLiveDanmakuMulti(
      subs.map(s => ({ platform: s.platform, roomId: s.roomId })),
      ev => {
        if (ev.type === 'status') return;
        const targetKey = `${ev.platform}:${ev.roomId}`;
        const slotKeys = routeMap.get(targetKey);
        if (!slotKeys) return;

        if (ev.type === 'superchat_delete') {
          if (ev.deleteIds?.length) {
            setCellSuperchats(prev => {
              let changed = false;
              const next = { ...prev };
              for (const slotKey of slotKeys) {
                const list = prev[slotKey];
                if (!list?.length) continue;
                const updated = removeSuperchatsByIds(list, ev.platform, ev.roomId, ev.deleteIds!);
                if (updated !== list) {
                  next[slotKey] = updated;
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
          return;
        }

        if (ev.type === 'superchat') {
          const now = Date.now();
          const scItem = toActiveSuperchatItem(ev);
          setCellSuperchats(prev => {
            const next = { ...prev };
            for (const slotKey of slotKeys) {
              next[slotKey] = upsertSuperchatList(prev[slotKey] ?? [], scItem, now, 12);
            }
            return next;
          });
        }

        if (ev.type !== 'superchat' || !showStageScRef.current) {
          for (const slotKey of slotKeys) {
            danmakuOverlayMapRef.current.get(slotKey)?.push({
              text: ev.text,
              segments: ev.segments,
              color: ev.color,
              isSuperchat: ev.type === 'superchat',
              price: ev.price,
            });
          }
        }
      },
    );

    return () => {
      unsub();
    };
  }, [activeDanmakuSig]);

  const handleRegisterDanmakuOverlay = useCallback(
    (slotKey: string, handle: LiveDanmakuOverlayHandle | null) => {
      if (handle) {
        danmakuOverlayMapRef.current.set(slotKey, handle);
      } else {
        danmakuOverlayMapRef.current.delete(slotKey);
      }
    },
    [],
  );

  const handleResolvedRoomId = useCallback((slotKey: string, roomId: string) => {
    setResolvedRoomIds(prev => (prev[slotKey] === roomId ? prev : { ...prev, [slotKey]: roomId }));
  }, []);

  const handleToggleCellDanmaku = useCallback(
    (slot: LiveSourceRef) => {
      const key = getSlotKey(slot);
      setDanmakuOverrides(prev => {
        const current = prev[key] ?? defaultDanmakuOn;
        return { ...prev, [key]: !current };
      });
    },
    [defaultDanmakuOn],
  );

  const handleDanmakuAllOn = () => {
    setDefaultDanmakuOn(true);
    setDanmakuOverrides({});
  };

  const handleDanmakuAllOff = () => {
    setDefaultDanmakuOn(false);
    setDanmakuOverrides({});
  };

  const getCellVolume = (key: string) => volumes[key] ?? DEFAULT_CELL_VOLUME;
  const isCellActiveAudio = (key: string) => unmutedKeys.has(key) && getCellVolume(key) > 0;
  const activeAudioKeys = selectedMultiKeys.filter(isCellActiveAudio);
  const activeAudioCount = activeAudioKeys.length;

  const removeSlotAudioState = (key: string) => {
    setUnmutedKeys(prev => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setVolumes(prev => {
      if (!(key in prev)) return prev;
      const { [key]: _, ...rest } = prev;
      return rest;
    });
    setDanmakuOverrides(prev => {
      if (!(key in prev)) return prev;
      const { [key]: _, ...rest } = prev;
      return rest;
    });
    setResolvedRoomIds(prev => {
      if (!(key in prev)) return prev;
      const { [key]: _, ...rest } = prev;
      return rest;
    });
  };

  const handleToggleCellMute = (key: string) => {
    if (isCellActiveAudio(key)) {
      setUnmutedKeys(prev => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      return;
    }
    setUnmutedKeys(prev => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    if (getCellVolume(key) <= 0) {
      setVolumes(prev => ({ ...prev, [key]: DEFAULT_CELL_VOLUME }));
    }
  };

  const handleCellVolumeChange = (key: string, nextVol: number) => {
    const clamped = Math.max(0, Math.min(100, nextVol));
    setVolumes(prev => ({ ...prev, [key]: clamped }));
    setUnmutedKeys(prev => {
      const next = new Set(prev);
      if (clamped <= 0) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleSoloCell = (key: string) => {
    setUnmutedKeys(new Set([key]));
    if (getCellVolume(key) <= 0) {
      setVolumes(prev => ({ ...prev, [key]: DEFAULT_CELL_VOLUME }));
    }
  };

  const handleUnmuteAll = () => {
    setUnmutedKeys(new Set(selectedMultiKeys));
    setVolumes(prev => {
      let changed = false;
      const next = { ...prev };
      for (const key of selectedMultiKeys) {
        if ((next[key] ?? DEFAULT_CELL_VOLUME) <= 0) {
          next[key] = DEFAULT_CELL_VOLUME;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const handleMuteAll = () => {
    setUnmutedKeys(new Set());
  };

  const toggleFromFavorite = (fav: LiveSourceRef) => {
    const key = getSlotKey(fav);
    const existingIdx = slots.findIndex(s => getSlotKey(s) === key);
    if (existingIdx >= 0) {
      setSlots(prev => prev.filter((_, i) => i !== existingIdx));
      removeSlotAudioState(key);
      return;
    }
    if (slots.length >= activeLayoutMeta.maxSlots) {
      showToast(`当前 ${activeLayoutMeta.label} 布局已满，请先移出一屏或切换更大布局`);
      return;
    }
    if (slots.length === 0) {
      setUnmutedKeys(new Set([key]));
    }
    setSlots(prev => [...prev, fav].slice(0, 9));
  };

  const quickFillLiveFavs = () => {
    const statuses = favData?.statuses ?? {};
    const liveFavs = (favData?.items ?? [])
      .filter(f => statuses[f.id]?.isLive)
      .sort((a, b) => (statuses[b.id]?.online ?? 0) - (statuses[a.id]?.online ?? 0))
      .slice(0, activeLayoutMeta.maxSlots)
      .map(f => ({
        platform: f.platform,
        roomId: f.roomId,
        anchorName: statuses[f.id]?.anchorName || f.anchorName,
        avatar: statuses[f.id]?.avatar || f.avatar,
        title: statuses[f.id]?.title || f.title,
      }));
    if (liveFavs.length === 0) {
      showToast('当前暂无正在开播的收藏主播');
      return;
    }
    setSlots(liveFavs);
    setUnmutedKeys(new Set([getSlotKey(liveFavs[0])]));
    setPickerOpen(false);
    showToast(`已一键载入 ${liveFavs.length} 个开播收藏`);
  };

  const handleSendFirstTwoToDual = () => {
    if (slots.length < 2) {
      showToast('请至少添加 2 个直播间后再切入双房合并');
      return;
    }
    assignDualSlot('a', slots[0]);
    assignDualSlot('b', slots[1]);
    navigate('/live/studio');
  };

  const gridClass =
    layout === '1+1'
      ? 'grid-cols-1 md:grid-cols-2'
      : layout === '1+3'
        ? 'grid-cols-1 md:grid-cols-[2fr_1fr] md:grid-rows-3'
        : layout === '3x3'
          ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3'
          : 'grid-cols-1 md:grid-cols-2';

  return (
    <LiveShell
      fullBleed
      rightSlot={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPickerOpen(v => !v)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              pickerOpen
                ? 'border-amber-400/40 bg-amber-400/12 text-amber-300'
                : 'border-white/[0.08] bg-[#191c24] text-zinc-200 hover:bg-[#212530]'
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>{pickerOpen ? '收起选房栏' : '从收藏选房'}</span>
          </button>

          {isPreview && (
            <select aria-label="多屏布局" className="pv-multi-layout md:hidden"
              value={layout} onChange={e => setLayout(e.target.value as LiveMultiLayout)}>
              {LAYOUT_OPTIONS.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
            </select>
          )}
          <div className="hidden items-center gap-1 rounded-lg border border-white/[0.08] bg-[#12141a] p-1 md:inline-flex">
            {LAYOUT_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={layout === opt.id}
                onClick={() => setLayout(opt.id)}
                className={`h-6 rounded px-2 text-xs font-medium transition-colors ${
                  layout === opt.id
                    ? 'bg-[#191c24] text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={slots.length < 2}
            onClick={handleSendFirstTwoToDual}
            className="hidden h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-200 hover:bg-[#212530] disabled:opacity-40 sm:inline-flex"
          >
            <PictureInPicture2 className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>前两屏切双房合并</span>
          </button>

          <button
            type="button"
            disabled={slots.length === 0}
            onClick={() => {
              setPresetName(`多屏布局 (${slots.length}路)`);
              setSaveOpen(true);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-medium text-[#0b0c10] hover:bg-white disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>保存预设</span>
          </button>
        </div>
      }
    >
      <div className="pv-multi mx-auto flex w-full flex-col gap-3 p-3 sm:p-4">
        {/* 快捷添加、预设恢复与一键填满栏 */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#12141a] p-3">
          <form onSubmit={handleAddByInput} className="flex min-w-0 flex-1 flex-col gap-1.5 sm:min-w-[260px]">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={addInput}
                onChange={e => {
                  setAddInput(e.target.value);
                  if (addError) setAddError('');
                }}
                aria-label="要加入多屏的房间"
                placeholder={isPreview ? '直播链接或 B 站房间号' : '输入 B 站房间号或抖音 / 虎牙 / 斗鱼链接添加到多屏墙'}
                className="h-9 flex-1 rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-white/20 focus:outline-none sm:h-8"
              />
              <button
                type="submit"
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs text-zinc-100 hover:bg-[#212530] sm:h-8"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>加屏</span>
              </button>
            </div>
            {addError && <span className="text-xs text-red-400">{addError}</span>}
          </form>

          <div className="flex flex-wrap items-center gap-2">
            {visibleSlots.length > 1 && (
              <div className="inline-flex h-8 items-center divide-x divide-white/[0.08] overflow-hidden rounded-lg border border-white/[0.08] bg-[#191c24] text-xs">
                <span className="inline-flex h-full items-center gap-1 px-2 text-zinc-400">
                  {activeAudioCount > 0 ? (
                    <Volume2 className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5 text-zinc-500" strokeWidth={1.5} />
                  )}
                  <span className="font-mono text-[11px] text-zinc-300">
                    {activeAudioCount}/{visibleSlots.length}
                  </span>
                </span>
                {activeAudioCount < visibleSlots.length && (
                  <button
                    type="button"
                    onClick={handleUnmuteAll}
                    title="同时开启当前所有画面的声音"
                    className="h-full px-2 text-zinc-200 hover:bg-[#212530]"
                  >
                    全开声
                  </button>
                )}
                {activeAudioCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMuteAll}
                    title="静音当前所有画面"
                    className="h-full px-2 text-zinc-300 hover:bg-[#212530] hover:text-zinc-100"
                  >
                    全静音
                  </button>
                )}
              </div>
            )}

            {danmakuSupportedVisible.length > 0 && (
              <div className="inline-flex items-center gap-1.5">
                <div className="inline-flex h-8 items-center divide-x divide-white/[0.08] overflow-hidden rounded-lg border border-white/[0.08] bg-[#191c24] text-xs">
                  <span className="inline-flex h-full items-center gap-1 px-2 text-zinc-400">
                    <MessageSquareText
                      className={`h-3.5 w-3.5 ${
                        activeDanmakuCount > 0 ? 'text-amber-400' : 'text-zinc-500'
                      }`}
                      strokeWidth={1.6}
                    />
                    <span className="font-mono text-[11px] text-zinc-300">
                      {activeDanmakuCount}/{danmakuSupportedVisible.length}
                    </span>
                  </span>
                  {activeDanmakuCount < danmakuSupportedVisible.length && (
                    <button
                      type="button"
                      onClick={handleDanmakuAllOn}
                      title="开启所有支持平台的画内弹幕"
                      className="h-full px-2 text-zinc-200 hover:bg-[#212530]"
                    >
                      全开弹幕
                    </button>
                  )}
                  {activeDanmakuCount > 0 && (
                    <button
                      type="button"
                      onClick={handleDanmakuAllOff}
                      title="关闭当前所有画内弹幕"
                      className="h-full px-2 text-zinc-300 hover:bg-[#212530] hover:text-zinc-100"
                    >
                      全关弹幕
                    </button>
                  )}
                </div>
                <LiveDanmakuSettingsPopover
                  settings={danmakuSettings}
                  onChange={updateDanmakuSettings}
                  onReset={resetDanmakuSettings}
                  align="right"
                  placement="bottom"
                  compact
                />
              </div>
            )}

            {(favData?.items ?? []).length > 0 && (
              <button
                type="button"
                onClick={quickFillLiveFavs}
                className="h-8 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-200 hover:bg-[#212530]"
              >
                一键填满开播收藏
              </button>
            )}

            {(presetsData?.items ?? []).map(p => (
              <div
                key={p.id}
                className="inline-flex h-8 items-center overflow-hidden rounded-lg border border-white/[0.08] bg-[#191c24]"
              >
                <button
                  type="button"
                  onClick={() => {
                    setLayout(p.layout);
                    setSlots(p.slots);
                    setUnmutedKeys(p.slots.length > 0 ? new Set([getSlotKey(p.slots[0])]) : new Set());
                    setPickerOpen(false);
                    showToast(`已载入多屏预设：${p.name}`);
                  }}
                  className="px-2.5 text-xs text-zinc-200 hover:bg-[#212530]"
                >
                  {p.name}
                </button>
                <button
                  type="button"
                  onClick={() => deletePresetMut.mutate(p.id)}
                  aria-label={`删除预设 ${p.name}`}
                  className="px-1.5 text-zinc-500 hover:text-red-400"
                >
                  <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                </button>
              </div>
            ))}

            {slots.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSlots([]);
                  setUnmutedKeys(new Set());
                  setVolumes({});
                  setDanmakuOverrides({});
                  setResolvedRoomIds({});
                  setPickerOpen(true);
                }}
                className="h-8 rounded-lg px-2 text-xs text-zinc-400 hover:bg-[#191c24] hover:text-red-300"
              >
                清空
              </button>
            )}
          </div>
        </div>

        {/* 可折叠可视化收藏选房面板（含搜索、开播状态、点击勾选/移出） */}
        {pickerOpen && (
          <LiveFavoritesPanel
            mode="multi"
            favorites={favData?.items ?? []}
            statuses={favData?.statuses}
            isRefreshing={favRefreshing}
            onRefresh={async () => {
              await liveApi.getFavorites(true, true);
              await refetchFavs();
              showToast('已刷新收藏主播开播状态');
            }}
            selectedMultiKeys={selectedMultiKeys}
            onToggleMultiSlot={toggleFromFavorite}
            collapsedLimit={8}
          />
        )}

        {slots.length > 4 && layout === '3x3' && (
          <div className="rounded-lg border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
            同时解码超过 4 路高清直播会占用较高 GPU 与带宽，可在单格底部适当调低非主看画面的画质。
          </div>
        )}

        {/* 多屏监视墙 */}
        {visibleSlots.length === 0 ? (
          <div className="pv-studio-empty flex flex-col items-center justify-center gap-3 rounded-xl border border-white/[0.08] bg-[#12141a] py-20 text-center">
            {isPreview && <PictureInPicture2 size={32} strokeWidth={1.5} />}
            <p className="text-sm font-medium text-zinc-200">{isPreview ? '选择第一间直播' : '多屏监视墙暂无直播间'}</p>
            <p className="max-w-md text-xs text-zinc-500">
              {isPreview ? '从收藏添加房间，或粘贴直播链接。每个画面可以单独调节音量。'
                : '可在上方直接输入链接加屏，或去「网络直播大厅」点击任意卡片的「+ 多屏」加入。支持每屏独立开关与调节音量，也可一键独奏只听单屏。'}
            </p>
            <button
              type="button"
              onClick={() => navigate('/live')}
              className="mt-1 h-8 rounded-lg bg-zinc-100 px-3.5 text-xs font-medium text-[#0b0c10] hover:bg-white"
            >
              前往直播大厅选房
            </button>
          </div>
        ) : (
          <div className={`grid ${layout === '3x3' ? 'gap-2.5' : 'gap-3'} ${gridClass}`}>
            {visibleSlots.map((slot, idx) => {
              const slotKey = getSlotKey(slot);
              const isUnmuted = unmutedKeys.has(slotKey);
              const cellVolume = getCellVolume(slotKey);
              const isSoloActive = activeAudioCount === 1 && activeAudioKeys[0] === slotKey;
              const danmakuSupported = isDanmakuSupportedPlatform(slot.platform);
              const danmakuEnabled = isCellDanmakuOn(slot);

              return (
                <div
                  key={slotKey}
                  className={`min-w-0 ${layout === '1+3' && idx === 0 ? 'md:row-span-3' : ''}`}
                >
                  <MultiViewCell
                    slot={slot}
                    index={idx}
                    compact={layout === '3x3'}
                    isUnmuted={isUnmuted}
                    isSoloActive={isSoloActive}
                    showSolo={visibleSlots.length > 1}
                    volume={cellVolume}
                    iosDevice={iosDevice}
                    isFav={favSet.has(slotKey)}
                    danmakuSupported={danmakuSupported}
                    danmakuEnabled={danmakuEnabled}
                    danmakuSettings={danmakuSettings}
                    superchats={cellSuperchats[slotKey] ?? EMPTY_SC_LIST}
                    onRegisterDanmakuOverlay={handleRegisterDanmakuOverlay}
                    onResolvedRoomId={handleResolvedRoomId}
                    onToggleDanmaku={() => handleToggleCellDanmaku(slot)}
                    onRefreshed={anchorName => showToast(`已刷新「${anchorName}」直播流`)}
                    onToggleMute={() => handleToggleCellMute(slotKey)}
                    onVolumeChange={vol => handleCellVolumeChange(slotKey, vol)}
                    onSolo={() => handleSoloCell(slotKey)}
                    onToggleFav={() => toggleFavMut.mutate(slot)}
                    onRemove={() => {
                      setSlots(prev => prev.filter((_, i) => i !== idx));
                      removeSlotAudioState(slotKey);
                      setCellSuperchats(prev => {
                        if (!(slotKey in prev)) return prev;
                        const next = { ...prev };
                        delete next[slotKey];
                        return next;
                      });
                    }}
                    onOpenWatch={() =>
                      navigate(`/live/watch/${slot.platform}/${encodeURIComponent(slot.roomId)}`)
                    }
                  />
                </div>
              );
            })}

            {/* 柔和空屏占位槽（填补未满屏位，点击直接打开选房栏） */}
            {Array.from({
              length:
                layout === '3x3'
                  ? visibleSlots.length < 9
                    ? 1
                    : 0
                  : Math.max(0, activeLayoutMeta.maxSlots - visibleSlots.length),
            }).map((_, emptyIdx) => (
              <button
                key={`empty-${emptyIdx}`}
                type="button"
                onClick={() => setPickerOpen(true)}
                className="flex aspect-video flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/[0.1] bg-[#12141a]/45 text-zinc-500 transition-colors hover:border-white/20 hover:bg-[#12141a] hover:text-zinc-300"
              >
                <Plus className="h-4 w-4" strokeWidth={1.5} />
                <span className="font-mono text-xs">
                  空屏位 #{visibleSlots.length + emptyIdx + 1}
                </span>
                <span className="text-[11px]">
                  {pickerOpen ? '点击上方收藏主播快速填入' : '点击展开收藏选房栏'}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 保存多屏预设弹窗 */}
      {saveOpen && (
        <div className="pv-live-modal fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-sm rounded-xl border border-white/12 bg-[#12141a] p-5">
            <h2 className="text-sm font-medium text-zinc-100">保存多屏布局预设</h2>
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
                placeholder="例如：LPL 赛日四屏"
                className="h-9 w-full rounded-lg border border-white/12 bg-[#191c24] px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSaveOpen(false)}
                  className="h-8 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs text-zinc-300"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savePresetMut.isPending}
                  className="h-8 rounded-lg bg-amber-400 px-3 text-xs font-medium text-[#0b0c10] hover:bg-amber-300 disabled:opacity-50"
                >
                  保存
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {toast && (
        <div className="safe-toast-nav fixed left-1/2 z-50 -translate-x-1/2 rounded-lg border border-white/15 bg-[#191c24] px-3.5 py-2 text-xs text-zinc-100 shadow-lg">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
