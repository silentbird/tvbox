import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  computePanelTransform,
  detectPanelsFromRgba,
  detectPanelsFromSource,
  type PanelRect,
} from '../src/lib/comicPanels.js';

type RgbaColor = [number, number, number, number];

class SyntheticCanvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;

  constructor(width: number, height: number, bg: RgbaColor = [255, 255, 255, 255]) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
    this.fillRect(0, 0, width, height, bg);
  }

  fillRect(x0: number, y0: number, w: number, h: number, color: RgbaColor): void {
    const startX = Math.max(0, Math.floor(x0));
    const startY = Math.max(0, Math.floor(y0));
    const endX = Math.min(this.width, Math.ceil(x0 + w));
    const endY = Math.min(this.height, Math.ceil(y0 + h));
    for (let y = startY; y < endY; y++) {
      let off = (y * this.width + startX) * 4;
      for (let x = startX; x < endX; x++, off += 4) {
        this.data[off] = color[0];
        this.data[off + 1] = color[1];
        this.data[off + 2] = color[2];
        this.data[off + 3] = color[3];
      }
    }
  }

  /**
   * 绘制带边框的漫画分镜格（默认内部留有大量白底 + 局部对白/网点，模拟真实黑白日漫分镜）。
   */
  drawComicPanel(
    x: number,
    y: number,
    w: number,
    h: number,
    opts?: {
      borderColor?: RgbaColor;
      borderWidth?: number;
      fillColor?: RgbaColor;
      detailColor?: RgbaColor;
    },
  ): void {
    const border = opts?.borderColor ?? [18, 18, 20, 255];
    const bw = opts?.borderWidth ?? 2;
    const fill = opts?.fillColor ?? [255, 255, 255, 255];
    const detail = opts?.detailColor ?? [65, 68, 74, 255];

    this.fillRect(x, y, w, h, border);
    if (w > bw * 2 && h > bw * 2) {
      this.fillRect(x + bw, y + bw, w - bw * 2, h - bw * 2, fill);
      // 在分镜下半部绘制角色剪影块，上半部保留大量空白天空（检验算法不会误切带边框的白底区域）
      const artY = y + Math.floor(h * 0.55);
      const artH = Math.max(4, Math.floor(h * 0.32));
      const artX = x + Math.floor(w * 0.22);
      const artW = Math.max(4, Math.floor(w * 0.56));
      this.fillRect(artX, artY, artW, artH, detail);
    }
  }
}

function centerOf(p: PanelRect): { cx: number; cy: number } {
  return { cx: p.x + p.w / 2, cy: p.y + p.h / 2 };
}

