import { useEffect, useMemo, useState } from 'react';

export interface PortraitEpisodeCell {
  key: string;
  label: string;
  title: string;
  epIdx: number | null;
  active: boolean;
  playable: boolean;
}

interface PortraitEpisodeGridProps {
  items: PortraitEpisodeCell[];
  chunkSize?: number;
  onSelect: (epIdx: number) => void;
}

/**
 * 红果短剧风格：30 集一段（1-30 / 31-60 / ...）+ 5 列大正方形数字格选集器
 * 桌面右侧剧场面板与移动端底部抽屉共用，适合 60~200 集竖屏短剧快速定位。
 */
export function PortraitEpisodeGrid({
  items,
  chunkSize = 30,
  onSelect,
}: PortraitEpisodeGridProps) {
  const chunks = useMemo(() => {
    const out: Array<{ label: string; start: number; end: number }> = [];
    for (let start = 0; start < items.length; start += chunkSize) {
      const end = Math.min(items.length, start + chunkSize);
      out.push({
        label: `${start + 1}-${end}`,
        start,
        end,
      });
    }
    return out;
  }, [items.length, chunkSize]);

  const activePos = useMemo(() => items.findIndex(it => it.active), [items]);
  const [chunkIdx, setChunkIdx] = useState(0);

  // 切集时自动定位到包含当前播放集的分段
  useEffect(() => {
    if (activePos >= 0) {
      const nextIdx = Math.floor(activePos / chunkSize);
      setChunkIdx(nextIdx);
    } else if (chunkIdx >= chunks.length) {
      setChunkIdx(0);
    }
  }, [activePos, chunkSize, chunks.length]);

  const safeChunkIdx = Math.min(chunkIdx, Math.max(0, chunks.length - 1));
  const currentChunk = chunks[safeChunkIdx];
  const slice = currentChunk ? items.slice(currentChunk.start, currentChunk.end) : items;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {chunks.length > 1 && (
        <div className="no-scrollbar mb-2.5 flex shrink-0 items-center gap-4 overflow-x-auto border-b border-white/6 pb-2">
          {chunks.map((c, idx) => (
            <button
              key={c.label}
              type="button"
              onClick={() => setChunkIdx(idx)}
              className={`shrink-0 border-b-2 pb-1 text-xs tabular-nums transition-colors ${
                idx === safeChunkIdx
                  ? 'border-amber-400 font-semibold text-white'
                  : 'border-transparent text-zinc-500 hover:text-zinc-200'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 overflow-y-auto pr-0.5">
        <div className="grid grid-cols-5 gap-2">
          {slice.map(item => (
            <button
              key={item.key}
              type="button"
              disabled={!item.playable || item.epIdx === null}
              onClick={() => {
                if (item.playable && item.epIdx !== null) onSelect(item.epIdx);
              }}
              title={item.title}
              className={`relative flex aspect-square items-center justify-center rounded-[9px] border text-sm font-medium tabular-nums transition-all ${
                !item.playable
                  ? 'cursor-not-allowed border-white/[0.03] bg-white/[0.02] text-zinc-600'
                  : item.active
                    ? 'border-amber-400/50 bg-gradient-to-b from-amber-500/30 to-amber-700/20 font-bold text-amber-300 shadow-[0_0_0_1px_rgba(251,191,36,0.18)]'
                    : 'border-white/[0.04] bg-[#1c1f28] text-zinc-200 hover:border-white/15 hover:bg-[#252936] hover:text-white active:scale-[0.96]'
              }`}
            >
              <span className="truncate px-1">{item.label}</span>
              {item.active && (
                <span
                  aria-hidden="true"
                  className="cb-eq-bars pointer-events-none absolute bottom-1.5 scale-[0.75]"
                >
                  <i />
                  <i />
                  <i />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
