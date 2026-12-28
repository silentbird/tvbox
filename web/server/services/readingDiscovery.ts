import { load } from 'cheerio/slim';
import { readingGenres, type ReadingBook } from '../shared/reading.js';
import { sourceId, type Source, type runSource } from './readingSources.js';
import { sourceRequest } from './readingTransport.js';

export type ChartParser = 'qidian' | 'qq' | 'mkzhan' | 'fanqie_home' | 'fanqie_api' | 'zongheng' | 'faloo' | 'jjwxc';
type Target = {
  url: string;
  pageUrl?: string;
  source: string;
  label: string;
  kind: ReadingBook['kind'];
  parser?: ChartParser;
};
type Item = { id: string; title: string; author: string; genre: string; cover: string };
type Chart = { items: Item[]; updated: number };

const MKZHAN_THEMES: Record<string, string> = {
  '1': '霸总', '2': '修真', '3': '恋爱', '4': '校园', '5': '冒险',
  '6': '搞笑', '7': '生活', '8': '热血', '9': '架空', '10': '后宫',
  '11': '耽美', '12': '玄幻', '13': '悬疑', '14': '恐怖', '15': '灵异',
  '16': '动作', '17': '科幻', '18': '战争', '19': '古风', '20': '穿越',
  '21': '竞技', '22': '百合', '23': '励志', '24': '同人', '26': '真人',
};

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const HAS_PUA = /[\ue000-\uf8ff]/;

export function discoveryTarget(kind: string, filter: string): Target | undefined {
  if (kind !== 'novel' && kind !== 'comic') return;
  const genre = Object.entries(readingGenres[kind]).find(([key]) => key === filter)?.[1];
  if (kind === 'comic') {
    if (filter === 'baozi_hot') return { kind, source: sourceId('venera', 'baozimh_org'), url: 'https://baozimh.org/hots/page/1', label: '包子漫画 · 全站热门' };
    if (filter === 'baozi_dayup') return { kind, source: sourceId('venera', 'baozimh_org'), url: 'https://baozimh.org/dayup/page/1', label: '包子漫画 · 今日更新' };
    if (filter === 'mkzhan_hot') return {
      kind, source: sourceId('venera', 'mkzhan'), parser: 'mkzhan',
      url: 'https://comic.mkzcdn.com/search/filter/?order=1&page_num=1&page_size=24',
      pageUrl: 'https://comic.mkzhan.com/top/',
      label: '漫客栈 · 国漫热榜',
    };
    if (!genre && !['hot', 'new', 'finished', 'recent'].includes(filter)) return;
    const path = filter === 'recent' ? '/tag/0?region=1&pays=0&state=0&sort=3&page=1' : genre ? '/tag/' + genre + '?region=1&pays=0&state=0&sort=2&page=1'
      : '/ranking/' + (filter === 'new' ? 2 : filter === 'finished' ? 12 : 9);
    return { kind, source: sourceId('venera', 'kuaikanmanhua'), url: 'https://www.kuaikanmanhua.com' + path,
      label: '快看 · ' + (genre ? filter : filter === 'recent' ? '新上架' : filter === 'new' ? '新作榜' : filter === 'finished' ? '完结榜' : '人气榜') };
  }

  // 多平台小说榜单
  if (filter === 'fanqie_hot') return {
    kind, source: 'aggregate', parser: 'fanqie_home',
    url: 'https://fanqienovel.com/',
    pageUrl: 'https://fanqienovel.com/rank/1_2_258',
    label: '番茄小说 · 热门精选',
  };
  if (filter === 'fanqie_rank') return {
    kind, source: 'aggregate', parser: 'fanqie_api',
    url: 'https://fanqienovel.com/api/rank/list?app_id=1967&rank_list_type=3&offset=0&limit=20&category_id=258&gender=1',
    pageUrl: 'https://fanqienovel.com/rank/1_2_258',
    label: '番茄小说 · 巅峰热榜',
  };
  if (filter === 'qidian_sell') return {
    kind, source: sourceId('legado', 'https://m.qidian.com'), parser: 'qidian',
    url: 'https://m.qidian.com/rank/hotsales/',
    label: '起点 · 畅销榜',
  };
  if (filter === 'zongheng_hot') return {
    kind, source: sourceId('legado', 'https://book.zongheng.com'), parser: 'zongheng',
    url: 'https://book.zongheng.com/rank/details.html?rt=1&d=1',
    label: '纵横中文 · 月票榜',
  };
  if (filter === 'qq_hot') return {
    kind, source: sourceId('legado', 'https://book.qq.com'), parser: 'qq',
    url: 'https://book.qq.com/book-rank/male-hot/cycle-1',
    label: 'QQ 阅读 · 男生热榜',
  };
  if (filter === 'qq_female') return {
    kind, source: sourceId('legado', 'https://book.qq.com'), parser: 'qq',
    url: 'https://book.qq.com/book-rank/female-hot/cycle-1',
    label: 'QQ 阅读 · 女生热榜',
  };
  if (filter === 'faloo_hot') return {
    kind, source: sourceId('legado', 'https://b.faloo.com'), parser: 'faloo',
    url: 'https://b.faloo.com/y_0_1.html',
    label: '飞卢小说 · 热门榜',
  };
  if (filter === 'jjwxc_hot') return {
    kind, source: sourceId('legado', 'https://www.jjwxc.net'), parser: 'jjwxc',
    url: 'https://www.jjwxc.net/topten.php?orderstr=7',
    label: '晋江文学城 · 月榜',
  };

  if (!genre && !['hot', 'new', 'finished', 'recent'].includes(filter)) return;
  if (filter === 'finished') return { kind, source: sourceId('legado', 'https://book.qq.com'), parser: 'qq',
    url: 'https://book.qq.com/book-rank/male-finish/cycle-1', label: 'QQ 阅读 · 男生完结榜' };
  const path = filter === 'recent' ? 'update/' : filter === 'new' ? 'newbook/' : 'yuepiao/' + (genre ? 'catid' + genre + '/' : '');
  return { kind, source: sourceId('legado', 'https://m.qidian.com'), parser: 'qidian', url: 'https://m.qidian.com/rank/' + path,
    label: '起点 · ' + (filter === 'recent' ? '更新榜' : filter === 'new' ? '新书榜' : (genre ? filter : '') + '月票榜') };
}

