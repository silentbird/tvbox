import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { accountScope } from '../server/services/accounts.js';
import { registerOnline } from '../server/routes/readingOnline.js';
import { builtins, type Source, type runSource } from '../server/services/readingSources.js';
import { discoveryTarget, parseMkzhanChart, parseNovelChart } from '../server/services/readingDiscovery.js';
import { createSourceHealth } from '../server/services/readingHealth.js';

test('榜单使用站点实际顺序和可读目录地址，拒绝任意 URL 和无效分类', () => {
  assert.equal(discoveryTarget('novel', 'https://example.net'), undefined);
  assert.equal(discoveryTarget('comic', 'toString'), undefined);
  assert.equal(discoveryTarget('comic', 'finished')?.url, 'https://www.kuaikanmanhua.com/ranking/12');
  assert.equal(discoveryTarget('comic', 'baozi_hot')?.url, 'https://baozimh.org/hots/page/1');
  assert.equal(discoveryTarget('comic', 'baozi_dayup')?.url, 'https://baozimh.org/dayup/page/1');
  assert.equal(discoveryTarget('comic', 'mkzhan_hot')?.pageUrl, 'https://comic.mkzhan.com/top/');
  const mkItems = parseMkzhanChart(JSON.stringify({
    code: '200',
    data: { list: [{ comic_id: '207622', title: '妖神记', cover: 'http://oss.mkzcdn.com/a.jpg', author_title: '踏雪动漫', theme_id: '5,12' }] },
  }));
  assert.deepEqual(mkItems, [{ id: '207622', title: '妖神记', author: '踏雪动漫', genre: '冒险', cover: 'https://oss.mkzcdn.com/a.jpg' }]);
  const chart = discoveryTarget('novel', 'hot')!;
  const items = parseNovelChart(chart, `<div class="y-list__item">
    <a href="//m.qidian.com/book/23/"><h2>长河</h2><p class="_subTitle_a">甲 · 历史 · 21万字</p></a>
    <a href="//example.net/book/33/"><h2>错误域名</h2></a></div>`);
  assert.equal(items.length, 1);
  assert.equal(items[0].author, '甲');
  assert.equal(items[0].genre, '历史');
  assert.equal(items[0].id,'https://m.qidian.com/book/23/catalog/');
  const complete = parseNovelChart(discoveryTarget('novel','finished')!,
    '<div class="rank-book"><a href="//book.qq.com/book-detail/4567" class="wrap" title="回家"><a href="/book-writer/1">乙</a></a></div>');
  assert.equal(complete[0].id, 'https://book.qq.com/book-chapter/4567');
  const fq = parseNovelChart(discoveryTarget('novel', 'fanqie_hot')!,
    `<script>window.__INITIAL_STATE__={"home":{"weekList":[{"bookId":"123","bookName":"凡骨","author":"壹更大师","thumbUri":"http://p.test/a.jpg"}]}};</script>`);
  assert.equal(fq[0].title, '凡骨');
  assert.equal(fq[0].cover, 'https://p.test/a.jpg');
  const zh = parseNovelChart(discoveryTarget('novel', 'zongheng_hot')!,
    `<div class="rank_d_list" bookName="无敌天命" bookId="1336976"><div class="rank_d_book_img"><img src="https://static.zongheng.com/a.jpg"></div><div class="rank_d_b_cate" title="青鸾峰上"><a>青鸾峰上</a><a>玄幻</a></div></div>`);
  assert.equal(zh[0].id, 'https://book.zongheng.com/showchapter/1336976.html');
  assert.equal(zh[0].genre, '玄幻');
  const fl = parseNovelChart(discoveryTarget('novel', 'faloo_hot')!,
    `<div class="TwoBox02_02"><div class="TwoBox02_03"><img data-original="http://img.faloo.com/1.jpg"></div><div class="TwoBox02_08"><a href="//b.faloo.com/1529442.html" title="示例">示例</a></div><div class="TwoBox02_09"><a>作者甲</a></div><div class="TwoBox02_05"><a href="//b.faloo.com/l_4_14_1.html">都市生活</a></div></div>`);
  assert.equal(fl[0].id, 'https://b.faloo.com/1529442.html');
  assert.equal(fl[0].genre, '都市生活');
  const jj = parseNovelChart(discoveryTarget('novel', 'jjwxc_hot')!,
    `<table><tr><td>1</td><td><a href="oneauthor.php?authorid=1">藤萝为枝</a></td><td><a href="onebook.php?novelid=3694555" title="偏偏宠爱">偏偏宠爱</a></td><td>原创-言情-近代现代</td></tr></table>`);
  assert.equal(jj[0].id, 'https://www.jjwxc.net/onebook.php?novelid=3694555');
  assert.equal(jj[0].author, '藤萝为枝');
});

