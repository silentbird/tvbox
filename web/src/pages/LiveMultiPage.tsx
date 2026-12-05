import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  ExternalLink,
  PictureInPicture2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { LiveFavoritesPanel } from '../components/live/LiveFavoritesPanel';
import { LivePlayer } from '../components/live/LivePlayer';
import { LiveShell } from '../components/live/LiveShell';
import { liveApi } from '../lib/liveApi';
import {
  assignDualSlot,
  loadMultiLayout,
  loadMultiSlots,
  PLATFORM_META,
  saveMultiLayout,
  saveMultiSlots,
  type LiveMultiLayout,
  type LiveSourceRef,
} from '../lib/liveTypes';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const LAYOUT_OPTIONS: Array<{ id: LiveMultiLayout; label: string; maxSlots: number }> = [
  { id: '1+1', label: '1+1 并排', maxSlots: 2 },
  { id: '1+3', label: '1 主 + 3 副', maxSlots: 4 },
  { id: '2x2', label: '2×2 四宫格', maxSlots: 4 },
  { id: '3x3', label: '3×3 九宫格', maxSlots: 9 },
];

interface MultiCellProps {
  slot: LiveSourceRef;
  index: number;
  isSolo: boolean;
  isFav: boolean;
  onSolo: () => void;
  onToggleFav: () => void;
  onRemove: () => void;
  onOpenWatch: () => void;
}

