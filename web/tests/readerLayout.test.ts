import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDragTurn, firstPage, marginMetrics, pageOffset, pushJumpHistory, resolveTapAction,
  shouldUseTwoColumns, shouldWarmChapter, swipeStep,
} from '../src/lib/readerLayout.js';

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

test('只在接近末尾、在线、可见且未开启流量节省时预加载非锁定下一章', () => {
  const ctx = { offset: 0.75, remaining: 3, title: '下一话', offline: false, hidden: false, saveData: false };
  assert.ok(shouldWarmChapter(ctx));
  assert.ok(shouldWarmChapter({ ...ctx, offset: 0, remaining: 1 }));
  for (const change of [{ offset: 0.25 }, { title: '🔒 第三话' }, { title: undefined },
    { hidden: true }, { offline: true }, { saveData: true }]) {
    assert.equal(shouldWarmChapter({ ...ctx, ...change }), false);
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

  assert.equal(computeDragTurn(-100, 500, false).direction, 1);
  assert.equal(computeDragTurn(100, 500, false).direction, -1);
  assert.equal(computeDragTurn(100, 500, true).direction, 1);
  assert.equal(computeDragTurn(-20, 500, false).direction, 0);

  assert.ok(marginMetrics('narrow').paperMaxPx > marginMetrics('medium').paperMaxPx);
  assert.ok(marginMetrics('medium').paperMaxPx > marginMetrics('wide').paperMaxPx);

  let stack = pushJumpHistory([], { chapter: 1, offset: 0.2, anchor: 'p:5' });
  stack = pushJumpHistory(stack, { chapter: 1, offset: 0.21, anchor: 'p:5' });
  assert.equal(stack.length, 1);
  stack = pushJumpHistory(stack, { chapter: 4, offset: 0.5, anchor: 'p:12' });
  assert.equal(stack.length, 2);
});
