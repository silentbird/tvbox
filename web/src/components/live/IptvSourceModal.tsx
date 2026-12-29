import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CalendarClock,
  Check,
  ExternalLink,
  FileText,
  Globe,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import { liveApi } from '../../lib/liveApi';
import type { IptvPresetItem, IptvSourceConfig, IptvSourcesResponse } from '../../lib/liveTypes';

interface IptvSourceModalProps {
  open: boolean;
  onClose: () => void;
  onUpdated?: () => void;
}

type ModalTab = 'sources' | 'presets' | 'custom';

function formatSyncTime(ts?: number | null): string {
  if (!ts) return '未同步';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return '刚刚同步';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

export function IptvSourceModal({ open, onClose, onUpdated }: IptvSourceModalProps) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ModalTab>('sources');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Custom source form
  const [customMode, setCustomMode] = useState<'url' | 'paste'>('url');
  const [customName, setCustomName] = useState('');
  const [customType, setCustomType] = useState<'m3u' | 'txt' | 'tvbox_lives'>('m3u');
  const [customUrl, setCustomUrl] = useState('');
  const [customContent, setCustomContent] = useState('');
  const [customEpgUrl, setCustomEpgUrl] = useState('');
  const [customUa, setCustomUa] = useState('');
  const [customReferer, setCustomReferer] = useState('');

  // EPG URL editor
  const [epgInput, setEpgInput] = useState('');

  const { data: sourcesData, isLoading: loadingSources } = useQuery({
    queryKey: ['iptv', 'sources'],
    queryFn: liveApi.getIptvSources,
    enabled: open,
    staleTime: 10_000,
  });

  const { data: presetsData } = useQuery({
    queryKey: ['iptv', 'presets'],
    queryFn: liveApi.getIptvPresets,
    enabled: open,
    staleTime: 300_000,
  });

  const invalidateAll = (next?: IptvSourcesResponse) => {
    if (next) {
      queryClient.setQueryData(['iptv', 'sources'], next);
    } else {
      void queryClient.invalidateQueries({ queryKey: ['iptv', 'sources'] });
    }
    void queryClient.invalidateQueries({ queryKey: ['iptv', 'channels'] });
    onUpdated?.();
  };

  const addPresetMut = useMutation({
    mutationFn: (presetId: string) => liveApi.addIptvSource({ presetId }),
    onSuccess: data => {
      invalidateAll(data);
      setNotice({ type: 'ok', text: `已添加并同步「${data.item.name}」` });
    },
    onError: err => {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : '添加预设源失败' });
    },
  });

  const addCustomMut = useMutation({
    mutationFn: () =>
      liveApi.addIptvSource(
        customMode === 'paste'
          ? {
              name: customName.trim() || '自定义粘贴列表',
              type: 'inline',
              content: customContent.trim(),
              epgUrl: customEpgUrl.trim() || undefined,
              ua: customUa.trim() || undefined,
              referer: customReferer.trim() || undefined,
            }
          : {
              name: customName.trim() || customUrl.trim(),
              type: customType,
              url: customUrl.trim(),
              epgUrl: customEpgUrl.trim() || undefined,
              ua: customUa.trim() || undefined,
              referer: customReferer.trim() || undefined,
            },
      ),
    onSuccess: data => {
      invalidateAll(data);
      setCustomName('');
      setCustomUrl('');
      setCustomContent('');
      setCustomEpgUrl('');
      setCustomUa('');
      setCustomReferer('');
      setTab('sources');
      setNotice({ type: 'ok', text: `已添加「${data.item.name}」` });
    },
    onError: err => {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : '添加失败' });
    },
  });

  const toggleSourceMut = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      liveApi.updateIptvSource(id, { enabled }),
    onSuccess: data => {
      invalidateAll(data);
    },
    onError: err => {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : '切换状态失败' });
    },
  });

  const removeSourceMut = useMutation({
    mutationFn: (id: string) => liveApi.removeIptvSource(id),
    onSuccess: data => {
      invalidateAll(data);
      setNotice({ type: 'ok', text: '已删除该订阅源' });
    },
  });

  const refreshMut = useMutation({
    mutationFn: (payload?: { sourceId?: string; forceEpg?: boolean }) => liveApi.refreshIptv(payload),
    onSuccess: data => {
      invalidateAll(data);
      setNotice({
        type: 'ok',
        text: `刷新完成，共聚合 ${data.totalChannels} 个频道`,
      });
    },
    onError: err => {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : '刷新失败' });
    },
  });

  const settingsMut = useMutation({
    mutationFn: (patch: {
      epgUrls?: string[];
      autoSyncTvboxLives?: boolean;
      hideIpv6?: boolean;
    }) => liveApi.updateIptvSettings(patch),
    onSuccess: data => {
      invalidateAll(data);
      setNotice({ type: 'ok', text: 'IPTV 配置已更新' });
    },
    onError: err => {
      setNotice({ type: 'err', text: err instanceof Error ? err.message : '更新配置失败' });
    },
  });

  if (!open) return null;

  const sources: IptvSourceConfig[] = sourcesData?.settings.sources ?? [];
  const presets: IptvPresetItem[] = presetsData?.presets ?? [];
  const existingPresetIds = new Set(sources.map(s => s.presetId || s.id));
  const epgUrls = sourcesData?.settings.epgUrls ?? [];
  const discoveredLives = sourcesData?.discoveredTvboxLives ?? [];
  const epgStatus = sourcesData?.epgStatus;

  const handleCustomSubmit = (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    if (customMode === 'url') {
      const trimmedUrl = customUrl.trim();
      if (!trimmedUrl) {
        setNotice({ type: 'err', text: '请输入 M3U、TXT 或 TVBox 配置接口地址' });
        return;
      }
      if (!/^https?:\/\//i.test(trimmedUrl)) {
        setNotice({ type: 'err', text: '请输入以 http:// 或 https:// 开头的有效地址' });
        return;
      }
    }
    if (customMode === 'paste' && !customContent.trim()) {
      setNotice({ type: 'err', text: '请粘贴 M3U、TVBox TXT 或 TVBox JSON 内容' });
      return;
    }
    addCustomMut.mutate();
  };

  const handleAddEpgUrl = () => {
    const trimmed = epgInput.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      setNotice({ type: 'err', text: '请输入有效的 http/https XMLTV EPG 地址（支持 .xml / .xml.gz）' });
      return;
    }
    if (epgUrls.includes(trimmed)) {
      setEpgInput('');
      return;
    }
    setEpgInput('');
    settingsMut.mutate({ epgUrls: [...epgUrls, trimmed] });
  };

  return (
    <div
      className="pv-live-modal pv-iptv-sources fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-white/10 bg-[#111319] text-zinc-100 shadow-2xl sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/25 bg-emerald-400/10 text-[#4cc38a]">
              <Tv className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">IPTV 直播源与 EPG 管理</h2>
              <p className="text-[11px] text-zinc-400">
                当前聚合 <span className="font-mono text-zinc-200">{sourcesData?.totalChannels ?? 0}</span> 个频道 ·
                EPG 已缓存 <span className="font-mono text-zinc-200">{epgStatus?.channelCount ?? 0}</span> 个台 · 0 VPS 媒体流量直连
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={refreshMut.isPending}
              onClick={() => refreshMut.mutate({ forceEpg: true })}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs text-zinc-200 transition-colors hover:bg-[#222634] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshMut.isPending ? 'animate-spin' : ''}`} />
              <span>全部刷新</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-white/[0.08] bg-[#0d0f14] px-5 pt-2">
          {[
            { id: 'sources' as const, label: `已添加源 (${sources.length})` },
            { id: 'presets' as const, label: `GitHub 高星源推荐 (${presets.length})` },
            { id: 'custom' as const, label: '自定义源 & EPG' },
          ].map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setNotice(null);
              }}
              className={`relative px-3.5 py-2 text-xs font-medium transition-colors ${
                tab === item.id
                  ? 'text-zinc-100 after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-t after:bg-[#4cc38a]'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {notice && (
          <div
            className={`mx-5 mt-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              notice.type === 'ok'
                ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200'
                : 'border-red-400/25 bg-red-500/10 text-red-200'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-current/70 hover:text-current"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === 'sources' && (
            <div className="space-y-4">
              {/* Quick Global Toggles */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0c10] px-3.5 py-2.5">
                  <div>
                    <div className="text-xs font-medium text-zinc-200">自动同步 TVBox 订阅 lives</div>
                    <div className="text-[11px] text-zinc-500">
                      已从影视订阅中发现 {discoveredLives.length} 个直播源
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(sourcesData?.settings.autoSyncTvboxLives)}
                    disabled={settingsMut.isPending}
                    onChange={e => settingsMut.mutate({ autoSyncTvboxLives: e.target.checked })}
                    className="h-4 w-4 accent-[#4cc38a]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0c10] px-3.5 py-2.5">
                  <div>
                    <div className="text-xs font-medium text-zinc-200">默认隐藏 IPv6 线路</div>
                    <div className="text-[11px] text-zinc-500">
                      本机无 IPv6 时开启，可避免无效切线等待
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(sourcesData?.settings.hideIpv6)}
                    disabled={settingsMut.isPending}
                    onChange={e => settingsMut.mutate({ hideIpv6: e.target.checked })}
                    className="h-4 w-4 accent-[#4cc38a]"
                  />
                </label>
              </div>

              {loadingSources ? (
                <div className="flex items-center justify-center py-10 text-zinc-400">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
              ) : sources.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/10 py-10 text-center text-xs text-zinc-500">
                  暂无订阅源，可在「GitHub 高星源推荐」一键添加，或在「自定义源」导入 M3U/TXT
                </div>
              ) : (
                <div className="space-y-2.5">
                  {sources.map(src => (
                    <div
                      key={src.id}
                      className={`rounded-xl border p-3.5 transition-colors ${
                        src.enabled
                          ? 'border-white/[0.09] bg-[#161922]'
                          : 'border-white/[0.05] bg-[#0e1016] opacity-65'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-xs font-medium text-zinc-100">
                              {src.name}
                            </span>
                            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                              {src.type === 'tvbox_lives' ? 'TVBox' : src.type}
                            </span>
                            {src.starsLabel && (
                              <span className="rounded bg-amber-400/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                                {src.starsLabel}
                              </span>
                            )}
                            {src.enabled && (
                              <span className="font-mono text-[11px] text-[#4cc38a]">
                                {src.channelCount ?? 0} 条记录
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                            <span className="max-w-md truncate font-mono">{src.url}</span>
                            <span>·</span>
                            <span>{formatSyncTime(src.lastSyncAt)}</span>
                            {src.repoUrl && (
                              <a
                                href={src.repoUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-0.5 text-zinc-400 hover:text-zinc-200"
                              >
                                <span>GitHub</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                          {src.lastError && src.enabled && (
                            <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-red-400">
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">{src.lastError}</span>
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={toggleSourceMut.isPending}
                            onClick={() =>
                              toggleSourceMut.mutate({ id: src.id, enabled: !src.enabled })
                            }
                            className={`h-7 rounded-md border px-2.5 text-[11px] font-medium transition-colors ${
                              src.enabled
                                ? 'border-emerald-400/30 bg-emerald-400/12 text-[#4cc38a] hover:bg-emerald-400/20'
                                : 'border-white/10 bg-[#191c24] text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {src.enabled ? '已启用' : '已停用'}
                          </button>
                          {src.enabled && (
                            <button
                              type="button"
                              disabled={refreshMut.isPending}
                              onClick={() => refreshMut.mutate({ sourceId: src.id, forceEpg: false })}
                              title="刷新此源"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/10 bg-[#191c24] text-zinc-300 hover:bg-[#232735]"
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${refreshMut.isPending ? 'animate-spin' : ''}`}
                              />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={removeSourceMut.isPending}
                            onClick={() => removeSourceMut.mutate(src.id)}
                            title="移除此源"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/10 bg-[#191c24] text-zinc-400 hover:border-red-400/30 hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {discoveredLives.length > 0 && (
                <div className="rounded-xl border border-white/[0.08] bg-[#0b0c10] p-3.5">
                  <div className="mb-2 flex items-center gap-2 text-xs font-medium text-zinc-300">
                    <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                    <span>TVBox 订阅中自动发现的 lives ({discoveredLives.length})</span>
                  </div>
                  <div className="space-y-1.5">
                    {discoveredLives.map(live => (
                      <div
                        key={live.url}
                        className="flex items-center justify-between gap-2 text-[11px] text-zinc-400"
                      >
                        <span className="truncate font-medium text-zinc-300">{live.name}</span>
                        <span className="max-w-xs truncate font-mono text-zinc-500">
                          {live.url}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'presets' && (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-zinc-400">
                以下精选自 GitHub 长期活跃的高星开源 IPTV 项目。同名频道会自动去重并聚合为多条备选线路，播放失败或超时时自动切线。
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {presets.map(preset => {
                  const added = existingPresetIds.has(preset.id);
                  const adding =
                    addPresetMut.isPending && addPresetMut.variables === preset.id;
                  return (
                    <div
                      key={preset.id}
                      className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#161922] p-3.5"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs font-semibold text-zinc-100">{preset.name}</div>
                          <a
                            href={preset.repoUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-400/12 px-1.5 py-0.5 font-mono text-[10px] text-amber-300 hover:bg-amber-400/20"
                          >
                            <span>{preset.starsLabel}</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        </div>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
                          {preset.description}
                        </p>
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {preset.tags.map(tag => (
                            <span
                              key={tag}
                              className="rounded border border-white/[0.08] bg-[#0e1016] px-1.5 py-0.5 text-[10px] text-zinc-400"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2.5">
                        <span className="font-mono text-[10px] text-zinc-500">{preset.repo}</span>
                        {added ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#4cc38a]">
                            <Check className="h-3.5 w-3.5" />
                            <span>已添加</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={adding || addPresetMut.isPending}
                            onClick={() => addPresetMut.mutate(preset.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-[#0b0c10] transition-colors hover:bg-white disabled:opacity-50"
                          >
                            {adding ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Plus className="h-3 w-3" />
                            )}
                            <span>{adding ? '同步中…' : '一键添加'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'custom' && (
            <div className="space-y-6">
              {/* Custom Source Form */}
              <form
                onSubmit={handleCustomSubmit}
                className="space-y-3.5 rounded-xl border border-white/[0.08] bg-[#161922] p-4"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                    <Link2 className="h-4 w-4 text-[#4cc38a]" />
                    <span>添加自定义 IPTV 订阅</span>
                  </div>
                  <div className="inline-flex rounded-lg border border-white/10 bg-[#0b0c10] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setCustomMode('url')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
                        customMode === 'url'
                          ? 'bg-[#1e222e] text-zinc-100'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Globe className="h-3 w-3" />
                      <span>远程链接</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomMode('paste')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
                        customMode === 'paste'
                          ? 'bg-[#1e222e] text-zinc-100'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <FileText className="h-3 w-3" />
                      <span>直接粘贴</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] text-zinc-400">名称（可选）</label>
                    <input
                      type="text"
                      value={customName}
                      onChange={e => setCustomName(e.target.value)}
                      placeholder="例如：我的家用组播源 / 自建 M3U"
                      className="h-9 w-full rounded-lg border border-white/10 bg-[#0b0c10] px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-[#4cc38a]/60 focus:outline-none"
                    />
                  </div>
                  {customMode === 'url' && (
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-400">格式</label>
                      <select
                        value={customType}
                        onChange={e =>
                          setCustomType(e.target.value as 'm3u' | 'txt' | 'tvbox_lives')
                        }
                        className="h-9 w-full rounded-lg border border-white/10 bg-[#0b0c10] px-2.5 text-xs text-zinc-100 focus:border-[#4cc38a]/60 focus:outline-none"
                      >
                        <option value="m3u">M3U / M3U8（自动识别 TVBox）</option>
                        <option value="txt">TVBox TXT (#genre#)</option>
                        <option value="tvbox_lives">TVBox 配置接口（提取 lives）</option>
                      </select>
                    </div>
                  )}
                </div>

                {customMode === 'url' ? (
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">订阅地址 *</label>
                    <input
                      type="text"
                      required
                      value={customUrl}
                      onChange={e => setCustomUrl(e.target.value)}
                      placeholder="https://.../iptv.m3u、.txt 或 TVBox 接口（如 http://www.饭太硬.cc/tv）"
                      className="h-9 w-full rounded-lg border border-white/10 bg-[#0b0c10] px-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-[#4cc38a]/60 focus:outline-none"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      支持直接粘贴 M3U / TXT 直播源，或饭太硬、肥猫等加密 TVBox 配置链接（自动解码并提取 lives）
                    </p>
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">
                      粘贴 M3U 或 TVBox TXT 内容 *
                    </label>
                    <textarea
                      rows={5}
                      required
                      value={customContent}
                      onChange={e => setCustomContent(e.target.value)}
                      placeholder={'#EXTM3U\n#EXTINF:-1 group-title="央视",CCTV-1\nhttps://...\n\n或 TVBox 格式：\n央视,#genre#\nCCTV-1,https://...'}
                      className="w-full rounded-lg border border-white/10 bg-[#0b0c10] p-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-[#4cc38a]/60 focus:outline-none"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">专属 EPG（可选）</label>
                    <input
                      type="url"
                      value={customEpgUrl}
                      onChange={e => setCustomEpgUrl(e.target.value)}
                      placeholder="https://.../e.xml.gz"
                      className="h-8 w-full rounded-lg border border-white/10 bg-[#0b0c10] px-2.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-[#4cc38a]/60 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">User-Agent（可选）</label>
                    <input
                      type="text"
                      value={customUa}
                      onChange={e => setCustomUa(e.target.value)}
                      placeholder="okHttp/Mod-1.4.0.0"
                      className="h-8 w-full rounded-lg border border-white/10 bg-[#0b0c10] px-2.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-[#4cc38a]/60 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">Referer（可选）</label>
                    <input
                      type="text"
                      value={customReferer}
                      onChange={e => setCustomReferer(e.target.value)}
                      placeholder="https://..."
                      className="h-8 w-full rounded-lg border border-white/10 bg-[#0b0c10] px-2.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-[#4cc38a]/60 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={addCustomMut.isPending}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#4cc38a] px-4 text-xs font-medium text-[#07140d] transition-colors hover:bg-[#5cd49b] disabled:opacity-50"
                  >
                    {addCustomMut.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    <span>{addCustomMut.isPending ? '解析并导入中…' : '保存并同步'}</span>
                  </button>
                </div>
              </form>

              {/* EPG Configuration */}
              <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#161922] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                    <CalendarClock className="h-4 w-4 text-amber-400" />
                    <span>EPG 电子节目单源（支持 XMLTV .xml / .xml.gz）</span>
                  </div>
                  {epgStatus && (
                    <span className="font-mono text-[11px] text-zinc-400">
                      {epgStatus.dateKey || '待加载'} · {epgStatus.channelCount} 台
                    </span>
                  )}
                </div>

                <div className="space-y-1.5">
                  {epgUrls.map(url => (
                    <div
                      key={url}
                      className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#0b0c10] px-3 py-2"
                    >
                      <span className="truncate font-mono text-[11px] text-zinc-300">{url}</span>
                      {epgUrls.length > 1 && (
                        <button
                          type="button"
                          disabled={settingsMut.isPending}
                          onClick={() =>
                            settingsMut.mutate({
                              epgUrls: epgUrls.filter(u => u !== url),
                            })
                          }
                          className="shrink-0 text-zinc-500 hover:text-red-400"
                          title="移除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex gap-2">
                  <input
                    type="url"
                    value={epgInput}
                    onChange={e => setEpgInput(e.target.value)}
                    placeholder="添加新的 XMLTV 地址（如 https://epg.pw/xmltv/epg_HK.xml.gz）"
                    className="h-8 flex-1 rounded-lg border border-white/10 bg-[#0b0c10] px-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-400/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={settingsMut.isPending || !epgInput.trim()}
                    onClick={handleAddEpgUrl}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#1e222e] px-3 text-xs font-medium text-zinc-200 hover:bg-[#272c3c] disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>添加</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