function MultiViewCell({
  slot,
  index,
  isSolo,
  isFav,
  onSolo,
  onToggleFav,
  onRemove,
  onOpenWatch,
}: MultiCellProps) {
  const [quality, setQuality] = useState<number | undefined>(undefined);
  const [manualMute, setManualMute] = useState(false);

  const { data: resolved, isLoading, error, refetch } = useQuery({
    queryKey: ['live', 'resolve', slot.platform, slot.roomId, quality],
    queryFn: () => liveApi.resolveRoom(slot.platform, slot.roomId, quality),
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const meta = PLATFORM_META[slot.platform] || PLATFORM_META.direct;
  const effectiveMuted = !isSolo || manualMute;

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border bg-[#12141a] transition-colors ${
        isSolo ? 'border-amber-400/70' : 'border-white/[0.08]'
      }`}
    >
      <div className="relative aspect-video flex-1 overflow-hidden bg-[#06070a]">
        {error ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
            <p className="text-xs text-red-400">
              {error instanceof Error ? error.message : '加载失败'}
            </p>
            <button
              type="button"
              onClick={() => void refetch()}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-[#191c24] px-2.5 text-xs text-zinc-200"
            >
              <RefreshCw className="h-3 w-3" strokeWidth={1.5} />
              <span>重试</span>
            </button>
          </div>
        ) : resolved && !resolved.isLive ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 p-4 text-center">
            <span className="text-xs font-medium text-zinc-300">{resolved.anchorName}</span>
            <span className="text-[11px] text-zinc-500">当前未开播</span>
          </div>
        ) : (
          <LivePlayer
            sources={resolved?.sources ?? []}
            muted={effectiveMuted}
            volume={0.85}
            label={slot.anchorName}
            onRequestRefreshSources={() => void refetch()}
          />
        )}

        {/* 左上角克制信号标签 */}
        <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5">
          <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-white/10 bg-[#08090d]/80 px-2 text-xs text-zinc-100">
            <span className="font-mono text-[10px] text-zinc-400">{index + 1}</span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: meta.dotColor }} />
            <span className="max-w-[120px] truncate">{resolved?.anchorName || slot.anchorName}</span>
          </span>
        </div>

        {/* 右上角快捷操作 */}
        <div className="absolute right-2 top-2 flex items-center gap-1.5 sm:right-2.5 sm:top-2.5 sm:gap-1">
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
      <div className="flex min-h-[44px] items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0b0c10] px-3 py-1.5">
        <div className="min-w-0 flex-1 truncate text-xs text-zinc-300">
          {resolved?.title || slot.title || (isLoading ? '正在获取直播流…' : slot.roomId)}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {resolved && resolved.qualities.length > 1 && (
            <select
              aria-label="切换此屏画质"
              value={quality ?? resolved.requestedQuality}
              onChange={e => setQuality(Number(e.target.value))}
              className="no-mobile-zoom-guard h-8 rounded border border-white/[0.08] bg-[#191c24] px-1.5 text-xs text-zinc-300 focus:outline-none sm:h-6 sm:text-[11px]"
            >
              {resolved.qualities.map(q => (
                <option key={q.value} value={q.value}>
                  {q.label}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => {
              if (isSolo) {
                setManualMute(m => !m);
              } else {
                setManualMute(false);
                onSolo();
              }
            }}
            className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors sm:h-6 sm:px-2 sm:text-[11px] ${
              isSolo && !manualMute
                ? 'border-transparent bg-amber-400 text-[#0b0c10]'
                : 'border-white/[0.08] bg-[#191c24] text-zinc-300 hover:border-white/15'
            }`}
          >
            {effectiveMuted ? (
              <VolumeX className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.5} />
            ) : (
              <Volume2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.75} />
            )}
            <span>{isSolo && !manualMute ? '独奏中' : '仅听此屏'}</span>
          </button>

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

  const [slots, setSlots] = useState<LiveSourceRef[]>(() => loadMultiSlots());
  const [layout, setLayout] = useState<LiveMultiLayout>(() => loadMultiLayout());
  const [soloIndex, setSoloIndex] = useState(0);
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
      setSlots(prev => [
        ...prev,
        {
          platform: parsed.platform,
          roomId: parsed.roomId,
          anchorName: `${PLATFORM_META[parsed.platform].short} ${parsed.roomId}`,
        },
      ].slice(0, 9));
      setAddInput('');
    } catch (err) {
      setAddError(err instanceof Error ? err.message : '无法解析该链接');
    }
  };

  const activeLayoutMeta = LAYOUT_OPTIONS.find(l => l.id === layout) ?? LAYOUT_OPTIONS[2];
  const visibleSlots = slots.slice(0, activeLayoutMeta.maxSlots);
  const selectedMultiKeys = useMemo(
    () => visibleSlots.map(s => `${s.platform}:${s.roomId}`),
    [visibleSlots],
  );

  const toggleFromFavorite = (fav: LiveSourceRef) => {
    const key = `${fav.platform}:${fav.roomId}`;
    const existingIdx = slots.findIndex(s => `${s.platform}:${s.roomId}` === key);
    if (existingIdx >= 0) {
      setSlots(prev => prev.filter((_, i) => i !== existingIdx));
      if (soloIndex >= existingIdx && soloIndex > 0) setSoloIndex(s => s - 1);
      return;
    }
    if (slots.length >= activeLayoutMeta.maxSlots) {
      showToast(`当前 ${activeLayoutMeta.label} 布局已满，请先移出一屏或切换更大布局`);
      return;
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
    setSoloIndex(0);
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
        ? 'grid-cols-1 lg:grid-cols-[2fr_1fr] lg:grid-rows-3'
        : layout === '3x3'
          ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'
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

          <div className="hidden items-center gap-1 rounded-lg border border-white/[0.08] bg-[#12141a] p-1 md:inline-flex">
            {LAYOUT_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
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
      <div className="mx-auto flex max-w-[1600px] flex-col gap-4 p-4">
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
                placeholder="输入 B 站房间号或抖音 / 虎牙 / 斗鱼链接添加到多屏墙"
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
                    setSoloIndex(0);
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
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/[0.08] bg-[#12141a] py-20 text-center">
            <p className="text-sm font-medium text-zinc-200">多屏监视墙暂无直播间</p>
            <p className="max-w-md text-xs text-zinc-500">
              可在上方直接输入链接加屏，或去「网络直播大厅」点击任意卡片的「+ 多屏」加入。支持一键 Solo 独奏切换声音。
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
          <div className={`grid gap-3 ${gridClass}`}>
            {visibleSlots.map((slot, idx) => (
              <div
                key={`${slot.platform}:${slot.roomId}`}
                className={layout === '1+3' && idx === 0 ? 'lg:row-span-3' : ''}
              >
                <MultiViewCell
                  slot={slot}
                  index={idx}
                  isSolo={idx === Math.min(soloIndex, visibleSlots.length - 1)}
                  isFav={favSet.has(`${slot.platform}:${slot.roomId}`)}
                  onSolo={() => setSoloIndex(idx)}
                  onToggleFav={() => toggleFavMut.mutate(slot)}
                  onRemove={() => {
                    setSlots(prev => prev.filter((_, i) => i !== idx));
                    if (soloIndex >= idx && soloIndex > 0) setSoloIndex(s => s - 1);
                  }}
                  onOpenWatch={() =>
                    navigate(`/live/watch/${slot.platform}/${encodeURIComponent(slot.roomId)}`)
                  }
                />
              </div>
            ))}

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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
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
