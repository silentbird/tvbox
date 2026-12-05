import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Database,
  Link2,
  Loader2,
  Lock,
  MessageSquareText,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import type {
  DanmakuCandidate,
  DanmakuItem,
  DanmakuProviderInfo,
  DanmakuSearchAnime,
  DanmakuSettings,
  DanmakuShowBinding,
} from '../lib/types';

interface DanmakuModalProps {
  open: boolean;
  defaultQuery: string;
  defaultUrl?: string;
  loadedCount: number;
  sourceLabel: string | null;
  notice?: string | null;
  matching: boolean;
  candidates: DanmakuCandidate[];
  activeCandidateId: string | null;
  currentBinding: DanmakuShowBinding | null;
  usedBinding: boolean;
  settings: DanmakuSettings;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<DanmakuSettings>) => void;
  onRematch: (opts?: { sourceId?: string; ignoreBinding?: boolean }) => Promise<void> | void;
  onPickCandidate: (candidate: DanmakuCandidate, lockShow: boolean) => Promise<void>;
  onPickSearchEpisode: (
    anime: DanmakuSearchAnime,
    episodeId: string,
    episodeTitle: string,
    lockShow: boolean,
  ) => Promise<void>;
  onClearBinding: () => Promise<void>;
  onLoadDanmaku: (items: DanmakuItem[], label: string) => void;
  onClearDanmaku: () => void;
}

const DEFAULT_SOURCES: DanmakuProviderInfo[] = [
  { id: 'auto', name: '自动（按优先级回退）', type: 'auto', available: true, enabled: true },
  { id: 'catnode', name: 'CatNode 内置弹幕库', type: 'builtin', available: true, enabled: true },
  { id: 'public', name: '公共弹幕库 (logvardanmu)', type: 'public', available: true, enabled: true },
];

