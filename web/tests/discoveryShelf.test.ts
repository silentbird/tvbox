import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DiscoveryShelf, GenreShelf } from '../src/components/DiscoveryShelf';
import { MultiRatingBar } from '../src/components/MultiRatingBar';
import { buildWatchStatusIndex } from '../src/lib/watchStatus';
import type { TMDBSearchItem, VodMetadata } from '../src/lib/types';

const movie: TMDBSearchItem = {
  tmdbID: 1, mediaType: 'movie', title: '影片一', genreIds: [28], posterPath: '/a.jpg', imageBase: 'https://image.tmdb.org',
};
const second = { ...movie, tmdbID: 2, title: '影片二', posterPath: '/b.jpg' };

test('分类入口只使用有海报的同类电影，打开筛选时保留隐藏已看', () => {
  const render = (items: TMDBSearchItem[]) => renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(GenreShelf, { items, hideWatched: true })),
  );
  assert.equal(render([movie, { ...second, mediaType: 'tv' }, { ...second, posterPath: undefined }]), '');
  const html = render([movie, second]);
  assert.match(html, /tcat=filter&amp;hw=1&amp;tf_genres=28/);
  assert.match(html, /动作/);
});

test('高分拼贴保留完整榜单与单片入口，隐藏已看影片', () => {
  const client = new QueryClient();
  client.setQueryData(['tmdb', 'discover', 'movie_top', 1], { items: [movie, second] });
  const watchStatus = buildWatchStatusIndex([{
    id: 'a', siteKey: 'tmdb', vodId: 'movie_1', vodName: movie.title, status: 'watched',
    tmdbId: movie.tmdbID, tmdbType: 'movie', createdAt: 1, updatedAt: 1,
  }]);
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, null, createElement(DiscoveryShelf, {
      category: 'movie_top', label: '高分电影', hideWatched: true, watchStatus,
    }))));
  client.clear();
  assert.match(html, /tcat=movie_top&amp;hw=1/);
  assert.match(html, /data-poster-key="movie_top-movie_2"/);
  assert.doesNotMatch(html, /影片一/);
});

test('首屏评分可嵌入整张剧照链接，详情页仍保留外部评分链接', () => {
  const client = new QueryClient();
  const meta: VodMetadata = { ...movie, rating: 8.4, genres: [], episodes: [], specials: [], cast: [], seasons: [] };
  const render = (compact: boolean) => renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MultiRatingBar, { meta, compact })));
  const compact = render(true);
  assert.match(compact, /8\.4/);
  assert.doesNotMatch(compact, /<a /);
  assert.match(render(false), /href="https:\/\/www.themoviedb.org\/movie\/1"/);
  client.clear();
});
