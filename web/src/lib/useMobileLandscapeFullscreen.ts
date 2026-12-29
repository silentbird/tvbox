import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { isIosDevice, isMobileDevice, useBodyScrollLock } from './mobile';
import { getAndroidShell, getIosShell, setNativeWebFullscreen } from './nativeShellBridge';

const MOTION_PERM_SESSION_KEY = 'cinebox:motion-perm-asked';
let motionPermissionPrompted = false;

function hasNativeOrientationShell(): boolean {
  return Boolean(getIosShell() || getAndroidShell());
}

function wasMotionPermissionAsked(): boolean {
  if (motionPermissionPrompted) return true;
  try {
    return window.sessionStorage.getItem(MOTION_PERM_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function markMotionPermissionAsked(): void {
  motionPermissionPrompted = true;
  try {
    window.sessionStorage.setItem(MOTION_PERM_SESSION_KEY, '1');
  } catch {
    // ignore storage errors in private mode
  }
}

export type LandscapeRotationDeg = 0 | 90 | -90;
export type PreferredLandscapeSide = 90 | -90;

export interface MobileLandscapeFullscreenOptions {
  /** 退出回调（如清理菜单或提示） */
  onExit?: () => void;
  /** 进入回调 */
  onEnter?: () => void;
  /** 竖屏视频全屏模式：保持 0° 正向竖屏全屏，不旋转为横屏 */
  preferPortrait?: boolean;
}

export interface MobileLandscapeFullscreenResult {
  /** 是否处于模拟/网页横屏全屏 */
  active: boolean;
  /** 进入动画是否已就绪（用于平滑缩放/淡入过渡） */
  entered: boolean;
  /** 是否处于退场动画中 */
  leaving: boolean;
  /** 当前 CSS 旋转角度：0 = 真实横屏/桌面；90 = 听筒在左（顺时针 90°）；-90 = 听筒在右（逆时针 90°） */
  rotationDeg: LandscapeRotationDeg;
  /** 是否处于 CSS 旋转模拟横屏状态（rotationDeg !== 0） */
  isRotated: boolean;
  /** 当前视口尺寸（px） */
  viewport: { width: number; height: number };
  /** 同步进入模拟横屏全屏（需在用户点击回调中调用，以便顺带请求传感器权限） */
  enter: () => void;
  /** 平滑退出模拟横屏全屏 */
  exit: () => void;
  /** 切换模拟横屏全屏 */
  toggle: () => void;
  /** 手动翻转左右横屏方向（90° <-> -90°） */
  flipOrientation: () => void;
  /** 直接套用在全屏舞台根容器上的 inline style（未激活时返回 undefined） */
  stageStyle: CSSProperties | undefined;
  /** 顶部标题栏 / 底部控制栏适配旋转后刘海/灵动岛与底部横条的 safe-area style */
  safePaddingStyle: {
    topBar: CSSProperties;
    bottomBar: CSSProperties;
  };
}

let activeWebFullscreenCount = 0;

function acquireHtmlFullscreenFlag(): () => void {
  if (typeof document === 'undefined') return () => {};
  activeWebFullscreenCount += 1;
  document.documentElement.setAttribute('data-cinebox-web-fullscreen', 'true');
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeWebFullscreenCount = Math.max(0, activeWebFullscreenCount - 1);
    if (activeWebFullscreenCount === 0) {
      document.documentElement.removeAttribute('data-cinebox-web-fullscreen');
    }
  };
}

function readViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 720 };
  const vv = window.visualViewport;
  const w = Math.ceil(vv?.width || window.innerWidth || document.documentElement.clientWidth || 390);
  const h = Math.ceil(vv?.height || window.innerHeight || document.documentElement.clientHeight || 844);
  return { width: Math.max(1, w), height: Math.max(1, h) };
}

/**
 * 移动端网页模拟横屏全屏 Hook：
 * - 绝不调起 iOS/浏览器丑陋的原生视频全屏，完整保留弹幕、外挂字幕、播控菜单与画质切换
 * - 进入/退出/左右旋转均带丝滑过渡动画，并用沉浸黑幕遮挡底层页面
 * - 自动支持水平重力感应（优先系统原生横屏 / 原生壳传感器旋转；若处于竖屏锁屏或普通移动浏览器，自动启用 DeviceMotion / DeviceOrientation 左右水平重力翻转）
 * - 自动适配旋转 90° / -90° 后的刘海、灵动岛与底部安全区
 */