export function DanmakuModal({
  open,
  defaultQuery,
  defaultUrl = '',
  loadedCount,
  sourceLabel,
  notice,
  matching,
  candidates,
  activeCandidateId,
  currentBinding,
  usedBinding,
  settings,
  onClose,
  onUpdateSettings,
  onRematch,
  onPickCandidate,
  onPickSearchEpisode,
  onClearBinding,
  onLoadDanmaku,
  onClearDanmaku,
}: DanmakuModalProps) {
  const [searchKeyword, setSearchKeyword] = useState(defaultQuery);
  const [searchSourceId, setSearchSourceId] = useState(settings.activeSourceId || 'auto');
  const [lockOnManualPick, setLockOnManualPick] = useState(true);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [animes, setAnimes] = useState<DanmakuSearchAnime[]>([]);
  const [loadingEpKey, setLoadingEpKey] = useState<string | null>(null);
  const [loadingCandId, setLoadingCandId] = useState<string | null>(null);
  const [candError, setCandError] = useState<string | null>(null);
  const [clearingBind, setClearingBind] = useState(false);

  const [urlInput, setUrlInput] = useState(defaultUrl);
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [urlMsg, setUrlMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setSearchKeyword(defaultQuery);
  }, [defaultQuery]);

  useEffect(() => {
    setUrlInput(defaultUrl);
  }, [defaultUrl]);

  useBodyScrollLock(open);
  useEscapeKey(open, onClose);

  useEffect(() => {
    setSearchSourceId(settings.activeSourceId || 'auto');
  }, [settings.activeSourceId]);

  if (!open) return null;

  const availableSources = settings.sources?.length ? settings.sources : DEFAULT_SOURCES;

  const handleSourceChange = (nextSourceId: string) => {
    setSearchSourceId(nextSourceId);
    onUpdateSettings({ activeSourceId: nextSourceId });
    void onRematch({ sourceId: nextSourceId, ignoreBinding: true });
  };

  const handleSelectCandidate = async (cand: DanmakuCandidate) => {
    setLoadingCandId(cand.id);
    setCandError(null);
    try {
      await onPickCandidate(cand, lockOnManualPick);
      if (!settings.enabled) {
        onUpdateSettings({ enabled: true });
      }
    } catch (err) {
      setCandError(err instanceof Error ? err.message : '切换备选弹幕失败');
    } finally {
      setLoadingCandId(null);
    }
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = searchKeyword.trim();
    if (!q) return;
    setSearching(true);
    setSearchError(null);
    setAnimes([]);
    try {
      const res = await api.searchDanmaku(q, undefined, searchSourceId);
      setAnimes(res.animes);
      if (res.animes.length === 0) {
        setSearchError('未搜索到匹配作品，可尝试缩短片名、切换弹幕库或使用下方 XML 链接加载。');
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : '搜索弹幕失败');
    } finally {
      setSearching(false);
    }
  };

  const handlePickEpisode = async (anime: DanmakuSearchAnime, episodeId: string, episodeTitle: string) => {
    const key = `${anime.providerId}:${episodeId}`;
    setLoadingEpKey(key);
    setSearchError(null);
    try {
      await onPickSearchEpisode(anime, episodeId, episodeTitle, lockOnManualPick);
      if (!settings.enabled) {
        onUpdateSettings({ enabled: true });
      }
      onClose();
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : '加载分集弹幕失败');
    } finally {
      setLoadingEpKey(null);
    }
  };

  const handleLoadUrl = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setLoadingUrl(true);
    setUrlMsg(null);
    try {
      const res = await api.fetchDanmakuUrl(trimmed);
      if (res.items.length === 0) {
        setUrlMsg({ type: 'err', text: '地址可访问，但未解析出有效弹幕条数' });
        return;
      }
      onLoadDanmaku(res.items, '自定义弹幕链接');
      if (!settings.enabled) {
        onUpdateSettings({ enabled: true });
      }
      setUrlMsg({ type: 'ok', text: `已加载 ${res.count} 条弹幕` });
    } catch (err) {
      setUrlMsg({ type: 'err', text: err instanceof Error ? err.message : '加载失败' });
    } finally {
      setLoadingUrl(false);
    }
  };

  const handleUnlockBinding = async () => {
    setClearingBind(true);
    try {
      await onClearBinding();
    } finally {
      setClearingBind(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="safe-bottom flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()}
      >
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-white/15 sm:hidden" />
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <MessageSquareText className="h-4 w-4 shrink-0 text-amber-400" strokeWidth={1.75} />
            <div className="min-w-0">
              <h2 className="text-base font-medium text-white">弹幕设置与匹配切换</h2>
              <p className="truncate text-xs text-zinc-400 tabular-nums" title={sourceLabel || undefined}>
                {loadedCount > 0
                  ? `已加载 ${loadedCount} 条${sourceLabel ? ` · ${sourceLabel}` : ''}`
                  : '当前暂未加载弹幕'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {loadedCount > 0 && (
              <button
                type="button"
                onClick={onClearDanmaku}
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-xs text-zinc-300 hover:border-rose-400/40 hover:text-rose-200 sm:h-8"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空
              </button>
            )}
            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {/* 1. 弹幕库选择与同剧锁定状态 */}
          <section className="space-y-3 rounded-xl border border-white/8 bg-white/[0.025] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Database className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-xs font-semibold text-white">当前弹幕库</span>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={lockOnManualPick}
                  onChange={e => setLockOnManualPick(e.target.checked)}
                  className="h-3.5 w-3.5 accent-amber-400"
                />
                选定后记住本剧（切集自动沿用）
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={settings.activeSourceId || 'auto'}
                onChange={e => handleSourceChange(e.target.value)}
                className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white focus:border-amber-400/60 focus:outline-none"
              >
                {availableSources.map(src => (
                  <option
                    key={src.id}
                    value={src.id}
                    disabled={!src.available && src.id !== settings.activeSourceId}
                    className="bg-zinc-900"
                  >
                    {src.name}
                    {!src.available ? '（未运行/已停用）' : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={matching}
                onClick={() => void onRematch({ sourceId: settings.activeSourceId || 'auto' })}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.06] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-white/12 disabled:opacity-50"
              >
                {matching ? <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" /> : <RefreshCw className="h-3.5 w-3.5" />}
                重新匹配
              </button>
            </div>

            {currentBinding && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5 text-amber-200">
                  <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span className="truncate">
                    已锁定本剧：{currentBinding.animeTitle}（{currentBinding.providerLabel}）
                    {usedBinding ? ' · 本集已生效' : ''}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={clearingBind}
                  onClick={() => void handleUnlockBinding()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-400/30 bg-black/30 px-2 py-1 text-[11px] text-amber-200 hover:bg-black/50 disabled:opacity-50"
                >
                  {clearingBind ? <Loader2 className="h-3 w-3 animate-spin" /> : <Unlock className="h-3 w-3" />}
                  解除锁定
                </button>
              </div>
            )}

            {notice && (
              <p className="rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-xs text-amber-200/90">
                {notice}
              </p>
            )}
          </section>

          {/* 2. 自动匹配候选（一键切换备选版本/平台/季） */}
          <section className="space-y-2.5 rounded-xl border border-white/8 bg-white/[0.025] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                <h3 className="text-xs font-semibold text-white">
                  匹配候选与备选弹幕
                  {candidates.length > 0 && (
                    <span className="ml-1.5 font-normal text-zinc-400">({candidates.length})</span>
                  )}
                </h3>
              </div>
              <span className="text-[11px] text-zinc-500">弹幕不对时直接点选下方备选</span>
            </div>

            {candError && (
              <p className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {candError}
              </p>
            )}

            {matching && candidates.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                正在按片名、季号、年份与集数多维打分匹配...
              </div>
            ) : candidates.length === 0 ? (
              <p className="py-3 text-xs text-zinc-500">
                暂无自动匹配候选，可使用下方搜索或切换上方弹幕库后重新匹配。
              </p>
            ) : (
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {candidates.map(cand => {
                  const isActive = cand.id === activeCandidateId;
                  const isLoading = loadingCandId === cand.id;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      disabled={loadingCandId !== null}
                      onClick={() => void handleSelectCandidate(cand)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition disabled:opacity-60 ${
                        isActive
                          ? 'border-amber-400/60 bg-amber-400/15'
                          : 'border-white/8 bg-black/25 hover:border-amber-400/35 hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-white">
                            {cand.animeTitle}
                          </span>
                          {cand.typeDescription && (
                            <span className="shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-400">
                              {cand.typeDescription}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                          <span className="truncate text-zinc-200">{cand.episodeTitle}</span>
                          <span className="rounded bg-white/[0.07] px-1.5 py-0.5 text-[10px] text-zinc-300">
                            {cand.providerLabel}
                          </span>
                          {cand.reasons.map(reason => (
                            <span
                              key={reason}
                              className="rounded bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-300"
                            >
                              {reason}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                            cand.score >= 70
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : cand.score >= 45
                                ? 'bg-amber-400/15 text-amber-300'
                                : 'bg-white/8 text-zinc-400'
                          }`}
                        >
                          {cand.score}%
                        </span>
                        {isLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
                        ) : isActive ? (
                          <Check className="h-4 w-4 text-amber-400" />
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 3. 显示参数 */}
          <section className="space-y-3 rounded-xl border border-white/8 bg-white/[0.025] p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">显示参数</span>
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={e => onUpdateSettings({ enabled: e.target.checked })}
                  className="h-4 w-4 accent-amber-400"
                />
                显示弹幕
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs">
                <div className="mb-1 flex justify-between text-zinc-400">
                  <span>透明度</span>
                  <span className="text-zinc-200 tabular-nums">{Math.round(settings.opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={settings.opacity}
                  onChange={e => onUpdateSettings({ opacity: Number(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </label>

              <label className="block text-xs">
                <div className="mb-1 flex justify-between text-zinc-400">
                  <span>字号</span>
                  <span className="text-zinc-200 tabular-nums">{settings.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={14}
                  max={36}
                  step={1}
                  value={settings.fontSize}
                  onChange={e => onUpdateSettings({ fontSize: Number(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </label>

              <label className="block text-xs">
                <div className="mb-1 flex justify-between text-zinc-400">
                  <span>滚动时长（越小越快）</span>
                  <span className="text-zinc-200 tabular-nums">{settings.speed}s</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={10}
                  step={1}
                  value={Math.min(10, Math.max(2, settings.speed))}
                  onChange={e => onUpdateSettings({ speed: Number(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </label>

              <div className="text-xs">
                <div className="mb-1.5 text-zinc-400">显示区域</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { label: '1/4', value: 25 },
                    { label: '半屏', value: 50 },
                    { label: '3/4', value: 75 },
                    { label: '全屏', value: 100 },
                  ].map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onUpdateSettings({ area: opt.value })}
                      className={`rounded-lg py-1 text-center transition ${
                        settings.area === opt.value
                          ? 'bg-amber-400 font-semibold text-zinc-950'
                          : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* 4. 手动搜索在线弹幕 */}
          <section className="space-y-3 rounded-xl border border-white/8 bg-white/[0.025] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-white">手动搜索在线弹幕</h3>
                <p className="mt-0.5 text-[11px] text-zinc-500">
                  可指定任意已配置弹幕库按关键词精确查找分集
                </p>
              </div>
              <select
                value={searchSourceId}
                onChange={e => setSearchSourceId(e.target.value)}
                className="rounded-lg border border-white/10 bg-black/40 px-2.5 py-1 text-[11px] text-zinc-200 focus:border-amber-400/60 focus:outline-none"
              >
                {availableSources.map(src => (
                  <option
                    key={src.id}
                    value={src.id}
                    disabled={!src.available}
                    className="bg-zinc-900"
                  >
                    {src.name}
                  </option>
                ))}
              </select>
            </div>

            <form onSubmit={handleSearch} className="flex gap-2">
              <input
                type="text"
                value={searchKeyword}
                onChange={e => setSearchKeyword(e.target.value)}
                placeholder="输入片名搜索弹幕..."
                className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
              <button
                type="submit"
                disabled={searching || !searchKeyword.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                搜索
              </button>
            </form>

            {searchError && (
              <p className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {searchError}
              </p>
            )}

            {animes.length > 0 && (
              <div className="max-h-56 space-y-2.5 overflow-y-auto pr-1">
                {animes.map(anime => (
                  <div
                    key={`${anime.providerId}:${anime.animeId}`}
                    className="rounded-xl border border-white/8 bg-black/25 p-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-white">{anime.animeTitle}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          {anime.providerLabel}
                        </span>
                        {anime.typeDescription && (
                          <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-400">
                            {anime.typeDescription}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {anime.episodes.slice(0, 60).map(ep => {
                        const epKey = `${anime.providerId}:${ep.episodeId}`;
                        return (
                          <button
                            key={epKey}
                            type="button"
                            disabled={loadingEpKey !== null}
                            onClick={() => void handlePickEpisode(anime, ep.episodeId, ep.episodeTitle)}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-50"
                          >
                            {loadingEpKey === epKey && <Loader2 className="h-3 w-3 animate-spin" />}
                            {ep.episodeTitle}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 5. 手动粘贴 XML / JSON 弹幕地址 */}
          <section className="space-y-2.5 rounded-xl border border-white/8 bg-white/[0.025] p-4">
            <div className="flex items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5 text-amber-400" />
              <h3 className="text-xs font-semibold text-white">手动加载 XML / JSON 弹幕地址</h3>
            </div>
            <form onSubmit={handleLoadUrl} className="flex gap-2">
              <input
                type="url"
                value={urlInput}
                onChange={e => setUrlInput(e.target.value)}
                placeholder="https://example.com/danmaku.xml"
                className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
              <button
                type="submit"
                disabled={loadingUrl || !urlInput.trim()}
                className="rounded-xl border border-white/12 bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/15 disabled:opacity-50"
              >
                {loadingUrl ? '加载中...' : '加载'}
              </button>
            </form>
            {urlMsg && (
              <p className={`text-xs ${urlMsg.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}>
                {urlMsg.text}
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
