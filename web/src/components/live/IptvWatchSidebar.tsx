import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Loader2, PanelRightClose, Search, Tv, X } from 'lucide-react';
import { liveApi } from '../../lib/liveApi';

interface IptvWatchSidebarProps {
  channelId: string;
  onClose?: () => void;
  showCloseButton?: boolean;
}

function formatHm(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function IptvWatchSidebar({
  channelId,
  onClose,
  showCloseButton = false,
}: IptvWatchSidebarProps) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<'epg' | 'channels'>('epg');
  const [filter, setFilter] = useState('');
  const [nowTs, setNowTs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowTs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const { data: epgData, isLoading: loadingEpg } = useQuery({
    queryKey: ['iptv', 'epg', channelId],
    queryFn: () => liveApi.getIptvChannelEpg(channelId),
    enabled: Boolean(channelId),
    staleTime: 120_000,
    refetchOnWindowFocus: false,
  });

  const { data: channelsData, isLoading: loadingChannels } = useQuery({
    queryKey: ['iptv', 'channels', 'watch-sidebar'],
    queryFn: () => liveApi.getIptvChannels(),
    staleTime: 120_000,
    refetchOnWindowFocus: false,
  });

  const currentGroup = epgData?.channel?.group || '';

  const filteredChannels = useMemo(() => {
    const all = channelsData?.channels ?? [];
    const q = filter.trim().toLowerCase();
    if (q) {
      return all.filter(
        c =>
          c.name.toLowerCase().includes(q) ||
          c.group.toLowerCase().includes(q) ||
          c.currentProgram?.title.toLowerCase().includes(q),
      );
    }
    if (!currentGroup) return all.slice(0, 120);
    const sameGroup = all.filter(c => c.group === currentGroup);
    return sameGroup.length > 0 ? sameGroup : all.slice(0, 120);
  }, [channelsData?.channels, filter, currentGroup]);

  const programs = epgData?.programs ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header Tabs */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-3 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab('epg')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
              tab === 'epg'
                ? 'bg-emerald-400/15 text-[#4cc38a]'
                : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
            }`}
          >
            <CalendarClock className="h-3.5 w-3.5" />
            <span>节目单</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('channels')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
              tab === 'channels'
                ? 'bg-emerald-400/15 text-[#4cc38a]'
                : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
            }`}
          >
            <Tv className="h-3.5 w-3.5" />
            <span>换台</span>
          </button>
        </div>
        {showCloseButton && onClose && (
          <button
            type="button"
            onClick={onClose}
            title="收起侧栏"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {tab === 'epg' ? (
        <div className="flex-1 overflow-y-auto p-3">
          {loadingEpg ? (
            <div className="flex items-center justify-center py-12 text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : programs.length === 0 ? (
            <div className="my-auto py-12 text-center text-xs text-zinc-500">
              暂无匹配的今日 EPG 节目单
            </div>
          ) : (
            <div className="space-y-1">
              {programs.map((prog, idx) => {
                const isLive = prog.start <= nowTs && prog.end > nowTs;
                const isPast = prog.end <= nowTs;
                const progress =
                  isLive && prog.end > prog.start
                    ? Math.max(0, Math.min(100, ((nowTs - prog.start) / (prog.end - prog.start)) * 100))
                    : 0;
                return (
                  <div
                    key={`${prog.start}_${idx}`}
                    className={`rounded-lg px-2.5 py-2 text-xs ${
                      isLive
                        ? 'border border-emerald-400/35 bg-emerald-400/10 text-zinc-100'
                        : isPast
                          ? 'text-zinc-500'
                          : 'text-zinc-300 hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="shrink-0 font-mono text-[11px] tabular-nums opacity-80">
                          {formatHm(prog.start)}
                        </span>
                        <span className="truncate font-medium">{prog.title}</span>
                      </div>
                      {isLive && (
                        <span className="shrink-0 rounded bg-emerald-400/20 px-1.5 py-0.5 text-[10px] font-medium text-[#4cc38a]">
                          播出中
                        </span>
                      )}
                    </div>
                    {isLive && (
                      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-[#4cc38a]"
                          style={{ width: `${progress}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-white/[0.06] p-2.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500" />
              <input
                type="text"
                value={filter}
                onChange={e => setFilter(e.target.value)}
                placeholder={currentGroup ? `搜索全部频道（默认显示 ${currentGroup}）` : '搜索频道名或节目…'}
                className="h-8 w-full rounded-lg border border-white/[0.08] bg-[#171a24] pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-[#4cc38a]/50 focus:outline-none"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  className="absolute right-2 text-zinc-500 hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
            {loadingChannels ? (
              <div className="flex items-center justify-center py-12 text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : (
              filteredChannels.map(ch => {
                const active = ch.id === channelId;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => navigate(`/live/watch/iptv/${encodeURIComponent(ch.id)}`)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors ${
                      active
                        ? 'bg-emerald-400/12 text-[#5cd49b]'
                        : 'text-zinc-200 hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{ch.name}</span>
                        {ch.hasHttps && (
                          <span className="rounded bg-emerald-400/12 px-1 font-mono text-[9px] text-[#4cc38a]">
                            HTTPS
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-zinc-500">
                        {ch.currentProgram?.title || ch.group}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                      {ch.lines.length}线
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