export function useMobileLandscapeFullscreen(
  options?: MobileLandscapeFullscreenOptions,
): MobileLandscapeFullscreenResult {
  const [active, setActive] = useState(false);
  const [entered, setEntered] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [preferredSide, setPreferredSide] = useState<PreferredLandscapeSide>(90);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => readViewportSize());
  const [motionPermissionVersion, setMotionPermissionVersion] = useState(0);

  const preferredSideRef = useRef<PreferredLandscapeSide>(90);
  preferredSideRef.current = preferredSide;
  const activeRef = useRef(false);
  activeRef.current = active;

  // iOS WebKit 与 Android/W3C 的 accelerationIncludingGravity 符号相反；会在竖持样本中自动自校准
  const gravitySignRef = useRef<number>(isIosDevice() ? -1 : 1);
  const exitTimerRef = useRef<number | null>(null);
  const enterRafRef = useRef<number | null>(null);
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const preferPortrait = Boolean(options?.preferPortrait);
  const isPortraitViewport = viewport.height >= viewport.width;
  const rotationDeg: LandscapeRotationDeg =
    active && isMobileDevice() && isPortraitViewport && !preferPortrait ? preferredSide : 0;
  const isRotated = rotationDeg !== 0;

  // 实时跟踪视口尺寸变化（仅移动端旋转模拟横屏需要像素尺寸，桌面端直接走 100vw/100dvh，避免拖拽窗口时触发整棵播放器高频重渲染）
  useEffect(() => {
    if (!active || !isMobileDevice() || typeof window === 'undefined') return;
    const syncViewport = () => {
      const next = readViewportSize();
      setViewport(prev => (prev.width === next.width && prev.height === next.height ? prev : next));
    };
    syncViewport();
    window.addEventListener('resize', syncViewport, { passive: true });
    window.addEventListener('orientationchange', syncViewport, { passive: true });
    window.visualViewport?.addEventListener('resize', syncViewport, { passive: true });
    window.screen?.orientation?.addEventListener?.('change', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.screen?.orientation?.removeEventListener?.('change', syncViewport);
    };
  }, [active]);

  // 锁定底层滚动 + 在 <html> 上打标以便隐藏导航栏并抬升吸顶容器层级 + 同步通知原生壳
  useBodyScrollLock(active);

  useEffect(() => {
    if (!active) return;
    const releaseHtmlFlag = acquireHtmlFullscreenFlag();
    void setNativeWebFullscreen(true);
    return () => {
      releaseHtmlFlag();
      void setNativeWebFullscreen(false);
    };
  }, [active]);

  // 水平重力感应旋转（仅在普通移动浏览器物理竖屏的 CSS 模拟横屏态下启用；原生壳由系统原生横屏接管，不监听 Web 传感器）
  useEffect(() => {
    if (!isRotated || hasNativeOrientationShell() || typeof window === 'undefined') return;

    let pendingSide: PreferredLandscapeSide | null = null;
    let pendingSince = 0;
    let receivedMotion = false;
    const HOLD_MS = 260;

    const commitCandidate = (candidate: PreferredLandscapeSide | null, now: number) => {
      if (!candidate || candidate === preferredSideRef.current) {
        pendingSide = null;
        pendingSince = 0;
        return;
      }
      if (pendingSide !== candidate) {
        pendingSide = candidate;
        pendingSince = now;
        return;
      }
      if (now - pendingSince >= HOLD_MS) {
        pendingSide = null;
        pendingSince = 0;
        preferredSideRef.current = candidate;
        setPreferredSide(candidate);
      }
    };

    const onDeviceMotion = (ev: DeviceMotionEvent) => {
      const g = ev.accelerationIncludingGravity;
      if (!g) return;
      const ax = g.x;
      const ay = g.y;
      const az = g.z;
      if (typeof ax !== 'number' || typeof ay !== 'number' || Number.isNaN(ax) || Number.isNaN(ay)) {
        return;
      }
      receivedMotion = true;

      // 屏幕接近水平平放（如平躺桌面上）时保持当前方向不抖动
      if (typeof az === 'number' && !Number.isNaN(az) && Math.abs(az) > 8.2) {
        pendingSide = null;
        return;
      }

      // 竖持校准重力符号：W3C/Android 竖持 ay ≈ +9.8，iOS WebKit 竖持 ay ≈ -9.8
      if (Math.abs(ay) > 6.8 && Math.abs(ax) < 2.6 && (typeof az !== 'number' || Math.abs(az) < 6.5)) {
        gravitySignRef.current = ay < 0 ? -1 : 1;
      }

      // effectiveX > 0 表示机身逆时针旋转（听筒在左），画面需顺时针 rotate(90deg)
      // effectiveX < 0 表示机身顺时针旋转（听筒在右），画面需逆时针 rotate(-90deg)
      const effectiveX = ax * gravitySignRef.current;
      const now = performance.now();
      if (effectiveX > 4.2 && Math.abs(effectiveX) > Math.abs(ay) * 0.95) {
        commitCandidate(90, now);
      } else if (effectiveX < -4.2 && Math.abs(effectiveX) > Math.abs(ay) * 0.95) {
        commitCandidate(-90, now);
      } else if (Math.abs(effectiveX) < 2.5) {
        pendingSide = null;
      }
    };

    const onDeviceOrientation = (ev: DeviceOrientationEvent) => {
      // 若设备已正常上报 devicemotion，以加速度重力向量为准（无万向节翻转问题）
      if (receivedMotion) return;
      const gamma = ev.gamma;
      const beta = ev.beta;
      if (typeof gamma !== 'number' || typeof beta !== 'number' || Number.isNaN(gamma) || Number.isNaN(beta)) {
        return;
      }
      // 接近平放时不误触发
      if (Math.abs(beta) < 12 && Math.abs(gamma) < 35) return;
      const now = performance.now();
      // 向左倾斜 gamma 为负（听筒在左 -> 90°），向右倾斜 gamma 为正（听筒在右 -> -90°）
      if (gamma < -38) {
        commitCandidate(90, now);
      } else if (gamma > 38) {
        commitCandidate(-90, now);
      }
    };

    window.addEventListener('devicemotion', onDeviceMotion, { passive: true });
    window.addEventListener('deviceorientation', onDeviceOrientation, { passive: true });
    return () => {
      window.removeEventListener('devicemotion', onDeviceMotion);
      window.removeEventListener('deviceorientation', onDeviceOrientation);
    };
  }, [isRotated, motionPermissionVersion]);

  // 清理动画定时器
  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
      if (enterRafRef.current !== null) window.cancelAnimationFrame(enterRafRef.current);
    };
  }, []);

  const enter = useCallback(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (enterRafRef.current !== null) {
      window.cancelAnimationFrame(enterRafRef.current);
      enterRafRef.current = null;
    }

    const vp = readViewportSize();
    const needsCssRotation =
      isMobileDevice() &&
      vp.height >= vp.width &&
      !Boolean(callbacksRef.current?.preferPortrait) &&
      !hasNativeOrientationShell();

    // 仅在普通移动浏览器（非 iOS/Android 原生壳）需要 CSS 模拟旋转且本会话尚未询问时请求传感器权限，
    // 避免原生壳内每次全屏反复弹出「想要访问动作与方向」系统弹窗。
    if (typeof window !== 'undefined' && needsCssRotation && !wasMotionPermissionAsked()) {
      const dm = window.DeviceMotionEvent as unknown as {
        requestPermission?: () => Promise<string>;
      } | undefined;
      if (typeof dm?.requestPermission === 'function') {
        markMotionPermissionAsked();
        void dm
          .requestPermission()
          .then(res => {
            if (res === 'granted') setMotionPermissionVersion(v => v + 1);
          })
          .catch(() => {});
      }
    }

    setViewport(vp);
    setLeaving(false);
    setEntered(false);
    setActive(true);
    callbacksRef.current?.onEnter?.();

    // 下一帧推入终态触发流畅缩放/旋转入场动画
    enterRafRef.current = window.requestAnimationFrame(() => {
      enterRafRef.current = window.requestAnimationFrame(() => {
        enterRafRef.current = null;
        setEntered(true);
      });
    });
  }, []);

  const exit = useCallback(() => {
    if (!activeRef.current) return;
    if (enterRafRef.current !== null) {
      window.cancelAnimationFrame(enterRafRef.current);
      enterRafRef.current = null;
    }
    setLeaving(true);
    setEntered(false);
    if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setActive(false);
      setLeaving(false);
      callbacksRef.current?.onExit?.();
    }, 180);
  }, []);

  // 按 Escape（含安卓壳返回键桥接派发）退出模拟横屏全屏
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        exit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, exit]);

  const toggle = useCallback(() => {
    if (activeRef.current) {
      exit();
    } else {
      enter();
    }
  }, [enter, exit]);

  const flipOrientation = useCallback(() => {
    setPreferredSide(prev => {
      const next: PreferredLandscapeSide = prev === 90 ? -90 : 90;
      preferredSideRef.current = next;
      return next;
    });
  }, []);

  const stageStyle = useMemo<CSSProperties | undefined>(() => {
    if (!active) return undefined;
    if (rotationDeg !== 0) {
      const scale = entered && !leaving ? 1 : 0.93;
      const opacity = entered && !leaving ? 1 : 0.08;
      return {
        position: 'fixed',
        left: '50%',
        top: '50%',
        width: `${viewport.height}px`,
        height: `${viewport.width}px`,
        maxWidth: 'none',
        maxHeight: 'none',
        margin: 0,
        borderRadius: 0,
        border: 'none',
        zIndex: 60,
        transform: `translate(-50%, -50%) rotate(${rotationDeg}deg) scale(${scale})`,
        transformOrigin: 'center center',
        opacity,
        transition:
          'transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease-out',
        willChange: 'transform, opacity',
      };
    }

    const scale = entered && !leaving ? 1 : 0.96;
    const opacity = entered && !leaving ? 1 : 0.12;
    return {
      position: 'fixed',
      inset: 0,
      width: '100vw',
      height: '100dvh',
      maxWidth: 'none',
      maxHeight: 'none',
      margin: 0,
      borderRadius: 0,
      border: 'none',
      zIndex: 60,
      transform: `scale(${scale})`,
      transformOrigin: 'center center',
      opacity,
      transition:
        'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out',
      willChange: 'transform, opacity',
    };
  }, [active, rotationDeg, viewport.width, viewport.height, entered, leaving]);

  const safePaddingStyle = useMemo<{ topBar: CSSProperties; bottomBar: CSSProperties }>(() => {
    if (!active) {
      return { topBar: {}, bottomBar: {} };
    }
    if (rotationDeg === 90) {
      // 顺时针 90°：物理顶部(刘海/灵动岛)在视觉左侧，物理底部(横条)在视觉右侧
      return {
        topBar: {
          paddingTop: 'max(0.75rem, env(safe-area-inset-right))',
          paddingLeft: 'max(1rem, env(safe-area-inset-top))',
          paddingRight: 'max(1rem, env(safe-area-inset-bottom))',
        },
        bottomBar: {
          paddingBottom: 'max(0.625rem, env(safe-area-inset-left))',
          paddingLeft: 'max(1rem, env(safe-area-inset-top))',
          paddingRight: 'max(1rem, env(safe-area-inset-bottom))',
        },
      };
    }
    if (rotationDeg === -90) {
      // 逆时针 90°：物理底部(横条)在视觉左侧，物理顶部(刘海/灵动岛)在视觉右侧
      return {
        topBar: {
          paddingTop: 'max(0.75rem, env(safe-area-inset-left))',
          paddingLeft: 'max(1rem, env(safe-area-inset-bottom))',
          paddingRight: 'max(1rem, env(safe-area-inset-top))',
        },
        bottomBar: {
          paddingBottom: 'max(0.625rem, env(safe-area-inset-right))',
          paddingLeft: 'max(1rem, env(safe-area-inset-bottom))',
          paddingRight: 'max(1rem, env(safe-area-inset-top))',
        },
      };
    }
    // 真实横屏（rotationDeg === 0）
    return {
      topBar: {
        paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
        paddingLeft: 'max(1rem, env(safe-area-inset-left))',
        paddingRight: 'max(1rem, env(safe-area-inset-right))',
      },
      bottomBar: {
        paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))',
        paddingLeft: 'max(1rem, env(safe-area-inset-left))',
        paddingRight: 'max(1rem, env(safe-area-inset-right))',
      },
    };
  }, [active, rotationDeg]);

  return useMemo(
    () => ({
      active,
      entered,
      leaving,
      rotationDeg,
      isRotated,
      viewport,
      enter,
      exit,
      toggle,
      flipOrientation,
      stageStyle,
      safePaddingStyle,
    }),
    [
      active,
      entered,
      leaving,
      rotationDeg,
      isRotated,
      viewport,
      enter,
      exit,
      toggle,
      flipOrientation,
      stageStyle,
      safePaddingStyle,
    ],
  );
}