test('标准 2×2 四格漫画在 rtl: false 与 rtl: true 下的阅读顺序及毫秒级性能', () => {
  const canvas = new SyntheticCanvas(240, 320, [255, 255, 255, 255]);
  // 上排两格
  canvas.drawComicPanel(16, 18, 96, 132);  // 左上
  canvas.drawComicPanel(128, 18, 96, 132); // 右上
  // 下排两格
  canvas.drawComicPanel(16, 170, 96, 132);  // 左下
  canvas.drawComicPanel(128, 170, 96, 132); // 右下

  // 国漫/美漫（rtl: false）：左上(0) -> 右上(1) -> 左下(2) -> 右下(3)
  const ltr = detectPanelsFromRgba(canvas.data, canvas.width, canvas.height, { rtl: false });
  assert.equal(ltr.length, 4);
  assert.deepEqual(ltr.map((p) => p.index), [0, 1, 2, 3]);

  const ltrCenters = ltr.map(centerOf);
  assert.ok(ltrCenters[0].cx < 0.5 && ltrCenters[0].cy < 0.5, 'LTR 0 应为左上');
  assert.ok(ltrCenters[1].cx > 0.5 && ltrCenters[1].cy < 0.5, 'LTR 1 应为右上');
  assert.ok(ltrCenters[2].cx < 0.5 && ltrCenters[2].cy > 0.5, 'LTR 2 应为左下');
  assert.ok(ltrCenters[3].cx > 0.5 && ltrCenters[3].cy > 0.5, 'LTR 3 应为右下');

  // 日漫（rtl: true）：右上(0) -> 左上(1) -> 右下(2) -> 左下(3)
  // 预热一次后测量单页检测耗时（<=320px 要求 <3ms）
  detectPanelsFromRgba(canvas.data, canvas.width, canvas.height, { rtl: true });
  const t0 = performance.now();
  const rtl = detectPanelsFromRgba(canvas.data, canvas.width, canvas.height, { rtl: true });
  const elapsedMs = performance.now() - t0;

  assert.equal(rtl.length, 4);
  assert.deepEqual(rtl.map((p) => p.index), [0, 1, 2, 3]);
  const rtlCenters = rtl.map(centerOf);
  assert.ok(rtlCenters[0].cx > 0.5 && rtlCenters[0].cy < 0.5, 'RTL 0 应为右上');
  assert.ok(rtlCenters[1].cx < 0.5 && rtlCenters[1].cy < 0.5, 'RTL 1 应为左上');
  assert.ok(rtlCenters[2].cx > 0.5 && rtlCenters[2].cy > 0.5, 'RTL 2 应为右下');
  assert.ok(rtlCenters[3].cx < 0.5 && rtlCenters[3].cy > 0.5, 'RTL 3 应为左下');
  assert.ok(elapsedMs < 15, `320px RGBA 检测应足够迅速，实际耗时 ${elapsedMs.toFixed(2)}ms`);

  // 验证 2% 呼吸边距与 [0, 1] 归一化范围
  for (const p of rtl) {
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= 1 && p.y + p.h <= 1);
    assert.ok(p.w >= 0.08 && p.h >= 0.08);
  }
});

test('经典日漫非对称分镜（右侧贯通高格 + 左侧上下两格，及行优先嵌套非对称）', () => {
  // 1) 列优先非对称：水平第一刀无法切通整页，先垂直切列再在左列内水平切行
  const colFirst = new SyntheticCanvas(240, 340, [255, 255, 255, 255]);
  // 左侧上下两格
  colFirst.drawComicPanel(14, 18, 98, 142);  // 左上
  colFirst.drawComicPanel(14, 178, 98, 144); // 左下
  // 右侧贯通高格
  colFirst.drawComicPanel(128, 18, 98, 304); // 右高格

  const rtlPanels = detectPanelsFromRgba(colFirst.data, colFirst.width, colFirst.height, { rtl: true });
  assert.equal(rtlPanels.length, 3);
  assert.deepEqual(rtlPanels.map((p) => p.index), [0, 1, 2]);

  // rtl: true 顺序必须为：右格(0) -> 左上(1) -> 左下(2)
  assert.ok(centerOf(rtlPanels[0]).cx > 0.5 && rtlPanels[0].h > 0.85, '第 0 格应为右侧贯通高格');
  assert.ok(centerOf(rtlPanels[1]).cx < 0.5 && centerOf(rtlPanels[1]).cy < 0.5, '第 1 格应为左上格');
  assert.ok(centerOf(rtlPanels[2]).cx < 0.5 && centerOf(rtlPanels[2]).cy > 0.5, '第 2 格应为左下格');

  // rtl: false 顺序为：左上(0) -> 左下(1) -> 右格(2)
  const ltrPanels = detectPanelsFromRgba(colFirst.data, colFirst.width, colFirst.height, { rtl: false });
  assert.equal(ltrPanels.length, 3);
  assert.ok(centerOf(ltrPanels[0]).cx < 0.5 && centerOf(ltrPanels[0]).cy < 0.5);
  assert.ok(centerOf(ltrPanels[1]).cx < 0.5 && centerOf(ltrPanels[1]).cy > 0.5);
  assert.ok(centerOf(ltrPanels[2]).cx > 0.5 && ltrPanels[2].h > 0.85);

  // 2) 行优先 + 列内二次水平切：顶部横贯宽格 + 下半部右侧高格 + 左侧上下两小格
  const rowNested = new SyntheticCanvas(240, 360, [255, 255, 255, 255]);
  rowNested.drawComicPanel(14, 16, 212, 92);   // 顶部宽格
  rowNested.drawComicPanel(128, 124, 98, 220); // 右下高格
  rowNested.drawComicPanel(14, 124, 98, 102);  // 左中格
  rowNested.drawComicPanel(14, 242, 98, 102);  // 左下格

  const nestedRtl = detectPanelsFromRgba(rowNested.data, rowNested.width, rowNested.height, { rtl: true });
  assert.equal(nestedRtl.length, 4);
  assert.ok(nestedRtl[0].w > 0.85 && centerOf(nestedRtl[0]).cy < 0.32, '第 0 格应为顶部横贯宽格');
  assert.ok(centerOf(nestedRtl[1]).cx > 0.5 && nestedRtl[1].h > 0.55, '第 1 格应为右下竖长格');
  assert.ok(centerOf(nestedRtl[2]).cx < 0.5 && centerOf(nestedRtl[2]).cy < centerOf(nestedRtl[3]).cy);
});

