export interface PanelRect {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PanelTransform {
  scale: number;
  tx: number;
  ty: number;
}

interface PixelBox {
  x0: number; // inclusive
  y0: number; // inclusive
  x1: number; // exclusive
  y1: number; // exclusive
}

interface BgModel {
  bgR: number;
  bgG: number;
  bgB: number;
  bgLum: number;
  bgTol: number;
  minBgRatio: number;
  ambiguous: boolean;
}

const FULL_PAGE_PANEL: Readonly<PanelRect> = Object.freeze({
  index: 0,
  x: 0,
  y: 0,
  w: 1,
  h: 1,
});

const SOURCE_CACHE_LIMIT = 40;
const sourcePanelCache = new Map<string, PanelRect[]>();
const objectSourceIds = new WeakMap<object, number>();
let nextObjectSourceId = 1;

function fullPageFallback(): PanelRect[] {
  return [{ ...FULL_PAGE_PANEL }];
}

function clonePanels(panels: readonly PanelRect[]): PanelRect[] {
  return panels.map((p, idx) => ({
    index: idx,
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
  }));
}

function getCachedPanels(key: string): PanelRect[] | null {
  const hit = sourcePanelCache.get(key);
  if (!hit) return null;
  sourcePanelCache.delete(key);
  sourcePanelCache.set(key, hit);
  return clonePanels(hit);
}

function setCachedPanels(key: string, panels: PanelRect[]): void {
  if (sourcePanelCache.has(key)) {
    sourcePanelCache.delete(key);
  } else if (sourcePanelCache.size >= SOURCE_CACHE_LIMIT) {
    const oldestKey = sourcePanelCache.keys().next().value;
    if (oldestKey !== undefined) {
      sourcePanelCache.delete(oldestKey);
    }
  }
  sourcePanelCache.set(key, clonePanels(panels));
}

function histogramPercentile(hist: Uint32Array, total: number, q: number): number {
  if (total <= 0) return 255;
  const target = Math.max(0, Math.min(total - 1, Math.floor(total * q)));
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc > target) return i;
  }
  return 255;
}

function detectBackgroundModel(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): BgModel {
  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  const histLum = new Uint32Array(256);
  const band = Math.max(1, Math.min(3, Math.floor(Math.min(width, height) * 0.015)));
  let count = 0;

  const samplePixel = (x: number, y: number) => {
    const off = (y * width + x) * 4;
    const a = data[off + 3];
    let r: number;
    let g: number;
    let b: number;
    if (a === 255) {
      r = data[off];
      g = data[off + 1];
      b = data[off + 2];
    } else if (a === 0) {
      r = 255;
      g = 255;
      b = 255;
    } else {
      const inv = 255 - a;
      r = (data[off] * a + 255 * inv) >> 8;
      g = (data[off + 1] * a + 255 * inv) >> 8;
      b = (data[off + 2] * a + 255 * inv) >> 8;
    }
    const lum = (r * 77 + g * 150 + b * 29) >> 8;
    histR[r]++;
    histG[g]++;
    histB[b]++;
    histLum[lum]++;
    count++;
  };

  for (let y = 0; y < band; y++) {
    for (let x = 0; x < width; x++) {
      samplePixel(x, y);
      const by = height - 1 - y;
      if (by > y) samplePixel(x, by);
    }
  }
  const yStart = band;
  const yEnd = height - band;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < band; x++) {
      samplePixel(x, y);
      const rx = width - 1 - x;
      if (rx > x) samplePixel(rx, y);
    }
  }

  const medianLum = histogramPercentile(histLum, count, 0.5);
  const p25Lum = histogramPercentile(histLum, count, 0.25);
  const p75Lum = histogramPercentile(histLum, count, 0.75);
  const iqr = p75Lum - p25Lum;

  const isWhitePaper = medianLum > 215;
  const isAgedPaper = medianLum > 180 && medianLum <= 215 && iqr <= 36;
  const isDarkGutter = medianLum < 45;

  if (isWhitePaper || isAgedPaper || isDarkGutter) {
    const bgR = histogramPercentile(histR, count, 0.5);
    const bgG = histogramPercentile(histG, count, 0.5);
    const bgB = histogramPercentile(histB, count, 0.5);
    const bgTol = Math.max(20, Math.min(34, Math.round(iqr * 1.1 + 20)));
    return {
      bgR,
      bgG,
      bgB,
      bgLum: medianLum,
      bgTol,
      minBgRatio: 0.92,
      ambiguous: false,
    };
  }

  // Full-bleed edge fallback: only split if unmistakable pure white gutters exist inside.
  return {
    bgR: 255,
    bgG: 255,
    bgB: 255,
    bgLum: 255,
    bgTol: 16,
    minBgRatio: 0.96,
    ambiguous: true,
  };
}

