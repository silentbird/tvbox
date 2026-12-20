import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { getEmojiImage, preloadEmojiImage } from '../../lib/liveEmojiCache';
import type { LiveDanmakuSegment } from '../../lib/liveTypes';

export interface LiveDanmakuSettings {
  fontSize: number; // 16..32 (desktop px)
  opacity: number; // 0.3..1.0
  speed: number; // 1..10 (higher = faster)
  area: number; // 25 | 50 | 75 | 100 (% of stage height)
  bold: boolean;
  showStageSc: boolean; // 画内左下角停留 SC 卡片开关
}

export const DEFAULT_LIVE_DANMAKU_SETTINGS: LiveDanmakuSettings = {
  fontSize: 22,
  opacity: 0.9,
  speed: 5,
  area: 50,
  bold: true,
  showStageSc: true,
};

const STORAGE_KEY = 'tvbox.liveDanmakuSettings.v1';

function loadLiveDanmakuSettings(): LiveDanmakuSettings {
  if (typeof window === 'undefined') return DEFAULT_LIVE_DANMAKU_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_LIVE_DANMAKU_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<LiveDanmakuSettings>;
    return {
      fontSize:
        typeof parsed.fontSize === 'number'
          ? Math.max(16, Math.min(32, Math.round(parsed.fontSize)))
          : DEFAULT_LIVE_DANMAKU_SETTINGS.fontSize,
      opacity:
        typeof parsed.opacity === 'number'
          ? Math.max(0.3, Math.min(1, parsed.opacity))
          : DEFAULT_LIVE_DANMAKU_SETTINGS.opacity,
      speed:
        typeof parsed.speed === 'number'
          ? Math.max(1, Math.min(10, Math.round(parsed.speed)))
          : DEFAULT_LIVE_DANMAKU_SETTINGS.speed,
      area:
        parsed.area === 25 || parsed.area === 50 || parsed.area === 75 || parsed.area === 100
          ? parsed.area
          : DEFAULT_LIVE_DANMAKU_SETTINGS.area,
      bold:
        typeof parsed.bold === 'boolean' ? parsed.bold : DEFAULT_LIVE_DANMAKU_SETTINGS.bold,
      showStageSc:
        typeof parsed.showStageSc === 'boolean'
          ? parsed.showStageSc
          : DEFAULT_LIVE_DANMAKU_SETTINGS.showStageSc,
    };
  } catch {
    return DEFAULT_LIVE_DANMAKU_SETTINGS;
  }
}

export function useLiveDanmakuSettings() {
  const [settings, setSettings] = useState<LiveDanmakuSettings>(() => loadLiveDanmakuSettings());

  const updateSettings = useCallback((patch: Partial<LiveDanmakuSettings>) => {
    setSettings(prev => {
      const next = { ...prev, ...patch };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    setSettings(DEFAULT_LIVE_DANMAKU_SETTINGS);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_LIVE_DANMAKU_SETTINGS));
    } catch {
      // ignore
    }
  }, []);

  return { settings, updateSettings, resetSettings };
}

export interface LiveDanmakuBulletInput {
  text: string;
  segments?: LiveDanmakuSegment[];
  color?: string;
  isSuperchat?: boolean;
  price?: number;
}

export interface LiveDanmakuOverlayHandle {
  push: (bullet: LiveDanmakuBulletInput) => void;
  pushBatch: (bullets: LiveDanmakuBulletInput[]) => void;
  clear: () => void;
  getCanvas: () => HTMLCanvasElement | null;
  /** 供 Composite PiP 在主标签页切后台时由 Worker 定时器手动推进帧 */
  stepFrame: (now?: number) => void;
}

interface ActiveBullet {
  text: string;
  segments?: LiveDanmakuSegment[];
  color: string;
  isSuperchat: boolean;
  priceLabel: string;
  track: number;
  x: number;
  width: number;
  speedPx: number;
}

interface QueuedBullet {
  text: string;
  segments?: LiveDanmakuSegment[];
  color: string;
  isSuperchat: boolean;
  priceLabel: string;
  enqueuedAt: number;
}

const EMOJI_GAP_PX = 2;

