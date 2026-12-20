import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Sparkles, X } from 'lucide-react';
import {
  SUPERCHAT_PLATFORM_LABEL,
  compareSuperchats,
  formatSuperchatBadge,
  formatSuperchatRemaining,
  getSuperchatTheme,
  type ActiveSuperchatItem,
} from '../../lib/liveSuperchat';
import { LiveDanmakuContent } from './LiveDanmakuContent';

interface LiveSuperchatOverlayProps {
  items: ActiveSuperchatItem[];
  enabled: boolean;
  /** 同屏最多展开卡片数（单房/双房默认 2，多屏小窗建议 1） */
  maxVisible?: 1 | 2;
  /** 多屏小窗等紧凑场景 */
  compact?: boolean;
  /** 距离容器底部的偏移 class（默认留出播放器控制栏空间） */
  bottomOffsetClass?: string;
  /** 是否显示平台短标签（如 B站 / 斗鱼 / 抖音 / 虎牙） */
  showPlatformBadge?: boolean;
  /** 双房合并时显示 A / B 来源徽章 */
  showSourceBadge?: boolean;
  /** 屏蔽用户集合 */
  blockedUsers?: Set<string>;
}

type DockMode = 'normal' | 'drawer' | 'bubble';

const ROTATE_INTERVAL_MS = 6000;
const SPOTLIGHT_DURATION_MS = 6000;