function buildPixelMaps(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bg: BgModel,
): { luma: Uint8Array; bgDiff: Uint8Array } {
  const total = width * height;
  const luma = new Uint8Array(total);
  const bgDiff = new Uint8Array(total);
  const { bgR, bgG, bgB } = bg;

  for (let i = 0, off = 0; i < total; i++, off += 4) {
    const a = data[off + 3];
    let r: number;
    let g: number;
    let b: number;
    if (a === 255) {
      r = data[off];
      g = data[off + 1];
      b = data[off + 2];
    } else if (a === 0) {
      r = 255;
      g = 255;
      b = 255;
    } else {
      const inv = 255 - a;
      r = (data[off] * a + 255 * inv) >> 8;
      g = (data[off + 1] * a + 255 * inv) >> 8;
      b = (data[off + 2] * a + 255 * inv) >> 8;
    }
    luma[i] = (r * 77 + g * 150 + b * 29) >> 8;
    const dr = r >= bgR ? r - bgR : bgR - r;
    const dg = g >= bgG ? g - bgG : bgG - g;
    const db = b >= bgB ? b - bgB : bgB - b;
    bgDiff[i] = dr >= dg ? (dr >= db ? dr : db) : dg >= db ? dg : db;
  }

  return { luma, bgDiff };
}

function isBlankRow(
  bgDiff: Uint8Array,
  width: number,
  y: number,
  x0: number,
  x1: number,
  bgTol: number,
): boolean {
  const span = x1 - x0;
  if (span <= 0) return true;
  const maxForeground = Math.floor(span * 0.015);
  const maxStrong = span >= 160 ? 1 : 0;
  const rowOff = y * width;
  let fg = 0;
  let strong = 0;
  for (let x = x0; x < x1; x++) {
    const d = bgDiff[rowOff + x];
    if (d > bgTol) {
      fg++;
      if (fg > maxForeground) return false;
      if (d >= 52) {
        strong++;
        if (strong > maxStrong) return false;
      }
    }
  }
  return true;
}

function isBlankCol(
  bgDiff: Uint8Array,
  width: number,
  x: number,
  y0: number,
  y1: number,
  bgTol: number,
): boolean {
  const span = y1 - y0;
  if (span <= 0) return true;
  const maxForeground = Math.floor(span * 0.015);
  const maxStrong = span >= 160 ? 1 : 0;
  let fg = 0;
  let strong = 0;
  for (let y = y0; y < y1; y++) {
    const d = bgDiff[y * width + x];
    if (d > bgTol) {
      fg++;
      if (fg > maxForeground) return false;
      if (d >= 52) {
        strong++;
        if (strong > maxStrong) return false;
      }
    }
  }
  return true;
}

function tightenBox(
  bgDiff: Uint8Array,
  width: number,
  box: PixelBox,
  bgTol: number,
): PixelBox | null {
  let { x0, y0, x1, y1 } = box;
  while (y0 < y1 && isBlankRow(bgDiff, width, y0, x0, x1, bgTol)) y0++;
  while (y1 > y0 && isBlankRow(bgDiff, width, y1 - 1, x0, x1, bgTol)) y1--;
  while (x0 < x1 && isBlankCol(bgDiff, width, x0, y0, y1, bgTol)) x0++;
  while (x1 > x0 && isBlankCol(bgDiff, width, x1 - 1, y0, y1, bgTol)) x1--;
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  return { x0, y0, x1, y1 };
}