function clipBulletSegments(
  segments: LiveDanmakuSegment[] | undefined,
  maxChars = 72,
  maxEmojis = 8,
): LiveDanmakuSegment[] | undefined {
  if (!segments || segments.length === 0) return undefined;
  const out: LiveDanmakuSegment[] = [];
  let charCount = 0;
  let emojiCount = 0;
  let hasEmoji = false;

  for (const seg of segments) {
    if (seg.type === 'text') {
      const normalized = seg.text.replace(/\s+/g, ' ');
      if (!normalized) continue;
      const remain = maxChars - charCount;
      if (remain <= 0) break;
      if (normalized.length > remain) {
        out.push({ type: 'text', text: `${normalized.slice(0, Math.max(1, remain - 1))}…` });
        charCount = maxChars;
        break;
      }
      out.push({ type: 'text', text: normalized });
      charCount += normalized.length;
    } else {
      if (emojiCount >= maxEmojis) break;
      preloadEmojiImage(seg.url);
      out.push(seg);
      emojiCount += 1;
      charCount += 2;
      hasEmoji = true;
    }
  }

  return hasEmoji && out.length > 0 ? out : undefined;
}

function getCanvasEmojiSize(
  seg: Extract<LiveDanmakuSegment, { type: 'emoji' }>,
  fontSize: number,
  loadedW: number,
  loadedH: number,
): { drawW: number; drawH: number } {
  const drawH = Math.round(fontSize * (seg.isBig ? 1.46 : 1.24));
  const srcW = loadedW > 0 ? loadedW : seg.width || 0;
  const srcH = loadedH > 0 ? loadedH : seg.height || 0;
  const rawRatio = srcW > 0 && srcH > 0 ? srcW / srcH : 1;
  const clampedRatio = Math.max(0.45, Math.min(seg.isBig ? 4.2 : 2.6, rawRatio));
  return { drawW: Math.round(drawH * clampedRatio), drawH };
}

function measureBulletSegments(
  ctx: CanvasRenderingContext2D,
  text: string,
  segments: LiveDanmakuSegment[] | undefined,
  fontSize: number,
): number {
  if (!segments || segments.length === 0) {
    return ctx.measureText(text).width;
  }
  let total = 0;
  for (const seg of segments) {
    if (seg.type === 'text') {
      total += ctx.measureText(seg.text).width;
    } else {
      const cached = getEmojiImage(seg.url);
      const { drawW } = getCanvasEmojiSize(seg, fontSize, cached.width, cached.height);
      if (cached.status === 'loaded') {
        total += drawW + EMOJI_GAP_PX * 2;
      } else {
        total += Math.max(drawW + EMOJI_GAP_PX * 2, ctx.measureText(seg.alt).width);
      }
    }
  }
  return total;
}

function drawStyledTextChunk(
  ctx: CanvasRenderingContext2D,
  str: string,
  x: number,
  y: number,
  color: string,
  strokeW: number,
  isSuperchat: boolean,
): number {
  if (!str) return 0;
  if (isSuperchat) {
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  } else {
    // 第一遍：清晰深色描边 + 轻投影，确保亮/暗画面都锐利易读
    ctx.lineWidth = strokeW;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.88)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 2.5;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1.2;
    ctx.strokeText(str, x, y);

    // 第二遍：关闭投影填充高亮正文，边缘干净无重影
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  }
  return ctx.measureText(str).width;
}

function drawBulletSegments(
  ctx: CanvasRenderingContext2D,
  text: string,
  segments: LiveDanmakuSegment[] | undefined,
  startX: number,
  y: number,
  fontSize: number,
  color: string,
  strokeW: number,
  isSuperchat: boolean,
): void {
  if (!segments || segments.length === 0) {
    drawStyledTextChunk(ctx, text, startX, y, color, strokeW, isSuperchat);
    return;
  }

  let cursorX = startX;
  for (const seg of segments) {
    if (seg.type === 'text') {
      cursorX += drawStyledTextChunk(ctx, seg.text, cursorX, y, color, strokeW, isSuperchat);
      continue;
    }

    const cached = getEmojiImage(seg.url);
    if (cached.status === 'loaded' && cached.img) {
      const { drawW, drawH } = getCanvasEmojiSize(seg, fontSize, cached.width, cached.height);
      const drawY = Math.round(y + (fontSize - drawH) / 2);
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      try {
        ctx.drawImage(cached.img, cursorX + EMOJI_GAP_PX, drawY, drawW, drawH);
      } catch {
        cursorX += drawStyledTextChunk(ctx, seg.alt, cursorX, y, color, strokeW, isSuperchat);
        continue;
      }
      cursorX += drawW + EMOJI_GAP_PX * 2;
    } else {
      cursorX += drawStyledTextChunk(ctx, seg.alt, cursorX, y, color, strokeW, isSuperchat);
    }
  }
}

