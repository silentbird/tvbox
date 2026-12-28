import { accountKey } from '../../lib/accountSession';
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookmarkPlus,
  Check,
  Heart,
  Loader2,
  Play,
  Radio,
  Settings2,
  Shuffle,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { musicApi } from '../../lib/musicApi';
import { useMusicPlayer } from '../../lib/musicPlayerContext';
import type {
  MusicAiRadioResponse,
  MusicArtistRef,
  MusicPlatform,
  MusicRecommendTrack,
} from '../../lib/musicTypes';
import { formatMusicTime, MusicCover } from './MusicCover';
import { MusicArtistLinks } from './MusicArtistLinks';

interface MusicAiRadioViewProps {
  onOpenArtist: (artist: MusicArtistRef) => void;
  onOpenAlbum: (album: {
    platform?: MusicPlatform;
    id?: string;
    title?: string;
    artist?: string;
  }) => void;
  onToast: (msg: string) => void;
  onPlaylistSaved: (playlistId: string) => void;
}

const STORAGE_LAST_RADIO = 'cinebox:music:ai-radio:last:v1';

function readCachedRadio(): MusicAiRadioResponse | null {
  try {
    const raw = sessionStorage.getItem(accountKey(STORAGE_LAST_RADIO));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MusicAiRadioResponse;
    if (!parsed || !Array.isArray(parsed.tracks) || parsed.tracks.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function MusicAiRadioView({
  onOpenArtist,
  onOpenAlbum,
  onToast,
  onPlaylistSaved,
}: MusicAiRadioViewProps) {
  const queryClient = useQueryClient();
  const {
    currentTrack,
    status,
    playQueue,
    startRoaming,
    toggleFavorite,
    isFavorite,
  } = useMusicPlayer();

  const [prompt, setPrompt] = useState('');
  const [useTaste, setUseTaste] = useState(true);
  const [radioResult, setRadioResult] = useState<MusicAiRadioResponse | null>(() => readCachedRadio());
  const [configOpen, setConfigOpen] = useState(false);

  // 内联 AI 模型配置表单（复用全局 OpenAI 兼容配置）
  const [baseURL, setBaseURL] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [configMsg, setConfigMsg] = useState<string | null>(null);

  const { data: aiStatus, refetch: refetchStatus } = useQuery({
    queryKey: ['music', 'ai-radio', 'status'],
    queryFn: musicApi.getAiRadioStatus,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!aiStatus) return;
    if (!baseURL && aiStatus.baseURL) setBaseURL(aiStatus.baseURL);
    if (!model && aiStatus.model) setModel(aiStatus.model);
  }, [aiStatus, baseURL, model]);

  const generateMutation = useMutation({
    mutationFn: (vars: { prompt: string; useTaste: boolean }) =>
      musicApi.generateAiMoodRadio({
        prompt: vars.prompt,
        useTaste: vars.useTaste,
        count: 16,
      }),
    onSuccess: data => {
      setRadioResult(data);
      try {
        sessionStorage.setItem(accountKey(STORAGE_LAST_RADIO), JSON.stringify(data));
      } catch {
        // ignore
      }
      onToast(
        data.usedAi
          ? `AI 电台「${data.title}」已生成，共 ${data.tracks.length} 首`
          : `已通过本地歌单匹配生成 ${data.tracks.length} 首曲目`,
      );
    },
    onError: err => {
      onToast(err instanceof Error ? err.message : '生成电台失败');
    },
  });

  const savePlaylistMutation = useMutation({
    mutationFn: (res: MusicAiRadioResponse) =>
      musicApi.createPlaylist({
        name: res.title,
        cover: res.tracks[0]?.cover ?? null,
        origin: res.usedAi ? `AI 心情电台 · ${res.model || 'LLM'}` : '心情电台',
        description: `${res.subtitle}\n提示词：${res.prompt}`,
        tracks: res.tracks,
      }),
    onSuccess: created => {
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
      onToast(`已收藏歌单「${created.name}」`);
      onPlaylistSaved(created.id);
    },
    onError: err => {
      onToast(err instanceof Error ? err.message : '收藏歌单失败');
    },
  });

  const saveAiConfigMutation = useMutation({
    mutationFn: async () => {
      const payload: { baseURL?: string; apiKey?: string; model?: string; enabled?: boolean } = {
        baseURL: baseURL.trim(),
        model: model.trim(),
      };
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      await musicApi.saveAiSettings(payload);
      return musicApi.testAiSettings();
    },
    onSuccess: res => {
      setConfigMsg(`连接成功 · ${res.model} (${res.latencyMs} ms)`);
      setApiKey('');
      void refetchStatus();
      onToast(`AI 模型已连通 (${res.model})`);
    },
    onError: err => {
      setConfigMsg(err instanceof Error ? err.message : '连接测试失败');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) {
      onToast('先写一句你想听的心情或场景吧');
      return;
    }
    generateMutation.mutate({ prompt: trimmed, useTaste });
  };

  const handlePickPreset = (presetPrompt: string) => {
    setPrompt(presetPrompt);
    generateMutation.mutate({ prompt: presetPrompt, useTaste });
  };

  const handlePlayTrackList = (tracks: MusicRecommendTrack[], idx = 0) => {
    if (tracks.length === 0) return;
    playQueue(tracks, idx, `AI 电台 · ${radioResult?.title || '心情电台'}`);
  };

  return (
    <div className="space-y-6">
      {/* 头部标题 + AI 模型连接状态 */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-medium tracking-[-0.02em] text-[#ededf0]">AI 心情电台</h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                aiStatus?.configured
                  ? 'border-[#4cc38a]/30 bg-[#4cc38a]/10 text-[#4cc38a]'
                  : 'border-white/10 bg-[#13151c] text-[#9b9fa8]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  aiStatus?.configured ? 'bg-[#4cc38a]' : 'bg-[#d9a441]'
                }`}
              />
              <span>
                {aiStatus?.configured ? `已接入 ${aiStatus.model}` : '本地兜底模式（可配置 LLM）'}
              </span>
            </span>
          </div>
          <p className="mt-1 text-[13px] text-[#9b9fa8]">
            用自然语言描述此刻的场景、天气或情绪，结合你的听歌口味即时策展可播歌单
          </p>
        </div>

        <button
          type="button"
          onClick={() => setConfigOpen(prev => !prev)}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
            configOpen
              ? 'border-[#d9a441]/50 bg-[#1f232e] text-[#ededf0]'
              : 'border-white/10 bg-[#13151c] text-[#9b9fa8] hover:border-white/18 hover:text-[#ededf0]'
          }`}
        >
          <Settings2 className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>{aiStatus?.configured ? '调整 AI 模型' : '配置 AI 模型'}</span>
        </button>
      </div>

      {/* 可折叠内联 AI 模型快速配置（与全局 AI 设置互通） */}
      {configOpen && (
        <div className="rounded-[14px] border border-white/10 bg-[#13151c] p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-medium text-[#ededf0]">
                OpenAI 兼容接口配置（与全局 AI 配置共享）
              </div>
              <div className="mt-0.5 text-xs text-[#6c707a]">
                支持 DeepSeek、Gemini OpenAI 兼容端点、OpenAI、OneAPI 等；未配置时电台会自动走本地精选歌单兜底
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#9b9fa8]">Base URL</span>
              <input
                type="url"
                value={baseURL}
                onChange={e => setBaseURL(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="h-9 rounded-lg border border-white/10 bg-[#0e1015] px-3 text-xs text-[#ededf0] placeholder:text-[#555a66] focus:border-white/25 focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#9b9fa8]">
                API Key{aiStatus?.configured ? '（留空保持原有密钥）' : ''}
              </span>
              <input
                type="password"
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder={aiStatus?.configured ? '••••••••（已配置）' : 'sk-...'}
                className="h-9 rounded-lg border border-white/10 bg-[#0e1015] px-3 text-xs text-[#ededf0] placeholder:text-[#555a66] focus:border-white/25 focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#9b9fa8]">模型名称</span>
              <input
                type="text"
                value={model}
                onChange={e => setModel(e.target.value)}
                placeholder="deepseek-chat / gemini-2.5-flash"
                className="h-9 rounded-lg border border-white/10 bg-[#0e1015] px-3 text-xs text-[#ededf0] placeholder:text-[#555a66] focus:border-white/25 focus:outline-none"
              />
            </label>
          </div>

          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[#9b9fa8]">{configMsg || ''}</div>
            <button
              type="button"
              disabled={saveAiConfigMutation.isPending || !baseURL.trim() || !model.trim()}
              onClick={() => saveAiConfigMutation.mutate()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#ededf0] px-3.5 text-xs font-medium text-[#0b0c10] disabled:opacity-50"
            >
              {saveAiConfigMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
              )}
              <span>保存并测试连接</span>
            </button>
          </div>
        </div>
      )}

      {/* 主输入框 + 快捷场景卡片 */}
      <form
        onSubmit={handleSubmit}
        className="rounded-[14px] border border-white/8 bg-[#171a22] p-4 sm:p-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Sparkles
              className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-[#d9a441]"
              strokeWidth={1.5}
            />
            <textarea
              rows={2}
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="例如：下雨天的傍晚，一个人散步听的温柔华语独立流行与民谣，节奏舒缓一点…"
              className="w-full resize-none rounded-xl border border-white/10 bg-[#0e1015] py-2.5 pl-10 pr-3.5 text-[13px] leading-relaxed text-[#ededf0] placeholder:text-[#6c707a] focus:border-[#d9a441]/50 focus:outline-none"
            />
          </div>
          <div className="flex shrink-0 flex-row items-center justify-between gap-2 sm:flex-col sm:items-end sm:justify-between">
            <button
              type="submit"
              disabled={generateMutation.isPending}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[#ededf0] px-5 text-[13px] font-medium text-[#0b0c10] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {generateMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Wand2 className="h-4 w-4" strokeWidth={1.6} />
              )}
              <span>{generateMutation.isPending ? '正在策展…' : '生成电台'}</span>
            </button>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#9b9fa8] select-none">
              <input
                type="checkbox"
                checked={useTaste}
                onChange={e => setUseTaste(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#d9a441]"
              />
              <span>融入我的听歌口味</span>
            </label>
          </div>
        </div>

        {/* 快捷心情预设 */}
        <div className="mt-4">
          <div className="mb-2 text-[11px] font-medium text-[#6c707a]">一键灵感预设</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(aiStatus?.presets ?? []).map(preset => (
              <button
                key={preset.id}
                type="button"
                disabled={generateMutation.isPending}
                onClick={() => handlePickPreset(preset.prompt)}
                className="group flex flex-col items-start rounded-xl border border-white/8 bg-[#13151c] px-3 py-2.5 text-left transition-colors hover:border-[#d9a441]/40 hover:bg-[#1b1f29] disabled:opacity-50"
              >
                <div className="text-[13px] font-medium text-[#ededf0] group-hover:text-[#d9a441]">
                  {preset.label}
                </div>
                <div className="mt-0.5 line-clamp-1 text-[11px] text-[#6c707a]">
                  {preset.subtitle}
                </div>
              </button>
            ))}
          </div>
        </div>
      </form>

      {/* 生成中加载态 */}
      {generateMutation.isPending && (
        <div className="flex flex-col items-center justify-center gap-3 rounded-[14px] border border-white/8 bg-[#171a22] py-16 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-[#d9a441]" />
          <div className="text-sm font-medium text-[#ededf0]">
            {aiStatus?.configured
              ? '正在让 AI 策展曲目并匹配全平台无损曲库…'
              : '正在为你筛选契合氛围的精选曲目…'}
          </div>
          <div className="text-xs text-[#6c707a]">通常需要 3~8 秒，请稍候</div>
        </div>
      )}

      {/* 生成结果展示 */}
      {!generateMutation.isPending && radioResult && (
        <div className="space-y-4">
          <div className="flex flex-col gap-5 rounded-[14px] border border-white/8 bg-[#171a22] p-5 sm:flex-row sm:items-center">
            <MusicCover
              src={radioResult.tracks[0]?.cover}
              alt={radioResult.title}
              className="h-28 w-28 rounded-xl sm:h-32 sm:w-32"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] ${
                    radioResult.usedAi
                      ? 'bg-[#d9a441]/15 text-[#d9a441]'
                      : 'bg-white/8 text-[#9b9fa8]'
                  }`}
                >
                  <Sparkles className="h-3 w-3" strokeWidth={1.6} />
                  <span>{radioResult.usedAi ? `AI 策展 · ${radioResult.model}` : '本地氛围匹配'}</span>
                </span>
                {radioResult.moodTags.map(tag => (
                  <span
                    key={tag}
                    className="rounded-md border border-white/8 bg-[#13151c] px-2 py-0.5 text-[11px] text-[#9b9fa8]"
                  >
                    #{tag}
                  </span>
                ))}
              </div>

              <h2 className="mt-2 text-xl font-medium tracking-[-0.015em] text-[#ededf0]">
                {radioResult.title}
              </h2>
              <p className="mt-1 text-[13px] text-[#9b9fa8]">{radioResult.subtitle}</p>
              {radioResult.notice && (
                <p className="mt-1.5 text-xs text-[#d9a441]/90">{radioResult.notice}</p>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handlePlayTrackList(radioResult.tracks, 0)}
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10]"
                >
                  <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                  <span>播放全部 ({radioResult.tracks.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const idx = Math.floor(Math.random() * radioResult.tracks.length);
                    handlePlayTrackList(radioResult.tracks, idx);
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#1f232e] px-3.5 text-[13px] font-medium text-[#ededf0] hover:bg-[#262b38]"
                >
                  <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>随机听</span>
                </button>
                <button
                  type="button"
                  disabled={savePlaylistMutation.isPending}
                  onClick={() => savePlaylistMutation.mutate(radioResult)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#13151c] px-3.5 text-[13px] font-medium text-[#9b9fa8] transition-colors hover:border-white/20 hover:text-[#ededf0] disabled:opacity-50"
                >
                  {savePlaylistMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                  )}
                  <span>存为我的歌单</span>
                </button>
              </div>
            </div>
          </div>

          {/* 带 AI 推荐理由的曲目列表 */}
          <div className="flex flex-col gap-1">
            {radioResult.tracks.map((track, idx) => {
              const isCur = currentTrack?.id === track.id;
              const liked = isFavorite(track.id);
              return (
                <div
                  key={`${track.id}-${idx}`}
                  onClick={() => handlePlayTrackList(radioResult.tracks, idx)}
                  className={`group flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors ${
                    isCur
                      ? 'border-[#d9a441]/30 bg-[#1f232e]'
                      : 'border-transparent bg-[#13151c]/70 hover:border-white/8 hover:bg-[#171a22]'
                  }`}
                >
                  <div
                    className={`w-6 shrink-0 text-right font-mono text-xs tabular-nums ${
                      isCur ? 'text-[#d9a441]' : 'text-[#6c707a]'
                    }`}
                  >
                    {isCur && status === 'loading' ? (
                      <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin text-[#d9a441]" />
                    ) : (
                      String(idx + 1).padStart(2, '0')
                    )}
                  </div>
                  <MusicCover src={track.cover} alt={track.title} className="h-10 w-10 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`truncate text-[13px] font-medium ${
                          isCur ? 'text-[#d9a441]' : 'text-[#ededf0]'
                        }`}
                      >
                        {track.title}
                      </span>
                      <span className="truncate text-xs text-[#6c707a]">
                        <MusicArtistLinks
                          artist={track.artist}
                          artists={track.artists}
                          platform={track.platform}
                          onArtistClick={onOpenArtist}
                        />
                      </span>
                    </div>
                    {track.reason ? (
                      <div className="mt-0.5 truncate text-xs text-[#9b9fa8]">{track.reason}</div>
                    ) : track.album ? (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onOpenAlbum({
                            platform: track.platform,
                            id:
                              track.albumMid ||
                              (track.albumId !== undefined ? String(track.albumId) : undefined),
                            title: track.album,
                            artist: track.artist,
                          });
                        }}
                        className="mt-0.5 block max-w-full truncate text-left text-xs text-[#6c707a] hover:text-[#ededf0] hover:underline"
                      >
                        {track.album}
                      </button>
                    ) : null}
                  </div>

                  <div className="hidden font-mono text-xs tabular-nums text-[#6c707a] sm:block">
                    {track.durationSec > 0 ? formatMusicTime(track.durationSec) : '--:--'}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="以此歌开启漫游"
                      onClick={e => {
                        e.stopPropagation();
                        void startRoaming({ seedTrack: track, openOverlay: true }).catch(err =>
                          onToast(err instanceof Error ? err.message : '漫游启动失败'),
                        );
                      }}
                      className="hidden h-8 w-8 items-center justify-center rounded-lg text-[#6c707a] transition-colors hover:bg-white/6 hover:text-[#d9a441] group-hover:inline-flex"
                    >
                      <Radio className="h-3.5 w-3.5" strokeWidth={1.6} />
                    </button>
                    <button
                      type="button"
                      title={liked ? '取消喜欢' : '喜欢'}
                      onClick={e => {
                        e.stopPropagation();
                        void toggleFavorite(track).then(ok =>
                          onToast(ok ? `已喜欢「${track.title}」` : `已取消喜欢「${track.title}」`),
                        );
                      }}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#6c707a] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
                    >
                      <Heart
                        className={`h-4 w-4 ${liked ? 'fill-[#e5484d] text-[#e5484d]' : ''}`}
                        strokeWidth={1.5}
                      />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
