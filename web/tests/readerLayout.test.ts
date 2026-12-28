import test from 'node:test';
import assert from 'node:assert/strict';
import { firstPage, pageOffset, shouldWarmChapter, swipeStep } from '../src/lib/readerLayout.js';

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