test('源连续失败才降级，图片失败和空正文可见，复测成功恢复', async () => {
  const db = new DatabaseSync(':memory:');
  const [novel, comic] = [builtins[0], builtins.find(s=>s.type === 'venera')!];
  let fail = true;
  const execute = (async (s: Source, action: string) => {
    if (action === 'search') return [{ id:'b', title:'作品' }];
    if (action === 'toc') return { chapters:[{ title:'第一章', id:'a' }] };
    if (s.type === 'legado') return { text: fail ? '' : '这是可正常阅读的正文。'.repeat(8) };
    return { pages: [{ url:'https://example.test/page.jpg' }] };
  }) as typeof runSource;
  const health = createSourceHealth(db, () => [novel,comic], execute, async () => {
    if (fail) throw Error('图片不可用');
  });
  try {
    await health.probe(novel);
    assert.equal(health.info(novel.id)?.failures, 1);
    await health.probe(novel);
    assert.ok(health.degraded(novel.id));
    await health.probe(comic);
    assert.equal(health.info(comic.id)?.stage,'image');
    fail = false;
    await health.probe(novel);
    assert.equal(health.degraded(novel.id), false);
    await health.probe(comic);
    assert.equal(health.info(comic.id)?.failures,0);
  } finally { health.stop(); db.close(); }
});

test('首批命中可先打开，迟到的匹配源使用同一作品标识，成员无法发起健康检测', async t => {
  const db = new DatabaseSync(':memory:');
  const app = Fastify();
  let resume!: () => void;
  const delayed = new Promise<void>(resolve => { resume = resolve; });
  t.after(async () => { resume(); app.server.closeAllConnections(); await app.close(); db.close(); });
  app.addHook('preHandler', (_req, _reply, done) => accountScope.run({ id:'a',username:'a',role:'member' },done));
  registerOnline(app, db, (async (s: Source, action: string) => {
    if (action === 'search') {
      if (s.id === builtins[1].id) await delayed;
      return [builtins[0].id,builtins[1].id].includes(s.id) ? [{ id:'01', title:'白云', author:'人' }] : [];
    }
    return { chapters: [{ id:'c', title:'第一章' }] };
  }) as typeof runSource);
  assert.equal((await app.inject({ method:'POST', url:'/api/reading/health' })).statusCode,403);
  const base = await app.listen({host:'127.0.0.1',port:0});
  const res = await fetch(base+'/api/reading/search?q=test&stream=1', { signal: AbortSignal.timeout(5000) });
  assert.match(res.headers.get('content-type')!,/event-stream/);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  // A network chunk can end mid-event. Keep the trailing fragment for the next read.
  const frames = () => text.split('\n\n').slice(0, -1).filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
  while (!frames().some(f => f.results.length)) {
    const chunk = await reader.read();
    assert.ok(!chunk.done, '首批结果到达前事件流已结束');
    text += chunk.value;
  }
  const first = frames().find(f=>f.results.length).results[0];
  assert.equal(first.sources.length, 1);
  const opened = await app.inject({method:'POST',url:'/api/reading/open/'+first.key});
  assert.equal(opened.statusCode,200);
  resume();
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += chunk.value;
  }
  const last = frames().at(-1);
  assert.equal(last.status.length, last.total);
  assert.equal(last.results[0].key,first.key);
  assert.equal(last.results[0].sources.length,2);
});

test('样本没有公开目录时再抽检第二部，空搜索不导致降级', async () => {
  const db = new DatabaseSync(':memory:');
  const source = builtins[0];
  let empty = true;
  const execute = (async (_s: Source, action: string, args: Record<string,string>) => {
    if (action === 'search') return empty ? [] : [{ id:'a',title:'样本一' },{ id:'b',title:'样本二' }];
    if (action === 'toc') return { chapters: args.id === 'a' ? [] : [{ id:'x',title:'第一回' }] };
    return { text:'这是一段能正常阅读的正文。'.repeat(5) };
  }) as typeof runSource;
  const health = createSourceHealth(db, () => [source], execute);
  try {
    await health.probe(source);
    await health.probe(source);
    assert.equal(health.info(source.id)?.stage,'empty');
    assert.equal(health.degraded(source.id),false);
    empty = false;
    await health.probe(source);
    assert.equal(health.info(source.id)?.stage,'ok');
  } finally { health.stop(); db.close(); }
});
