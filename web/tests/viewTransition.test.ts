import assert from 'node:assert/strict';
import test from 'node:test';
import type { NavigateFunction } from 'react-router-dom';
import { navigateBackWithPosterTransition, navigateWithPosterTransition, onRouteCommit } from '../src/lib/viewTransition';

test('连点海报只入栈一次，等待路由提交后再截图，返回还原横栏和页面位置', async t => {
  const moves: unknown[] = [];
  const navigate: NavigateFunction = to => { moves.push(to); };
  const row = { dataset: { tvRow: 'tv_popular' }, scrollLeft: 480 };
  const hero = { dataset: { tvRow: 'hero' }, scrollLeft: 1170, clientWidth: 390 };
  let top = 210;
  let scrollY = 0;
  const card = {
    dataset: { posterKey: 'tv_7' },
    style: { viewTransitionName: '' },
    getBoundingClientRect: () => ({ top }),
  } as unknown as HTMLElement;
  const frames: Promise<void>[] = [];
  const state = { idx: 0, key: 'home' };
  let reduce = false;
  Object.assign(globalThis, {
    window: {
      history: { state }, setTimeout, clearTimeout, scrollY,
      scrollTo: (_x: number, y: number) => { scrollY = y; },
      matchMedia: () => ({ matches: reduce }),
    },
    document: {
      documentElement: { hasAttribute: () => false },
      querySelectorAll: (selector: string) => selector === '[data-tv-row]' ? [row, hero] : [],
      querySelector: (selector: string) => selector === '[data-poster-key="tv_7"]' ? card : null,
      startViewTransition(update: () => Promise<void>) {
        const finished = Promise.resolve().then(update);
        frames.push(finished);
        return { finished };
      },
    },
    CSS: { escape: (value: string) => value },
  });
  t.after(() => {
    for (const name of ['window', 'document', 'CSS']) Reflect.deleteProperty(globalThis, name);
  });

  const open = () => navigateWithPosterTransition(navigate, '/tmdb/tv/7', {}, card);
  open();
  open();
  assert.equal(frames.length, 1);
  assert.equal(card.style.viewTransitionName, 'cb-poster');
  await Promise.resolve();
  assert.deepEqual(moves, ['/tmdb/tv/7']);
  onRouteCommit('detail');
  await frames[0];

  state.idx = 1;
  top = 620;
  row.scrollLeft = 0;
  hero.scrollLeft = 0;
  hero.clientWidth = 844;
  navigateBackWithPosterTransition(navigate, '/');
  await Promise.resolve();
  assert.deepEqual(moves, ['/tmdb/tv/7', -1]);
  onRouteCommit('home');
  assert.equal(row.scrollLeft, 480);
  assert.equal(hero.scrollLeft, 2532);
  assert.equal(scrollY, 410);
  assert.equal(card.style.viewTransitionName, 'cb-poster');
  await frames[1];
  assert.equal(card.style.viewTransitionName, '');

  reduce = true;
  state.idx = 0;
  navigateBackWithPosterTransition(navigate, '/');
  assert.equal(moves.at(-1), '/');
  assert.equal(frames.length, 2);
  onRouteCommit('home');
});

test('手机返回保留的首页时不再截图，连点返回只退一页，恢复时跳过入场动画', t => {
  const moves: unknown[] = [];
  const navigate: NavigateFunction = to => { moves.push(to); };
  let opening = false;
  const attributes = new Set<string>();
  const home = {
    toggleAttribute: (name: string, on: boolean) => on ? attributes.add(name) : attributes.delete(name),
  };
  const card = {
    dataset: { posterKey: 'hero-movie7' }, style: {}, getBoundingClientRect: () => ({ top: 0 }),
  } as unknown as HTMLElement;
  const state = { key: 'home', idx: 0 };
  Object.assign(globalThis, {
    window: { history: { state }, setTimeout, clearTimeout, matchMedia: () => ({ matches: false }) },
    document: {
      documentElement: { hasAttribute: () => false },
      querySelectorAll: () => [],
      querySelector: (selector: string) => selector === '.pv-home' ? home : null,
      startViewTransition(update: () => Promise<void>) {
        assert.equal(opening, false, '返回已保留的首页不应再次截图');
        opening = true;
        return { finished: update(), skipTransition: () => { opening = false; } };
      },
    },
    CSS: { escape: (value: string) => value },
  });
  t.after(() => {
    onRouteCommit('home');
    for (const name of ['window', 'document', 'CSS']) Reflect.deleteProperty(globalThis, name);
  });

  navigateWithPosterTransition(navigate, '/tmdb/movie/7', {}, card);
  onRouteCommit('detail');
  assert.equal(attributes.has('data-restored'), false);
  assert.equal(opening, true);
  state.idx = 1;
  navigateBackWithPosterTransition(navigate, '/');
  navigateBackWithPosterTransition(navigate, '/');
  assert.deepEqual(moves, ['/tmdb/movie/7', -1]);
  onRouteCommit('home');
  assert.equal(opening, false, '快速返回不应继续显示进入详情的动画');
  assert.equal(attributes.has('data-restored'), true);
  onRouteCommit('other');
  assert.equal(attributes.has('data-restored'), false);
});
