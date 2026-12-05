import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { LayoutGrid, PictureInPicture2, Radio, Tv } from 'lucide-react';
import { loadMultiSlots } from '../../lib/liveTypes';

interface LiveShellProps {
  rightSlot?: ReactNode;
  children: ReactNode;
  fullBleed?: boolean;
}

export function LiveShell({ rightSlot, children, fullBleed = false }: LiveShellProps) {
  const multiCount = loadMultiSlots().length;

  const tabClass = ({ isActive }: { isActive: boolean }) =>
    `relative flex h-12 shrink-0 items-center gap-2 px-3 text-[13px] font-medium transition-colors ${
      isActive
        ? 'text-zinc-100 after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-t after:bg-amber-400'
        : 'text-zinc-400 hover:text-zinc-200'
    }`;

  return (
    <div className="min-h-[calc(100dvh-56px)] bg-[#0b0c10] text-zinc-100">
      {/* 统一直播二级导播栏：手机端自动分两行且可横向滑，杜绝 rightSlot 挤扁导航 Tab */}
      <div className="safe-sticky-live sticky z-30 border-b border-white/[0.08] bg-[#0b0c10]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1480px] flex-col md:h-12 md:flex-row md:items-center md:justify-between md:gap-4 md:px-6">
          <nav
            aria-label="直播模式导航"
            className="scroll-fade-r no-scrollbar flex h-11 items-center gap-1 overflow-x-auto px-3 pr-6 sm:px-4 md:h-full md:px-0 md:pr-0"
          >
            <NavLink to="/live" end className={tabClass}>
              <Radio className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>网络直播</span>
              <span className="hidden font-mono text-[11px] text-zinc-500 lg:inline">
                B站 / 虎牙 / 斗鱼 / 抖音
              </span>
            </NavLink>
            <NavLink to="/live/studio" className={tabClass}>
              <PictureInPicture2 className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>双房合并</span>
            </NavLink>
            <NavLink to="/live/multi" className={tabClass}>
              <LayoutGrid className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>多屏同看</span>
              {multiCount > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                  {multiCount}
                </span>
              )}
            </NavLink>
            <NavLink to="/live/iptv" className={tabClass}>
              <Tv className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>电视 IPTV</span>
              <span className="hidden font-mono text-[11px] text-zinc-500 md:inline">预留</span>
            </NavLink>
          </nav>

          {rightSlot && (
            <div className="no-scrollbar flex shrink-0 items-center gap-2 overflow-x-auto border-t border-white/[0.06] px-3 py-2 sm:px-4 md:border-t-0 md:px-0 md:py-0">
              {rightSlot}
            </div>
          )}
        </div>
      </div>

      {fullBleed ? (
        children
      ) : (
        <div className="mx-auto max-w-[1480px] px-4 py-5 sm:px-6 sm:py-6">{children}</div>
      )}
    </div>
  );
}
