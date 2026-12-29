import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDragTurn, computeNovelContainerWidth, firstPage, marginMetrics, pageOffset, pushJumpHistory, readerToolbar,
  resolveColumnCount, resolveTapAction, readerPreloadTarget, shouldUseTwoColumns, swipeStep,
} from '../src/lib/readerLayout.js';

test('翻页时收起工具栏，松手取消还原，翻页确认后留在原排版并可从中央唤回', () => {
  const drag = readerToolbar('visible', 'drag');
  assert.equal(drag, 'turning');
  assert.equal(readerToolbar(drag, 'cancel'), 'visible');
  const turned = readerToolbar(drag, 'turn');
  assert.equal(turned, 'hidden');
  assert.equal(readerToolbar('visible', 'turn'), turned);
  assert.equal(readerToolbar(readerToolbar(turned, 'drag'), 'cancel'), turned);
  assert.equal(readerToolbar(turned, 'toggle'), 'visible');
  assert.equal(readerToolbar('visible', 'toggle'), 'hidden');
  assert.equal(readerToolbar(turned, 'show'), 'visible');
  assert.equal(readerToolbar('immersive', 'turn'), 'immersive');
  assert.equal(readerToolbar('immersive', 'toggle'), 'visible');
});

test('单手与反向翻页模式也能轻点中央唤回工具栏', () => {
  for (const zone of ['standard', 'vertical', 'onehand-left', 'onehand-right'] as const) {
    for (const rtl of [true, false]) assert.equal(resolveTapAction(.5, .55, zone, rtl), 'menu');
  }
});

test('横屏按两页为组，奇数末页和单页切换保留位置', () => {
  assert.equal(firstPage(1, 5, 2), 4);
  assert.equal(firstPage(1, 6, 2), 4);
  assert.equal(firstPage(0.51, 7, 2), 2);
  assert.equal(firstPage(1, 1, 1), 0);
  for (let i = 0; i < 73; i++) assert.equal(firstPage(pageOffset(i,73),73,1),i);
  assert.equal(pageOffset(0,1), 0);
});

test('右翻日漫反转横向手势，纵向滑动和轻触不翻页', () => {
  assert.equal(swipeStep(-56, 6, false), 1);
  assert.equal(swipeStep(56, 6, true), 1);
  assert.equal(swipeStep(-80, 20, true), -1);
  assert.equal(swipeStep(-70, 95, false), 0);
  assert.equal(swipeStep(12, 6, false), 0);
});

test('从首屏开始预加载下一章，跳过锁章、末章、离线、后台和省流模式', () => {
  const ctx = { title: '下一话', offline: false, hidden: false, saveData: false };
  assert.equal(readerPreloadTarget(ctx), 'chapter');
  assert.equal(readerPreloadTarget({ ...ctx, title: '🔒 第三话' }), 'pages');
  assert.equal(readerPreloadTarget({ ...ctx, title: undefined }), 'pages');
  for (const change of [{ hidden: true }, { offline: true }, { saveData: true }]) {
    assert.equal(readerPreloadTarget({ ...ctx, ...change }), 'none');
  }
});

test('点击热区支持标准左右、单手模式和上下翻页，并兼容日漫右翻', () => {
  assert.equal(resolveTapAction(0.15, 0.5, 'standard', false), 'prev');
  assert.equal(resolveTapAction(0.5, 0.5, 'standard', false), 'menu');
  assert.equal(resolveTapAction(0.85, 0.5, 'standard', false), 'next');
  assert.equal(resolveTapAction(0.15, 0.5, 'standard', true), 'next');
  assert.equal(resolveTapAction(0.85, 0.5, 'standard', true), 'prev');

  // 右手单手模式：中下及右侧都是下一页，中上为菜单，左上为上一页
  assert.equal(resolveTapAction(0.5, 0.2, 'onehand-right', false), 'menu');
  assert.equal(resolveTapAction(0.1, 0.5, 'onehand-right', false), 'prev');
  assert.equal(resolveTapAction(0.5, 0.7, 'onehand-right', false), 'next');
  assert.equal(resolveTapAction(0.85, 0.5, 'onehand-right', false), 'next');

  // 左手单手模式：左侧及底部都是下一页，右上为上一页
  assert.equal(resolveTapAction(0.15, 0.5, 'onehand-left', false), 'next');
  assert.equal(resolveTapAction(0.9, 0.5, 'onehand-left', false), 'prev');
  assert.equal(resolveTapAction(0.5, 0.2, 'onehand-left', false), 'menu');

  // 上下热区
  assert.equal(resolveTapAction(0.5, 0.1, 'vertical', false), 'prev');
  assert.equal(resolveTapAction(0.5, 0.5, 'vertical', false), 'menu');
  assert.equal(resolveTapAction(0.5, 0.9, 'vertical', false), 'next');
});