function isHorizontalGutterRow(
  luma: Uint8Array,
  bgDiff: Uint8Array,
  width: number,
  y: number,
  x0: number,
  x1: number,
  bg: BgModel,
): boolean {
  const span = x1 - x0;
  if (span < 4) return false;
  const maxNonBg = Math.floor(span * (1 - bg.minBgRatio));
  const maxStrong = bg.ambiguous ? 0 : span >= 220 ? 1 : 0;
  const maxSharpSteps = bg.ambiguous ? 0 : span >= 220 ? 2 : 0;
  const endGuard = Math.max(2, Math.min(6, Math.floor(span * 0.04)));

  const rowOff = y * width;
  let nonBg = 0;
  let strong = 0;
  let sharpSteps = 0;
  let gradSum = 0;
  let leftBorderHit = false;
  let rightBorderHit = false;
  let prevLum = luma[rowOff + x0];

  for (let x = x0; x < x1; x++) {
    const idx = rowOff + x;
    const d = bgDiff[idx];
    if (d > bg.bgTol) {
      nonBg++;
      if (nonBg > maxNonBg) return false;
      if (d >= 48) {
        strong++;
        if (strong > maxStrong) return false;
        if (x - x0 < endGuard) leftBorderHit = true;
        if (x1 - 1 - x < endGuard) rightBorderHit = true;
      }
    }
    const curLum = luma[idx];
    const step = curLum >= prevLum ? curLum - prevLum : prevLum - curLum;
    gradSum += step;
    if (step >= 42) {
      sharpSteps++;
      if (sharpSteps > maxSharpSteps) return false;
    }
    prevLum = curLum;
  }

  if (leftBorderHit && rightBorderHit) return false;
  return gradSum / span <= 5.5;
}

function isVerticalGutterCol(
  luma: Uint8Array,
  bgDiff: Uint8Array,
  width: number,
  x: number,
  y0: number,
  y1: number,
  bg: BgModel,
): boolean {
  const span = y1 - y0;
  if (span < 4) return false;
  const maxNonBg = Math.floor(span * (1 - bg.minBgRatio));
  const maxStrong = bg.ambiguous ? 0 : span >= 220 ? 1 : 0;
  const maxSharpSteps = bg.ambiguous ? 0 : span >= 220 ? 2 : 0;
  const endGuard = Math.max(2, Math.min(6, Math.floor(span * 0.04)));

  let nonBg = 0;
  let strong = 0;
  let sharpSteps = 0;
  let gradSum = 0;
  let topBorderHit = false;
  let bottomBorderHit = false;
  let prevLum = luma[y0 * width + x];

  for (let y = y0; y < y1; y++) {
    const idx = y * width + x;
    const d = bgDiff[idx];
    if (d > bg.bgTol) {
      nonBg++;
      if (nonBg > maxNonBg) return false;
      if (d >= 48) {
        strong++;
        if (strong > maxStrong) return false;
        if (y - y0 < endGuard) topBorderHit = true;
        if (y1 - 1 - y < endGuard) bottomBorderHit = true;
      }
    }
    const curLum = luma[idx];
    const step = curLum >= prevLum ? curLum - prevLum : prevLum - curLum;
    gradSum += step;
    if (step >= 42) {
      sharpSteps++;
      if (sharpSteps > maxSharpSteps) return false;
    }
    prevLum = curLum;
  }

  if (topBorderHit && bottomBorderHit) return false;
  return gradSum / span <= 5.5;
}

function splitSegmentsByMask(
  start: number,
  end: number,
  isGutter: (pos: number) => boolean,
  minGutterPx: number,
): Array<[number, number]> | null {
  const bands: Array<[number, number]> = [];
  let runStart = -1;

  for (let pos = start; pos < end; pos++) {
    if (isGutter(pos)) {
      if (runStart < 0) runStart = pos;
    } else if (runStart >= 0) {
      const runLen = pos - runStart;
      if (runStart > start && runLen >= minGutterPx) {
        bands.push([runStart, pos]);
      }
      runStart = -1;
    }
  }
  // Ignore trailing margin band at `end` (runStart -> end).
  if (bands.length === 0) return null;

  const segments: Array<[number, number]> = [];
  let cursor = start;
  for (const [g0, g1] of bands) {
    if (g0 - cursor >= 2) {
      segments.push([cursor, g0]);
    }
    cursor = g1;
  }
  if (end - cursor >= 2) {
    segments.push([cursor, end]);
  }

  return segments.length >= 2 ? segments : null;
}

