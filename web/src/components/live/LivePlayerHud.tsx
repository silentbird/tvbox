import { useEffect, type CSSProperties, type RefObject } from 'react';
import {
  Check,
  ChevronUp,
  Maximize2,
  MessageSquare,
  MessageSquareOff,
  Minimize2,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { isIosDevice, isMobileDevice } from '../../lib/mobile';
import { isTvShell } from '../../lib/tvRemote';
import {
  LiveDanmakuSettingsPopover,
  type LiveDanmakuSettings,
} from './LiveDanmakuOverlay';

export interface LiveHudOption {
  value: string;
  label: string;
}

export interface LivePlayerHudProps {
  popRootRef?: RefObject<HTMLDivElement | null>;
  visible: boolean;
  isWebFullscreen: boolean;
  isFullscreen: boolean;
  isAnyFullscreen: boolean;
  isRotated: boolean;
  bottomSafeStyle?: CSSProperties;

  paused: boolean;
  onTogglePaused: () => void;
  reloading: boolean;
  onRefreshStream: () => void;
  playerState: 'loading' | 'playing' | 'error' | 'idle';
  latencySec: number | null;

  muted: boolean;
  volume: number; // 0 ~ 100
  onToggleMuted: () => void;
  onVolumeChange: (nextVolume: number) => void;

  danmakuAvailable?: boolean;
  showStageDanmaku?: boolean;
  onToggleStageDanmaku?: () => void;
  danmakuSettings?: LiveDanmakuSettings;
  onChangeDanmakuSettings?: (patch: Partial<LiveDanmakuSettings>) => void;
  onResetDanmakuSettings?: () => void;
  onDanmakuPopoverOpenChange?: (open: boolean) => void;

  qualities?: LiveHudOption[];
  selectedQuality?: string;
  onSelectQuality?: (value: string, label: string) => void;
  lines?: LiveHudOption[];
  selectedLine?: string;
  onSelectLine?: (value: string, label: string) => void;
  activePopover: 'quality' | 'line' | null;
  onActivePopoverChange: (next: 'quality' | 'line' | null) => void;

  theaterMode: boolean;
  webFsSideOpen: boolean;
  sidebarLabel?: string;
  onToggleSidebar: () => void;

  canPip: boolean;
  isPip: boolean;
  onTogglePip: () => void;
  onToggleWebFullscreen: () => void;
  onToggleFullscreen: () => void;

  onOpenMobileSheet: () => void;
}

export function LivePlayerHud({
  popRootRef,
  visible,
  isWebFullscreen,
  isFullscreen,
  isAnyFullscreen,
  isRotated,
  bottomSafeStyle,
  paused,
  onTogglePaused,
  reloading,
  onRefreshStream,
  playerState,
  latencySec,
  muted,
  volume,
  onToggleMuted,
  onVolumeChange,
  danmakuAvailable = false,
  showStageDanmaku = true,
  onToggleStageDanmaku,
  danmakuSettings,
  onChangeDanmakuSettings,
  onResetDanmakuSettings,
  onDanmakuPopoverOpenChange,
  qualities = [],
  selectedQuality,
  onSelectQuality,
  lines = [],
  selectedLine,
  onSelectLine,
  activePopover,
  onActivePopoverChange,
  theaterMode,
  webFsSideOpen,
  sidebarLabel = '弹幕栏',
  onToggleSidebar,
  canPip,
  isPip,
  onTogglePip,
  onToggleWebFullscreen,
  onToggleFullscreen,
  onOpenMobileSheet,
}: LivePlayerHudProps) {
  const iosDevice = isIosDevice();
  const mobileDevice = isMobileDevice();
  const currentQualityLabel =
    qualities.find(q => q.value === selectedQuality)?.label || qualities[0]?.label || '';
  const currentLineLabel =
    lines.find(l => l.value === selectedLine)?.label || lines[0]?.label || '';
  const hasQuality = qualities.length > 0 && Boolean(onSelectQuality);
  const hasLines = lines.length > 1 && Boolean(onSelectLine);
  const hasDanmakuControls =
    danmakuAvailable &&
    Boolean(onToggleStageDanmaku) &&
    Boolean(danmakuSettings) &&
    Boolean(onChangeDanmakuSettings) &&
    Boolean(onResetDanmakuSettings);

  // 进出全屏 / 网页全屏时清掉 HUD 按钮上的残留焦点，避免按 Esc 或快捷键后留下白色 focus-visible 选中圈
  useEffect(() => {
    if (isTvShell() || typeof document === 'undefined') return;
    const active = document.activeElement as HTMLElement | null;
    if (active && popRootRef?.current?.contains(active)) {
      active.blur();
    }
  }, [isFullscreen, isWebFullscreen, popRootRef]);

  return (
    <div
      ref={popRootRef}
      data-tv-transport=""
      data-hud-interactive="true"
      onClick={e => {
        // 鼠标/触控点击播控按钮后释放焦点，保留键盘 Tab 与 TV 遥控焦点导航，防止快捷键/Esc 触发 focus-visible 残留
        if (e.detail > 0 && !isTvShell()) {
          const btn = (e.target as HTMLElement | null)?.closest('button');
          btn?.blur();
        }
      }}
      style={isWebFullscreen ? bottomSafeStyle : undefined}
      className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/90 via-black/55 to-transparent pt-8 transition-opacity duration-200 sm:pt-9 ${
        isWebFullscreen ? '' : 'px-2 pb-1.5 sm:px-3.5 sm:pb-3'
      } ${visible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
    >
      {/* 手机竖屏单行精简播控条：杜绝双行折行遮挡视频，画质/线路/弹幕样式收入底部抽屉 */}
      {!isRotated && (
        <div className="flex h-9 items-center justify-between gap-1 sm:hidden">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={onTogglePaused}
              aria-label={paused ? '继续播放' : '暂停'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 active:bg-white/15"
            >
              {paused ? (
                <Play className="ml-0.5 h-4 w-4 fill-current" />
              ) : (
                <Pause className="h-4 w-4 fill-current" />
              )}
            </button>

            <button
              type="button"
              onClick={onRefreshStream}
              aria-label="刷新流"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 active:bg-white/15"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${reloading ? 'animate-spin text-amber-300' : ''}`}
                strokeWidth={1.8}
              />
            </button>

            <button
              type="button"
              onClick={onToggleMuted}
              aria-label={muted ? '取消静音' : '静音'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 active:bg-white/15"
            >
              {muted || volume === 0 ? (
                <VolumeX className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
              ) : (
                <Volume2 className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
          </div>

          <div className="flex items-center gap-1">
            {hasDanmakuControls && (
              <button
                type="button"
                onClick={onToggleStageDanmaku}
                aria-label={showStageDanmaku ? '关闭画内弹幕' : '开启画内弹幕'}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                  showStageDanmaku ? 'text-amber-300' : 'text-zinc-400'
                }`}
              >
                {showStageDanmaku ? (
                  <MessageSquare className="h-4 w-4" strokeWidth={1.75} />
                ) : (
                  <MessageSquareOff className="h-4 w-4" strokeWidth={1.75} />
                )}
              </button>
            )}

            {(hasQuality || hasLines || hasDanmakuControls || canPip) && (
              <button
                type="button"
                onClick={onOpenMobileSheet}
                aria-label="画质、线路与播放设置"
                className="inline-flex h-7 items-center gap-1 rounded-full border border-white/15 bg-black/55 px-2.5 text-[11px] font-medium text-zinc-100 backdrop-blur-md active:bg-white/15"
              >
                <SlidersHorizontal className="h-3 w-3 text-amber-300/90" strokeWidth={1.8} />
                <span className="max-w-[72px] truncate">
                  {currentQualityLabel || currentLineLabel || '设置'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label={isFullscreen || isWebFullscreen ? '退出全屏' : '全屏'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 active:bg-white/15"
            >
              {isFullscreen || isWebFullscreen ? (
                <Minimize2 className="h-4 w-4" strokeWidth={1.8} />
              ) : (
                <Maximize2 className="h-4 w-4" strokeWidth={1.8} />
              )}
            </button>
          </div>
        </div>
      )}

      {/* 桌面端与横屏全屏完整磨砂播控胶囊 */}
      <div
        className={`items-center justify-between gap-2 rounded-xl border border-white/12 bg-[#10121a]/82 px-2.5 py-1.5 shadow-[0_10px_30px_rgba(0,0,0,0.5)] backdrop-blur-md ${
          isRotated ? 'flex flex-nowrap' : 'hidden sm:flex sm:flex-nowrap'
        }`}
      >
        {/* 左侧：播放控制 + 刷新 + 低延迟状态 + 音量 */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onTogglePaused}
            aria-label={paused ? '继续播放' : '暂停'}
            title={paused ? '继续播放 (Space)' : '暂停画面 (Space)'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 transition-colors hover:bg-white/10"
          >
            {paused ? (
              <Play className="ml-0.5 h-4 w-4 fill-current" />
            ) : (
              <Pause className="h-4 w-4 fill-current" />
            )}
          </button>

          <button
            type="button"
            onClick={onRefreshStream}
            aria-label="刷新流"
            title="刷新直播流并追到最新画面"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${reloading ? 'animate-spin text-amber-300' : ''}`}
              strokeWidth={1.8}
            />
          </button>

          {/* 实时追帧/状态指示胶囊 */}
          <button
            type="button"
            onClick={onRefreshStream}
            title="点击刷新并对齐直播最新边缘"
            className={`hidden h-6.5 items-center gap-1.5 rounded-md border px-2 font-mono text-[11px] tabular-nums transition-colors sm:inline-flex ${
              paused
                ? 'border-amber-400/30 bg-amber-400/12 text-amber-200'
                : playerState === 'playing'
                  ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300 hover:bg-emerald-400/18'
                  : 'border-white/10 bg-white/[0.05] text-zinc-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                paused
                  ? 'bg-amber-400'
                  : playerState === 'playing'
                    ? 'animate-pulse bg-emerald-400'
                    : 'bg-zinc-500'
              }`}
            />
            <span>
              {paused
                ? '已暂停'
                : playerState === 'playing'
                  ? latencySec !== null
                    ? `LIVE · ${latencySec.toFixed(1)}s`
                    : 'LIVE'
                  : playerState === 'loading'
                    ? '缓冲中'
                    : '等待流'}
            </span>
          </button>

          <div className="mx-1 hidden h-4 w-px bg-white/12 sm:block" />

          {/* 音量 */}
          <div className="flex items-center gap-1.5 pr-1">
            <button
              type="button"
              onClick={onToggleMuted}
              aria-label={muted ? '取消静音' : '静音'}
              title={muted ? '取消静音 (M)' : '静音 (M)'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
            >
              {muted || volume === 0 ? (
                <VolumeX className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
              ) : (
                <Volume2 className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
            {!iosDevice && (
              <>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={muted ? 0 : volume}
                  onChange={e => onVolumeChange(Number(e.target.value))}
                  onPointerUp={e => {
                    if (!isTvShell()) e.currentTarget.blur();
                  }}
                  aria-label="音量"
                  className="h-1 w-16 cursor-pointer accent-amber-400 sm:w-20"
                />
                <span className="hidden w-7 text-right font-mono text-[10.5px] tabular-nums text-zinc-400 md:inline">
                  {muted ? 0 : volume}%
                </span>
              </>
            )}
          </div>
        </div>

        {/* 右侧：画内弹幕 + 弹幕设置 + 画质 + 线路 + 剧场/PiP/网页全屏/全屏 */}
        <div className="flex items-center gap-1">
          {hasDanmakuControls && danmakuSettings && onChangeDanmakuSettings && onResetDanmakuSettings && (
            <>
              <button
                type="button"
                onClick={onToggleStageDanmaku}
                title={showStageDanmaku ? '关闭画内弹幕 (D)' : '开启画内弹幕 (D)'}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  showStageDanmaku
                    ? 'border-amber-400/35 bg-amber-400/15 text-amber-300'
                    : 'border-transparent bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                }`}
              >
                {showStageDanmaku ? (
                  <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
                ) : (
                  <MessageSquareOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
                <span className="hidden sm:inline">弹幕</span>
              </button>

              <LiveDanmakuSettingsPopover
                settings={danmakuSettings}
                onChange={onChangeDanmakuSettings}
                onReset={onResetDanmakuSettings}
                align="right"
                variant="hud"
                onOpenChange={onDanmakuPopoverOpenChange}
              />
            </>
          )}

          {hasDanmakuControls && (hasQuality || hasLines) && (
            <div className="mx-0.5 hidden h-4 w-px bg-white/12 sm:block" />
          )}

          {/* 画质选择浮层 */}
          {hasQuality && (
            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  onActivePopoverChange(activePopover === 'quality' ? null : 'quality')
                }
                aria-expanded={activePopover === 'quality'}
                className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  activePopover === 'quality'
                    ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                    : 'border-white/10 bg-white/[0.06] text-zinc-100 hover:border-white/20 hover:bg-white/12'
                }`}
              >
                <span className="max-w-[68px] truncate">{currentQualityLabel}</span>
                <ChevronUp
                  className={`h-3 w-3 transition-transform ${
                    activePopover === 'quality' ? 'rotate-180' : ''
                  }`}
                  strokeWidth={2}
                />
              </button>

              {activePopover === 'quality' && (
                <div className="absolute bottom-[calc(100%+10px)] right-0 z-40 min-w-[144px] rounded-xl border border-white/14 bg-[#12141c]/96 p-1.5 text-xs shadow-2xl shadow-black/70 backdrop-blur-md">
                  <div className="mb-1 border-b border-white/[0.07] px-2.5 py-1 text-[11px] text-zinc-500">
                    画质选择
                  </div>
                  {qualities.map(q => {
                    const selected = q.value === selectedQuality;
                    return (
                      <button
                        key={q.value}
                        type="button"
                        onClick={() => {
                          onSelectQuality?.(q.value, q.label);
                          onActivePopoverChange(null);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                          selected
                            ? 'bg-amber-400/15 font-medium text-amber-300'
                            : 'text-zinc-200 hover:bg-white/8'
                        }`}
                      >
                        <span>{q.label}</span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 线路选择浮层 */}
          {hasLines && (
            <div className="relative">
              <button
                type="button"
                onClick={() => onActivePopoverChange(activePopover === 'line' ? null : 'line')}
                aria-expanded={activePopover === 'line'}
                className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  activePopover === 'line'
                    ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                    : 'border-white/10 bg-white/[0.06] text-zinc-100 hover:border-white/20 hover:bg-white/12'
                }`}
              >
                <span className="max-w-[72px] truncate">{currentLineLabel}</span>
                <ChevronUp
                  className={`h-3 w-3 transition-transform ${
                    activePopover === 'line' ? 'rotate-180' : ''
                  }`}
                  strokeWidth={2}
                />
              </button>

              {activePopover === 'line' && (
                <div className="absolute bottom-[calc(100%+10px)] right-0 z-40 min-w-[152px] rounded-xl border border-white/14 bg-[#12141c]/96 p-1.5 text-xs shadow-2xl shadow-black/70 backdrop-blur-md">
                  <div className="mb-1 border-b border-white/[0.07] px-2.5 py-1 text-[11px] text-zinc-500">
                    直播线路
                  </div>
                  {lines.map(l => {
                    const selected = l.value === selectedLine;
                    return (
                      <button
                        key={l.value}
                        type="button"
                        onClick={() => {
                          onSelectLine?.(l.value, l.label);
                          onActivePopoverChange(null);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                          selected
                            ? 'bg-amber-400/15 font-medium text-amber-300'
                            : 'text-zinc-200 hover:bg-white/8'
                        }`}
                      >
                        <span className="truncate">{l.label}</span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {(hasDanmakuControls || hasQuality || hasLines) && (
            <div className="mx-0.5 hidden h-4 w-px bg-white/12 sm:block" />
          )}

          {/* 剧场模式 / 窗口内全屏右侧栏展开收起 */}
          {(!isAnyFullscreen || (isWebFullscreen && !isRotated)) && (
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label={
                isWebFullscreen
                  ? webFsSideOpen
                    ? `收起右侧${sidebarLabel}`
                    : `展开右侧${sidebarLabel}`
                  : theaterMode
                    ? `展开右侧${sidebarLabel}`
                    : `剧场模式（收起${sidebarLabel}）`
              }
              title={
                isWebFullscreen
                  ? webFsSideOpen
                    ? `收起右侧${sidebarLabel} (T)`
                    : `展开右侧${sidebarLabel} (T)`
                  : theaterMode
                    ? `展开右侧${sidebarLabel} (T)`
                    : `剧场模式：收起右侧${sidebarLabel} (T)`
              }
              className={`hidden h-8 w-8 items-center justify-center rounded-lg transition-colors md:inline-flex ${
                (isWebFullscreen ? webFsSideOpen : theaterMode)
                  ? 'bg-amber-400/18 text-amber-300'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {(isWebFullscreen ? !webFsSideOpen : theaterMode) ? (
                <PanelRightOpen className="h-4 w-4" strokeWidth={1.75} />
              ) : (
                <PanelRightClose className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
          )}

          {/* 浏览器画中画（支持小窗置顶） */}
          {canPip && (
            <button
              type="button"
              onClick={onTogglePip}
              aria-label={isPip ? '退出画中画' : '画中画'}
              title={
                isPip
                  ? '退出画中画 (P)'
                  : danmakuAvailable
                    ? '画中画小窗置顶（带弹幕）(P)'
                    : '画中画小窗置顶 (P)'
              }
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                isPip
                  ? 'bg-amber-400/18 text-amber-300'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
            </button>
          )}

          {/* 窗口内全屏 / 网页全屏 */}
          <button
            type="button"
            onClick={onToggleWebFullscreen}
            aria-label={isWebFullscreen ? '退出网页全屏' : '网页全屏'}
            title={isWebFullscreen ? '退出网页全屏 (W / Esc)' : '网页全屏 (W)'}
            className={`hidden h-8 w-8 items-center justify-center rounded-lg transition-colors sm:inline-flex ${
              isWebFullscreen
                ? 'bg-amber-400/18 text-amber-300'
                : 'text-zinc-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Monitor className="h-4 w-4" strokeWidth={1.75} />
          </button>

          {/* 全屏 */}
          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label={isFullscreen || (mobileDevice && isWebFullscreen) ? '退出全屏' : '全屏'}
            title={
              isFullscreen || (mobileDevice && isWebFullscreen)
                ? '退出全屏 (F)'
                : '全屏播放 (F)'
            }
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 transition-colors hover:bg-white/10"
          >
            {isFullscreen || (mobileDevice && isWebFullscreen) ? (
              <Minimize2 className="h-4 w-4" strokeWidth={1.8} />
            ) : (
              <Maximize2 className="h-4 w-4" strokeWidth={1.8} />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
