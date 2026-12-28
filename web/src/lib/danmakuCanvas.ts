import type { DanmakuItem } from './types';

export function orderedDanmaku(items: DanmakuItem[]): DanmakuItem[] {
  for (let i = 1; i < items.length; i++) {
    if (items[i].time < items[i - 1].time) return items.slice().sort((a, b) => a.time - b.time);
  }
  return items;
}

// 跳转时保留刚好命中的弹幕，轨道已满时跳到当前时间之后。
export function danmakuIndexAt(items: DanmakuItem[], sec: number, after = false): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const time = items[mid].time;
    if (time < sec || (after && time === sec)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// 保持 CSS 尺寸独立于像素缓冲区，样式表加载失败时也不会触发 ResizeObserver 尺寸循环。
export const DANMAKU_LAYER_STYLE = {
  position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none',
} as const;

const PAD = 8;
const MAX_PIXELS = 4 * 1024 * 1024;

// 只缓存正在滚动的文字，离场后复用画布。预算不足或文字过长时由主画布直接绘制。
export class DanmakuSprites {
  private readonly all = new Set<HTMLCanvasElement>();
  private readonly free: HTMLCanvasElement[] = [];
  private pixels = 0;

  constructor(private readonly owner: Document) {}

  private discard(canvas: HTMLCanvasElement) {
    this.all.delete(canvas);
    this.pixels -= canvas.width * canvas.height;
    canvas.width = 0;
  }

  take(width: number, fontSize: number, dpr: number): CanvasRenderingContext2D | null {
    const w = Math.ceil(((width + PAD * 2) * dpr) / 64) * 64;
    const h = Math.ceil((fontSize + PAD * 2) * dpr);
    if (w > 4096 || w * h > MAX_PIXELS) return null;
    const match = this.free.findIndex(c => c.height === h && c.width >= w && c.width <= w * 2);
    let canvas: HTMLCanvasElement;
    if (match >= 0) {
      canvas = this.free.splice(match, 1)[0];
    } else {
      // 宽度不匹配时调整一个空闲画布，不为每种文字长度另留一批画布。
      const spare = this.free.pop();
      if (spare) this.discard(spare);
      while (this.pixels + w * h > MAX_PIXELS || this.all.size >= 192) {
        const old = this.free.pop();
        if (!old) return null;
        this.discard(old);
      }
      canvas = spare ?? this.owner.createElement('canvas');
      canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      this.all.add(canvas);
      this.pixels += w * h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      this.discard(canvas);
      return null;
    }
    if (match >= 0) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    ctx.setTransform(dpr, 0, 0, dpr, PAD * dpr, PAD * dpr);
    return ctx;
  }

  draw(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, x: number, y: number, dpr: number) {
    // 以物理像素对齐，避免滚动过程中反复插值模糊。
    ctx.drawImage(canvas, Math.round(x * dpr) / dpr - PAD, y - PAD, canvas.width / dpr, canvas.height / dpr);
  }

  release(canvas: HTMLCanvasElement | null | undefined) {
    if (canvas) this.free.push(canvas);
  }

  clear() {
    for (const canvas of this.all) canvas.width = 0;
    this.all.clear();
    this.free.length = 0;
    this.pixels = 0;
  }
}