function sliceLongStripViewports(width: number, height: number): PanelRect[] {
  const aspectHW = height / width;
  const targetH = Math.min(0.65, Math.max(0.05, 1.25 / aspectHW));
  const overlap = 0.12;
  const stepRatio = 1 - overlap;
  const count = Math.max(2, Math.round(1 + (1 / targetH - 1) / stepRatio));
  const sliceH = 1 / (1 + stepRatio * (count - 1));
  const stepY = sliceH * stepRatio;

  const panels: PanelRect[] = [];
  for (let i = 0; i < count; i++) {
    const y = i === count - 1 ? Math.max(0, 1 - sliceH) : Math.min(1 - sliceH, i * stepY);
    const h = i === count - 1 ? 1 - y : sliceH;
    panels.push({
      index: i,
      x: 0,
      y,
      w: 1,
      h,
    });
  }
  return panels;
}

/**
 * 纯像素级漫画分镜检测（递归 XY-Cut 沟槽投影切割 + 自适应纸底/暗底识别 + 条漫/跨页兜底）。
 */
export function detectPanelsFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { rtl?: boolean },
): PanelRect[] {
  if (
    !data ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length < width * height * 4
  ) {
    return fullPageFallback();
  }

  const isLongStrip = height / width >= 2.1;
  if (width < 12 || height < 12) {
    return isLongStrip ? sliceLongStripViewports(width, height) : fullPageFallback();
  }

  const rtl = options?.rtl === true;
  const bg = detectBackgroundModel(data, width, height);
  const { luma, bgDiff } = buildPixelMaps(data, width, height, bg);

  // 1) 裁去四周纯白/纯黑页边空白得到有效版心区域
  const trimmedRoot = tightenBox(bgDiff, width, { x0: 0, y0: 0, x1: width, y1: height }, bg.bgTol);
  if (!trimmedRoot) {
    return isLongStrip ? sliceLongStripViewports(width, height) : fullPageFallback();
  }

  const minGutterPx = Math.max(2, Math.floor(Math.min(width, height) * 0.006));
  const maxDepth = 5;
  const leafBoxes: PixelBox[] = [];

  const recurseXY = (rawBox: PixelBox, depth: number): void => {
    const box = tightenBox(bgDiff, width, rawBox, bg.bgTol);
    if (!box) return;
    if (depth >= maxDepth) {
      leafBoxes.push(box);
      return;
    }

    // 2) 优先沿水平方向寻找贯穿当前区域宽度的空白沟槽带（从上到下）
    const rowSegs = splitSegmentsByMask(
      box.y0,
      box.y1,
      (y) => isHorizontalGutterRow(luma, bgDiff, width, y, box.x0, box.x1, bg),
      minGutterPx,
    );
    if (rowSegs) {
      for (const [ry0, ry1] of rowSegs) {
        recurseXY({ x0: box.x0, y0: ry0, x1: box.x1, y1: ry1 }, depth + 1);
      }
      return;
    }

    // 3) & 4) 沿垂直方向寻找空白沟槽带（支持整页先垂直切列再在单列内水平切行，并按 rtl 决定列阅读顺序）
    const colSegs = splitSegmentsByMask(
      box.x0,
      box.x1,
      (x) => isVerticalGutterCol(luma, bgDiff, width, x, box.y0, box.y1, bg),
      minGutterPx,
    );
    if (colSegs) {
      const orderedCols = rtl ? [...colSegs].reverse() : colSegs;
      for (const [cx0, cx1] of orderedCols) {
        recurseXY({ x0: cx0, y0: box.y0, x1: cx1, y1: box.y1 }, depth + 1);
      }
      return;
    }

    leafBoxes.push(box);
  };

  recurseXY(trimmedRoot, 0);

  // 5) 紧致包络微调 + 2% 呼吸边距 + clamp [0, 1] + 过滤 < 0.08 噪点窄条
  const breathingMargin = 0.02;
  const detected: PanelRect[] = [];

  for (const box of leafBoxes) {
    const tight = tightenBox(bgDiff, width, box, bg.bgTol);
    if (!tight) continue;

    const rawX = tight.x0 / width;
    const rawY = tight.y0 / height;
    const rawW = (tight.x1 - tight.x0) / width;
    const rawH = (tight.y1 - tight.y0) / height;

    // 过滤内容本体过小的页眉/页码/边框噪点碎片
    if (rawW < 0.055 || rawH < 0.055) continue;

    const x = Math.max(0, rawX - breathingMargin);
    const y = Math.max(0, rawY - breathingMargin);
    const xEnd = Math.min(1, rawX + rawW + breathingMargin);
    const yEnd = Math.min(1, rawY + rawH + breathingMargin);
    const w = xEnd - x;
    const h = yEnd - y;

    if (w < 0.08 || h < 0.08) continue;

    detected.push({
      index: detected.length,
      x,
      y,
      w,
      h,
    });
  }

  // 6) 兜底策略（100% 页面可用）
  if (isLongStrip && detected.length <= 1) {
    return sliceLongStripViewports(width, height);
  }

  if (detected.length <= 1 || (detected.length === 1 && detected[0].w * detected[0].h > 0.85)) {
    return fullPageFallback();
  }

  return detected.map((p, idx) => ({
    index: idx,
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
  }));
}