test('宽屏双栏判断、拖拽跟手翻页阈值、页边距及跳转历史栈去重', () => {
  assert.equal(shouldUseTwoColumns(1440, 900, 'auto'), true);
  assert.equal(shouldUseTwoColumns(768, 1024, 'auto'), false);
  assert.equal(shouldUseTwoColumns(1440, 900, '1'), false);
  assert.equal(shouldUseTwoColumns(820, 900, '2'), true);
  assert.equal(shouldUseTwoColumns(600, 900, '2'), false);
  assert.equal(resolveColumnCount(1920, 1080, '3'), 3);
  assert.equal(resolveColumnCount(1000, 800, '3'), 2);
  assert.equal(resolveColumnCount(420, 840, '3'), 1);

  // 大屏版面宽度：0 保持经典书页比例，76/88 按视口比例放宽，100 彻底铺满
  assert.equal(computeNovelContainerWidth({ viewportWidth: 1920, colCount: 2, margin: 'medium', pageWidth: 0, paged: true }).cssMaxWidth, 'min(1240px, 94vw)');
  assert.equal(computeNovelContainerWidth({ viewportWidth: 1920, colCount: 2, margin: 'medium', pageWidth: 88, paged: true }).cssMaxWidth, 'max(720px, 88vw)');
  assert.equal(computeNovelContainerWidth({ viewportWidth: 1920, colCount: 2, margin: 'medium', pageWidth: 100, paged: true }).cssMaxWidth, 'none');
  assert.equal(computeNovelContainerWidth({ viewportWidth: 2560, colCount: 2, margin: 'medium', pageWidth: 100, paged: true }).foliateInlinePx, 1266);
  assert.equal(computeNovelContainerWidth({ viewportWidth: 1920, colCount: 1, margin: 'medium', pageWidth: 0, paged: false }).cssMaxWidth, '38em');
  assert.equal(computeNovelContainerWidth({ viewportWidth: 1920, colCount: 1, margin: 'medium', pageWidth: 100, paged: false }).cssMaxWidth, 'none');

  assert.equal(computeDragTurn(-100, 500, false).direction, 1);
  assert.equal(computeDragTurn(100, 500, false).direction, -1);
  assert.equal(computeDragTurn(100, 500, true).direction, 1);
  assert.equal(computeDragTurn(-20, 500, false).direction, 0);

  assert.ok(marginMetrics('xsmall').paperMaxPx > marginMetrics('narrow').paperMaxPx);
  assert.ok(marginMetrics('narrow').paperMaxPx > marginMetrics('medium').paperMaxPx);
  assert.ok(marginMetrics('medium').paperMaxPx > marginMetrics('wide').paperMaxPx);
  assert.ok(marginMetrics('xsmall').padX < marginMetrics('narrow').padX);
  assert.ok(marginMetrics('narrow').padX < marginMetrics('medium').padX);
  assert.ok(marginMetrics('medium').padX < marginMetrics('wide').padX);

  let stack = pushJumpHistory([], { chapter: 1, offset: 0.2, anchor: 'p:5' });
  stack = pushJumpHistory(stack, { chapter: 1, offset: 0.21, anchor: 'p:5' });
  assert.equal(stack.length, 1);
  stack = pushJumpHistory(stack, { chapter: 4, offset: 0.5, anchor: 'p:12' });
  assert.equal(stack.length, 2);
});
