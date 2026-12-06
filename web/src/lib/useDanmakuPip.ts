import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { getDesktopMiniWindow, getDesktopShell } from './nativeShellBridge';

export type PipMode = 'none' | 'document' | 'desktop-mini' | 'composite' | 'video';

interface DocumentPictureInPictureApi {
  requestWindow(options?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
  }): Promise<Window>;
  readonly window: Window | null;
}

type WebkitPipVideo = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
  requestVideoFrameCallback?: (cb: (now: number) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

type WindowWithDocumentPip = Window & {
  documentPictureInPicture?: DocumentPictureInPictureApi;
};

export interface UseDanmakuPipOptions {
  /** 仅包含媒体层（<video> / WASM canvas / 弹幕 canvas）的持久包裹节点，用于 Document PiP 零断流物理搬移 */
  mediaHostRef: RefObject<HTMLDivElement | null>;
  /** 媒体层在主页面中的固定占位槽（仅包含 mediaHostRef 一个子节点） */
  mediaSlotRef: RefObject<HTMLDivElement | null>;
  /** 获取当前 <video> 元素（用于 Composite / Native PiP 及比例计算） */
  getVideo: () => HTMLVideoElement | null;
  /** 获取非 <video> 引擎的视频画布（如 WASM @libmedia/avplayer 的 canvas） */
  getVideoCanvas?: () => HTMLCanvasElement | null;
  /** 获取弹幕 <canvas> 元素（用于 Composite PiP 叠画） */
  getDanmakuCanvas: () => HTMLCanvasElement | null;
  /** 获取当前外挂文本字幕（用于在 Composite PiP 画面底部叠画） */
  getSubtitleText?: () => string;
  /** Composite PiP 后台泵帧前通知弹幕层推进一帧（防标签页隐藏时弹幕停摆） */
  onCompositeTick?: (now: number) => void;
  /** 用户点击系统 PiP 窗口自带的播放/暂停按钮时同步回真实播放器 */
  onRemotePlay?: () => void;
  onRemotePause?: () => void;
  /** 获取当前视频画面宽高比（供无 <video> 元素的桌面原生引擎如 libmpv 计算小窗比例） */
  getAspectRatio?: () => number | null;
  /** 桌面原生小窗是否使用透明底色（供 libmpv 底层窗口穿透显示） */
  transparentBackdrop?: boolean;
  /** Document PiP 窗口标题 */
  title?: string;
  /** 当前引擎是否支持 Web/Desktop PiP */
  disabled?: boolean;
  /** 降级/错误轻提示回调 */
  onNotice?: (message: string) => void;
}

export interface UseDanmakuPipResult {
  /** 当前是否处于画中画中 */
  isPip: boolean;
  /** 当前生效的画中画模式 */
  pipMode: PipMode;
  /** 当前环境是否支持任意一种画中画 */
  canPip: boolean;
  /** 是否支持最完整的 Document PiP（带自定义交互控制条 + 无损弹幕） */
  supportsDocumentPip: boolean;
  /** Document PiP 窗口实例（可用于 rAF / 键盘事件等） */
  pipWindow: Window | null;
  /** Document PiP 窗口内的 HUD 挂载容器（供 React createPortal 渲染控制条） */
  pipHudContainer: HTMLDivElement | null;
  /** 一键切换进入/退出画中画 */
  togglePip: () => Promise<void>;
  /** 主动退出画中画 */
  exitPip: () => Promise<void>;
}

function getDocumentPipApi(): DocumentPictureInPictureApi | null {
  if (typeof window === 'undefined') return null;
  const api = (window as WindowWithDocumentPip).documentPictureInPicture;
  if (!api || typeof api.requestWindow !== 'function') return null;
  return api;
}

function canUseNativeVideoPip(): boolean {
  if (typeof document === 'undefined') return false;
  if ('pictureInPictureEnabled' in document && document.pictureInPictureEnabled) {
    return true;
  }
  if (typeof HTMLVideoElement !== 'undefined') {
    const proto = HTMLVideoElement.prototype as WebkitPipVideo;
    if (typeof proto.webkitSetPresentationMode === 'function') {
      return true;
    }
  }
  return false;
}

function copyStylesToPipWindow(pipWin: Window): void {
  const targetDoc = pipWin.document;
  // Sync theme classes on html/body
  targetDoc.documentElement.className = document.documentElement.className;
  targetDoc.body.className = document.body.className;
  targetDoc.body.style.margin = '0';
  targetDoc.body.style.padding = '0';
  targetDoc.body.style.overflow = 'hidden';
  targetDoc.body.style.background = '#050608';
  targetDoc.body.style.width = '100vw';
  targetDoc.body.style.height = '100vh';

  // Copy <link rel="stylesheet"> and inline <style> tags
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      if (sheet.href) {
        const link = targetDoc.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        targetDoc.head.appendChild(link);
      } else if (sheet.cssRules) {
        const style = targetDoc.createElement('style');
        style.textContent = Array.from(sheet.cssRules)
          .map(rule => rule.cssText)
          .join('\n');
        targetDoc.head.appendChild(style);
      }
    } catch {
      if (sheet.ownerNode instanceof HTMLLinkElement && sheet.ownerNode.href) {
        const link = targetDoc.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.ownerNode.href;
        targetDoc.head.appendChild(link);
      }
    }
  }
}