function buildSourceCacheKey(
  source: HTMLImageElement | ImageBitmap | Blob | string,
  rtl: boolean,
  maxDim: number,
): string {
  const flag = `${rtl ? 'rtl' : 'ltr'}:${maxDim}`;
  if (typeof source === 'string') {
    return `url:${flag}:${source}`;
  }
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    const url = source.currentSrc || source.src;
    if (url) {
      return `img:${flag}:${url}:${source.naturalWidth}x${source.naturalHeight}`;
    }
  }
  let id = objectSourceIds.get(source);
  if (!id) {
    id = nextObjectSourceId++;
    objectSourceIds.set(source, id);
  }
  return `obj:${flag}:${id}`;
}

async function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (
      /^https?:\/\//i.test(url) &&
      typeof location !== 'undefined' &&
      new URL(url, location.href).origin !== location.origin
    ) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load comic image'));
    img.src = url;
  });
}

/**
 * 浏览器端分镜检测入口：将图片/Blob 等比缩放绘制至离屏 `<canvas>`（默认最长边 320px），
 * 提取 RGBA 数据执行离线分镜检测，内置 40 页 LRU 缓存，异常安全兜底返回整页单格。
 */
export async function detectPanelsFromSource(
  source: HTMLImageElement | ImageBitmap | Blob | string,
  options?: { rtl?: boolean; maxDim?: number },
): Promise<PanelRect[]> {
  try {
    if (!source) return fullPageFallback();
    if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
      return fullPageFallback();
    }

    const rtl = options?.rtl === true;
    const maxDim = Math.max(64, Math.round(options?.maxDim ?? 320));
    const cacheKey = buildSourceCacheKey(source, rtl, maxDim);
    const cached = getCachedPanels(cacheKey);
    if (cached) return cached;

    let drawable: CanvasImageSource;
    let srcW = 0;
    let srcH = 0;
    let cleanup: (() => void) | undefined;

    if (typeof source === 'string') {
      const img = await loadImageFromUrl(source);
      drawable = img;
      srcW = img.naturalWidth || img.width;
      srcH = img.naturalHeight || img.height;
    } else if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
      if (!source.complete) {
        if (typeof source.decode === 'function') {
          await source.decode();
        } else {
          await new Promise<void>((resolve, reject) => {
            source.addEventListener('load', () => resolve(), { once: true });
            source.addEventListener('error', () => reject(new Error('Image load error')), { once: true });
          });
        }
      }
      drawable = source;
      srcW = source.naturalWidth || source.width;
      srcH = source.naturalHeight || source.height;
      // Refresh cache key now that naturalWidth/naturalHeight are resolved
    } else if (typeof Blob !== 'undefined' && source instanceof Blob) {
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(source);
        drawable = bitmap;
        srcW = bitmap.width;
        srcH = bitmap.height;
        cleanup = () => bitmap.close();
      } else {
        const blobUrl = URL.createObjectURL(source);
        try {
          const img = await loadImageFromUrl(blobUrl);
          drawable = img;
          srcW = img.naturalWidth || img.width;
          srcH = img.naturalHeight || img.height;
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      }
    } else {
      const bmp = source as ImageBitmap;
      drawable = bmp;
      srcW = bmp.width;
      srcH = bmp.height;
    }

    try {
      if (srcW <= 0 || srcH <= 0) {
        return fullPageFallback();
      }

      const longest = Math.max(srcW, srcH);
      const scale = longest > maxDim ? maxDim / longest : 1;
      const targetW = Math.max(1, Math.round(srcW * scale));
      const targetH = Math.max(1, Math.round(srcH * scale));

      let imgData: ImageData;
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return fullPageFallback();
        ctx.clearRect(0, 0, targetW, targetH);
        ctx.drawImage(drawable, 0, 0, targetW, targetH);
        imgData = ctx.getImageData(0, 0, targetW, targetH);
      } else {
        const canvas = new OffscreenCanvas(targetW, targetH);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return fullPageFallback();
        ctx.clearRect(0, 0, targetW, targetH);
        ctx.drawImage(drawable, 0, 0, targetW, targetH);
        imgData = ctx.getImageData(0, 0, targetW, targetH);
      }

      const panels = detectPanelsFromRgba(imgData.data, targetW, targetH, { rtl });
      const resolvedKey = buildSourceCacheKey(source, rtl, maxDim);
      setCachedPanels(resolvedKey, panels);
      return panels;
    } finally {
      cleanup?.();
    }
  } catch {
    return fullPageFallback();
  }
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