export function parseMkzhanChart(body: string): Item[] {
  const payload = JSON.parse(body);
  const list = Array.isArray(payload?.data?.list) ? payload.data.list : [];
  return list.flatMap((entry: Record<string, unknown>) => {
    const id = String(entry.comic_id ?? '').trim();
    const title = String(entry.title ?? '').trim();
    if (!id || !title) return [];
    const cover = String(entry.cover ?? '').trim().replace(/^http:\/\//i, 'https://');
    const author = String(entry.author_title ?? '').trim();
    const firstTheme = String(entry.theme_id ?? '').split(',').map(s => MKZHAN_THEMES[s.trim()]).find(Boolean) || '';
    return [{ id, title, author, genre: firstTheme, cover }];
  });
}

function parseFanqieHome(html: string): Item[] {
  const match = /window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});/.exec(html);
  if (!match) return [];
  const state = JSON.parse(match[1]) as { home?: Record<string, unknown> };
  const home = state.home || {};
  const buckets: [string, string][] = [
    ['weekList', '周榜精选'],
    ['editorList', '编辑力荐'],
    ['boyList', '男频热门'],
    ['girlList', '女频热门'],
  ];
  const seen = new Set<string>();
  const items: Item[] = [];
  for (const [key, fallbackGenre] of buckets) {
    const arr = home[key];
    if (!Array.isArray(arr)) continue;
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as Record<string, unknown>;
      const title = String(entry.bookName ?? '').trim();
      const author = String(entry.author ?? '').trim();
      const bookId = String(entry.bookId ?? '').trim();
      const cover = String(entry.thumbUri ?? '').trim().replace(/^http:\/\//i, 'https://');
      if (!title || HAS_PUA.test(title) || seen.has(title)) continue;
      seen.add(title);
      items.push({
        id: bookId ? 'https://fanqienovel.com/page/' + bookId : title,
        title,
        author: HAS_PUA.test(author) ? '' : author,
        genre: String(entry.category ?? '').trim() || fallbackGenre,
        cover,
      });
    }
  }
  return items;
}

