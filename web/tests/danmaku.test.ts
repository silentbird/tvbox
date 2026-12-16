import assert from 'node:assert/strict';
import test from 'node:test';
import { catNodeRuntime } from '../server/services/catnode.js';
import { danmakuService } from '../server/services/danmaku.js';
import * as ranking from '../src/lib/sourceRanking';

const input = {
  title: '好好生活', year: '2026', season: 1, mediaType: 'tv' as const,
  episode: '4', episodeTitle: '第2期：3小时听我的', episodeNumber: 2, sourceId: 'catnode',
};
const page = 'https://www.mgtv.com/b/926355/24854951.html';

test('同一集从其他线路提取芒果页面，跳过编号不一致的线路', () => {
  const current = { flag: '独家4k', episodes: [{ name: '4', url: 'video' }] };
  const url = btoa(JSON.stringify({ vodPlayFrom: 'mgtv', playUrl: page }));
  const mango = { flag: 'M超高清', episodes: [{ name: '4', url }] };
  assert.equal(ranking.findMgtvVideo([current, mango], current, 0), '926355/24854951');
  mango.episodes[0].name = '2';
  assert.equal(ranking.findMgtvVideo([current, mango], current, 0), undefined);
});

test('综艺自动匹配排除旧节目和同名电视剧，只加载已核对片名和期号的芒果弹幕', async t => {
  t.mock.getter(catNodeRuntime, 'port', () => 7980);
  t.mock.getter(catNodeRuntime, 'baseURL', () => 'http://127.0.0.1:7980');
  let pageTitle = '【imgo】 好好生活 第2期：瞿颖清迈进货主打节省';
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (raw: string) => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/match')) {
      return Response.json({ matches: [{
        animeTitle: '好好生活(2021)【电视剧】from 360', episodeId: 1, episodeTitle: '【imgo】 第2集',
      }] });
    }
    if (url.pathname.endsWith('/episodes')) {
      const title = url.searchParams.get('anime') === page ? page : '我家那小子·好好生活季(2024)【综艺】from 360';
      return Response.json({ animes: [{
        animeTitle: title, animeId: 0, episodes: title === page
          ? [{ episodeId: 3, episodeTitle: pageTitle }]
          : [{ episodeId: 2, episodeTitle: '【imgo】 第2期上：九洲小齐练车 2024-12-14期' }],
      }] });
    }
    requests.push(url.pathname);
    return Response.json({ comments: [{ p: '1,1,16777215', m: '弹幕' }] });
  });
  const hint = { ...input, mgtvVideo: '926355/24854951' };
  assert.equal((await danmakuService.autoMatch(input)).items.length, 0);
  assert.equal((await danmakuService.autoMatch(hint)).items.length, 1);
  pageTitle = '【imgo】 好好生活 好好聊天第2期：加更';
  assert.equal((await danmakuService.autoMatch(hint)).items.length, 0);
  pageTitle = '【imgo】 好好生活 第3期：其他内容';
  assert.equal((await danmakuService.autoMatch(hint)).items.length, 0);
  assert.deepEqual(requests, ['/api/v2/comment/3']);
});