function computePipDimensions(
  video: HTMLVideoElement | null,
  videoCanvas?: HTMLCanvasElement | null,
  aspectRatio?: number | null,
): { width: number; height: number } {
  let vw = video?.videoWidth || videoCanvas?.width || 0;
  let vh = video?.videoHeight || videoCanvas?.height || 0;
  let rawRatio = vw > 0 && vh > 0 ? vw / vh : 0;
  if (!rawRatio && aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    rawRatio = aspectRatio;
  }
  if (!rawRatio) {
    rawRatio = 16 / 9;
  }
  const ratio = Math.max(0.55, Math.min(2.35, rawRatio));
  if (ratio >= 1) {
    const width = 520;
    const height = Math.max(240, Math.min(420, Math.round(width / ratio)));
    return { width, height };
  }
  const height = 460;
  const width = Math.max(260, Math.min(420, Math.round(height * ratio)));
  return { width, height };
}

function moveNodePreservingMedia(
  targetParent: Node,
  node: Node,
  getVideo: () => HTMLVideoElement | null,
): void {
  if (node.parentNode === targetParent) return;
  const video = getVideo();
  const wasPlaying = Boolean(video && !video.paused && !video.ended);
  const parentWithMove = targetParent as Node & {
    moveBefore?: (movedNode: Node, referenceNode: Node | null) => void;
  };
  if (
    typeof parentWithMove.moveBefore === 'function' &&
    targetParent.ownerDocument === node.ownerDocument
  ) {
    try {
      parentWithMove.moveBefore(node, null);
    } catch {
      targetParent.appendChild(node);
    }
  } else {
    targetParent.appendChild(node);
  }
  if (wasPlaying && video && video.paused) {
    void video.play().catch(() => {});
  }
}

