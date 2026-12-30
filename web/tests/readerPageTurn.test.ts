import test from 'node:test';
import assert from 'node:assert/strict';
import { computeHorizontalTurn, pageFold } from '../src/components/reading/pageTurn.js';
import { BUILTIN_FONTS } from '../src/lib/readerFonts.js';
import {
  DEFAULT_NOVEL_TYPOGRAPHY, matchNovelPreset, normalizePrefs, NOVEL_TYPOGRAPHY_PRESETS,
  readerMotionReduced, readerScrollBehavior,
} from '../src/components/reading/readerPrefs.js';

test('墨水屏禁用翻页动画，滚动翻页和搜索定位即时完成', () => {
  assert.equal(readerMotionReduced('eink'), true);
  assert.equal(readerScrollBehavior('eink'), 'instant');
  assert.equal(readerMotionReduced('night'), false);
  assert.equal(readerScrollBehavior('paper'), 'smooth');
});

function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} ≠ ${expected}`);
}

test('卷页起点贴外缘，合上后单页完全退出、双页准确落在中缝', () => {
  for (const direction of [1, -1] as const) {
    const edge = direction === 1 ? 890 : 0;
    const start = pageFold(890, 626, direction, true, 0, .8);
    close(start.top, edge);
    close(start.bottom, edge);
    const single = pageFold(890, 626, direction, false, 1, -.8);
    close(single.x, 890 - edge);
    const spread = pageFold(890, 626, direction, true, 1, .8);
    close(spread.top, 445);
    close(spread.bottom, 445);
    const [a, , , , e] = spread.matrix;
    close(a * edge + e, 890 - edge);
  }
});

test('不同尺寸下折痕固定，翻起的纸页不撕裂，反向翻页左右镜像', () => {
  for (const [width, height] of [[382, 580], [890, 626], [1280, 720]]) {
    for (const spread of [true, false]) for (const tilt of [-1, 0, 1]) for (const p of [.02, .25, .5, .8, .98]) {
      const right = pageFold(width, height, 1, spread, p, tilt);
      const left = pageFold(width, height, -1, spread, p, tilt);
      close(right.top + left.top, width);
      close(right.bottom + left.bottom, width);
      for (const [x, y] of [[right.top, 0], [right.bottom, height]]) {
        assert.ok(x >= (spread ? width / 2 : 0) && x <= width);
        const [a, b, c, d, e, f] = right.matrix;
        close(a * x + c * y + e, x);
        close(b * x + d * y + f, y);
      }
    }
  }
});

test('仿真翻页默认开启，不覆盖既有阅读偏好，并支持全部横向滚动/翻页模式', () => {
  assert.equal(normalizePrefs({}).novelMode, 'flip');
  assert.equal(normalizePrefs({}).comicFlip, true);
  assert.equal(normalizePrefs({}).comicTurn, 'curl');
  for (const novelMode of ['slide', 'cover', 'none', 'scroll', 'flip'] as const) {
    const settings = normalizePrefs({ novelMode, comicFlip: false });
    assert.equal(settings.novelMode, novelMode);
    assert.equal(settings.comicFlip, false);
    assert.equal(settings.comicTurn, 'none');
  }
  for (const comicTurn of ['curl', 'ribbon', 'slide', 'cover', 'depth', 'book3d', 'fade', 'none'] as const) {
    const settings = normalizePrefs({ comicTurn });
    assert.equal(settings.comicTurn, comicTurn);
    assert.equal(settings.comicFlip, comicTurn === 'curl');
  }
});

test('横向平移、覆盖、景深、3D 折页与柔光叠化在正反向及日漫 RTL 下几何对称且起止精确', () => {
  const width = 900;

  // 1) slide: 起止精确，始终保持固定沟槽间距，反向镜像
  const slideStart = computeHorizontalTurn('slide', width, 1, true, false, false, true, 0);
  const slideMid = computeHorizontalTurn('slide', width, 1, true, false, false, true, 0.5);
  const slideEnd = computeHorizontalTurn('slide', width, 1, true, false, false, true, 1);
  close(slideStart.frontX, 0);
  close(slideStart.nextX, width + 18);
  close(slideMid.nextX - slideMid.frontX, width + 18);
  close(slideEnd.frontX, -(width + 18));
  close(slideEnd.nextX, 0);
  const slideRtl = computeHorizontalTurn('slide', width, -1, true, true, false, true, 0.5);
  close(slideRtl.frontX, -slideMid.frontX);
  close(slideRtl.nextX, -slideMid.nextX);

  // 2) cover: 前进揭开底层，后退由外缘覆盖滑入
  const coverFwd = computeHorizontalTurn('cover', width, 1, true, false, false, true, 0.5);
  assert.equal(coverFwd.topLayer, 'front');
  close(coverFwd.frontX, -width / 2);
  close(coverFwd.nextX, 0);
  close(coverFwd.shadowOpacity, 1);
  const coverBack = computeHorizontalTurn('cover', width, -1, false, false, false, true, 0.5);
  assert.equal(coverBack.topLayer, 'next');
  close(coverBack.frontX, 0);
  close(coverBack.nextX, -width / 2);
  const coverBackEnd = computeHorizontalTurn('cover', width, -1, false, false, false, true, 1);
  close(coverBackEnd.nextX, 0);
  close(coverBackEnd.shadowOpacity, 0);

  // 3) depth: 前进时下层从 0.92 缩放并提亮至 1.0，后退时当前页退后
  const depthStart = computeHorizontalTurn('depth', width, 1, true, false, false, true, 0);
  const depthEnd = computeHorizontalTurn('depth', width, 1, true, false, false, true, 1);
  close(depthStart.nextScale, 0.92);
  close(depthEnd.nextScale, 1);
  assert.ok(depthStart.scrimOpacity > 0 && depthEnd.scrimOpacity === 0);
  const depthBackEnd = computeHorizontalTurn('depth', width, -1, false, false, false, true, 1);
  assert.equal(depthBackEnd.topLayer, 'next');
  close(depthBackEnd.frontScale, 0.92);
  close(depthBackEnd.nextX, 0);

  // 4) book3d: 双页绕中缝 0°->∓90° 切换 ±90°->0°，单页绕装订边朝读者方向抬起
  const b3dSpreadFirst = computeHorizontalTurn('book3d', width, 1, true, false, true, true, 0.25);
  const b3dSpreadSecond = computeHorizontalTurn('book3d', width, 1, true, false, true, true, 0.75);
  assert.equal(b3dSpreadFirst.book3dMode, 'spread');
  assert.equal(b3dSpreadFirst.book3dHalf, 'first');
  close(b3dSpreadFirst.book3dAngle!, -45);
  assert.equal(b3dSpreadSecond.book3dHalf, 'second');
  close(b3dSpreadSecond.book3dAngle!, 45);
  const b3dSingleLtr = computeHorizontalTurn('book3d', width, 1, true, false, false, true, 0.5);
  const b3dSingleRtl = computeHorizontalTurn('book3d', width, -1, true, true, false, true, 0.5);
  assert.equal(b3dSingleLtr.book3dHinge, '0% 50%');
  assert.equal(b3dSingleRtl.book3dHinge, '100% 50%');
  close(b3dSingleLtr.book3dAngle!, -52.5);
  close(b3dSingleRtl.book3dAngle!, 52.5);

  // 5) fade: 柔光叠化无横向位移，起止透明度精确
  const fadeStart = computeHorizontalTurn('fade', width, 1, true, false, false, true, 0);
  const fadeEnd = computeHorizontalTurn('fade', width, 1, true, false, false, true, 1);
  close(fadeStart.frontOpacity, 1);
  close(fadeEnd.frontOpacity, 0);
  close(fadeStart.frontX, 0);
  close(fadeEnd.nextScale, 1);
});

test('小说排版预设、字号/行距扩展范围、边距档位及国内可访问字体列表有效', () => {
  assert.ok(BUILTIN_FONTS.length >= 7);
  for (const font of BUILTIN_FONTS) {
    assert.ok(!font.stylesheet?.includes('fonts.googleapis.com'));
    assert.ok(!font.stylesheet?.includes('cdn.jsdelivr.net'));
  }

  for (const preset of NOVEL_TYPOGRAPHY_PRESETS) {
    const applied = normalizePrefs(preset.patch);
    assert.equal(matchNovelPreset(applied), preset.id);
  }
  assert.equal(matchNovelPreset(normalizePrefs(DEFAULT_NOVEL_TYPOGRAPHY)), 'standard');
  assert.equal(matchNovelPreset(normalizePrefs({ size: 23, spacing: 2.05 })), null);

  const extremeLow = normalizePrefs({ size: 8, spacing: 0.9, paragraphSpacing: 0, letterSpacing: -1, margin: 'xsmall', pageWidth: 20, columns: '3', titleCenter: true });
  assert.equal(extremeLow.size, 12);
  assert.equal(extremeLow.spacing, 1.25);
  assert.equal(extremeLow.paragraphSpacing, 0.1);
  assert.equal(extremeLow.letterSpacing, 0);
  assert.equal(extremeLow.margin, 'xsmall');
  assert.equal(extremeLow.pageWidth, 50);
  assert.equal(extremeLow.columns, '3');
  assert.equal(extremeLow.titleCenter, true);

  const extremeHigh = normalizePrefs({ size: 60, spacing: 4, paragraphSpacing: 5, letterSpacing: 1, margin: 'invalid' as never, pageWidth: 150, columns: '9' as never });
  assert.equal(extremeHigh.size, 40);
  assert.equal(extremeHigh.spacing, 2.8);
  assert.equal(extremeHigh.paragraphSpacing, 2.4);
  assert.equal(extremeHigh.letterSpacing, 0.2);
  assert.equal(extremeHigh.margin, 'medium');
  assert.equal(extremeHigh.pageWidth, 100);
  assert.equal(extremeHigh.columns, 'auto');
  assert.equal(normalizePrefs({ pageWidth: 0 }).pageWidth, 0);
  assert.equal(normalizePrefs({}).allowTextSelect, false);
  assert.equal(normalizePrefs({ allowTextSelect: true }).allowTextSelect, true);
  assert.equal(normalizePrefs({ allowTextSelect: 'yes' as never }).allowTextSelect, false);
});