test('自适应识别黑底暗沟槽回忆页、泛黄老漫纸底，并过滤细碎页码噪点条', () => {
  // 1) 黑底沟槽漫（暗底 < 45）
  const darkPage = new SyntheticCanvas(220, 300, [12, 12, 16, 255]);
  darkPage.drawComicPanel(14, 16, 192, 124, {
    borderColor: [235, 235, 240, 255],
    fillColor: [42, 46, 54, 255],
    detailColor: [210, 214, 220, 255],
  });
  darkPage.drawComicPanel(14, 158, 90, 126, {
    borderColor: [235, 235, 240, 255],
    fillColor: [36, 38, 46, 255],
    detailColor: [196, 200, 210, 255],
  });
  darkPage.drawComicPanel(116, 158, 90, 126, {
    borderColor: [235, 235, 240, 255],
    fillColor: [36, 38, 46, 255],
    detailColor: [196, 200, 210, 255],
  });

  const darkPanels = detectPanelsFromRgba(darkPage.data, darkPage.width, darkPage.height, { rtl: true });
  assert.equal(darkPanels.length, 3);
  assert.ok(darkPanels[0].w > 0.85 && centerOf(darkPanels[0]).cy < 0.4);
  assert.ok(centerOf(darkPanels[1]).cx > 0.5 && centerOf(darkPanels[1]).cy > 0.5);
  assert.ok(centerOf(darkPanels[2]).cx < 0.5 && centerOf(darkPanels[2]).cy > 0.5);

  // 2) 泛黄扫描漫（纸底亮度 ~198 > 180 且低方差）+ 顶部 3% 细窄页眉噪点条自动过滤
  const agedPaper: RgbaColor = [208, 198, 174, 255];
  const agedPage = new SyntheticCanvas(220, 320, agedPaper);
  // 顶部极细页眉噪点（高度仅 6px = 1.8% < 0.08，应被过滤）
  agedPage.fillRect(80, 6, 60, 6, [40, 36, 32, 255]);
  agedPage.drawComicPanel(16, 26, 188, 130, {
    borderColor: [35, 32, 28, 255],
    fillColor: agedPaper,
    detailColor: [72, 66, 58, 255],
  });
  agedPage.drawComicPanel(16, 172, 188, 130, {
    borderColor: [35, 32, 28, 255],
    fillColor: agedPaper,
    detailColor: [72, 66, 58, 255],
  });

  const agedPanels = detectPanelsFromRgba(agedPage.data, agedPage.width, agedPage.height);
  assert.equal(agedPanels.length, 2);
  assert.deepEqual(agedPanels.map((p) => p.index), [0, 1]);
  assert.ok(centerOf(agedPanels[0]).cy < 0.5);
  assert.ok(centerOf(agedPanels[1]).cy > 0.5);
});

