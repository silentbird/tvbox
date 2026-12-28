import assert from 'node:assert/strict';
import test from 'node:test';
import type { NavigateFunction } from 'react-router-dom';
import { navigateBackWithPosterTransition, navigateWithPosterTransition, onRouteCommit } from '../src/lib/viewTransition';

test('连点海报只入栈一次，等待路由提交后再截图，返回还原横栏和页面位置', async t => {
  const moves: unknown[] = [];
  const navigate: NavigateFunction = to => { moves.push(to); };
  const row = { dataset: { tvRow: 'tv_popular' }, scrollLeft: 480 };
  const hero = { dataset: { tvRow: 'hero' }, scrollLeft: 1170 };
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
  navigateBackWithPosterTransition(navigate, '/');
  await Promise.resolve();
  assert.deepEqual(moves, ['/tmdb/tv/7', -1]);
  onRouteCommit('home');
  assert.equal(row.scrollLeft, 480);
  assert.equal(hero.scrollLeft, 1170);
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
