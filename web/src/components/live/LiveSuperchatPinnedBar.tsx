import { memo, useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import {
  SUPERCHAT_PLATFORM_LABEL,
  compareSuperchats,
  formatSuperchatBadge,
  formatSuperchatRemaining,
  getSuperchatTheme,
  type ActiveSuperchatItem,
} from '../../lib/liveSuperchat';
import type { LiveDanmakuSegment, WebLivePlatform } from '../../lib/liveTypes';
import { LiveDanmakuContent } from './LiveDanmakuContent';

interface LiveSuperchatPinnedBarProps {
  items: ActiveSuperchatItem[];
  blockedUsers?: Set<string>;
  showPlatformBadge?: boolean;
  showSourceBadge?: boolean;
}

/** 聊天室顶部 SC 倒计时置顶条（按金额高->低排序，带实时进度条与点击展开） */
export const LiveSuperchatPinnedBar = memo(function LiveSuperchatPinnedBar({
  items,
  blockedUsers,
  showPlatformBadge = false,
  showSourceBadge = false,
}: LiveSuperchatPinnedBarProps) {
  const [now, setNow] = useState(() => Date.now());
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  useEffect(() => {
    if (items.length === 0) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [items.length]);

  const activeItems = useMemo(() => {
    return items
      .filter(sc => {
        if (sc.expiresAt <= now) return false;
        if (blockedUsers && sc.user && blockedUsers.has(sc.user)) return false;
        return true;
      })
      .sort(compareSuperchats);
  }, [items, now, blockedUsers]);

  const expandedSc = useMemo(() => {
    if (!expandedKey) return null;
    return activeItems.find(sc => sc.key === expandedKey) ?? null;
  }, [activeItems, expandedKey]);

  useEffect(() => {
    if (expandedKey && !expandedSc) {
      setExpandedKey(null);
    }
  }, [expandedKey, expandedSc]);

  if (activeItems.length === 0) return null;

  return (
    <div className="shrink-0 border-b border-white/[0.08] bg-gradient-to-b from-white/[0.03] to-transparent">
      <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-2.5 py-2">
        {activeItems.map(sc => {
          const theme = getSuperchatTheme(sc);
          const remainSec = Math.max(0, (sc.expiresAt - now) / 1000);
          const pct = Math.max(0, Math.min(100, (remainSec / Math.max(1, sc.duration)) * 100));
          const isOpen = expandedKey === sc.key;
          return (
            <button
              key={sc.key}
              type="button"
              onClick={() => setExpandedKey(curr => (curr === sc.key ? null : sc.key))}
              className="relative inline-flex shrink-0 items-center gap-1.5 overflow-hidden rounded-full py-0.5 pl-1 pr-2 text-[11px] text-zinc-50 transition-transform hover:-translate-y-[0.5px]"
              style={{
                border: `1px solid ${theme.border}`,
                backgroundColor: theme.pillBg,
                boxShadow: isOpen ? `0 0 0 1.5px ${theme.accent}` : undefined,
              }}
              title={`${sc.user} · ${formatSuperchatBadge(sc)} · 剩余 ${formatSuperchatRemaining(remainSec)}`}
            >
              {showSourceBadge && sc.source && (
                <span
                  className={`rounded-full px-1 py-0.5 font-mono text-[9px] font-bold leading-none ${
                    sc.source === 'a'
                      ? 'bg-[#5bb8f5]/25 text-[#93d5ff]'
                      : 'bg-amber-400/25 text-amber-200'
                  }`}
                >
                  {sc.source.toUpperCase()}
                </span>
              )}
              <span
                className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none"
                style={{ backgroundColor: theme.badgeBg, color: theme.badgeText }}
              >
                {formatSuperchatBadge(sc)}
              </span>
              <span className="max-w-[84px] truncate font-medium">{sc.user}</span>
              <span className="font-mono text-[9.5px] tabular-nums text-white/75">
                {formatSuperchatRemaining(remainSec)}
              </span>
              <span
                className="pointer-events-none absolute bottom-0 left-0 h-[2px] transition-[width] duration-500 ease-linear"
                style={{ width: `${pct.toFixed(1)}%`, backgroundColor: theme.accent }}
              />
            </button>
          );
        })}
      </div>

      {expandedSc && (() => {
        const theme = getSuperchatTheme(expandedSc);
        const remainSec = Math.max(0, (expandedSc.expiresAt - now) / 1000);
        const pct = Math.max(0, Math.min(100, (remainSec / Math.max(1, expandedSc.duration)) * 100));
        return (
          <div
            className="mx-2.5 mb-2 overflow-hidden rounded-lg text-xs text-zinc-50"
            style={{ border: `1px solid ${theme.border}` }}
          >
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-1 text-[11px] font-semibold text-white"
              style={{
                background: `linear-gradient(90deg, ${theme.headFrom}, ${theme.headTo})`,
              }}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {showSourceBadge && expandedSc.source && (
                  <span className="rounded bg-black/30 px-1 py-0.5 font-mono text-[9.5px] font-bold leading-none">
                    {expandedSc.source.toUpperCase()}
                  </span>
                )}
                {showPlatformBadge && (
                  <span className="rounded bg-black/30 px-1 py-0.5 text-[9.5px] font-bold leading-none">
                    {SUPERCHAT_PLATFORM_LABEL[expandedSc.platform]}
                  </span>
                )}
                <span className="truncate">★ {expandedSc.user}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <span className="rounded-full bg-black/30 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none">
                  {formatSuperchatBadge(expandedSc)}
                </span>
                <span className="font-mono text-[10px] tabular-nums opacity-90">
                  {formatSuperchatRemaining(remainSec)}
                </span>
                <button
                  type="button"
                  onClick={() => setExpandedKey(null)}
                  className="inline-flex h-4 w-4 items-center justify-center rounded bg-black/25 hover:bg-black/50"
                  aria-label="收起详情"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            </div>
            <p
              className="break-words px-2.5 py-2 leading-relaxed"
              style={{ backgroundColor: theme.bodyBg }}
            >
              <LiveDanmakuContent text={expandedSc.text} segments={expandedSc.segments} />
            </p>
            <div className="h-[2.5px] w-full bg-white/15">
              <div
                className="h-full transition-[width] duration-500 ease-linear"
                style={{ width: `${pct.toFixed(1)}%`, backgroundColor: theme.accent }}
              />
            </div>
          </div>
        );
      })()}
    </div>
  );
});

interface LiveSuperchatChatCardProps {
  platform: WebLivePlatform;
  user?: string;
  text: string;
  segments?: LiveDanmakuSegment[];
  price?: number;
  scLabel?: string;
  scPriority?: number;
  source?: 'a' | 'b';
  compact?: boolean;
}

/** 聊天室消息流内的分级配色 SC 卡片 */
export const LiveSuperchatChatCard = memo(function LiveSuperchatChatCard({
  platform,
  user,
  text,
  segments,
  price,
  scLabel,
  scPriority,
  source,
  compact = false,
}: LiveSuperchatChatCardProps) {
  const theme = getSuperchatTheme({ platform, price, scLabel, scPriority });
  const badge = formatSuperchatBadge({ price, scLabel });

  return (
    <div
      className="my-1 overflow-hidden rounded-lg"
      style={{ border: `1px solid ${theme.border}` }}
    >
      <div
        className="flex items-center justify-between gap-2 px-2.5 py-1 text-[11px] text-white"
        style={{
          background: `linear-gradient(90deg, ${theme.headFrom}, ${theme.headTo})`,
        }}
      >
        <span className="flex min-w-0 items-center gap-1.5 font-semibold">
          {source && (
            <span className="rounded bg-black/30 px-1 py-0.5 font-mono text-[9.5px] font-bold leading-none">
              {source.toUpperCase()}
            </span>
          )}
          <span className="truncate">★ {user || '观众'}</span>
        </span>
        <span className="shrink-0 rounded-full bg-black/30 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums">
          {badge}
        </span>
      </div>
      <div
        className="break-words px-2.5 py-1.5 text-xs leading-relaxed text-zinc-50"
        style={{ backgroundColor: theme.bodyBg }}
      >
        <LiveDanmakuContent text={text} segments={segments} compact={compact} />
      </div>
    </div>
  );
});
