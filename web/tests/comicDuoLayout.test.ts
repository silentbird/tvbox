import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildComicSpreads,
  COMIC_TURN_MODES,
  detectDuoPosture,
  findNearestRibbonSpreadIndex,
  findSpreadIndexForPage,
  getComicTurnMeta,
  isHorizontalRibbon,
  isWideComicPage,
  nextComicTurnMode,
  orderRibbonSpreads,
  preservePageAcrossPosture,
  readBrowserSegments,
  resolveEffectiveComicMode,
  resolveSpreadTurnPage,
  ribbonScrollLeftForRatio,
  ribbonScrollRatio,
} from '../src/lib/comicDuoLayout.js';
import { DEFAULT_PREFS, normalizePrefs } from '../src/components/reading/readerPrefs.js';

test('readBrowserSegments 在 Node/SSR 安全返回 null，并兼容 viewport 与 visualViewport.segments', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    delete (globalThis as { window?: unknown }).window;
    assert.equal(readBrowserSegments(), null);

    (globalThis as { window?: unknown }).window = {
      viewport: {
        segments: [
          { x: 0, y: 0, width: 438, height: 626, top: 0, left: 0 },
          { x: 452, y: 0, width: 438, height: 626, top: 0, left: 452 },
        ],
      },
    };
    assert.deepEqual(readBrowserSegments(), [
      { x: 0, y: 0, width: 438, height: 626 },
      { x: 452, y: 0, width: 438, height: 626 },
    ]);

    (globalThis as { window?: unknown }).window = {
      viewport: { segments: [] },
      visualViewport: {
        segments: [{ x: 0, y: 0, width: 382, height: 580 }],
      },
    };
    assert.deepEqual(readBrowserSegments(), [{ x: 0, y: 0, width: 382, height: 580 }]);

    (globalThis as { window?: unknown }).window = {
      viewport: { segments: [{ bad: true }] },
    };
    assert.equal(readBrowserSegments(), null);
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('detectDuoPosture 精准识别硬件双屏段、iPhone Duo 外屏紧凑态、展开内屏书本态、平板横屏、桌面与手机竖屏', () => {
  // 1) 硬件双视口分段（含物理折痕间距）
  const dualSeg = detectDuoPosture(890, 626, [
    { x: 0, y: 0, width: 435, height: 626 },
    { x: 455, y: 0, width: 435, height: 626 },
  ]);
  assert.deepEqual(dualSeg, {
    kind: 'inner-book',
    width: 890,
    height: 626,
    isDualSegment: true,
    creaseX: 435,
    creaseWidth: 20,
    canSpread: true,
    isOuterCompact: false,
  });

  // 2) iPhone Duo 外屏紧凑视口：Safari 侧边栏视口 382×580 与物理点 466×678
  const outerSafari = detectDuoPosture(382, 580);
  assert.equal(outerSafari.kind, 'outer-compact');
  assert.equal(outerSafari.canSpread, false);
  assert.equal(outerSafari.isOuterCompact, true);
  assert.equal(outerSafari.creaseX, null);
  assert.equal(outerSafari.creaseWidth, 0);

  const outerPoints = detectDuoPosture(466, 678);
  assert.equal(outerPoints.kind, 'outer-compact');
  assert.equal(outerPoints.canSpread, false);
  assert.equal(outerPoints.isOuterCompact, true);

  // 窄屏 < 400 同样视作紧凑单页态
  const narrowPhone = detectDuoPosture(390, 844);
  assert.equal(narrowPhone.kind, 'outer-compact');
  assert.equal(narrowPhone.canSpread, false);

  // 3) iPhone Duo 展开内屏书本态（890×626，无 segments 时结合 postureType 推断中缝）
  const innerContinuous = detectDuoPosture(890, 626, null, 'continuous');
  assert.deepEqual(innerContinuous, {
    kind: 'inner-book',
    width: 890,
    height: 626,
    isDualSegment: false,
    creaseX: 445,
    creaseWidth: 0,
    canSpread: true,
    isOuterCompact: false,
  });

  const innerFolded = detectDuoPosture(890, 626, null, 'folded');
  assert.equal(innerFolded.kind, 'inner-book');
  assert.equal(innerFolded.isDualSegment, true);
  assert.equal(innerFolded.creaseX, 445);
  assert.equal(innerFolded.canSpread, true);

  // 4) 平板横屏 / 手机横屏（h < 480 或 w > 1024）与桌面大屏
  const phoneLandscape = detectDuoPosture(844, 390);
  assert.equal(phoneLandscape.kind, 'tablet-landscape');
  assert.equal(phoneLandscape.canSpread, true);
  assert.equal(phoneLandscape.creaseX, null);

  const tabletLandscape = detectDuoPosture(1100, 820);
  assert.equal(tabletLandscape.kind, 'tablet-landscape');
  assert.equal(tabletLandscape.canSpread, true);

  const desktop = detectDuoPosture(1440, 900);
  assert.equal(desktop.kind, 'desktop');
  assert.equal(desktop.canSpread, true);

  // 5) 常规大屏手机竖屏与平板竖屏
  const proMaxPortrait = detectDuoPosture(430, 932);
  assert.equal(proMaxPortrait.kind, 'mobile-portrait');
  assert.equal(proMaxPortrait.canSpread, false);
  assert.equal(proMaxPortrait.isOuterCompact, false);

  const ipadPortrait = detectDuoPosture(768, 1024);
  assert.equal(ipadPortrait.kind, 'mobile-portrait');
  assert.equal(ipadPortrait.canSpread, false);
});

test('resolveEffectiveComicMode 支持 auto 内外屏自适应与 spread 折叠自动降级（含外屏自动分镜）', () => {
  const outer = detectDuoPosture(382, 580);
  const inner = detectDuoPosture(890, 626);
  const portrait = detectDuoPosture(430, 932);

  assert.equal(resolveEffectiveComicMode('auto', inner, false), 'spread');
  assert.equal(resolveEffectiveComicMode('auto', inner, true), 'spread');
  assert.equal(resolveEffectiveComicMode('auto', outer, false), 'page');
  assert.equal(resolveEffectiveComicMode('auto', outer, true), 'panel');
  assert.equal(resolveEffectiveComicMode('auto', portrait, true), 'panel');

  // 合上 iPhone Duo 时，原本手动选择的 spread 自动降级为 page 或 panel
  assert.equal(resolveEffectiveComicMode('spread', inner, false), 'spread');
  assert.equal(resolveEffectiveComicMode('spread', outer, false), 'page');
  assert.equal(resolveEffectiveComicMode('spread', outer, true), 'panel');

  // 历史垂直条漫偏好不再上下滑动，回退为非垂直的自适应版式；单页 / 分镜原样保留
  assert.equal(resolveEffectiveComicMode('scroll', inner, true), 'spread');
  assert.equal(resolveEffectiveComicMode('scroll', outer, false), 'page');
  assert.equal(resolveEffectiveComicMode('scroll', outer, true), 'panel');
  assert.equal(resolveEffectiveComicMode('page', inner, true), 'page');
  assert.equal(resolveEffectiveComicMode('panel', inner, false), 'panel');
});

test('横向连滚辅助函数正确处理国漫 LTR 与日漫 RTL 排布、比例映射与居中页定位', () => {
  assert.equal(COMIC_TURN_MODES.length, 8);
  assert.equal(getComicTurnMeta('ribbon').label, '横向连滚');
  assert.equal(nextComicTurnMode('curl'), 'ribbon');
  assert.equal(nextComicTurnMode('none'), 'curl');

  assert.equal(isHorizontalRibbon(true, 'page', 'ribbon'), true);
  assert.equal(isHorizontalRibbon(true, 'spread', 'ribbon'), true);
  assert.equal(isHorizontalRibbon(true, 'panel', 'ribbon'), false);
  assert.equal(isHorizontalRibbon(true, 'page', 'slide'), false);
  assert.equal(isHorizontalRibbon(false, 'page', 'ribbon'), false);

  assert.deepEqual(orderRibbonSpreads([0, 1, 2, 3], false), [0, 1, 2, 3]);
  assert.deepEqual(orderRibbonSpreads([0, 1, 2, 3], true), [3, 2, 1, 0]);

  // LTR 与 RTL 滚动进度互逆且可精确往返
  assert.equal(ribbonScrollRatio(0, 1000, false), 0);
  assert.equal(ribbonScrollRatio(250, 1000, false), 0.25);
  assert.equal(ribbonScrollRatio(1000, 1000, false), 1);
  assert.equal(ribbonScrollRatio(1000, 1000, true), 0);
  assert.equal(ribbonScrollRatio(750, 1000, true), 0.25);
  assert.equal(ribbonScrollRatio(0, 1000, true), 1);
  assert.equal(ribbonScrollRatio(50, 0, true), 0);

  for (const rtl of [false, true]) {
    for (const r of [0, 0.2, 0.5, 0.85, 1]) {
      const left = ribbonScrollLeftForRatio(r, 1200, rtl);
      assert.ok(Math.abs(ribbonScrollRatio(left, 1200, rtl) - r) < 1e-9);
    }
  }

  // 居中页定位兼容 LTR 与 RTL 的任意 DOM 顺序
  const centers = [
    { spreadIndex: 2, centerX: 300 },
    { spreadIndex: 1, centerX: 900 },
    { spreadIndex: 0, centerX: 1500 },
  ];
  assert.equal(findNearestRibbonSpreadIndex(centers, 1480), 0);
  assert.equal(findNearestRibbonSpreadIndex(centers, 880), 1);
  assert.equal(findNearestRibbonSpreadIndex(centers, 200), 2);
  assert.equal(findNearestRibbonSpreadIndex([], 500), -1);
});

test('buildComicSpreads 处理封面单页、宽幅跨页大图独占且后续不发生错页，以及离线归档可用性检查', () => {
  assert.equal(isWideComicPage(undefined), false);
  assert.equal(isWideComicPage(Number.NaN), false);
  assert.equal(isWideComicPage(0.71), false);
  assert.equal(isWideComicPage(1.11), false);
  assert.equal(isWideComicPage(1.12), true);
  assert.equal(isWideComicPage(1.42), true);

  assert.deepEqual(buildComicSpreads(0, 2, 0), []);
  assert.deepEqual(buildComicSpreads(-3, 1, 1), []);

  // step = 1：逐页独立
  const single = buildComicSpreads(3, 1, 1, { 1: 1.4 });
  assert.deepEqual(
    single.map(s => ({ pages: s.pages, isWide: s.isWide, isSoloCover: s.isSoloCover })),
    [
      { pages: [0], isWide: false, isSoloCover: false },
      { pages: [1], isWide: true, isSoloCover: false },
      { pages: [2], isWide: false, isSoloCover: false },
    ],
  );

  // step = 2, spreadOffset = 1：封面 [0] 独立 -> [1,2] -> 第 3 页因第 4 页是宽幅跨页图而独立 [3] -> 宽幅跨页图 [4] 独占 -> [5,6] 恢复双页配对 -> 末页 [7]
  const mangaSpreads = buildComicSpreads(8, 2, 1, {
    0: 0.7,
    1: 0.7,
    2: 0.7,
    3: 0.7,
    4: 1.41, // 跨页大图
    5: 0.7,
    6: 0.7,
    7: 0.7,
  });
  assert.deepEqual(
    mangaSpreads.map(s => ({
      index: s.index,
      pages: s.pages,
      start: s.start,
      end: s.end,
      isWide: s.isWide,
      isSoloCover: s.isSoloCover,
    })),
    [
      { index: 0, pages: [0], start: 0, end: 0, isWide: false, isSoloCover: true },
      { index: 1, pages: [1, 2], start: 1, end: 2, isWide: false, isSoloCover: false },
      { index: 2, pages: [3], start: 3, end: 3, isWide: false, isSoloCover: false },
      { index: 3, pages: [4], start: 4, end: 4, isWide: true, isSoloCover: false },
      { index: 4, pages: [5, 6], start: 5, end: 6, isWide: false, isSoloCover: false },
      { index: 5, pages: [7], start: 7, end: 7, isWide: false, isSoloCover: false },
    ],
  );

  // 离线 CBZ/ZIP 归档：未缓存的页不参与跨页合并，且不吞并相邻已缓存页
  const offlineSpreads = buildComicSpreads(6, 2, 0, undefined, p => p !== 3);
  assert.deepEqual(offlineSpreads.map(s => s.pages), [[0, 1], [2], [3], [4, 5]]);
});

test('findSpreadIndexForPage、resolveSpreadTurnPage 与 preservePageAcrossPosture 保证翻页切章与折叠零跳页', () => {
  assert.equal(findSpreadIndexForPage([], 0), -1);
  assert.equal(resolveSpreadTurnPage([], 0, 1), null);
  assert.equal(preservePageAcrossPosture([], 5), 5);

  // [0] (cover), [1, 2], [3] (pre-wide), [4] (wide), [5, 6]
  const innerSpreads = buildComicSpreads(7, 2, 1, { 4: 1.38 });
  const outerSpreads = buildComicSpreads(7, 1, 1, { 4: 1.38 });

  assert.equal(findSpreadIndexForPage(innerSpreads, 0), 0);
  assert.equal(findSpreadIndexForPage(innerSpreads, 1), 1);
  assert.equal(findSpreadIndexForPage(innerSpreads, 2), 1);
  assert.equal(findSpreadIndexForPage(innerSpreads, 4), 3);
  assert.equal(findSpreadIndexForPage(innerSpreads, 6), 4);
  assert.equal(findSpreadIndexForPage(innerSpreads, 99), 4);

  // 首尾边界返回 null 触发切章；对页内部任意页翻页均跳至相邻 spread 起始页
  assert.equal(resolveSpreadTurnPage(innerSpreads, 0, -1), null);
  assert.equal(resolveSpreadTurnPage(innerSpreads, 0, 1), 1);
  assert.equal(resolveSpreadTurnPage(innerSpreads, 1, 1), 3);
  assert.equal(resolveSpreadTurnPage(innerSpreads, 2, 1), 3);
  assert.equal(resolveSpreadTurnPage(innerSpreads, 3, -1), 1);
  assert.equal(resolveSpreadTurnPage(innerSpreads, 4, 1), 5);
  // [5, 6] 已是最后一组对页，即便当前记录在 5，继续向后翻也应返回 null 切下一话
  assert.equal(resolveSpreadTurnPage(innerSpreads, 5, 1), null);
  assert.equal(resolveSpreadTurnPage(innerSpreads, 6, 1), null);

  // 外屏读到第 2 页 -> 展开内屏锁定在 [1, 2] 起始页 1；再合上外屏仍锚定无跳变
  const unfoldedStart = preservePageAcrossPosture(innerSpreads, 2);
  assert.equal(unfoldedStart, 1);
  assert.equal(preservePageAcrossPosture(outerSpreads, 2), 2);
  assert.equal(preservePageAcrossPosture(outerSpreads, unfoldedStart), 1);

  // 切换 spreadOffset (0 <-> 1) 时锁定含当前页的 spread 起始页
  const noCoverOffsetSpreads = buildComicSpreads(7, 2, 0, { 4: 1.38 }); // [0,1], [2,3], [4], [5,6]
  assert.equal(preservePageAcrossPosture(noCoverOffsetSpreads, 2), 2);
  assert.equal(preservePageAcrossPosture(innerSpreads, 2), 1);
});

test('DEFAULT_PREFS 与 normalizePrefs 补齐漫画专属默认值、迁移旧条漫/仿真开关并校验非法枚举回退', () => {
  assert.equal(DEFAULT_PREFS.comicMode, 'auto');
  assert.equal(DEFAULT_PREFS.comicTurn, 'curl');
  assert.equal(DEFAULT_PREFS.comicFilter, 'none');
  assert.equal(DEFAULT_PREFS.comicBg, 'night');
  assert.equal(DEFAULT_PREFS.comicSpine, 'book');
  assert.equal(DEFAULT_PREFS.outerAutoPanel, false);
  assert.equal(DEFAULT_PREFS.showFilmstrip, true);

  const valid = normalizePrefs({
    comicMode: 'panel',
    comicTurn: 'book3d',
    comicFilter: 'bleach',
    comicBg: 'paper',
    comicSpine: 'crease',
    outerAutoPanel: true,
    showFilmstrip: false,
  });
  assert.equal(valid.comicMode, 'panel');
  assert.equal(valid.comicTurn, 'book3d');
  assert.equal(valid.comicFlip, false);
  assert.equal(valid.comicFilter, 'bleach');
  assert.equal(valid.comicBg, 'paper');
  assert.equal(valid.comicSpine, 'crease');
  assert.equal(valid.outerAutoPanel, true);
  assert.equal(valid.showFilmstrip, false);

  // 历史垂直 scroll 偏好自动迁移至横向连滚（ribbon）+ 自适应版式
  const migratedVertical = normalizePrefs({ comicMode: 'scroll' });
  assert.equal(migratedVertical.comicMode, 'auto');
  assert.equal(migratedVertical.comicTurn, 'ribbon');
  assert.equal(migratedVertical.comicFlip, false);

  // 历史 comicFlip 布尔开关向后兼容
  assert.equal(normalizePrefs({ comicFlip: false }).comicTurn, 'none');
  assert.equal(normalizePrefs({ comicFlip: true }).comicTurn, 'curl');

  const corrupted = normalizePrefs({
    comicMode: 'unknown' as never,
    comicTurn: 'vertical-scroll' as never,
    comicFilter: 'hdr' as never,
    comicBg: 'blue' as never,
    comicSpine: 'spiral' as never,
    outerAutoPanel: 'yes' as never,
    showFilmstrip: 0 as never,
  });
  assert.equal(corrupted.comicMode, 'auto');
  assert.equal(corrupted.comicTurn, 'curl');
  assert.equal(corrupted.comicFlip, true);
  assert.equal(corrupted.comicFilter, 'none');
  assert.equal(corrupted.comicBg, 'night');
  assert.equal(corrupted.comicSpine, 'book');
  assert.equal(corrupted.outerAutoPanel, false);
  assert.equal(corrupted.showFilmstrip, true);
});
