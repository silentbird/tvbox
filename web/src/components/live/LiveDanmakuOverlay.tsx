import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { DANMAKU_LAYER_STYLE, DanmakuSprites } from '../../lib/danmakuCanvas';
import { getEmojiImage, type CachedEmojiEntry } from '../../lib/liveEmojiCache';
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

interface BulletPart {
  text: string;
  x: number;
  emoji?: { entry: CachedEmojiEntry; drawW: number; drawH: number; pending: boolean };
}

interface BulletLayout {
  width: number;
  textOffset: number;
  parts?: BulletPart[];
}

interface QueuedBullet extends LiveDanmakuBulletInput {
  enqueuedAt: number;
  priceLabel: string;
  layout?: BulletLayout;
}

interface ActiveBullet extends QueuedBullet {
  layout: BulletLayout;
  track: number;
  x: number;
  speedPx: number;
  sprite?: HTMLCanvasElement | null;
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

function layoutBullet(ctx: CanvasRenderingContext2D, item: QueuedBullet, fontSize: number): BulletLayout {
  const priceWidth = item.priceLabel ? ctx.measureText(item.priceLabel).width : 0;
  const textOffset = item.isSuperchat ? 10 + (priceWidth ? priceWidth + 8 : 0) : 0;
  const pillExtra = item.isSuperchat ? (priceWidth ? priceWidth + 12 : 0) + 22 : 0;
  const segments = clipBulletSegments(item.segments);
  if (!segments) {
    return { width: Math.ceil(ctx.measureText(item.text).width + pillExtra), textOffset };
  }

  let x = textOffset;
  const parts: BulletPart[] = [];
  for (const seg of segments) {
    if (seg.type === 'text') {
      parts.push({ text: seg.text, x });
      x += ctx.measureText(seg.text).width;
    } else {
      const entry = getEmojiImage(seg.url);
      const { drawW, drawH } = getCanvasEmojiSize(seg, fontSize, entry.width, entry.height);
      parts.push({
        text: seg.alt,
        x,
        emoji: { entry, drawW, drawH, pending: entry.status === 'loading' },
      });
      const imageWidth = drawW + EMOJI_GAP_PX * 2;
      x += entry.img ? imageWidth : Math.max(imageWidth, ctx.measureText(seg.alt).width);
    }
  }
  return { width: Math.ceil(x - textOffset + pillExtra), textOffset, parts };
}

function drawStyledTextChunk(
  ctx: CanvasRenderingContext2D,
  str: string,
  x: number,
  y: number,
  color: string,
  strokeW: number,
  isSuperchat: boolean,
): void {
  if (!str) return;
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
}

function paintBullet(
  ctx: CanvasRenderingContext2D,
  item: ActiveBullet,
  x: number,
  y: number,
  fontSize: number,
  strokeW: number,
) {
  const { width, textOffset, parts } = item.layout;
  const sc = Boolean(item.isSuperchat);
  if (sc) {
    const pillH = fontSize + 8;
    drawRoundedRectPath(ctx, x, y - 3, width, pillH, pillH / 2);
    ctx.fillStyle = 'rgba(20, 15, 7, 0.82)';
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.78)';
    ctx.stroke();
    y++;
    if (item.priceLabel) {
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(item.priceLabel, x + 10, y);
    }
  }
  const color = sc ? '#fffbeb' : item.color || '#ffffff';
  if (parts) {
    for (const part of parts) {
      if (!part.emoji?.entry.img) drawStyledTextChunk(ctx, part.text, x + part.x, y, color, strokeW, sc);
    }
  } else {
    drawStyledTextChunk(ctx, item.text, x + textOffset, y, color, strokeW, sc);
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

      const queue = queueRef.current;
      for (const b of bullets) {
        const raw = (b.text || '').replace(/\s+/g, ' ').trim();
        if (!raw) continue;
        const text = raw.length > 72 ? `${raw.slice(0, 71)}…` : raw;
        // 每 650ms 同文最多两条。限制记录数，避免高峰期每条消息都扫描整个 Map。
        if (!b.isSuperchat) {
          const prev = burstMap.get(text);
          if (prev && now - prev.at < 650) {
            if (++prev.count > 2) continue;
          } else {
            if (prev) burstMap.delete(text);
            if (burstMap.size >= 512) burstMap.delete(burstMap.keys().next().value!);
            burstMap.set(text, { count: 1, at: now });
          }
        }

        if (queue.length === 36) queue.shift();
        queue.push({
          text,
          segments: b.segments,
          color: b.color,
          isSuperchat: b.isSuperchat,
          priceLabel: b.isSuperchat && b.price && b.price > 0 ? `¥${b.price}` : '',
          enqueuedAt: now,
        });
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
        getCanvas: () => activeRef.current.length ? canvasRef.current : null,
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

      const sprites = new DanmakuSprites(canvas.ownerDocument);
      let dpr = 1;
      let font = '';
      let fontSize = 0;
      let lineHeight = 0;
      let topPad = 0;
      let maxTracks = 0;
      let strokeW = 0;
      let baseCrossSec = 0;
      let minGap = 0;
      let opacity = 0;
      let paintedHeight = 0;

      const clearPaint = () => {
        if (paintedHeight) ctx.clearRect(0, 0, cachedWidth, paintedHeight);
        paintedHeight = 0;
      };

      const syncSize = () => {
        const oldWidth = cachedWidth;
        const oldDpr = dpr;
        const oldFont = font;
        const oldOpacity = opacity;
        // CSS 横屏旋转时优先取未旋转的局部尺寸。
        const width = canvas.clientWidth || canvas.getBoundingClientRect().width;
        const height = canvas.clientHeight || canvas.getBoundingClientRect().height;
        dpr = Math.min(getHostWindow().devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.floor(width * dpr));
        const h = Math.max(1, Math.floor(height * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          paintedHeight = 0;
        }
        cachedWidth = width;
        cachedHeight = height;
        const s = settingsRef.current;
        ({ font, fontSize } = getFontSpec(width));
        opacity = s.opacity;
        lineHeight = Math.round(fontSize * 1.42);
        topPad = getEffectiveTopPad(width);
        const effectiveArea = width < 560 ? Math.min(s.area, 65) : s.area;
        maxTracks = Math.max(2, Math.floor(((height * effectiveArea) / 100 - topPad) / lineHeight));
        baseCrossSec = Math.max(4.4, 13.5 - s.speed * 0.85);
        minGap = Math.max(width < 560 ? 20 : 28, Math.round(fontSize * 1.35));
        strokeW = Math.max(2.2, Math.min(5, fontSize * 0.165));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.font = font;
        ctx.textBaseline = 'top';
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        const repaint = font !== oldFont || oldDpr !== dpr || opacity !== oldOpacity;
        if (repaint) sprites.clear();
        if (font !== oldFont) {
          for (const item of queueRef.current) item.layout = undefined;
        }
        for (const d of activeRef.current) {
          if (repaint) d.sprite = undefined;
          if (oldWidth !== width || font !== oldFont) {
            const progress = (oldWidth + 10 - d.x) / (oldWidth + d.layout.width + 10);
            if (font !== oldFont) d.layout = layoutBullet(ctx, d, fontSize);
            d.x = width + 10 - progress * (width + d.layout.width + 10);
          }
          d.speedPx = (width + d.layout.width * 0.65) / baseCrossSec;
        }
      };
      syncSize();

      const rightmost: (ActiveBullet | undefined)[] = [];
      const available: number[] = [];
      const dispatchFromQueue = (now: number) => {
        const queue = queueRef.current;
        while (queue.length && now - queue[0].enqueuedAt > 2200) queue.shift();
        if (!queue.length) return;

        rightmost.length = maxTracks;
        rightmost.fill(undefined);
        for (const d of activeRef.current) {
          if (d.track >= maxTracks) continue;
          const prev = rightmost[d.track];
          if (!prev || d.x + d.layout.width > prev.x + prev.layout.width) rightmost[d.track] = d;
        }
        available.length = 0;
        for (let t = 0; t < maxTracks; t++) {
          const prev = rightmost[t];
          if (!prev || prev.x + prev.layout.width + minGap <= cachedWidth) available.push(t);
        }
        // 无可用轨道时不测字、不请求表情，也不复制等待队列。
        if (!available.length) return;

        let pending = 0;
        let dispatched = 0;
        for (const item of queue) {
          if (dispatched >= 6 || !available.length) {
            queue[pending++] = item;
            continue;
          }
          const layout = (item.layout ??= layoutBullet(ctx, item, fontSize));
          const speedPx = (cachedWidth + layout.width * 0.65) / baseCrossSec;
          let index = 0;
          for (; index < available.length; index++) {
            const prev = rightmost[available[index]];
            if (!prev || speedPx <= prev.speedPx) break;
            // 更快的弹幕须等到前一条离屏前也不会追尾。
            const tExit = (prev.x + prev.layout.width) / prev.speedPx;
            if (cachedWidth - speedPx * tExit >= minGap) break;
          }
          if (index === available.length) {
            queue[pending++] = item;
            continue;
          }

          const track = available.splice(index, 1)[0];
          activeRef.current.push({
            ...item,
            color: normalizeBulletColor(item.color),
            layout,
            track,
            x: cachedWidth + 10,
            speedPx,
          });
          dispatched++;
        }
        queue.length = pending;
      };

      const drawFrame = (dt: number, now: number) => {
        if (!enabledRef.current || cachedWidth <= 80 || cachedHeight <= 60) return;
        dispatchFromQueue(now);
        clearPaint();

        const active = activeRef.current;
        let count = 0;
        for (const d of active) {
          d.x -= d.speedPx * dt;
          if (d.x + d.layout.width < -24 || d.track >= maxTracks) {
            sprites.release(d.sprite);
            continue;
          }

          const y = Math.round(topPad + d.track * lineHeight);
          // 延迟加载的表情到达后仅重新排版一次，动态表情继续逐帧绘制。
          if (d.layout.parts?.some(p => p.emoji?.pending && p.emoji.entry.img)) {
            sprites.release(d.sprite);
            d.sprite = undefined;
            d.layout = layoutBullet(ctx, d, fontSize);
          }
          if (d.sprite === undefined) {
            const target = sprites.take(d.layout.width, fontSize, dpr);
            if (target) {
              target.font = font;
              target.textBaseline = 'top';
              target.lineJoin = 'round';
              target.miterLimit = 2;
              target.globalAlpha = opacity;
              paintBullet(target, d, 0, 0, fontSize, strokeW);
            }
            d.sprite = target?.canvas ?? null;
          }
          if (d.sprite) {
            sprites.draw(ctx, d.sprite, d.x, y, dpr);
          } else {
            ctx.globalAlpha = opacity;
            paintBullet(ctx, d, d.x, y, fontSize, strokeW);
            ctx.globalAlpha = 1;
          }

          if (d.layout.parts) {
            ctx.globalAlpha = opacity;
            for (const part of d.layout.parts) {
              if (!part.emoji?.entry.img) continue;
              const { drawW, drawH } = part.emoji;
              const drawY = Math.round(y + (d.isSuperchat ? 1 : 0) + (fontSize - drawH) / 2);
              try {
                ctx.drawImage(part.emoji.entry.img, d.x + part.x + EMOJI_GAP_PX, drawY, drawW, drawH);
              } catch {
                // 图片解码异常时，下一帧恢复该表情的备用文字。
                part.emoji = undefined;
                sprites.release(d.sprite);
                d.sprite = undefined;
              }
            }
            ctx.globalAlpha = 1;
          }
          paintedHeight = Math.max(paintedHeight, y + fontSize + 12);
          active[count++] = d;
        }
        active.length = count;
        if (!count) {
          rightmost.length = 0;
          sprites.clear();
        }
      };

      const tick = () => {
        if (!running) return;
        const hiddenBlocked = !pipActiveRef.current && document.hidden;
        if (!enabledRef.current || hiddenBlocked || cachedWidth <= 80 || cachedHeight <= 60) {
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
        if (running || !enabledRef.current || hiddenBlocked || cachedWidth <= 80 || cachedHeight <= 60) return;
        if (activeRef.current.length === 0 && queueRef.current.length === 0) return;
        running = true;
        lastFrameAt = performance.now();
        scheduleRaf(tick);
      };
      startLoopRef.current = startLoop;
      clearCanvasRef.current = () => {
        running = false;
        cancelPendingRaf();
        clearPaint();
        rightmost.length = 0;
        sprites.clear();
      };

      stepFrameRef.current = (now = performance.now()) => {
        if (!enabledRef.current || (!activeRef.current.length && !queueRef.current.length)) return;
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
              startLoop();
            })
          : null;
      ro?.observe(canvas);

      const onVisibility = () => {
        if (document.hidden) {
          if (!pipActiveRef.current) {
            queueRef.current = [];
            running = false;
            cancelPendingRaf();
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
        sprites.clear();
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
    }, [pipActive, pipWindow, topPadding, settings.fontSize, settings.opacity, settings.speed, settings.area, settings.bold]);

    // 关闭画内弹幕时立即清空并释放渲染循环
    useEffect(() => {
      if (!enabled) {
        activeRef.current = [];
        queueRef.current = [];
        recentBurstRef.current.clear();
        clearCanvasRef.current();
      }
    }, [enabled]);

    return (
      <canvas
        ref={canvasRef}
        style={DANMAKU_LAYER_STYLE}
        aria-hidden="true"
        className={`z-10 ${className}`}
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
