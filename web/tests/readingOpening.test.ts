import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { load } from 'cheerio';
import { BookOpening } from '../src/components/reading/BookOpening.js';
import { OfflineList } from '../src/components/reading/ReadingTools.js';
import type { ReadingBook } from '../server/shared/reading.js';

const book: ReadingBook = { id: 'net-test', title: '渡口来信', author: '江舟', kind: 'novel', format: 'online', count: 120 };

test('等待章节时显示书名和目标章节，允许直接返回目录', () => {
  const page = createElement(BookOpening, { book, chapter: '第91章 渡口的旧信', status: '正在读取章节' });
  const $ = load(renderToStaticMarkup(createElement(MemoryRouter, null, page)));
  assert.equal($('h1').text(), book.title);
  assert.equal($('p').text(), '第91章 渡口的旧信');
  assert.equal($('[role=status]').text(), '正在读取章节');
  assert.equal($('a').attr('href'), '/reading/book/net-test');
  assert.equal($('button').length, 0);
});

test('读取失败时停止等待提示，离线返回保留本机目录', () => {
  const page = createElement(BookOpening, { book, offline: true, status: '正在读取缓存', error: '读取失败', retry() {} });
  const $ = load(renderToStaticMarkup(createElement(MemoryRouter, null, page)));
  assert.equal($('[role=status]').length, 0);
  assert.equal($('[role=alert]').text(), '读取失败');
  assert.equal($('button').text(), '重试');
  assert.equal($('a').attr('href'), '/reading/book/net-test?offline=1');
});

test('离线书库从实际缓存的章节开始，电子书则按整本文件保留进度', () => {
  const entry = {
    book, chapters: [{ key: 'a', title: '第一章' }, { key: 'b', title: '第二章' }],
    sizes: { b: 1024 }, progress: { chapter: 0, offset: 0, updated: 1 },
  };
  const page = createElement(OfflineList, { disconnected: true, items: [
    entry, { ...entry, book: { ...book, id: 'epub', format: 'epub' }, hasRawFile: true, progress: { chapter: 3, offset: 0, updated: 2 } },
  ] });
  const $ = load(renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(MemoryRouter, null, page))));
  assert.equal($('h1').text(), '离线书库');
  assert.deepEqual($('.cm-resume').map((_, a) => $(a).attr('href')).get(), [
    '/reading/read/net-test/1?offline=1', '/reading/read/epub/3?offline=1',
  ]);
});