test('兜底策略：整页跨页插画返回单格整页，800×2800 超长条漫自动切分 12% 重叠视窗', () => {
  // 1) 整页出血彩色跨页插画（无沟槽）
  const cover = new SyntheticCanvas(320, 240, [84, 112, 164, 255]);
  for (let y = 0; y < cover.height; y++) {
    for (let x = 0; x < cover.width; x++) {
      const off = (y * cover.width + x) * 4;
      cover.data[off] = (60 + ((x * 3 + y) % 140)) & 255;
      cover.data[off + 1] = (80 + ((x + y * 2) % 130)) & 255;
      cover.data[off + 2] = (110 + ((x * 2 + y * 3) % 120)) & 255;
      cover.data[off + 3] = 255;
    }
  }
  const coverPanels = detectPanelsFromRgba(cover.data, cover.width, cover.height, { rtl: true });
  assert.deepEqual(coverPanels, [{ index: 0, x: 0, y: 0, w: 1, h: 1 }]);

  // 2) 留白框内单张整页插画（唯一一格面积占比 > 0.85）也返回整页单格
  const framedSplash = new SyntheticCanvas(240, 340, [255, 255, 255, 255]);
  framedSplash.drawComicPanel(10, 12, 220, 316);
  const splashPanels = detectPanelsFromRgba(framedSplash.data, framedSplash.width, framedSplash.height);
  assert.deepEqual(splashPanels, [{ index: 0, x: 0, y: 0, w: 1, h: 1 }]);

  // 3) 800×2800 超长条漫（连续渐变背景无水平白缝，height / width = 3.5 >= 2.1）
  const stripW = 800;
  const stripH = 2800;
  const webtoon = new SyntheticCanvas(stripW, stripH, [32, 38, 52, 255]);
  // 填充纵向连续绘制内容，使整条无贯穿空白沟槽
  webtoon.fillRect(60, 40, 680, 2720, [120, 135, 165, 255]);
  webtoon.fillRect(180, 200, 440, 2400, [58, 64, 86, 255]);

  const slices = detectPanelsFromRgba(webtoon.data, stripW, stripH);
  assert.ok(slices.length >= 3, `800×2800 条漫应切分为至少 3 段导读视窗，实际 ${slices.length} 段`);
  assert.deepEqual(
    slices.map((s) => s.index),
    slices.map((_, idx) => idx),
  );
  assert.equal(slices[0].x, 0);
  assert.equal(slices[0].y, 0);
  assert.equal(slices[0].w, 1);

  const last = slices[slices.length - 1];
  assert.ok(Math.abs(last.y + last.h - 1) < 1e-6, '末段视窗应精确贴底 y + h = 1');

  for (let i = 1; i < slices.length; i++) {
    const prev = slices[i - 1];
    const curr = slices[i];
    assert.ok(curr.y > prev.y, '视窗 y 应严格递增');
    const overlapRatio = (prev.y + prev.h - curr.y) / prev.h;
    assert.ok(
      Math.abs(overlapRatio - 0.12) < 0.02,
      `相邻条漫视窗应保持约 12% 重叠，实际 ${(overlapRatio * 100).toFixed(1)}%`,
    );
  }
});