/** 过滤过暗或无效颜色，确保弹幕在深色/高亮视频画面上都清晰可读 */
function normalizeBulletColor(raw?: string): string {
  if (!raw) return '#ffffff';
  const trimmed = raw.trim();
  const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!hex) return trimmed || '#ffffff';
  const body = hex[1];
  const r = parseInt(body.length === 3 ? body[0] + body[0] : body.slice(0, 2), 16);
  const g = parseInt(body.length === 3 ? body[1] + body[1] : body.slice(2, 4), 16);
  const b = parseInt(body.length === 3 ? body[2] + body[2] : body.slice(4, 6), 16);
  // 平台默认黑字或极暗字统一提亮为纯白
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  if (luminance < 52) return '#ffffff';
  // 接近纯白的灰白（如 #eef0f5）统一为 crisp 纯白
  if (r > 225 && g > 225 && b > 225) return '#ffffff';
  return trimmed;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export interface LiveDanmakuOverlayProps {
  enabled: boolean;
  settings: LiveDanmakuSettings;
  /** 顶部安全留白（px），避免遮挡双房顶部徽章等浮层 */
  topPadding?: number;
  /** 是否正处于画中画模式（防止主标签页切后台时暂停/清空弹幕） */
  pipActive?: boolean;
  /** Document PiP 窗口引用（切换 rAF 时钟源到置顶小窗，保证后台 60fps） */
  pipWindow?: Window | null;
  className?: string;
}

