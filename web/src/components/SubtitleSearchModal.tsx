import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  Download,
  FileText,
  Globe,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Subtitles,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import type {
  OnlineSubtitleItem,
  OnlineSubtitleSearchResponse,
  SubtitleLangFilter,
  SubtitleProviderId,
  SubtitleTrack,
  TMDBMediaType,
} from '../lib/types';
import type { PlayerEngineKind, PlayerSubtitleTrackInfo } from './UnifiedPlayerView';

interface SubtitleSearchModalProps {
  open: boolean;
  title: string;
  originalTitle?: string;
  fileName?: string;
  season?: number;
  episode?: number;
  tmdbId?: number;
  mediaType?: TMDBMediaType;
  imdbId?: string;
  activeEngine?: PlayerEngineKind;
  playerSubTracks: PlayerSubtitleTrackInfo[];
  selectedSubTrackId: number;
  mountedSubs: SubtitleTrack[];
  activeMountedUrl: string | null;
  onClose: () => void;
  onSelectTrack: (trackId: number) => void;
  onMountSubtitle: (sub: SubtitleTrack) => void;
}

const PROVIDER_OPTIONS: Array<{ id: SubtitleProviderId; label: string }> = [
  { id: 'all', label: '全部字幕库' },
  { id: 'xunlei', label: '迅雷字幕库' },
  { id: 'opensubtitles', label: 'OpenSubtitles' },
];

const LANG_OPTIONS: Array<{ id: SubtitleLangFilter; label: string }> = [
  { id: 'all', label: '全部语言' },
  { id: 'bilingual', label: '中英双语' },
  { id: 'zh-Hans', label: '简体中文' },
  { id: 'zh-Hant', label: '繁体中文' },
  { id: 'en', label: '英文' },
];