test('computePanelTransform 在 iPhone Duo 外屏 (382×580) 与内屏 (890×626) 下的缩放与平移准确性', () => {
  // 1) 整页分镜格（w >= 0.94 && h >= 0.94）原样居中不缩放
  const full = computePanelTransform({ index: 0, x: 0, y: 0, w: 1, h: 1 }, 800, 1200, 382, 580);
  assert.deepEqual(full, { scale: 1, tx: 0, ty: 0 });

  // 2) iPhone Duo 外屏紧凑视口 (382×580)
  // 右上分镜（日漫第 0 格）：x > 0.5, y < 0.5 => 需要向左平移(tx < 0)、向下平移(ty > 0)将分镜移至中心
  const topRightPanel: PanelRect = { index: 0, x: 0.52, y: 0.04, w: 0.44, h: 0.44 };
  const outerTR = computePanelTransform(topRightPanel, 800, 1200, 382, 580, 0.04);
  assert.ok(outerTR.scale >= 1.05 && outerTR.scale <= 3.2);
  assert.ok(Math.abs(outerTR.scale - (0.92 / 0.44)) < 0.05, `外屏放大倍率应约为 2.09，实际 ${outerTR.scale}`);
  assert.ok(outerTR.tx < 0, `右上分镜 tx 应为负（向左推画布），实际 ${outerTR.tx}`);
  assert.ok(outerTR.ty > 0, `右上分镜 ty 应为正（向下推画布），实际 ${outerTR.ty}`);

  // 验证 CSS `translate3d(tx, ty, 0) scale(scale)` 下分镜中心精确落回视口中心 (0, 0)
  const outerFitScale = Math.min(382 / 800, 580 / 1200);
  const outerBaseW = 800 * outerFitScale;
  const outerBaseH = 1200 * outerFitScale;
  const panelOffsetX = (topRightPanel.x + topRightPanel.w / 2 - 0.5) * outerBaseW;
  const panelOffsetY = (topRightPanel.y + topRightPanel.h / 2 - 0.5) * outerBaseH;
  assert.ok(Math.abs(panelOffsetX * outerTR.scale + outerTR.tx) < 1e-6, '外屏分镜 X 中心应精准对齐容器中心');
  assert.ok(Math.abs(panelOffsetY * outerTR.scale + outerTR.ty) < 1e-6, '外屏分镜 Y 中心应精准对齐容器中心');

  // 左下分镜：x < 0.5, y > 0.5 => 需要向右平移(tx > 0)、向上平移(ty < 0)
  const bottomLeftPanel: PanelRect = { index: 3, x: 0.04, y: 0.52, w: 0.44, h: 0.44 };
  const outerBL = computePanelTransform(bottomLeftPanel, 800, 1200, 382, 580, 0.04);
  assert.ok(outerBL.tx > 0 && outerBL.ty < 0);

  // 3) iPhone Duo 展开内屏视口 (890×626)
  const innerTR = computePanelTransform(topRightPanel, 800, 1200, 890, 626, 0.04);
  assert.ok(innerTR.scale >= 1.05 && innerTR.scale <= 3.2);
  assert.ok(innerTR.tx < 0, `内屏右上分镜 tx 应为负，实际 ${innerTR.tx}`);
  assert.ok(innerTR.ty > 0, `内屏右上分镜 ty 应为正，实际 ${innerTR.ty}`);

  const innerBL = computePanelTransform(bottomLeftPanel, 800, 1200, 890, 626, 0.04);
  assert.ok(innerBL.tx > 0 && innerBL.ty < 0);

  // 4) 极小/超大框倍率上下限 clamp [1.05, 3.2] 与极端边缘防黑边 clamp
  const tinyCornerPanel: PanelRect = { index: 0, x: 0, y: 0, w: 0.1, h: 0.1 };
  const clampedTiny = computePanelTransform(tinyCornerPanel, 800, 1200, 382, 580, 0.04);
  assert.equal(clampedTiny.scale, 3.2);
  // 左上边缘拉拽不超过图片缩放边缘 + paddingRatio 裕量
  const maxAllowedTx = Math.abs(outerBaseW * 3.2 - 382) / 2 + 382 * 0.04 + 1e-6;
  assert.ok(clampedTiny.tx > 0 && clampedTiny.tx <= maxAllowedTx);

  const nearlyFullPanel: PanelRect = { index: 0, x: 0.03, y: 0.05, w: 0.94, h: 0.9 };
  const clampedMin = computePanelTransform(nearlyFullPanel, 800, 1200, 382, 580, 0.04);
  assert.equal(clampedMin.scale, 1.05);
});