function createWorkerTicker(intervalMs: number, onTick: () => void): () => void {
  if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
    try {
      const code = `const id = setInterval(() => postMessage(0), ${Math.max(16, Math.round(intervalMs))}); self.onmessage = () => clearInterval(id);`;
      const blob = new Blob([code], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new Worker(blobUrl);
      worker.onmessage = () => onTick();
      return () => {
        try {
          worker.postMessage('stop');
          worker.terminate();
        } catch {
          // ignore
        }
        URL.revokeObjectURL(blobUrl);
      };
    } catch {
      // Fall through to window timer
    }
  }
  const id = window.setInterval(onTick, Math.max(16, Math.round(intervalMs)));
  return () => window.clearInterval(id);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawSubtitlePill(
  ctx: CanvasRenderingContext2D,
  text: string,
  canvasWidth: number,
  canvasHeight: number,
): void {
  const cleaned = text.trim();
  if (!cleaned) return;
  const lines = cleaned.split(/\r?\n/).filter(Boolean).slice(0, 3);
  if (lines.length === 0) return;

  const fontSize = Math.max(15, Math.min(28, Math.round(canvasWidth * 0.028)));
  const lineHeight = Math.round(fontSize * 1.35);
  ctx.save();
  ctx.font = `500 ${fontSize}px "PingFang SC", "Microsoft YaHei", -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  let maxLineW = 0;
  for (const line of lines) {
    maxLineW = Math.max(maxLineW, ctx.measureText(line).width);
  }
  const padX = 14;
  const padY = 6;
  const boxW = Math.min(canvasWidth - 28, maxLineW + padX * 2);
  const boxH = lines.length * lineHeight + padY * 2;
  const boxX = (canvasWidth - boxW) / 2;
  const boxY = canvasHeight - boxH - Math.max(12, Math.round(canvasHeight * 0.04));

  ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
  drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, 6);
  ctx.fill();

  ctx.fillStyle = '#fafafa';
  lines.forEach((line, idx) => {
    const y = boxY + padY + lineHeight * (idx + 0.5);
    ctx.fillText(line, canvasWidth / 2, y, boxW - padX * 2);
  });
  ctx.restore();
}

export function useDanmakuPip(options: UseDanmakuPipOptions): UseDanmakuPipResult {
  const optRef = useRef(options);
  optRef.current = options;

  const [pipMode, setPipMode] = useState<PipMode>('none');
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [pipHudContainer, setPipHudContainer] = useState<HTMLDivElement | null>(null);

  const pipModeRef = useRef<PipMode>('none');
  pipModeRef.current = pipMode;

  const pipWindowRef = useRef<Window | null>(null);
  const desktopMiniRootRef = useRef<HTMLDivElement | null>(null);
  const savedOverflowRef = useRef<{ html: string; body: string } | null>(null);
  const compositeCleanupRef = useRef<(() => void) | null>(null);
  const nativeVideoCleanupRef = useRef<(() => void) | null>(null);

  const hasDesktopMini = Boolean(getDesktopMiniWindow());
  const supportsDocumentPip = Boolean(getDocumentPipApi());
  const canPip =
    !options.disabled &&
    (hasDesktopMini || supportsDocumentPip || canUseNativeVideoPip());

  // 同步 Document PiP 窗口标题
  useEffect(() => {
    if (pipMode === 'document' && pipWindow && !pipWindow.closed && options.title) {
      pipWindow.document.title = `${options.title} · 画中画`;
    }
  }, [pipMode, pipWindow, options.title]);

  // 同步桌面小窗透明底色（供 libmpv 底层窗口穿透显示）
  useEffect(() => {
    if (pipMode === 'desktop-mini' && desktopMiniRootRef.current) {
      desktopMiniRootRef.current.style.background = options.transparentBackdrop
        ? 'transparent'
        : '#050608';
    }
  }, [pipMode, options.transparentBackdrop]);

  const restoreMediaHostToMain = useCallback(() => {
    const mediaHost = optRef.current.mediaHostRef.current;
    const mediaSlot = optRef.current.mediaSlotRef.current;
    if (mediaHost && mediaSlot && mediaHost.parentNode !== mediaSlot) {
      moveNodePreservingMedia(mediaSlot, mediaHost, optRef.current.getVideo);
    }
  }, []);

  const teardownDesktopMiniDom = useCallback(() => {
    restoreMediaHostToMain();
    const root = desktopMiniRootRef.current;
    desktopMiniRootRef.current = null;
    if (root && root.parentNode) {
      root.parentNode.removeChild(root);
    }
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.cineboxDesktopMini;
    }
    if (savedOverflowRef.current && typeof document !== 'undefined') {
      document.documentElement.style.overflow = savedOverflowRef.current.html;
      document.body.style.overflow = savedOverflowRef.current.body;
      savedOverflowRef.current = null;
    }
  }, [restoreMediaHostToMain]);

  const cleanupComposite = useCallback(() => {
    const fn = compositeCleanupRef.current;
    compositeCleanupRef.current = null;
    if (fn) fn();
  }, []);

  const cleanupNativeVideoListeners = useCallback(() => {
    const fn = nativeVideoCleanupRef.current;
    nativeVideoCleanupRef.current = null;
    if (fn) fn();
  }, []);

  const exitPip = useCallback(async () => {
    const mode = pipModeRef.current;

    // 0. CineBox Desktop 原生置顶小窗还原
    if (mode === 'desktop-mini' || desktopMiniRootRef.current) {
      teardownDesktopMiniDom();
      pipWindowRef.current = null;
      setPipHudContainer(null);
      setPipWindow(null);
      setPipMode('none');
      const desktopMini = getDesktopMiniWindow();
      if (desktopMini) {
        try {
          await desktopMini.exit();
        } catch {
          // ignore
        }
      }
      return;
    }

    // 1. Document PiP 还原
    if (pipWindowRef.current) {
      const win = pipWindowRef.current;
      pipWindowRef.current = null;
      restoreMediaHostToMain();
      setPipHudContainer(null);
      setPipWindow(null);
      setPipMode('none');
      try {
        if (!win.closed) win.close();
      } catch {
        // ignore
      }
      return;
    }

    // 2. Composite PiP 退出
    if (mode === 'composite') {
      cleanupComposite();
      if (typeof document !== 'undefined' && document.pictureInPictureElement) {
        try {
          await document.exitPictureInPicture();
        } catch {
          // ignore
        }
      }
      setPipMode('none');
      return;
    }

    // 3. 原生 Video PiP 退出
    if (mode === 'video') {
      cleanupNativeVideoListeners();
      const video = optRef.current.getVideo() as WebkitPipVideo | null;
      if (typeof document !== 'undefined' && document.pictureInPictureElement) {
        try {
          await document.exitPictureInPicture();
        } catch {
          // ignore
        }
      } else if (
        video &&
        typeof video.webkitSetPresentationMode === 'function' &&
        video.webkitPresentationMode === 'picture-in-picture'
      ) {
        try {
          video.webkitSetPresentationMode('inline');
        } catch {
          // ignore
        }
      }
      setPipMode('none');
    }
  }, [
    cleanupComposite,
    cleanupNativeVideoListeners,
    restoreMediaHostToMain,
    teardownDesktopMiniDom,
  ]);

  // 关键：在 useLayoutEffect cleanup 中同步把 mediaHostRef 搬回原位，
  // 防止路由跳转/卸载时 React 对已搬移节点调用 removeChild 报错。
  useLayoutEffect(() => {
    return () => {
      const hadDesktopMini =
        pipModeRef.current === 'desktop-mini' || Boolean(desktopMiniRootRef.current);
      if (hadDesktopMini) {
        teardownDesktopMiniDom();
        const desktopMini = getDesktopMiniWindow();
        if (desktopMini) {
          void desktopMini.exit().catch(() => {});
        }
      } else {
        restoreMediaHostToMain();
      }
      const win = pipWindowRef.current;
      pipWindowRef.current = null;
      if (win && win !== window && !win.closed) {
        try {
          win.close();
        } catch {
          // ignore
        }
      }
      cleanupComposite();
      cleanupNativeVideoListeners();
    };
  }, [
    cleanupComposite,
    cleanupNativeVideoListeners,
    restoreMediaHostToMain,
    teardownDesktopMiniDom,
  ]);

  const enterDesktopMini = useCallback(async (): Promise<boolean> => {
    const desktopMini = getDesktopMiniWindow();
    const mediaHost = optRef.current.mediaHostRef.current;
    if (!desktopMini || !mediaHost || typeof document === 'undefined') return false;

    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }

    const { width, height } = computePipDimensions(
      optRef.current.getVideo(),
      optRef.current.getVideoCanvas?.() ?? null,
      optRef.current.getAspectRatio?.() ?? null,
    );

    const entered = await desktopMini.enter({ width, height });
    if (!entered) return false;

    savedOverflowRef.current = {
      html: document.documentElement.style.overflow,
      body: document.body.style.overflow,
    };
    document.documentElement.dataset.cineboxDesktopMini = 'true';
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';

    const root = document.createElement('div');
    root.id = 'cinebox-desktop-mini-root';
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.zIndex = '2147483000';
    root.style.overflow = 'hidden';
    root.style.background = optRef.current.transparentBackdrop ? 'transparent' : '#050608';
    root.style.userSelect = 'none';

    const mediaSlot = document.createElement('div');
    mediaSlot.style.position = 'relative';
    mediaSlot.style.width = '100%';
    mediaSlot.style.height = '100%';

    const hudSlot = document.createElement('div');
    hudSlot.style.position = 'absolute';
    hudSlot.style.inset = '0';
    hudSlot.style.zIndex = '20';
    hudSlot.style.pointerEvents = 'none';

    root.appendChild(mediaSlot);
    root.appendChild(hudSlot);
    document.body.appendChild(root);

    // 零断流物理搬移至全屏小窗容器（保持 MSE 流、libmpv 舞台与弹幕 WebSocket 不断连）
    moveNodePreservingMedia(mediaSlot, mediaHost, optRef.current.getVideo);

    desktopMiniRootRef.current = root;
    pipWindowRef.current = window;
    setPipWindow(window);
    setPipHudContainer(hudSlot);
    setPipMode('desktop-mini');
    return true;
  }, []);

  const enterDocumentPip = useCallback(async (): Promise<boolean> => {
    const api = getDocumentPipApi();
    const mediaHost = optRef.current.mediaHostRef.current;
    if (!api || !mediaHost) return false;

    const { width, height } = computePipDimensions(
      optRef.current.getVideo(),
      optRef.current.getVideoCanvas?.() ?? null,
      optRef.current.getAspectRatio?.() ?? null,
    );

    const pipWin = await api.requestWindow({ width, height });
    copyStylesToPipWindow(pipWin);
    pipWin.document.title = optRef.current.title
      ? `${optRef.current.title} · 画中画`
      : '画中画播放';

    const root = pipWin.document.createElement('div');
    root.style.position = 'relative';
    root.style.width = '100%';
    root.style.height = '100%';
    root.style.overflow = 'hidden';
    root.style.background = '#050608';
    root.style.userSelect = 'none';

    const mediaSlot = pipWin.document.createElement('div');
    mediaSlot.style.position = 'relative';
    mediaSlot.style.width = '100%';
    mediaSlot.style.height = '100%';

    const hudSlot = pipWin.document.createElement('div');
    hudSlot.style.position = 'absolute';
    hudSlot.style.inset = '0';
    hudSlot.style.zIndex = '20';
    hudSlot.style.pointerEvents = 'none';

    root.appendChild(mediaSlot);
    root.appendChild(hudSlot);
    pipWin.document.body.appendChild(root);

    // 物理搬移媒体节点（0 断流、0 重载、WebSocket/SSE 不断连）
    moveNodePreservingMedia(mediaSlot, mediaHost, optRef.current.getVideo);

    // 若主窗口正处于全屏，顺便退出全屏避免界面错位
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }

    pipWindowRef.current = pipWin;
    setPipWindow(pipWin);
    setPipHudContainer(hudSlot);
    setPipMode('document');

    const handlePageHide = () => {
      if (pipWindowRef.current !== pipWin) return;
      pipWindowRef.current = null;
      restoreMediaHostToMain();
      setPipHudContainer(null);
      setPipWindow(null);
      setPipMode('none');
    };
    pipWin.addEventListener('pagehide', handlePageHide, { once: true });

    // 主页面刷新/关闭时关闭小窗
    const handleMainBeforeUnload = () => {
      try {
        if (!pipWin.closed) pipWin.close();
      } catch {
        // ignore
      }
    };
    window.addEventListener('beforeunload', handleMainBeforeUnload);
    pipWin.addEventListener(
      'pagehide',
      () => {
        window.removeEventListener('beforeunload', handleMainBeforeUnload);
      },
      { once: true },
    );

    return true;
  }, [restoreMediaHostToMain]);

  const enterNativeVideoPip = useCallback(
    async (fallbackReason?: string): Promise<boolean> => {
      const video = optRef.current.getVideo() as WebkitPipVideo | null;
      if (!video || video.readyState < 1) {
        optRef.current.onNotice?.('视频尚未就绪，请稍候再试');
        return false;
      }

      try {
        if ('pictureInPictureEnabled' in document && document.pictureInPictureEnabled) {
          if (video.disablePictureInPicture) video.disablePictureInPicture = false;
          await video.requestPictureInPicture();
          const onLeave = () => {
            cleanupNativeVideoListeners();
            setPipMode('none');
          };
          video.addEventListener('leavepictureinpicture', onLeave, { once: true });
          nativeVideoCleanupRef.current = () => {
            video.removeEventListener('leavepictureinpicture', onLeave);
          };
          setPipMode('video');
          if (fallbackReason) optRef.current.onNotice?.(fallbackReason);
          return true;
        }

        if (
          typeof video.webkitSupportsPresentationMode === 'function' &&
          video.webkitSupportsPresentationMode('picture-in-picture') &&
          typeof video.webkitSetPresentationMode === 'function'
        ) {
          video.webkitSetPresentationMode('picture-in-picture');
          const onModeChange = () => {
            if (video.webkitPresentationMode !== 'picture-in-picture') {
              cleanupNativeVideoListeners();
              setPipMode('none');
            }
          };
          video.addEventListener('webkitpresentationmodechanged', onModeChange);
          nativeVideoCleanupRef.current = () => {
            video.removeEventListener('webkitpresentationmodechanged', onModeChange);
          };
          setPipMode('video');
          if (fallbackReason) optRef.current.onNotice?.(fallbackReason);
          return true;
        }
      } catch {
        // fall through
      }

      if (getDesktopShell() && !getDesktopMiniWindow()) {
        optRef.current.onNotice?.(
          '当前 CineBox Desktop 版本暂不支持桌面小窗，请升级至最新版本客户端',
        );
        return false;
      }

      optRef.current.onNotice?.('当前浏览器暂不支持画中画或视频尚未就绪');
      return false;
    },
    [cleanupNativeVideoListeners],
  );

  const enterCompositePip = useCallback(async (): Promise<{
    ok: boolean;
    tainted?: boolean;
  }> => {
    if (typeof document === 'undefined') return { ok: false };
    if (typeof HTMLCanvasElement === 'undefined') return { ok: false };
    const supportsCapture = typeof HTMLCanvasElement.prototype.captureStream === 'function';
    if (!supportsCapture || !canUseNativeVideoPip()) return { ok: false };

    const video = optRef.current.getVideo() as WebkitPipVideo | null;
    const wasmCanvas = optRef.current.getVideoCanvas?.() ?? null;
    const sourceEl: HTMLVideoElement | HTMLCanvasElement | null =
      wasmCanvas && wasmCanvas.width > 0
        ? wasmCanvas
        : video && video.readyState >= 2 && video.videoWidth > 0
          ? video
          : null;

    if (!sourceEl) return { ok: false };

    const srcW = sourceEl instanceof HTMLVideoElement ? sourceEl.videoWidth : sourceEl.width;
    const srcH = sourceEl instanceof HTMLVideoElement ? sourceEl.videoHeight : sourceEl.height;
    if (!srcW || !srcH) return { ok: false };

    const maxW = 960;
    const scale = srcW > maxW ? maxW / srcW : 1;
    const outW = Math.max(320, Math.round(srcW * scale) & ~1);
    const outH = Math.max(180, Math.round(srcH * scale) & ~1);

    const compositeCanvas = document.createElement('canvas');
    compositeCanvas.width = outW;
    compositeCanvas.height = outH;
    const ctx = compositeCanvas.getContext('2d');
    if (!ctx) return { ok: false };

    const drawCompositeFrame = (now: number) => {
      optRef.current.onCompositeTick?.(now);
      ctx.fillStyle = '#050608';
      ctx.fillRect(0, 0, outW, outH);

      const curWasm = optRef.current.getVideoCanvas?.() ?? null;
      const curVideo = optRef.current.getVideo();
      const activeSrc: HTMLVideoElement | HTMLCanvasElement | null =
        curWasm && curWasm.width > 0
          ? curWasm
          : curVideo && curVideo.readyState >= 2 && curVideo.videoWidth > 0
            ? curVideo
            : null;

      if (activeSrc) {
        const aw = activeSrc instanceof HTMLVideoElement ? activeSrc.videoWidth : activeSrc.width;
        const ah = activeSrc instanceof HTMLVideoElement ? activeSrc.videoHeight : activeSrc.height;
        if (aw > 0 && ah > 0) {
          const fit = Math.min(outW / aw, outH / ah);
          const dw = aw * fit;
          const dh = ah * fit;
          const dx = (outW - dw) / 2;
          const dy = (outH - dh) / 2;
          ctx.drawImage(activeSrc, dx, dy, dw, dh);
        }
      }

      const dmCanvas = optRef.current.getDanmakuCanvas();
      if (dmCanvas && dmCanvas.width > 0 && dmCanvas.height > 0) {
        ctx.drawImage(dmCanvas, 0, 0, outW, outH);
      }

      const subText = optRef.current.getSubtitleText?.() ?? '';
      if (subText) {
        drawSubtitlePill(ctx, subText, outW, outH);
      }
    };

    // 预检 CORS 污染：若直连流无 CORS 响应头，getImageData 会抛 SecurityError
    try {
      drawCompositeFrame(performance.now());
      ctx.getImageData(0, 0, 1, 1);
    } catch {
      return { ok: false, tainted: true };
    }

    let stream: MediaStream;
    try {
      stream = compositeCanvas.captureStream(30);
    } catch {
      return { ok: false, tainted: true };
    }

    const hiddenVideo = document.createElement('video') as WebkitPipVideo;
    hiddenVideo.muted = true;
    hiddenVideo.playsInline = true;
    hiddenVideo.autoplay = true;
    hiddenVideo.srcObject = stream;
    hiddenVideo.style.position = 'fixed';
    hiddenVideo.style.left = '-9999px';
    hiddenVideo.style.top = '-9999px';
    hiddenVideo.style.width = '2px';
    hiddenVideo.style.height = '2px';
    hiddenVideo.style.opacity = '0.01';
    hiddenVideo.style.pointerEvents = 'none';
    document.body.appendChild(hiddenVideo);

    let stopTicker: (() => void) | null = null;
    let cleaned = false;

    const teardown = () => {
      if (cleaned) return;
      cleaned = true;
      if (stopTicker) {
        stopTicker();
        stopTicker = null;
      }
      hiddenVideo.removeEventListener('leavepictureinpicture', onLeave);
      hiddenVideo.removeEventListener('webkitpresentationmodechanged', onWebkitMode);
      hiddenVideo.removeEventListener('play', onRemotePlay);
      hiddenVideo.removeEventListener('pause', onRemotePause);
      try {
        stream.getTracks().forEach(t => t.stop());
      } catch {
        // ignore
      }
      hiddenVideo.srcObject = null;
      if (hiddenVideo.parentNode) {
        hiddenVideo.parentNode.removeChild(hiddenVideo);
      }
    };

    let suppressRemoteSync = true;
    const onRemotePlay = () => {
      if (suppressRemoteSync) return;
      optRef.current.onRemotePlay?.();
    };
    const onRemotePause = () => {
      if (suppressRemoteSync) return;
      optRef.current.onRemotePause?.();
    };
    const onLeave = () => {
      teardown();
      compositeCleanupRef.current = null;
      setPipMode('none');
    };
    const onWebkitMode = () => {
      if (hiddenVideo.webkitPresentationMode !== 'picture-in-picture') {
        onLeave();
      }
    };

    try {
      await hiddenVideo.play();
      // 启动后台安全帧泵（Web Worker 不受标签页隐藏 rAF 节流）
      stopTicker = createWorkerTicker(33, () => {
        try {
          drawCompositeFrame(performance.now());
        } catch {
          // ignore transient draw error
        }
      });

      if ('pictureInPictureEnabled' in document && document.pictureInPictureEnabled) {
        await hiddenVideo.requestPictureInPicture();
        hiddenVideo.addEventListener('leavepictureinpicture', onLeave, { once: true });
      } else if (
        typeof hiddenVideo.webkitSupportsPresentationMode === 'function' &&
        hiddenVideo.webkitSupportsPresentationMode('picture-in-picture') &&
        typeof hiddenVideo.webkitSetPresentationMode === 'function'
      ) {
        hiddenVideo.webkitSetPresentationMode('picture-in-picture');
        hiddenVideo.addEventListener('webkitpresentationmodechanged', onWebkitMode);
      } else {
        teardown();
        return { ok: false };
      }

      hiddenVideo.addEventListener('play', onRemotePlay);
      hiddenVideo.addEventListener('pause', onRemotePause);
      window.setTimeout(() => {
        suppressRemoteSync = false;
      }, 300);

      compositeCleanupRef.current = teardown;
      setPipMode('composite');
      return { ok: true };
    } catch {
      teardown();
      return { ok: false };
    }
  }, []);

  const togglePip = useCallback(async () => {
    if (optRef.current.disabled) {
      optRef.current.onNotice?.('当前播放引擎暂不支持网页画中画');
      return;
    }

    if (pipModeRef.current !== 'none') {
      await exitPip();
      return;
    }

    // 0. 优先使用 CineBox Windows Desktop 原生置顶小窗（突破 WebView2 不支持浏览器 PiP 限制，0 断流 + 无损弹幕）
    if (getDesktopMiniWindow() && optRef.current.mediaHostRef.current) {
      try {
        const ok = await enterDesktopMini();
        if (ok) return;
      } catch {
        // 若调用失败则继续降级尝试其他模式
      }
    }

    // 1. 优先尝试 Document PiP（桌面 Chrome / Edge HTTPS，画质零损 + 原生弹幕 + 自定义控制条）
    if (getDocumentPipApi() && optRef.current.mediaHostRef.current) {
      try {
        const ok = await enterDocumentPip();
        if (ok) return;
      } catch {
        // 若被策略拦截则降级
      }
    }

    // 2. 次选 Canvas 合成流 + 原生 Video PiP（Safari / Firefox 带弹幕置顶）
    const compositeRes = await enterCompositePip();
    if (compositeRes.ok) return;

    // 3. 兜底原生 Video PiP（跨域无 CORS 限制或移动浏览器）
    const reason = compositeRes.tainted
      ? '当前直连流限制跨域画布，已切换为纯净画中画（无弹幕）'
      : '当前浏览器暂不支持画中画弹幕，已切换为纯净画中画';
    await enterNativeVideoPip(reason);
  }, [enterCompositePip, enterDesktopMini, enterDocumentPip, enterNativeVideoPip, exitPip]);

  return {
    isPip: pipMode !== 'none',
    pipMode,
    canPip,
    supportsDocumentPip,
    pipWindow,
    pipHudContainer,
    togglePip,
    exitPip,
  };
}