/**
 * 计算将目标分镜平滑聚焦至容器 `(stageW, stageH)` 中心的相机变换参数。
 *
 * 对应 CSS 写法（必须配合 `transform-origin: center center`）：
 * `transform: translate3d(${tx}px, ${ty}px, 0) scale(${scale})`
 */
export function computePanelTransform(
  panel: PanelRect,
  imgNaturalW: number,
  imgNaturalH: number,
  stageW: number,
  stageH: number,
  paddingRatio = 0.04,
): PanelTransform {
  if (
    !panel ||
    !Number.isFinite(imgNaturalW) ||
    !Number.isFinite(imgNaturalH) ||
    !Number.isFinite(stageW) ||
    !Number.isFinite(stageH) ||
    imgNaturalW <= 0 ||
    imgNaturalH <= 0 ||
    stageW <= 0 ||
    stageH <= 0 ||
    panel.w <= 0 ||
    panel.h <= 0
  ) {
    return { scale: 1, tx: 0, ty: 0 };
  }

  if (panel.w >= 0.94 && panel.h >= 0.94) {
    return { scale: 1, tx: 0, ty: 0 };
  }

  const fitScale = Math.min(stageW / imgNaturalW, stageH / imgNaturalH);
  const baseW = imgNaturalW * fitScale;
  const baseH = imgNaturalH * fitScale;

  const pad = Math.max(0, Math.min(0.25, Number.isFinite(paddingRatio) ? paddingRatio : 0.04));
  const availW = stageW * (1 - pad * 2);
  const availH = stageH * (1 - pad * 2);

  const panelBaseW = panel.w * baseW;
  const panelBaseH = panel.h * baseH;

  const rawScale = Math.min(availW / panelBaseW, availH / panelBaseH);
  const scale = Math.min(3.2, Math.max(1.05, rawScale));

  const offsetFromCenterX = (panel.x + panel.w * 0.5 - 0.5) * baseW;
  const offsetFromCenterY = (panel.y + panel.h * 0.5 - 0.5) * baseH;

  const rawTx = -offsetFromCenterX * scale;
  const rawTy = -offsetFromCenterY * scale;

  const scaledW = baseW * scale;
  const scaledH = baseH * scale;

  const maxTx = Math.abs(scaledW - stageW) * 0.5 + stageW * pad;
  const maxTy = Math.abs(scaledH - stageH) * 0.5 + stageH * pad;

  const tx = normalizeZero(Math.max(-maxTx, Math.min(maxTx, rawTx)));
  const ty = normalizeZero(Math.max(-maxTy, Math.min(maxTy, rawTy)));

  return { scale, tx, ty };
}