export const LiveSuperchatOverlay = memo(function LiveSuperchatOverlay({
  items,
  enabled,
  maxVisible = 2,
  compact = false,
  bottomOffsetClass = 'bottom-12',
  showPlatformBadge = false,
  showSourceBadge = false,
  blockedUsers,
}: LiveSuperchatOverlayProps) {
  const [now, setNow] = useState(() => Date.now());
  const [dockMode, setDockMode] = useState<DockMode>('normal');
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(() => new Set());
  const [rotateIndex, setRotateIndex] = useState(0);
  const [hoverPaused, setHoverPaused] = useState(false);

  // 新到达 SC 的 6 秒露面聚光灯（第 2 槽优先展示新来 SC 一轮，避免漏看小额新留言）
  const seenKeysRef = useRef<Set<string>>(new Set());
  const [spotlight, setSpotlight] = useState<{ key: string; until: number } | null>(null);

  const activeItems = useMemo(() => {
    return items
      .filter(sc => {
        if (sc.expiresAt <= now) return false;
        if (dismissedKeys.has(sc.key)) return false;
        if (blockedUsers && sc.user && blockedUsers.has(sc.user)) return false;
        return true;
      })
      .sort(compareSuperchats);
  }, [items, now, dismissedKeys, blockedUsers]);

  // 仅在存在活跃 SC 时运行 500ms 倒计时刷新，平时零开销
  useEffect(() => {
    if (!enabled || items.length === 0) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [enabled, items.length]);

  // 检测新入列的 SC，安排 6 秒第 2 槽露面
  useEffect(() => {
    const currentNow = Date.now();
    let newestNew: ActiveSuperchatItem | null = null;
    for (const sc of items) {
      if (!seenKeysRef.current.has(sc.key)) {
        seenKeysRef.current.add(sc.key);
        if (sc.expiresAt > currentNow && currentNow - sc.receivedAt < 10_000) {
          if (!newestNew || sc.receivedAt > newestNew.receivedAt) {
            newestNew = sc;
          }
        }
      }
    }
    if (seenKeysRef.current.size > 160) {
      const liveKeys = new Set(items.map(x => x.key));
      seenKeysRef.current = liveKeys;
    }
    if (newestNew) {
      setSpotlight({ key: newestNew.key, until: currentNow + SPOTLIGHT_DURATION_MS });
    }
  }, [items]);

  // 第 2 槽位定时轮换（悬停暂停）
  useEffect(() => {
    if (!enabled || dockMode !== 'normal' || hoverPaused || activeItems.length <= maxVisible) {
      return;
    }
    const timer = window.setInterval(() => {
      setRotateIndex(idx => idx + 1);
    }, ROTATE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, dockMode, hoverPaused, activeItems.length, maxVisible]);

  // 清理已失效的 pinnedKey / dismissedKeys
  useEffect(() => {
    if (pinnedKey && !activeItems.some(sc => sc.key === pinnedKey)) {
      setPinnedKey(null);
    }
  }, [activeItems, pinnedKey]);

  useEffect(() => {
    if (dismissedKeys.size === 0) return;
    const validKeys = new Set(items.map(x => x.key));
    let changed = false;
    const next = new Set<string>();
    for (const k of dismissedKeys) {
      if (validKeys.has(k)) next.add(k);
      else changed = true;
    }
    if (changed) setDismissedKeys(next);
  }, [items, dismissedKeys]);

  if (!enabled || activeItems.length === 0) return null;

  const dismissOne = (key: string) => {
    setDismissedKeys(prev => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    if (pinnedKey === key) setPinnedKey(null);
  };

  const renderCard = (sc: ActiveSuperchatItem) => {
    const theme = getSuperchatTheme(sc);
    const remainSec = Math.max(0, (sc.expiresAt - now) / 1000);
    const pct = Math.max(0, Math.min(100, (remainSec / Math.max(1, sc.duration)) * 100));
    const badge = formatSuperchatBadge(sc);

    return (
      <div
        key={sc.key}
        className="shrink-0 overflow-hidden rounded-lg shadow-[0_6px_20px_rgba(0,0,0,0.52)] backdrop-blur-md transition-all"
        style={{
          border: `1px solid ${theme.border}`,
          backgroundColor: 'rgba(11, 13, 18, 0.86)',
        }}
      >
        <div
          className={`flex items-center justify-between gap-1.5 text-white ${
            compact ? 'px-2 py-1 text-[10.5px]' : 'px-2.5 py-1 text-[11px]'
          }`}
          style={{
            background: `linear-gradient(90deg, ${theme.headFrom}, ${theme.headTo})`,
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {showSourceBadge && sc.source && (
              <span
                className={`inline-flex shrink-0 items-center rounded px-1 font-mono text-[9.5px] font-bold ${
                  sc.source === 'a'
                    ? 'bg-sky-950/65 text-sky-200'
                    : 'bg-amber-950/65 text-amber-200'
                }`}
              >
                {sc.source.toUpperCase()}
              </span>
            )}
            {showPlatformBadge && (
              <span className="shrink-0 rounded bg-black/30 px-1 py-0.5 text-[9.5px] font-bold leading-none text-white/95">
                {SUPERCHAT_PLATFORM_LABEL[sc.platform]}
              </span>
            )}
            <span className="truncate font-semibold drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]">
              {sc.user}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded-full bg-black/35 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
              {badge}
            </span>
            <span className="font-mono text-[10px] tabular-nums text-white/90">
              {formatSuperchatRemaining(remainSec)}
            </span>
            <button
              type="button"
              onClick={e => {
                e.stopPropagation();
                dismissOne(sc.key);
              }}
              title="关闭此条停留"
              aria-label="关闭此条停留"
              className="inline-flex h-4 w-4 items-center justify-center rounded bg-black/25 text-white/85 transition-colors hover:bg-black/50 hover:text-white"
            >
              <X className="h-2.5 w-2.5" strokeWidth={2.2} />
            </button>
          </div>
        </div>

        <div
          className={`break-words text-zinc-50 ${
            compact
              ? 'line-clamp-2 px-2 py-1 text-[11px] leading-[1.38]'
              : 'line-clamp-3 px-2.5 py-1.5 text-[12px] leading-[1.45]'
          }`}
          style={{ backgroundColor: theme.bodyBg }}
        >
          <LiveDanmakuContent text={sc.text} segments={sc.segments} compact={compact} />
        </div>

        <div className="h-[2.5px] w-full overflow-hidden bg-white/15">
          <div
            className="h-full transition-[width] duration-500 ease-linear"
            style={{ width: `${pct.toFixed(1)}%`, backgroundColor: theme.accent }}
          />
        </div>
      </div>
    );
  };

  // 模式 1：极简小气泡（0 遮挡）
  if (dockMode === 'bubble') {
    const topSc = activeItems[0];
    const topTheme = getSuperchatTheme(topSc);
    return (
      <div
        className={`pointer-events-auto absolute left-2.5 z-20 ${bottomOffsetClass}`}
        onClick={e => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setDockMode('normal')}
          title="展开画内停留 SC"
          className="inline-flex items-center gap-1.5 rounded-full bg-[#0f121a]/88 px-2.5 py-1 text-[11px] font-semibold text-zinc-100 shadow-[0_4px_14px_rgba(0,0,0,0.48)] backdrop-blur-md transition-colors hover:bg-[#171b27]"
          style={{ border: `1px solid ${topTheme.border}` }}
        >
          <Sparkles className="h-3 w-3 shrink-0" style={{ color: topTheme.accent }} />
          <span>SC</span>
          <span
            className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none"
            style={{ backgroundColor: topTheme.badgeBg, color: topTheme.badgeText }}
          >
            {activeItems.length}
          </span>
          {!compact && (
            <span className="font-mono text-[10px] text-zinc-300">
              {formatSuperchatBadge(topSc)}
            </span>
          )}
        </button>
      </div>
    );
  }

  // 模式 2：限高滚动抽屉（查看全部活跃 SC）
  if (dockMode === 'drawer') {
    return (
      <div
        className={`pointer-events-auto absolute left-2.5 z-20 flex flex-col gap-1.5 ${
          compact ? 'w-[min(235px,calc(100%-20px))]' : 'w-[min(300px,calc(100%-24px))]'
        } ${bottomOffsetClass}`}
        onClick={e => e.stopPropagation()}
        onMouseEnter={() => setHoverPaused(true)}
        onMouseLeave={() => setHoverPaused(false)}
      >
        <div className="flex items-center justify-between rounded-lg border border-white/12 bg-[#0d1017]/88 px-2 py-1 text-[11px] text-zinc-200 backdrop-blur-md">
          <span className="font-medium">全部停留 SC ({activeItems.length})</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setDockMode('normal')}
              className="inline-flex items-center gap-0.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-white/20 hover:text-white"
            >
              <ChevronDown className="h-3 w-3" />
              精简
            </button>
            <button
              type="button"
              onClick={() => setDockMode('bubble')}
              className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-white/20 hover:text-white"
            >
              收起
            </button>
          </div>
        </div>
        <div className="flex max-h-[235px] flex-col gap-1.5 overflow-y-auto pr-0.5">
          {activeItems.map(renderCard)}
        </div>
      </div>
    );
  }

  // 模式 3：正常封顶模式（最多 1 或 2 条 + 底部迷你折叠胶囊条）
  const primary =
    (pinnedKey ? activeItems.find(sc => sc.key === pinnedKey) : null) || activeItems[0];
  const shown: ActiveSuperchatItem[] = [primary];

  const rest = activeItems.filter(sc => sc.key !== primary.key);
  if (maxVisible >= 2 && rest.length > 0) {
    const spotlightItem =
      spotlight && spotlight.until > now
        ? rest.find(sc => sc.key === spotlight.key) ?? null
        : null;
    if (spotlightItem) {
      shown.push(spotlightItem);
    } else {
      shown.push(rest[rotateIndex % rest.length]);
    }
  }

  const shownKeySet = new Set(shown.map(x => x.key));
  const hidden = activeItems.filter(sc => !shownKeySet.has(sc.key));

  return (
    <div
      className={`pointer-events-auto absolute left-2.5 z-20 flex flex-col gap-1.5 ${
        compact ? 'w-[min(220px,calc(100%-20px))]' : 'w-[min(300px,calc(100%-24px))]'
      } ${bottomOffsetClass}`}
      onClick={e => e.stopPropagation()}
      onMouseEnter={() => setHoverPaused(true)}
      onMouseLeave={() => setHoverPaused(false)}
    >
      {shown.map(renderCard)}

      {/* 底部迷你折叠栏：多出时展示金额降序迷你胶囊 + 展开；始终提供一键缩成小气泡 */}
      {(hidden.length > 0 || !compact) && (
        <div className="flex items-center gap-1 rounded-lg border border-white/12 bg-[#0d1017]/84 px-1.5 py-1 backdrop-blur-md">
          {hidden.length > 0 ? (
            <>
              <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {hidden.map(sc => {
                  const theme = getSuperchatTheme(sc);
                  const remainSec = Math.max(0, (sc.expiresAt - now) / 1000);
                  return (
                    <button
                      key={sc.key}
                      type="button"
                      onClick={() => setPinnedKey(sc.key)}
                      title={`点击切到主卡查看：${sc.user} - ${sc.text}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-50 transition-transform hover:brightness-115"
                      style={{
                        border: `1px solid ${theme.border}`,
                        backgroundColor: theme.pillBg,
                      }}
                    >
                      <span>{formatSuperchatBadge(sc)}</span>
                      <span className="opacity-75">{formatSuperchatRemaining(remainSec)}</span>
                    </button>
                  );
                })}
              </div>
              {!compact && (
                <button
                  type="button"
                  onClick={() => setDockMode('drawer')}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-white/20 hover:text-white"
                  title="展开全部停留 SC"
                >
                  <ChevronUp className="h-3 w-3" />+{hidden.length}
                </button>
              )}
            </>
          ) : (
            <span className="flex-1 truncate pl-1 text-[10px] text-zinc-400">
              {activeItems.length} 条 SC 停留中
            </span>
          )}
          <button
            type="button"
            onClick={() => setDockMode('bubble')}
            className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-white/20 hover:text-white"
            title="收起为左下角极简气泡"
          >
            收起
          </button>
        </div>
      )}
    </div>
  );
});
