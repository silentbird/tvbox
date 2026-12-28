import assert from 'node:assert/strict';
import test from 'node:test';
import { directionTarget, tvEpisodes } from '../src/lib/tvRemote';

const box = (left: number, top: number, w = 100, h = 48) => ({ left, top, right: left + w, bottom: top + h });

test('电视遥控器横向移动留在同一行，不跳到斜下方的按钮', () => {
  const here = box(150, 110);
  const right = box(310, 106);
  const left = box(18, 112);
  const cells = [here, box(253, 164, 38), left, right, box(320, 114)];
  assert.equal(directionTarget(here, cells, 'ArrowRight'), right);
  assert.equal(directionTarget(here, cells, 'ArrowLeft'), left);
  assert.equal(directionTarget(left, cells, 'ArrowLeft'), undefined);
  assert.equal(directionTarget(right, [here, left, box(531, 224)], 'ArrowRight'), undefined);
});

test('上下方向按列选择最近一行，跳过空缺且可跨滚动区域', () => {
  const current = box(325, 605, 120, 168);
  const top = box(318, 406, 126, 165);
  const below = box(318, 799, 126, 165);
  const cells = [box(65, 405), top, box(152, 796), below, box(311, 1008), box(330, 617, 16, 16)];
  assert.equal(directionTarget(current, cells, 'ArrowUp'), top);
  assert.equal(directionTarget(current, cells, 'ArrowDown'), below);
  assert.equal(directionTarget(top, [current], 'ArrowDown'), current);
});

test('电视选集展示顺序和源站下标分开，保留上下期与实际文件，隐藏未播集和空地址', () => {
  const source = [{ name: '先导片', url: 'preview' }, { name: '下', url: 'b' },
    { name: '上', url: 'a' }, { name: '未播', url: '' }, { name: '下 4K', url: 'c' }];
  const items = [
    { title: '第2期上', primary: { idx: 2 }, candidates: [{ idx: 2 }] },
    { title: '第2期下', primary: { idx: 1 }, candidates: [{ idx: 1 }, { idx: 4 }] },
    { title: '未播', primary: null, candidates: [] },
  ];
  assert.deepEqual(tvEpisodes(source, items, 4), [{ title: '第2期上', index: 2 }, { title: '第2期下', index: 4 }]);
  assert.deepEqual(tvEpisodes(source, null, 2).map(e => e.index), [0, 1, 2, 4]);
  assert.deepEqual(tvEpisodes([], null, 0), []);
});