function formatDurationMs(ms?: number): string | null {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return null;
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function SubtitleSearchModal({
  open,
  title,
  originalTitle,
  fileName,
  season,
  episode,
  tmdbId,
  mediaType,
  imdbId,
  activeEngine,
  playerSubTracks,
  selectedSubTrackId,
  mountedSubs,
  activeMountedUrl,
  onClose,
  onSelectTrack,
  onMountSubtitle,
}: SubtitleSearchModalProps) {
  const [keyword, setKeyword] = useState('');
  const [provider, setProvider] = useState<SubtitleProviderId>('all');
  const [lang, setLang] = useState<SubtitleLangFilter>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OnlineSubtitleSearchResponse | null>(null);
  const [mountingId, setMountingId] = useState<string | null>(null);
  const [mountError, setMountError] = useState<string | null>(null);

  const [customUrl, setCustomUrl] = useState('');
  const [mountingUrl, setMountingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastAutoKeyRef = useRef<string>('');
  const reqSeqRef = useRef(0);

  useBodyScrollLock(open);
  useEscapeKey(open, onClose);

  const runSearch = useCallback(
    async (opts?: {
      customKeyword?: string;
      nextProvider?: SubtitleProviderId;
      nextLang?: SubtitleLangFilter;
    }) => {
      const kw = (opts?.customKeyword ?? keyword).trim();
      const prov = opts?.nextProvider ?? provider;
      const lg = opts?.nextLang ?? lang;

      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      setMountError(null);
      try {
        const res = await api.searchSubtitles({
          keyword: kw || undefined,
          title,
          originalTitle,
          fileName,
          season,
          episode,
          tmdbId,
          mediaType,
          imdbId,
          provider: prov,
          lang: lg,
        });
        if (seq !== reqSeqRef.current) return;
        setResult(res);
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        setError(err instanceof Error ? err.message : '在线字幕搜索失败，请稍后重试');
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [keyword, provider, lang, title, originalTitle, fileName, season, episode, tmdbId, mediaType, imdbId],
  );

  // 弹窗打开时自动按当前剧集信息搜索一次
  useEffect(() => {
    if (!open) return;
    const autoKey = `${title}|${originalTitle || ''}|${fileName || ''}|${season || ''}|${episode || ''}|${tmdbId || ''}`;
    if (lastAutoKeyRef.current !== autoKey) {
      lastAutoKeyRef.current = autoKey;
      setKeyword('');
      setResult(null);
      setError(null);
      void runSearch({ customKeyword: '' });
    } else if (!result && !loading) {
      void runSearch();
    }
  }, [open, title, originalTitle, fileName, season, episode, tmdbId, result, loading, runSearch]);

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch({ customKeyword: keyword });
  };

  const handleMountItem = async (item: OnlineSubtitleItem) => {
    setMountingId(item.id);
    setMountError(null);
    try {
      // 预拉一次确保服务端已解码缓存并验证字幕可用，避免挂载无效死链
      const checkRes = await fetch(item.proxyUrl, { method: 'GET' });
      if (!checkRes.ok) {
        let msg = `字幕下载失败 (HTTP ${checkRes.status})`;
        try {
          const data = (await checkRes.json()) as { error?: string };
          if (data.error) msg = data.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const subTrack: SubtitleTrack = {
        name: `[${item.language}] ${item.title}`,
        url: item.downloadUrl,
        proxyUrl: item.proxyUrl,
        lang: item.langCode,
        format: item.format,
      };
      onMountSubtitle(subTrack);
      onClose();
    } catch (err) {
      setMountError(err instanceof Error ? err.message : '字幕挂载失败');
    } finally {
      setMountingId(null);
    }
  };

  const handleMountCustomUrl = async (e: FormEvent) => {
    e.preventDefault();
    const raw = customUrl.trim();
    if (!raw) return;
    setMountingUrl(true);
    setUrlError(null);
    try {
      const extMatch = raw.split('?')[0].toLowerCase().match(/\.(srt|ass|ssa|vtt)$/);
      const format = extMatch ? extMatch[1] : 'srt';
      const guessedName = decodeURIComponent(raw.split('?')[0].split('/').pop() || `外挂字幕.${format}`);
      const proxyUrl = `/api/subtitles/download?${new URLSearchParams({
        url: raw,
        format,
        name: guessedName.slice(0, 120),
      }).toString()}`;
      const checkRes = await fetch(proxyUrl);
      if (!checkRes.ok) {
        let msg = `字幕下载失败 (HTTP ${checkRes.status})`;
        try {
          const data = (await checkRes.json()) as { error?: string };
          if (data.error) msg = data.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      onMountSubtitle({
        name: guessedName,
        url: raw,
        proxyUrl,
        format,
      });
      setCustomUrl('');
      onClose();
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : '字幕链接加载失败');
    } finally {
      setMountingUrl(false);
    }
  };

  const handleLocalFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      let text = '';
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      } catch {
        try {
          text = new TextDecoder('gb18030').decode(buf);
        } catch {
          text = new TextDecoder('utf-8').decode(buf);
        }
      }
      const cleanText = text.replace(/^\uFEFF/, '');
      const extMatch = file.name.toLowerCase().match(/\.(srt|ass|ssa|vtt)$/);
      const format = extMatch ? extMatch[1] : 'srt';
      const blob = new Blob([cleanText], { type: 'text/plain;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      onMountSubtitle({
        name: `本地 · ${file.name}`,
        url: blobUrl,
        proxyUrl: blobUrl,
        format,
      });
      onClose();
    } catch {
      setMountError('读取本地字幕文件失败');
    }
  };

  const episodeTag =
    episode && episode > 0
      ? `S${String(season && season > 0 ? season : 1).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
      : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="safe-bottom flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] text-zinc-100 shadow-2xl sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()}
      >
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between gap-3 border-b border-white/8 px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-400/12 text-amber-300">
              <Subtitles className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-white">在线字幕搜索与挂载</h3>
                {episodeTag && (
                  <span className="rounded bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-300">
                    {episodeTag}
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-zinc-400">
                {fileName || title}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/8 hover:text-white"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 搜索与筛选区 */}
        <div className="space-y-2.5 border-b border-white/8 bg-[#0e1015]/70 px-4 py-3 sm:px-5">
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
                placeholder={`输入片名 / 英文名 / S01E01 搜索（留空按当前集智能匹配）`}
                className="h-9 w-full rounded-lg border border-white/10 bg-[#171a22] pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-60"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              <span>搜索</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setKeyword('');
                void runSearch({ customKeyword: '' });
              }}
              title="按当前片名/文件名/IMDb 自动智能匹配"
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-[#171a22] px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-300" />
              <span className="hidden sm:inline">智能匹配</span>
            </button>
          </form>

          {/* 字幕库 & 语言过滤 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {PROVIDER_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setProvider(opt.id);
                    void runSearch({ nextProvider: opt.id });
                  }}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    provider === opt.id
                      ? 'bg-amber-400/18 text-amber-200 ring-1 ring-amber-400/35'
                      : 'bg-white/[0.04] text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {LANG_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setLang(opt.id);
                    void runSearch({ nextLang: opt.id });
                  }}
                  className={`rounded-md px-2 py-1 text-[11px] transition-colors ${
                    lang === opt.id
                      ? 'bg-white/14 font-medium text-white'
                      : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 字幕源命中概览 */}
          {result && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
              {result.providers.map(p => (
                <span
                  key={p.id}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${
                    p.ok
                      ? 'bg-white/[0.04] text-zinc-300'
                      : 'bg-rose-500/10 text-rose-300'
                  }`}
                >
                  <Globe className="h-3 w-3 opacity-70" />
                  <span>{p.name}</span>
                  <span className="tabular-nums opacity-80">
                    {p.ok ? `${p.count} 条` : `(${p.error || '超时'})`}
                  </span>
                </span>
              ))}
              {result.resolvedImdbId && (
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                  IMDb {result.resolvedImdbId}
                </span>
              )}
            </div>
          )}
        </div>

        {/* 影片自带（内封）与当前已加载轨道快捷切换 */}
        {playerSubTracks.length > 0 ? (
          <div className="space-y-2 border-b border-white/8 bg-white/[0.02] px-4 py-3 sm:px-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-zinc-200">影片自带 / 当前可用字幕轨道</span>
                <span className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                  {playerSubTracks.length} 轨
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  onSelectTrack(-1);
                }}
                className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                  selectedSubTrackId < 0
                    ? 'bg-amber-400/18 font-medium text-amber-200 ring-1 ring-amber-400/35'
                    : 'bg-white/6 text-zinc-400 hover:bg-white/12 hover:text-zinc-200'
                }`}
              >
                {selectedSubTrackId < 0 ? '✓ 已关闭字幕' : '关闭字幕'}
              </button>
            </div>
            <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pr-1">
              {playerSubTracks.map(track => {
                const isSelected = selectedSubTrackId === track.id;
                const isExt = Boolean(track.external || track.externalUrl);
                return (
                  <button
                    key={track.id}
                    type="button"
                    onClick={() => {
                      onSelectTrack(track.id);
                    }}
                    className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                      isSelected
                        ? 'border-emerald-400/45 bg-emerald-500/15 font-medium text-emerald-200'
                        : 'border-white/8 bg-[#171a22] text-zinc-300 hover:border-white/20 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {isSelected && <Check className="h-3 w-3 shrink-0 text-emerald-300" />}
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-medium ${
                        isExt
                          ? 'bg-amber-400/15 text-amber-300'
                          : 'bg-sky-400/15 text-sky-300'
                      }`}
                    >
                      {isExt ? '外挂' : '内封'}
                    </span>
                    <span className="truncate">{track.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : activeEngine === 'native' && /\.mkv\b/i.test(fileName || '') ? (
          <div className="border-b border-white/8 bg-amber-400/[0.05] px-4 py-2 text-[11px] text-amber-200/90 sm:px-5">
            浏览器原生播放器无法读取 MKV 内封字幕轨道；使用 Windows 桌面端 / iOS 客户端可直接切换影片自带内封字幕，或在下方直接在线搜索挂载。
          </div>
        ) : null}

        {/* 已挂载字幕快捷条（仅在当前轨道列表尚未展示时兜底显示） */}
        {mountedSubs.length > 0 && playerSubTracks.length === 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-white/8 bg-emerald-500/[0.05] px-4 py-2 text-[11px] sm:px-5">
            <span className="text-emerald-300/90">已挂载：</span>
            {mountedSubs.map(s => {
              const u = s.proxyUrl || s.url;
              const isActive = activeMountedUrl === u;
              return (
                <button
                  key={u}
                  type="button"
                  onClick={() => {
                    onMountSubtitle(s);
                    onClose();
                  }}
                  className={`inline-flex max-w-[240px] items-center gap-1 truncate rounded-md px-2 py-0.5 transition-colors ${
                    isActive
                      ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40'
                      : 'bg-white/6 text-zinc-300 hover:bg-white/12'
                  }`}
                >
                  {isActive && <Check className="h-3 w-3 shrink-0" />}
                  <span className="truncate">{s.name}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 搜索结果列表 */}
        <div className="min-h-[220px] flex-1 overflow-y-auto px-4 py-3 sm:px-5">
          {mountError && (
            <div className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {mountError}
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-14 text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
              <p className="text-xs">正在并发搜索迅雷字幕库与 OpenSubtitles…</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <p className="text-xs text-rose-300">{error}</p>
              <button
                type="button"
                onClick={() => void runSearch()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/6 px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/12"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重试搜索
              </button>
            </div>
          ) : !result || result.items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-zinc-400">
              <FileText className="h-7 w-7 opacity-40" strokeWidth={1.5} />
              <p className="text-xs text-zinc-300">未找到匹配的在线字幕</p>
              <p className="max-w-sm text-[11px] text-zinc-500">
                可尝试改用英文片名、去掉集数关键词，或在下方直接粘贴字幕直链 / 选择本地 .srt .ass 文件挂载。
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {result.items.map(item => {
                const isMounted = mountedSubs.some(
                  s => s.url === item.downloadUrl || s.proxyUrl === item.proxyUrl,
                );
                const isActive =
                  activeMountedUrl === item.proxyUrl || activeMountedUrl === item.downloadUrl;
                const isBusy = mountingId === item.id;
                const durText = formatDurationMs(item.durationMs);

                return (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition-colors ${
                      isActive
                        ? 'border-emerald-400/35 bg-emerald-500/[0.08]'
                        : 'border-white/8 bg-white/[0.025] hover:border-white/15 hover:bg-white/[0.05]'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                            item.format === 'ass' || item.format === 'ssa'
                              ? 'bg-amber-400/15 text-amber-300'
                              : item.format === 'vtt'
                                ? 'bg-emerald-400/15 text-emerald-300'
                                : 'bg-sky-400/15 text-sky-300'
                          }`}
                        >
                          {item.format}
                        </span>
                        <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-200">
                          {item.language}
                        </span>
                        <span className="rounded bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-zinc-400">
                          {item.providerName}
                        </span>
                        {durText && (
                          <span className="font-mono text-[10px] text-zinc-500">{durText}</span>
                        )}
                        {item.downloads !== undefined && item.downloads > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-zinc-500 tabular-nums">
                            <Download className="h-2.5 w-2.5" />
                            {item.downloads}
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs font-medium text-zinc-100" title={item.title}>
                        {item.title}
                      </p>
                      {item.releaseInfo && item.releaseInfo !== item.title && (
                        <p
                          className="truncate text-[11px] text-zinc-500"
                          title={item.releaseInfo}
                        >
                          {item.releaseInfo}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={Boolean(mountingId)}
                      onClick={() => void handleMountItem(item)}
                      className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50 ${
                        isActive
                          ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40'
                          : isMounted
                            ? 'bg-white/10 text-zinc-100 hover:bg-white/16'
                            : 'bg-amber-400/16 text-amber-200 hover:bg-amber-400/28'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : isActive ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : null}
                      <span>{isBusy ? '加载中' : isActive ? '当前使用' : isMounted ? '切换' : '挂载'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 底部：外链直挂 + 本地文件挂载 */}
        <div className="space-y-2 border-t border-white/8 bg-[#0e1015]/90 px-4 py-3 sm:px-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <form onSubmit={handleMountCustomUrl} className="flex flex-1 items-center gap-2">
              <div className="relative flex-1">
                <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="url"
                  value={customUrl}
                  onChange={e => setCustomUrl(e.target.value)}
                  placeholder="粘贴 .srt / .ass / .vtt 字幕直链…"
                  className="h-8 w-full rounded-lg border border-white/10 bg-[#171a22] pl-8 pr-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={mountingUrl || !customUrl.trim()}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/8 px-2.5 text-xs text-zinc-200 transition-colors hover:bg-white/14 disabled:opacity-40"
              >
                {mountingUrl ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                <span>挂载链接</span>
              </button>
            </form>

            <input
              ref={fileInputRef}
              type="file"
              accept=".srt,.ass,.ssa,.vtt,text/plain"
              onChange={handleLocalFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#171a22] px-3 text-xs text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
            >
              <Upload className="h-3.5 w-3.5 text-amber-300" />
              <span>本地字幕</span>
            </button>
          </div>
          {urlError && <p className="text-[11px] text-rose-300">{urlError}</p>}
        </div>
      </div>
    </div>
  );
}