export const LiveDanmakuOverlay = forwardRef<LiveDanmakuOverlayHandle, LiveDanmakuOverlayProps>(
  function LiveDanmakuOverlay(
    { enabled, settings, topPadding = 12, pipActive = false, pipWindow = null, className = '' },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const enabledRef = useRef(enabled);
    const settingsRef = useRef(settings);
    const topPaddingRef = useRef(topPadding);
    const pipActiveRef = useRef(pipActive);
    const pipWindowRef = useRef<Window | null>(pipWindow);
    enabledRef.current = enabled;
    settingsRef.current = settings;
    topPaddingRef.current = topPadding;
    pipActiveRef.current = pipActive;
    pipWindowRef.current = pipWindow;

    const activeRef = useRef<ActiveBullet[]>([]);
    const queueRef = useRef<QueuedBullet[]>([]);
    const recentBurstRef = useRef<Map<string, { count: number; at: number }>>(new Map());
    const startLoopRef = useRef<() => void>(() => {});
    const clearCanvasRef = useRef<() => void>(() => {});
    const resyncHostRef = useRef<() => void>(() => {});
    const stepFrameRef = useRef<(now?: number) => void>(() => {});

    const enqueueBullets = useCallback((bullets: LiveDanmakuBulletInput[]) => {
      if (!enabledRef.current || (!pipActiveRef.current && document.hidden) || bullets.length === 0) {
        return;
      }
      const now = performance.now();
      const burstMap = recentBurstRef.current;

      // 清理超过 1.2s 的刷屏记录
      if (burstMap.size > 48) {
        for (const [k, v] of burstMap) {
          if (now - v.at > 1200) burstMap.delete(k);
        }
      }

      for (const b of bullets) {
        const text = (b.text || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;

        // 短时间重复刷屏节流（650ms 内相同长文本最多上屏 2 条，避免同一句话霸屏）
        if (!b.isSuperchat) {
          const prevBurst = burstMap.get(text);
          if (prevBurst && now - prevBurst.at < 650) {
            prevBurst.count += 1;
            if (prevBurst.count > 2) continue;
          } else {
            burstMap.set(text, { count: 1, at: now });
          }
        }

        const priceLabel =
          b.isSuperchat && typeof b.price === 'number' && b.price > 0 ? `¥${b.price}` : '';
        const clippedSegments = clipBulletSegments(b.segments);

        queueRef.current.push({
          text: text.length > 72 ? `${text.slice(0, 71)}…` : text,
          segments: clippedSegments,
          color: normalizeBulletColor(b.color),
          isSuperchat: Boolean(b.isSuperchat),
          priceLabel,
          enqueuedAt: now,
        });
      }

      // 高峰期保护队列上限，只保留最新弹幕
      if (queueRef.current.length > 36) {
        queueRef.current = queueRef.current.slice(-36);
      }

      startLoopRef.current();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        push: bullet => enqueueBullets([bullet]),
        pushBatch: bullets => enqueueBullets(bullets),
        clear: () => {
          activeRef.current = [];
          queueRef.current = [];
          recentBurstRef.current.clear();
          clearCanvasRef.current();
        },
        getCanvas: () => canvasRef.current,
        stepFrame: (now?: number) => {
          stepFrameRef.current(now);
        },
      }),
      [enqueueBullets],
    );

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      let rafId = 0;
      let rafOwnerWin: Window = window;
      let running = false;
      let lastFrameAt = performance.now();
      let cachedWidth = 0;
      let cachedHeight = 0;

      const getHostWindow = (): Window => {
        const pipWin = pipWindowRef.current;
        if (pipWin && !pipWin.closed) return pipWin;
        return canvas.ownerDocument.defaultView || window;
      };

      const cancelPendingRaf = () => {
        if (!rafId) return;
        try {
          rafOwnerWin.cancelAnimationFrame(rafId);
        } catch {
          // ignore if PiP window already closed
        }
        rafId = 0;
      };

      const scheduleRaf = (cb: FrameRequestCallback) => {
        const hostWin = getHostWindow();
        rafOwnerWin = hostWin;
        rafId = hostWin.requestAnimationFrame(cb);
      };

      const syncSize = () => {
        const rect = canvas.getBoundingClientRect();
        // CSS 模拟横屏旋转 90°/-90° 时 getBoundingClientRect 宽高互换，优先取局部逻辑尺寸
        const logicalW = canvas.clientWidth || rect.width;
        const logicalH = canvas.clientHeight || rect.height;
        const hostWin = getHostWindow();
        const dpr = Math.min(hostWin.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.floor(logicalW * dpr));
        const h = Math.max(1, Math.floor(logicalH * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        cachedWidth = logicalW;
        cachedHeight = logicalH;
      };

      const clearCanvas = () => {
        ctx.clearRect(0, 0, cachedWidth, cachedHeight);
      };
      clearCanvasRef.current = clearCanvas;

      syncSize();

      const getFontSpec = (width: number) => {
        const s = settingsRef.current;
        const scale =
          width < 380
            ? 0.56
            : width < 560
              ? 0.66
              : width < 720
                ? 0.82
                : width >= 1480
                  ? 1.12
                  : 1;
        const fontSize = Math.max(11, Math.min(38, Math.round(s.fontSize * scale)));
        const weight = s.bold ? 600 : 500;
        const font = `${weight} ${fontSize}px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif`;
        return { fontSize, font };
      };

      const getEffectiveTopPad = (width: number) =>
        width < 560 ? Math.min(10, Math.max(6, topPaddingRef.current)) : Math.max(8, topPaddingRef.current);

      const dispatchFromQueue = (now: number, width: number, height: number) => {
        if (queueRef.current.length === 0 || width <= 80 || height <= 60) return;

        const s = settingsRef.current;
        const { fontSize, font } = getFontSpec(width);
        ctx.font = font;

        const lineHeight = Math.round(fontSize * 1.42);
        const topPad = getEffectiveTopPad(width);
        const effectiveArea = width < 560 ? Math.min(s.area, 65) : s.area;
        const usableHeight = Math.max(lineHeight, (height * effectiveArea) / 100 - topPad);
        const maxTracks = Math.max(2, Math.floor(usableHeight / lineHeight));
        const baseCrossSec = Math.max(4.4, 13.5 - s.speed * 0.85);
        const minGap = Math.max(width < 560 ? 20 : 28, Math.round(fontSize * 1.35));

        // 为每条轨道找到最右侧（最新进入）的在途弹幕
        const rightmostByTrack = new Array<ActiveBullet | null>(maxTracks).fill(null);
        for (const a of activeRef.current) {
          if (a.track < 0 || a.track >= maxTracks) continue;
          const prev = rightmostByTrack[a.track];
          if (!prev || a.x + a.width > prev.x + prev.width) {
            rightmostByTrack[a.track] = a;
          }
        }

        const stillPending: QueuedBullet[] = [];
        let dispatchedCount = 0;

        for (const item of queueRef.current) {
          // 丢弃积压超过 2.2s 的过期弹幕
          if (now - item.enqueuedAt > 2200) continue;

          // 单帧最多发射 6 条，保持画面节奏舒展不突兀
          if (dispatchedCount >= 6) {
            stillPending.push(item);
            continue;
          }

          const pillExtra = item.isSuperchat
            ? (item.priceLabel ? ctx.measureText(item.priceLabel).width + 12 : 0) + 22
            : 0;
          const contentW = measureBulletSegments(ctx, item.text, item.segments, fontSize);
          const textW = Math.ceil(contentW + pillExtra);
          const speedPx = (width + textW * 0.65) / baseCrossSec;

          let chosenTrack = -1;
          for (let t = 0; t < maxTracks; t += 1) {
            const prev = rightmostByTrack[t];
            if (!prev) {
              chosenTrack = t;
              break;
            }
            // 条件 1：前一条弹幕已完整进入画面并留出安全间距
            const prevTail = prev.x + prev.width;
            if (prevTail + minGap > width) continue;

            // 条件 2：若当前弹幕更快，保证在前一条离开屏幕前不会追尾重叠
            if (speedPx > prev.speedPx && prev.speedPx > 0) {
              const tExit = prevTail / prev.speedPx;
              const projectedPos = width - speedPx * tExit;
              if (projectedPos < minGap) continue;
            }

            chosenTrack = t;
            break;
          }

          if (chosenTrack < 0) {
            stillPending.push(item);
            continue;
          }

          const created: ActiveBullet = {
            text: item.text,
            segments: item.segments,
            color: item.color,
            isSuperchat: item.isSuperchat,
            priceLabel: item.priceLabel,
            track: chosenTrack,
            x: width + 10,
            width: textW,
            speedPx,
          };
          activeRef.current.push(created);
          rightmostByTrack[chosenTrack] = created;
          dispatchedCount += 1;
        }

        queueRef.current = stillPending;
      };

      const drawFrame = (dt: number, now: number) => {
        const width = cachedWidth;
        const height = cachedHeight;
        ctx.clearRect(0, 0, width, height);
        if (!enabledRef.current || width <= 80 || height <= 60) return;

        dispatchFromQueue(now, width, height);
        if (activeRef.current.length === 0) return;

        const s = settingsRef.current;
        const { fontSize, font } = getFontSpec(width);
        const lineHeight = Math.round(fontSize * 1.42);
        const topPad = getEffectiveTopPad(width);
        const strokeW = Math.max(2.2, Math.min(5, fontSize * 0.165));

        ctx.font = font;
        ctx.textBaseline = 'top';
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.globalAlpha = s.opacity;

        const remaining: ActiveBullet[] = [];
        for (const d of activeRef.current) {
          d.x -= d.speedPx * dt;
          if (d.x + d.width < -24) continue;

          const y = topPad + d.track * lineHeight;
          const rx = Math.round(d.x * 2) / 2;
          const ry = Math.round(y);

          if (d.isSuperchat) {
            const padX = 10;
            const padY = 3;
            const pillH = fontSize + padY * 2 + 2;
            const pillY = ry - padY;
            ctx.save();
            drawRoundedRectPath(ctx, rx, pillY, d.width, pillH, pillH / 2);
            ctx.fillStyle = 'rgba(20, 15, 7, 0.82)';
            ctx.fill();
            ctx.lineWidth = 1.25;
            ctx.strokeStyle = 'rgba(251, 191, 36, 0.78)';
            ctx.stroke();

            let textX = rx + padX;
            if (d.priceLabel) {
              ctx.fillStyle = '#fbbf24';
              ctx.fillText(d.priceLabel, textX, ry + 1);
              textX += ctx.measureText(d.priceLabel).width + 8;
            }
            drawBulletSegments(ctx, d.text, d.segments, textX, ry + 1, fontSize, '#fffbeb', strokeW, true);
            ctx.restore();
          } else {
            drawBulletSegments(ctx, d.text, d.segments, rx, ry, fontSize, d.color, strokeW, false);
          }

          remaining.push(d);
        }

        activeRef.current = remaining;
        ctx.globalAlpha = 1;
      };

      const tick = () => {
        if (!running) return;
        const hiddenBlocked = !pipActiveRef.current && document.hidden;
        if (!enabledRef.current || hiddenBlocked) {
          running = false;
          rafId = 0;
          return;
        }
        // 统一使用主窗口 performance.now()，避免 Document PiP 窗口 timeOrigin 不同导致时间跳变
        const now = performance.now();
        const dt = Math.min(0.05, Math.max(0, (now - lastFrameAt) / 1000));
        lastFrameAt = now;
        drawFrame(dt, now);
        if (activeRef.current.length === 0 && queueRef.current.length === 0) {
          running = false;
          rafId = 0;
          return;
        }
        scheduleRaf(tick);
      };

      const startLoop = () => {
        const hiddenBlocked = !pipActiveRef.current && document.hidden;
        if (running || !enabledRef.current || hiddenBlocked) return;
        if (activeRef.current.length === 0 && queueRef.current.length === 0) return;
        running = true;
        lastFrameAt = performance.now();
        scheduleRaf(tick);
      };
      startLoopRef.current = startLoop;

      stepFrameRef.current = (now = performance.now()) => {
        if (!enabledRef.current) return;
        if (cachedWidth <= 80 || cachedHeight <= 60) {
          syncSize();
        }
        // 避免与前台 rAF 双倍步进：仅在主标签页隐藏或当前未在跑 rAF 时由外部驱动
        if (running && !document.hidden) return;
        const dt = Math.min(0.06, Math.max(0, (now - lastFrameAt) / 1000));
        lastFrameAt = now;
        drawFrame(dt, now);
      };

      resyncHostRef.current = () => {
        syncSize();
        if (running) {
          cancelPendingRaf();
          lastFrameAt = performance.now();
          scheduleRaf(tick);
        } else if (
          enabledRef.current &&
          (activeRef.current.length > 0 || queueRef.current.length > 0)
        ) {
          startLoop();
        }
      };

      const ro =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => {
              syncSize();
              drawFrame(0, performance.now());
            })
          : null;
      ro?.observe(canvas);

      const onVisibility = () => {
        if (document.hidden) {
          if (!pipActiveRef.current) {
            queueRef.current = [];
          }
        } else if (
          enabledRef.current &&
          (activeRef.current.length > 0 || queueRef.current.length > 0)
        ) {
          startLoop();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        running = false;
        cancelPendingRaf();
        ro?.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }, []);

    // 进入/退出画中画或切换宿主窗口时，同步画布尺寸并将 rAF 时钟切到置顶小窗
    useEffect(() => {
      resyncHostRef.current();
      if (!pipWindow || pipWindow.closed) return;
      const onPipResize = () => {
        resyncHostRef.current();
      };
      pipWindow.addEventListener('resize', onPipResize);
      return () => {
        try {
          pipWindow.removeEventListener('resize', onPipResize);
        } catch {
          // ignore
        }
      };
    }, [pipActive, pipWindow]);

    // 关闭画内弹幕时立即清空并释放渲染循环
    useEffect(() => {
      if (!enabled) {
        activeRef.current = [];
        queueRef.current = [];
        clearCanvasRef.current();
      }
    }, [enabled]);

    return (
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-10 h-full w-full ${className}`}
      />
    );
  },
);

export interface LiveDanmakuSettingsPopoverProps {
  settings: LiveDanmakuSettings;
  onChange: (patch: Partial<LiveDanmakuSettings>) => void;
  onReset: () => void;
  /** 弹窗对齐方向：默认左对齐向上展开 */
  align?: 'left' | 'right';
  /** 弹窗展开方向：默认向上展开，顶部工具栏可用 bottom 向下展开 */
  placement?: 'top' | 'bottom';
  compact?: boolean;
  /** hud 变体用于播放器画内悬浮磨砂播控条 */
  variant?: 'default' | 'hud';
  onOpenChange?: (open: boolean) => void;
}

const AREA_OPTIONS: Array<{ value: 25 | 50 | 75 | 100; label: string }> = [
  { value: 25, label: '1/4 屏' },
  { value: 50, label: '半屏' },
  { value: 75, label: '3/4 屏' },
  { value: 100, label: '全屏' },
];

export function LiveDanmakuSettingsPopover({
  settings,
  onChange,
  onReset,
  align = 'left',
  placement = 'top',
  compact = false,
  variant = 'default',
  onOpenChange,
}: LiveDanmakuSettingsPopoverProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    onOpenChangeRef.current?.(open);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={e => {
          e.stopPropagation();
          setOpen(v => !v);
        }}
        aria-expanded={open}
        aria-label="弹幕样式设置"
        title="调整画内弹幕字号、透明度、速度与显示区域"
        className={
          variant === 'hud'
            ? `inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                open
                  ? 'border-amber-400/45 bg-amber-400/18 text-amber-300'
                  : 'border-transparent bg-transparent text-zinc-200 hover:bg-white/10 hover:text-white'
              }`
            : `inline-flex items-center justify-center rounded-lg border transition-colors ${
                compact ? 'h-7 w-7 rounded-md' : 'h-9 w-9 sm:h-8 sm:w-8'
              } ${
                open
                  ? 'border-amber-400/45 bg-amber-400/15 text-amber-300'
                  : 'border-white/[0.08] bg-[#12141a] text-zinc-400 hover:bg-[#191c24] hover:text-zinc-200'
              }`
        }
      >
        <SlidersHorizontal className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} strokeWidth={1.6} />
      </button>

      {open && (
        <div
          className={`absolute z-40 w-64 rounded-xl border border-white/12 bg-[#12141a]/96 p-3.5 text-xs text-zinc-200 shadow-2xl shadow-black/70 backdrop-blur-md ${
            placement === 'bottom' ? 'top-[calc(100%+8px)]' : 'bottom-[calc(100%+8px)]'
          } ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="font-medium text-zinc-100">画内弹幕样式</span>
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/8 hover:text-zinc-200"
            >
              <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
              <span>重置</span>
            </button>
          </div>

          <div className="space-y-3">
            {/* 字号 */}
            <label className="block space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-zinc-400">字号</span>
                <span className="font-mono tabular-nums text-zinc-200">{settings.fontSize}px</span>
              </div>
              <input
                type="range"
                min={16}
                max={32}
                step={1}
                value={settings.fontSize}
                onChange={e => onChange({ fontSize: Number(e.target.value) })}
                className="h-1 w-full accent-amber-400"
              />
            </label>

            {/* 不透明度 */}
            <label className="block space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-zinc-400">不透明度</span>
                <span className="font-mono tabular-nums text-zinc-200">
                  {Math.round(settings.opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={30}
                max={100}
                step={5}
                value={Math.round(settings.opacity * 100)}
                onChange={e => onChange({ opacity: Number(e.target.value) / 100 })}
                className="h-1 w-full accent-amber-400"
              />
            </label>

            {/* 滚动速度 */}
            <label className="block space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-zinc-400">滚动速度</span>
                <span className="font-mono tabular-nums text-zinc-200">
                  {settings.speed <= 3 ? '较慢' : settings.speed <= 6 ? '适中' : '较快'} (
                  {settings.speed})
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={10}
                step={1}
                value={settings.speed}
                onChange={e => onChange({ speed: Number(e.target.value) })}
                className="h-1 w-full accent-amber-400"
              />
            </label>

            {/* 显示区域 */}
            <div className="space-y-1.5">
              <div className="text-[11px] text-zinc-400">显示区域</div>
              <div className="grid grid-cols-4 gap-1">
                {AREA_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ area: opt.value })}
                    className={`rounded-md border py-1 text-[11px] font-medium transition-colors ${
                      settings.area === opt.value
                        ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                        : 'border-white/8 bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 字体粗细 */}
            <div className="flex items-center justify-between pt-0.5">
              <span className="text-[11px] text-zinc-400">字体加粗（高对比）</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.bold}
                onClick={() => onChange({ bold: !settings.bold })}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                  settings.bold ? 'bg-amber-400' : 'bg-white/15'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-zinc-950 transition-transform ${
                    settings.bold ? 'translate-x-4.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            {/* 画内停留 SC 卡片 */}
            <div className="flex items-center justify-between pt-0.5">
              <span className="text-[11px] text-zinc-400">画内 SC 停留卡片</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.showStageSc}
                onClick={() => onChange({ showStageSc: !settings.showStageSc })}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                  settings.showStageSc ? 'bg-amber-400' : 'bg-white/15'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-zinc-950 transition-transform ${
                    settings.showStageSc ? 'translate-x-4.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
