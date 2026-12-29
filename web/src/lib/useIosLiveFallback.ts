import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { getIosLiveFallback } from './directPlayExtension';
import type { LiveStreamSource } from './liveTypes';

interface IosLiveFallbackOptions {
  playbackKey: string;
  source?: LiveStreamSource;
  stageRef: RefObject<HTMLDivElement | null>;
  showToast: (message: string) => void;
  isWebFullscreen?: boolean;
  rotationDeg?: number;
}

/** 单画面直播共用 iOS 壳的内嵌播放器，切换房间、频道或赛事信号时重新尝试网页播放。 */
export function useIosLiveFallback({
  playbackKey, source, stageRef, showToast, isWebFullscreen = false, rotationDeg = 0,
}: IosLiveFallbackOptions) {
  const [nativeKey, setNativeKey] = useState<string>();
  useEffect(() => setNativeKey(undefined), [playbackKey]);

  const fallback = getIosLiveFallback(source);
  const iosPlayer = nativeKey === playbackKey ? fallback : undefined;
  const requestPlayer = useCallback(() => {
    setNativeKey(playbackKey);
    showToast('正在切换到 App 内置播放器');
  }, [playbackKey, showToast]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!iosPlayer || !stage) return;
    document.documentElement.dataset.cineboxEmbeddedNative = 'true';
    const syncBounds = () => {
      const { x, y, width, height } = stage.getBoundingClientRect();
      void iosPlayer.setBounds({
        x, y, width, height, dpr: window.devicePixelRatio, visible: true,
        isFixed: isWebFullscreen, rotationDeg,
      }).catch(() => {});
    };
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === stage) syncBounds();
    };
    // 壳会同步整页滚动，IPTV 播放区还可能在独立的滚动容器中移动。
    const onScroll = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target.contains(stage)) syncBounds();
    };
    syncBounds();
    const observer = new ResizeObserver(syncBounds);
    observer.observe(stage);
    if (stage.parentElement) observer.observe(stage.parentElement);
    stage.addEventListener('transitionend', onTransitionEnd);
    window.addEventListener('resize', syncBounds);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      delete document.documentElement.dataset.cineboxEmbeddedNative;
      observer.disconnect();
      stage.removeEventListener('transitionend', onTransitionEnd);
      window.removeEventListener('resize', syncBounds);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [iosPlayer, stageRef, isWebFullscreen, rotationDeg]);

  if (!fallback) return undefined;
  return { iosPlayer, onRequestIosPlayer: iosPlayer ? undefined : requestPlayer };
}
