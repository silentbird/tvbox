import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MusicPlayerProvider } from '../src/lib/musicPlayerContext.js';
import { OfflineHubPage } from '../src/pages/OfflineHubPage.js';

test('OfflineHubPage 在断网冷启动状态下可完整服务端渲染三类离线分区与重连入口', () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: ['/offline?tab=reading'] },
        createElement(
          MusicPlayerProvider,
          null,
          createElement(OfflineHubPage, { cold: true }),
        ),
      ),
    ),
  );
  client.clear();
  assert.match(html, /离线模式/);
  assert.match(html, /离线音乐/);
  assert.match(html, /离线阅读/);
  assert.match(html, /离线影视/);
  assert.match(html, /重新连接/);
});

test('reading-worker.js 覆盖根目录、离线中心、音乐页与阅读页的断网导航回退', () => {
  const workerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/reading-worker.js'),
    'utf8',
  );
  const match = workerSrc.match(/navigate'\s*&&\s*\/(.+)\/\.test\(url\.pathname\)/);
  assert.ok(match, 'expected navigation regex in reading-worker.js');
  const navRe = new RegExp(match[1]);
  assert.equal(navRe.test('/'), true);
  assert.equal(navRe.test('/offline'), true);
  assert.equal(navRe.test('/music'), true);
  assert.equal(navRe.test('/reading'), true);
  assert.equal(navRe.test('/reading/read/book1/0'), true);
  assert.equal(navRe.test('/preview/offline'), true);
  assert.equal(navRe.test('/api/health'), false);
});