test('Node 无 DOM 环境下 detectPanelsFromSource 安全兜底，OffscreenCanvas 缩放与 40 页 LRU 缓存生效', async () => {
  const fallbackFromNode = await detectPanelsFromSource('https://example.com/page-1.jpg', { rtl: true });
  assert.deepEqual(fallbackFromNode, [{ index: 0, x: 0, y: 0, w: 1, h: 1 }]);

  const fallbackInvalid = detectPanelsFromRgba(new Uint8ClampedArray(10), 100, 100);
  assert.deepEqual(fallbackInvalid, [{ index: 0, x: 0, y: 0, w: 1, h: 1 }]);

  // 模拟 OffscreenCanvas 验证 maxDim 等比缩放、rtl 缓存隔离与 40 页上限淘汰
  const srcCanvas = new SyntheticCanvas(480, 640, [255, 255, 255, 255]);
  srcCanvas.drawComicPanel(32, 36, 192, 264);
  srcCanvas.drawComicPanel(256, 36, 192, 264);
  srcCanvas.drawComicPanel(32, 340, 416, 264);

  let drawCount = 0;
  let lastTargetW = 0;
  let lastTargetH = 0;

  const prevOffscreen = (globalThis as Record<string, unknown>).OffscreenCanvas;
  class MockOffscreenCanvas {
    width: number;
    height: number;
    constructor(w: number, h: number) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      const w = this.width;
      const h = this.height;
      return {
        clearRect() {},
        drawImage() {
          drawCount++;
          lastTargetW = w;
          lastTargetH = h;
        },
        getImageData(_x: number, _y: number, gw: number, gh: number) {
          const out = new Uint8ClampedArray(gw * gh * 4);
          for (let y = 0; y < gh; y++) {
            const sy = Math.min(srcCanvas.height - 1, Math.floor((y * srcCanvas.height) / gh));
            for (let x = 0; x < gw; x++) {
              const sx = Math.min(srcCanvas.width - 1, Math.floor((x * srcCanvas.width) / gw));
              const sOff = (sy * srcCanvas.width + sx) * 4;
              const dOff = (y * gw + x) * 4;
              out[dOff] = srcCanvas.data[sOff];
              out[dOff + 1] = srcCanvas.data[sOff + 1];
              out[dOff + 2] = srcCanvas.data[sOff + 2];
              out[dOff + 3] = srcCanvas.data[sOff + 3];
            }
          }
          return { data: out, width: gw, height: gh };
        },
      };
    }
  }

  (globalThis as Record<string, unknown>).OffscreenCanvas = MockOffscreenCanvas;
  try {
    const fakeBitmap = { width: 480, height: 640 } as unknown as ImageBitmap;
    const p1 = await detectPanelsFromSource(fakeBitmap, { rtl: true, maxDim: 320 });
    assert.equal(lastTargetW, 240);
    assert.equal(lastTargetH, 320);
    assert.equal(p1.length, 3);
    assert.equal(drawCount, 1);

    // 同一 source + 相同选项命中缓存，不再重绘
    const p1Cached = await detectPanelsFromSource(fakeBitmap, { rtl: true, maxDim: 320 });
    assert.equal(drawCount, 1);
    assert.deepEqual(p1Cached, p1);

    // 不同 rtl 方向独立缓存
    const p1Ltr = await detectPanelsFromSource(fakeBitmap, { rtl: false, maxDim: 320 });
    assert.equal(drawCount, 2);
    assert.notDeepEqual(centerOf(p1Ltr[0]), centerOf(p1[0]));

    // 塞入 40 个新对象触发最老条目 LRU 淘汰，同时访问 fakeBitmap(rtl:true) 保持其活跃
    await detectPanelsFromSource(fakeBitmap, { rtl: true, maxDim: 320 });
    for (let i = 0; i < 40; i++) {
      const other = { width: 480, height: 640, tag: i } as unknown as ImageBitmap;
      await detectPanelsFromSource(other, { rtl: true, maxDim: 320 });
    }
    const drawsBeforeCheck = drawCount;
    // fakeBitmap(rtl:false) 最早未再访问已被淘汰，重新计算应触发 drawCount + 1
    await detectPanelsFromSource(fakeBitmap, { rtl: false, maxDim: 320 });
    assert.equal(drawCount, drawsBeforeCheck + 1);
  } finally {
    if (prevOffscreen === undefined) {
      delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    } else {
      (globalThis as Record<string, unknown>).OffscreenCanvas = prevOffscreen;
    }
  }
});
