import { useState, type FormEvent } from 'react';
import { Loader2, MessageSquareText, Search, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import type { DanmakuItem, DanmakuSearchAnime, DanmakuSettings } from '../lib/types';

interface DanmakuModalProps {
  open: boolean;
  defaultQuery: string;
  defaultUrl?: string;
  loadedCount: number;
  sourceLabel: string | null;
  settings: DanmakuSettings;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<DanmakuSettings>) => void;
  onLoadDanmaku: (items: DanmakuItem[], label: string) => void;
  onClearDanmaku: () => void;
}

export function DanmakuModal({
  open,
  defaultQuery,
  defaultUrl = '',
  loadedCount,
  sourceLabel,
  settings,
  onClose,
  onUpdateSettings,
  onLoadDanmaku,
  onClearDanmaku,
}: DanmakuModalProps) {
  const [searchKeyword, setSearchKeyword] = useState(defaultQuery);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [animes, setAnimes] = useState<DanmakuSearchAnime[]>([]);
  const [loadingEpId, setLoadingEpId] = useState<string | null>(null);

  const [urlInput, setUrlInput] = useState(defaultUrl);
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [urlMsg, setUrlMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  if (!open) return null;

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = searchKeyword.trim();
    if (!q) return;
    setSearching(true);
    setSearchError(null);
    setAnimes([]);
    try {
      const res = await api.searchDanmaku(q);
      setAnimes(res.animes);
      if (res.animes.length === 0) {
        setSearchError('未搜索到匹配作品，可尝试缩短片名或使用下方 XML 链接加载。');
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : '搜索弹幕失败');
    } finally {
      setSearching(false);
    }
  };

  const handlePickEpisode = async (animeTitle: string, episodeId: string, episodeTitle: string) => {
    setLoadingEpId(episodeId);
    setSearchError(null);
    try {
      const res = await api.fetchDanmakuEpisode(episodeId);
      onLoadDanmaku(res.items, `${animeTitle} · ${episodeTitle}`);
      if (!settings.enabled) {
        onUpdateSettings({ enabled: true });
      }
      onClose();
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : '加载分集弹幕失败');
    } finally {
      setLoadingEpId(null);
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/12 bg-[#12141a] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/8 px-5 py-4">
          <div className="flex items-center gap-2">
            <MessageSquareText className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-white">弹幕设置与加载</h2>
              <p className="text-xs text-zinc-400">
                {loadedCount > 0
                  ? `当前已加载 ${loadedCount} 条弹幕${sourceLabel ? `（${sourceLabel}）` : ''}`
                  : '当前暂未加载弹幕'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {loadedCount > 0 && (
              <button
                type="button"
                onClick={onClearDanmaku}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-rose-400/40 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* 1. 显示设置 */}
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

          {/* 2. 在线弹幕库搜索 */}
          <section className="space-y-3 rounded-xl border border-white/8 bg-white/[0.025] p-4">
            <div>
              <h3 className="text-xs font-semibold text-white">搜索在线弹幕</h3>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                支持弹弹play 兼容接口或设置页配置的自建弹幕 API（如 danmu_api）
              </p>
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
                  <div key={anime.animeId} className="rounded-xl border border-white/8 bg-black/25 p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-white">{anime.animeTitle}</span>
                      {anime.typeDescription && (
                        <span className="shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-400">
                          {anime.typeDescription}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {anime.episodes.slice(0, 60).map(ep => (
                        <button
                          key={ep.episodeId}
                          type="button"
                          disabled={loadingEpId !== null}
                          onClick={() => void handlePickEpisode(anime.animeTitle, ep.episodeId, ep.episodeTitle)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-50"
                        >
                          {loadingEpId === ep.episodeId && <Loader2 className="h-3 w-3 animate-spin" />}
                          {ep.episodeTitle}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 3. 手动粘贴 XML / JSON 弹幕地址 */}
          <section className="space-y-2.5 rounded-xl border border-white/8 bg-white/[0.025] p-4">
            <h3 className="text-xs font-semibold text-white">手动加载 XML / JSON 弹幕地址</h3>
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
              <p
                className={`text-xs ${
                  urlMsg.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {urlMsg.text}
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
