import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { load } from 'cheerio';
import type { ReadingLibrary } from '../server/shared/reading.js';
import { BookDetail } from '../src/components/reading/BookDetail.js';
import { canRemoveBook, clampContextMenuPosition } from '../src/components/reading/BookContextMenu.js';
import { BookLibrary } from '../src/components/reading/BookLibrary.js';
import { ReadingHeroCarousel } from '../src/components/reading/ReadingShowcase.js';

const library: ReadingLibrary = {
  books: [
    { id: 'pepper', kind: 'comic', title: '小辣椒与萝卜头', author: 'David Revoy', format: 'pepper', count: 39 },
    { id: 'classic', kind: 'novel', title: '西游记', author: '吴承恩', format: 'classic', count: 100 },
    { id: 'file', kind: 'comic', title: '单行本', author: '', format: 'cbz', count: 32 },
    { id: 'series', kind: 'comic', title: '连载', author: '青山', format: 'online', count: 20 },
    { id: 'ebook', kind: 'novel', title: '白鹭来信', author: '江舟', format: 'epub', count: 10 },
  ],
  progress: {
    file: { chapter: 5, offset: 0, updated: 1 },
    series: { chapter: 2, offset: 0.5, updated: 2 },
    classic: { chapter: 7, offset: 0, updated: 3 },
    ebook: { chapter: 4, offset: 0.5, fraction: 0.46, updated: 4 },
  },
  shelf: ['classic', 'file'], follows: {}, episodes: [],
};

function render(params: string, data = library, kind: 'comic' | 'novel' | 'shelf' = 'comic') {
  const page = createElement(BookLibrary, { kind, library: data, importing: false, onImport() {}, refresh: async () => {} });
  const route = createElement(MemoryRouter, { initialEntries: ['/reading?tab=' + kind + params] }, page);
  return load(renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, route)));
}

test('书架仅展示收藏，优先显示有更新的作品并支持分类、更新和搜索', () => {
  const data = { ...library, follows: { file: { enabled: true, failed: false, checked: 1, unread: [6] } } };
  const titles = (params: string) => {
    const $ = render(params, data, 'shelf');
    return $('.cm-slot > a > b').map((_, node) => $(node).text()).get();
  };
  assert.deepEqual(titles(''), ['单行本', '西游记']);
  assert.deepEqual(titles('&list=novel'), ['西游记']);
  assert.deepEqual(titles('&list=comic'), ['单行本']);
  assert.deepEqual(titles('&list=updates'), ['单行本']);
  assert.deepEqual(titles('&q=吴承恩'), ['西游记']);
  assert.deepEqual(titles('&q=白鹭'), []);
  assert.equal(render('', { ...data, shelf: [] }, 'shelf')('.cm-empty a').attr('href'), '/reading');
});

test('没有在线榜单时，首页仍可从书封进入详情、从按钮续读', () => {
  const page = createElement(ReadingHeroCarousel, { library, featured: library.books[1] });
  const route = createElement(MemoryRouter, null, page);
  const $ = load(renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, route)));
  assert.equal($('.rd-hero-slide h2').text(), '西游记');
  assert.equal($('.rd-hero-slide a[aria-label="西游记"]').attr('href'), '/reading/book/classic');
  assert.equal($('.cm-start').attr('href'), '/reading/read/classic/7');
});

test('漫画书库按最近阅读排列，封面进详情，续读保留在线章节和本地漫画的页码', () => {
  const $ = render('');
  assert.deepEqual($('a[href^="/reading/book/"]').map((_, a) => $(a).attr('href')).get(),
    ['/reading/book/series', '/reading/book/file', '/reading/book/pepper']);
  assert.equal($('a[href="/reading/read/series/2"]').text().trim(), '第 3 话');
  assert.equal($('a[href="/reading/read/file/5"]').text().trim(), '第 6 页');
});

test('在读、收藏和作者搜索单独筛选，小说不会混入', () => {
  assert.equal(render('&list=recent')('a[href^="/reading/book/"]').length, 2);
  assert.equal(render('&list=saved')('a[href^="/reading/book/"] > b').text(), '单行本');
  assert.equal(render('&q=青山')('a[href^="/reading/book/"] > b').text(), '连载');
});

test('只有内置漫画时可直接开始阅读第一集', () => {
  const $ = render('', { ...library, books: [library.books[0]], progress: {}, shelf: [] });
  assert.equal($('a[href="/reading/read/pepper/0"]').text(), '开始阅读');
});

test('小说书库单独筛选，古典小说显示章号，电子书按全书百分比续读', () => {
  const $ = render('&list=recent', library, 'novel');
  assert.equal($('h1').text(), '小说书库');
  assert.equal($('a[href^="/reading/book/"]').length, 2);
  assert.equal($('a[href="/reading/read/ebook/4"]').text().trim(), '已读 46%');
  assert.equal($('a[href="/reading/read/classic/7"]').text().trim(), '第 8 章');
  assert.equal(render('&list=saved', library, 'novel')('a[href^="/reading/book/"] > b').text(), '西游记');
  assert.equal(render('&q=江舟', library, 'novel')('a[href^="/reading/book/"] > b').text(), '白鹭来信');
});

test('EPUB 目录条目少于原书分节时仍能续读，在线可读不代表本机已缓存', () => {
  const page = createElement(BookDetail, {
    book: library.books.find(b => b.id === 'ebook')!,
    chapters: [{ title: '序言' }, { title: '第一章', level: 1 }],
    progress: library.progress.ebook, resume: 4, offline: false, available: () => true,
    path: i => '/reading/read/ebook/' + i, refresh: async () => {},
    saved: false, pending: false, onChange() {}, canGoOnline: true,
  });
  const $ = load(renderToStaticMarkup(createElement(MemoryRouter, null, page)));
  assert.match($('a[href="/reading/read/ebook/4"]').text(), /继续阅读.*46%/);
  assert.equal($('.cm-chapters a').length, 2);
  assert.doesNotMatch($('.cm-chapters').text(), /已缓存/);
  assert.equal($('.cm-book-nav a').attr('href'), '/reading?tab=novel');
});

test('右键与长按菜单仅允许移除在线和导入书籍，并把桌面弹层限制在视口内', () => {
  assert.equal(canRemoveBook(library.books.find(b => b.id === 'series')!), true);
  assert.equal(canRemoveBook(library.books.find(b => b.id === 'ebook')!), true);
  assert.equal(canRemoveBook(library.books.find(b => b.id === 'classic')!), false);
  assert.equal(canRemoveBook(library.books.find(b => b.id === 'pepper')!), false);

  assert.deepEqual(clampContextMenuPosition(1850, 1000, 1920, 1080, 248, 240, 12), {
    left: 1660,
    top: 828,
  });
  assert.deepEqual(clampContextMenuPosition(2, 4, 1920, 1080, 248, 240, 12), {
    left: 12,
    top: 12,
  });

  // 内嵌模式不渲染独立顶栏和返回按钮，而是展示次级筛选芯片与书脊切换
  const embeddedPage = createElement(BookLibrary, {
    kind: 'novel', library, importing: false, embedded: true, onImport() {}, refresh: async () => {},
  });
  const embeddedRoute = createElement(MemoryRouter, { initialEntries: ['/reading?tab=novel'] }, embeddedPage);
  const $embedded = load(renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, embeddedRoute)));
  assert.equal($embedded('h1').length, 0);
  assert.equal($embedded('.rd-subfilters a').length, 4);
  assert.equal($embedded('.rd-subaction').length, 1);
});
