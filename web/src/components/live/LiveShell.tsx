import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { LayoutGrid, PictureInPicture2, Radio, Trophy, Tv } from 'lucide-react';
import { loadMultiSlots } from '../../lib/liveTypes';
import { prefetchNavTarget } from '../../lib/routePrefetch';

interface LiveShellProps {
  leftSlot?: ReactNode;
  rightSlot?: ReactNode;
  children: ReactNode;
  fullBleed?: boolean;
  /** 移动端观看单房间时隐藏二级导航栏，释放垂直空间给视频与弹幕 */
  hideSubbarOnMobile?: boolean;
}

export function LiveShell({
  leftSlot,
  rightSlot,
  children,
  fullBleed = false,
  hideSubbarOnMobile = false,
}: LiveShellProps) {
  const queryClient = useQueryClient();
  const multiCount = loadMultiSlots().length;

  const tabClass = ({ isActive }: { isActive: boolean }) =>
    `relative flex h-12 shrink-0 items-center gap-2 px-3 text-[13px] font-medium transition-colors ${
      isActive
        ? 'text-zinc-100 after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-t after:bg-amber-400'
        : 'text-zinc-400 hover:text-zinc-200'
    }`;

  return (
    <div
      className={`pv-live bg-[#0b0c10] text-zinc-100 ${
        hideSubbarOnMobile ? 'md:min-h-[calc(100dvh-56px)]' : 'min-h-[calc(100dvh-56px)]'
      }`}
    >
      {/* 统一直播二级导播栏：随页面自然滚动，手机端自动分两行且可横向滑，杜绝 rightSlot 挤扁导航 Tab */}
      <div
        className={`cinebox-live-subbar relative z-20 border-b border-white/[0.08] bg-[#0b0c10]/95 backdrop-blur-md ${
          hideSubbarOnMobile ? 'hidden md:block' : ''
        }`}
      >
        <div className="pv-live-bar mx-auto flex max-w-[1480px] flex-col md:h-12 md:flex-row md:items-center md:justify-between md:gap-4 md:px-6">
          <div className="flex min-w-0 items-center">
            {leftSlot && (
              <div className="flex shrink-0 items-center pl-3 sm:pl-4 md:pl-0">
                {leftSlot}
                <div className="ml-2.5 h-4 w-px bg-white/[0.1]" />
              </div>
            )}
            <nav
              aria-label="直播模式导航"
              className={`scroll-fade-r no-scrollbar flex h-11 min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-6 md:h-full md:px-0 md:pr-0 ${
                leftSlot ? 'pl-2 sm:pl-2.5' : 'px-3 sm:px-4'
              }`}
            >
            <NavLink
              to="/live"
              end
              className={tabClass}
              onPointerEnter={() => prefetchNavTarget('/live', queryClient)}
              onTouchStart={() => prefetchNavTarget('/live', queryClient)}
            >
              <Radio className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>网络直播</span>
              <span className="pv-platform-hint hidden font-mono text-[11px] text-zinc-500 lg:inline">
                B站 / 虎牙 / 斗鱼 / 抖音
              </span>
            </NavLink>
            <NavLink
              to="/live/sports"
              className={tabClass}
              onPointerEnter={() => prefetchNavTarget('/live/sports', queryClient)}
              onTouchStart={() => prefetchNavTarget('/live/sports', queryClient)}
            >
              <Trophy className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>体育赛事</span>
            </NavLink>
            <NavLink
              to="/live/studio"
              className={tabClass}
              onPointerEnter={() => prefetchNavTarget('/live/studio', queryClient)}
              onTouchStart={() => prefetchNavTarget('/live/studio', queryClient)}
            >
              <PictureInPicture2 className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>双房合并</span>
            </NavLink>
            <NavLink
              to="/live/multi"
              className={tabClass}
              onPointerEnter={() => prefetchNavTarget('/live/multi', queryClient)}
              onTouchStart={() => prefetchNavTarget('/live/multi', queryClient)}
            >
              <LayoutGrid className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>多屏同看</span>
              {multiCount > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                  {multiCount}
                </span>
              )}
            </NavLink>
            <NavLink
              to="/live/iptv"
              className={tabClass}
              onPointerEnter={() => prefetchNavTarget('/live/iptv', queryClient)}
              onTouchStart={() => prefetchNavTarget('/live/iptv', queryClient)}
            >
              <Tv className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>电视 IPTV</span>
            </NavLink>
            </nav>
          </div>

          {rightSlot && (
            <div className="pv-live-extra no-scrollbar flex shrink-0 items-center gap-2 overflow-x-auto border-t border-white/[0.06] px-3 py-2 sm:px-4 md:border-t-0 md:px-0 md:py-0 [&:has(>.hidden:only-child)]:hidden sm:[&:has(>.hidden:only-child)]:flex">
              {rightSlot}
            </div>
          )}
        </div>
      </div>

      {fullBleed ? (
        children
      ) : (
        <div className="pv-live-body mx-auto max-w-[1480px] px-4 py-5 sm:px-6 sm:py-6">{children}</div>
      )}
    </div>
  );
}
