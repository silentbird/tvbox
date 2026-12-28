import { load } from 'cheerio/slim';
import { readingGenres, type ReadingBook } from '../shared/reading.js';
import { sourceId, type Source, type runSource } from './readingSources.js';
import { sourceRequest } from './readingTransport.js';

type Target = { url: string; source: string; label: string; kind: ReadingBook['kind'] };
type Item = { id: string; title: string; author: string; genre: string; cover: string };
type Chart = { items: Item[]; updated: number };

export function discoveryTarget(kind: string, filter: string): Target | undefined {
  if (kind !== 'novel' && kind !== 'comic') return;
  const genre = Object.entries(readingGenres[kind]).find(([key]) => key === filter)?.[1];
  if (!genre && !['hot', 'new', 'finished', 'recent'].includes(filter)) return;
  if (kind === 'comic') {
    const path = filter === 'recent' ? '/tag/0?region=1&pays=0&state=0&sort=3&page=1' : genre ? '/tag/' + genre + '?region=1&pays=0&state=0&sort=2&page=1'
      : '/ranking/' + (filter === 'new' ? 2 : filter === 'finished' ? 12 : 9);
    return { kind, source: sourceId('venera', 'kuaikanmanhua'), url: 'https://www.kuaikanmanhua.com' + path,
      label: '快看 · ' + (genre ? filter : filter === 'recent' ? '新上架' : filter === 'new' ? '新作榜' : filter === 'finished' ? '完结榜' : '人气榜') };
  }
  if (filter === 'finished') return { kind, source: sourceId('legado', 'https://book.qq.com'),
    url: 'https://book.qq.com/book-rank/male-finish/cycle-1', label: 'QQ 阅读 · 男生完结榜' };
  const path = filter === 'recent' ? 'update/' : filter === 'new' ? 'newbook/' : 'yuepiao/' + (genre ? 'catid' + genre + '/' : '');
  return { kind, source: sourceId('legado', 'https://m.qidian.com'), url: 'https://m.qidian.com/rank/' + path,
    label: '起点 · ' + (filter === 'recent' ? '更新榜' : filter === 'new' ? '新书榜' : (genre ? filter : '') + '月票榜') };
}

export function parseNovelChart(target: Target, html: string): Item[] {
  const $ = load(html);
  const qq = target.source === sourceId('legado', 'https://book.qq.com');
  const result: Item[] = [];
  $(qq ? '.rank-book a.wrap' : '.y-list__item a[href*="/book/"]').each((_, el) => {
    const a = $(el);
    const href = a.attr('href') || '';
    const id = (qq ? /^(?:https:)?\/\/book\.qq\.com\/book-detail\/(\d+)/ : /^(?:https:)?\/\/m\.qidian\.com\/book\/(\d+)/).exec(href)?.[1];
    const title = (qq ? a.attr('title') : a.find('h2').text())?.trim();
    if (!id || !title) return;
    const [author, genre] = a.find('[class*="_subTitle"]').text().split('·').map(s => s.trim());
    result.push(qq ? {
      title, id: 'https://book.qq.com/book-chapter/' + id,
      author: a.find('[href*="/book-writer/"]').text().trim(),
      genre: a.find('[href*="/book-cate/"]').text().replace('·', '').trim(),
      cover: 'https://wfqqreader-1252317822.image.myqcloud.com/cover/' + Number(id.slice(-3)) + '/' + id + '/t5_' + id + '.jpg',
    } : {
      title, id: 'https://m.qidian.com/book/' + id + '/catalog/', author: author || '', genre: genre || '',
      cover: 'https://bookcover.yuewen.com/qdbimg/349573/' + id + '/180',
    });
  });
  return result;
}

export function createDiscovery(execute: typeof runSource) {
  // Shared public metadata only. Open tokens and image URLs are issued per request.
  const charts = new Map<string, Chart>();
  const pending = new Map<string, Promise<Chart>>();
  async function fetchChart(target: Target, source: Source) {
    const items = target.kind === 'comic' ? await execute(source, 'chart', { url: target.url })
      : parseNovelChart(target, (await sourceRequest(target.url)).body);
    if (!items.length) throw Error('榜单暂时为空');
    const chart = { items, updated: Date.now() };
    charts.set(target.url, chart);
    return chart;
  }
  return async (target: Target, source: Source) => {
    const old = charts.get(target.url);
    if (old && Date.now() - old.updated < 30 * 60_000) return { ...old, stale: false };
    if (!pending.has(target.url)) pending.set(target.url,
      fetchChart(target, source).finally(() => pending.delete(target.url)));
    try {
      return { ...await pending.get(target.url)!, stale: false };
    } catch (error) {
      if (old && Date.now() - old.updated < 86400000) return { ...old, stale: true };
      throw error;
    }
  };
}