function parseFanqieApi(body: string): Item[] {
  const payload = JSON.parse(body) as { data?: { list?: Record<string, unknown>[] } };
  const list = Array.isArray(payload?.data?.list) ? payload.data.list : [];
  const seen = new Set<string>();
  const items: Item[] = [];
  for (const entry of list) {
    const title = String(entry.bookName ?? '').trim();
    const author = String(entry.author ?? '').trim();
    const bookId = String(entry.bookId ?? '').trim();
    const cover = String(entry.thumbUri ?? '').trim().replace(/^http:\/\//i, 'https://');
    if (!title || HAS_PUA.test(title) || seen.has(title)) continue;
    seen.add(title);
    items.push({
      id: bookId ? 'https://fanqienovel.com/page/' + bookId : title,
      title,
      author: HAS_PUA.test(author) ? '' : author,
      genre: String(entry.category ?? '').trim() || '番茄热榜',
      cover,
    });
  }
  return items;
}

function parseZonghengChart(html: string): Item[] {
  const $ = load(html);
  const result: Item[] = [];
  $('.rank_d_list').each((_, el) => {
    const node = $(el);
    const id = (node.attr('bookid') || node.attr('bookId') || '').trim();
    const title = (node.attr('bookname') || node.attr('bookName') || node.find('.rank_d_b_name a').text()).trim();
    if (!id || !title) return;
    const cover = (node.find('.rank_d_book_img img').attr('src') || '').trim().replace(/^http:\/\//i, 'https://');
    const links = node.find('.rank_d_b_cate a');
    const author = (node.find('.rank_d_b_cate').attr('title') || links.eq(0).text()).trim();
    const genre = links.eq(1).text().trim();
    result.push({
      id: `https://book.zongheng.com/showchapter/${id}.html`,
      title,
      author,
      genre,
      cover,
    });
  });
  return result.slice(0, 30);
}

function parseFalooChart(html: string): Item[] {
  const $ = load(html);
  const result: Item[] = [];
  const seen = new Set<string>();
  $('.TwoBox02_02').each((_, el) => {
    const node = $(el);
    const link = node.find('.TwoBox02_08 a').first();
    const href = (link.attr('href') || '').trim();
    const m = /\/(\d+)\.html/.exec(href);
    const title = (link.attr('title') || link.text()).trim();
    if (!m || !title || seen.has(m[1])) return;
    seen.add(m[1]);
    const img = node.find('.TwoBox02_03 img').first();
    const rawCover = (img.attr('data-original') || img.attr('src') || '').trim();
    const cover = rawCover.startsWith('//') ? 'https:' + rawCover : rawCover.replace(/^http:\/\//i, 'https://');
    const author = node.find('.TwoBox02_09 a').first().text().trim();
    const genre = node.find('.TwoBox02_05 a').filter((_, a) => /\/l_\d+_/.test($(a).attr('href') || '')).first().text().trim();
    result.push({
      id: `https://b.faloo.com/${m[1]}.html`,
      title,
      author,
      genre,
      cover,
    });
  });
  return result.slice(0, 30);
}

function parseJjwxcChart(html: string): Item[] {
  const $ = load(html);
  const result: Item[] = [];
  const seen = new Set<string>();
  $('tr').each((_, el) => {
    const row = $(el);
    const bookLink = row.find('a[href*="onebook.php?novelid="]').first();
    if (!bookLink.length) return;
    const href = bookLink.attr('href') || '';
    const m = /novelid=(\d+)/.exec(href);
    const title = (bookLink.attr('title') || bookLink.text()).trim();
    if (!m || !title || seen.has(m[1])) return;
    seen.add(m[1]);
    const author = row.find('a[href*="oneauthor.php"]').first().text().trim();
    const cells = row.find('td');
    const genre = cells.length >= 4 ? cells.eq(3).text().trim().replace(/^[-\s]+|[-\s]+$/g, '').split('-').slice(0, 2).join(' · ') : '';
    result.push({
      id: `https://www.jjwxc.net/onebook.php?novelid=${m[1]}`,
      title,
      author,
      genre,
      cover: '',
    });
  });
  return result.slice(0, 30);
}

export function parseNovelChart(target: Target, html: string): Item[] {
  if (target.parser === 'fanqie_home') return parseFanqieHome(html);
  if (target.parser === 'fanqie_api') return parseFanqieApi(html);
  if (target.parser === 'zongheng') return parseZonghengChart(html);
  if (target.parser === 'faloo') return parseFalooChart(html);
  if (target.parser === 'jjwxc') return parseJjwxcChart(html);

  const $ = load(html);
  const qq = target.parser === 'qq' || target.source === sourceId('legado', 'https://book.qq.com');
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
  async function fetchChart(target: Target, source?: Source) {
    const headers: Record<string, string> = { 'user-agent': BROWSER_UA };
    if (target.parser === 'mkzhan') headers.referer = 'https://comic.mkzhan.com/';
    const items = target.parser === 'mkzhan'
      ? parseMkzhanChart((await sourceRequest(target.url, { headers })).body)
      : target.kind === 'comic'
        ? await execute(source!, 'chart', { url: target.url })
        : parseNovelChart(target, (await sourceRequest(target.url, { headers })).body);
    if (!items.length) throw Error('榜单暂时为空');
    const chart = { items, updated: Date.now() };
    charts.set(target.url, chart);
    return chart;
  }
  return async (target: Target, source?: Source) => {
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
