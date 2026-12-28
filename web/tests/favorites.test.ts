import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FavoritesPage } from '../src/pages/FavoritesPage';
import { HistoryPage } from '../src/pages/HistoryPage';
import { estimateWatchedEpisodeNumber } from '../src/lib/watchStatus';
import type { FavoriteItem, WatchHistoryItem } from '../src/lib/types';

const history: WatchHistoryItem = {
  id: 'apple_204959', siteKey: 'apple', vodId: '204959', vodName: '好好生活',
  tmdbType: 'tv', tmdbId: 343957, sourceIndex: 2, episodeIndex: 3,
  episodeName: '4', episodeTitle: '第2期：3小时听我的',
  progress: 2427, duration: 5431, updatedAt: 1,
};

test('片单按第2期展示进度和未看数，进度条仍对应当前视频', () => {
  const client = new QueryClient();
  const favorite = { ...history, id: 'tv_343957', status: 'watching', createdAt: 1 };
  client.setQueryData(['favorites'], { items: [favorite] });
  client.setQueryData(['history'], { items: [history] });
  client.setQueryData(['watchlist', 'updates'], {
    updates: { [favorite.id]: { airedEpisodes: 3, totalEpisodes: 3 } },
  });
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(FavoritesPage))),
  );
  client.clear();
  const text = html.replace(/<[^>]*>/g, '');
  assert.match(text, /看到 第2期：3小时听我的 · 40:27/);
  assert.match(text, /更新至第 3 集 · \+1 未看/);
  assert.match(html, /width:45%/);
});

test('优先匹配标题开头的集号，旧记录保留原名和索引兜底', () => {
  assert.equal(estimateWatchedEpisodeNumber({ ...history, episodeTitle: 'E02 · 第5集的秘密' }), 2);
  assert.equal(estimateWatchedEpisodeNumber({ ...history, episodeTitle: undefined, episodeName: 'S01E03' }), 3);
  assert.equal(estimateWatchedEpisodeNumber({ ...history, episodeTitle: undefined }), 4);
});

test('空片单隐藏筛选和排序，有影片但筛选无结果时仍能切换分栏', () => {
  const render = (items: FavoriteItem[]) => {
    const client = new QueryClient();
    client.setQueryData(['favorites'], { items });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, { initialEntries: ['/favorites?tab=want'] }, createElement(FavoritesPage))));
    client.clear();
    return html;
  };
  assert.doesNotMatch(render([]), /<select|type="search"|aria-pressed/);
  const filtered = render([{ ...history, status: 'watched', createdAt: 1 }]);
  assert.match(filtered, /当前筛选条件下暂无影片/);
  assert.match(filtered, /<select/);
  assert.match(filtered, /aria-pressed="true"/);
});

test('历史卡优先用横图，保留集数、线路、续播进度和独立的详情入口', () => {
  const client = new QueryClient();
  client.setQueryData(['history'], { items: [{ ...history, vodPic: '/poster.jpg', vodBackdrop: '/still.jpg' }] });
  const html = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(HistoryPage))),
  );
  client.clear();
  assert.match(html, /src="\/still.jpg"/);
  assert.doesNotMatch(html, /src="\/poster.jpg"/);
  assert.match(html, /\/play\/apple\/204959\?source=2&amp;ep=3&amp;resume=1/);
  assert.match(html, /\/tmdb\/tv\/343957/);
  assert.match(html, /width:45%/);
});
