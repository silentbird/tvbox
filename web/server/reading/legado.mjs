import { load } from 'cheerio/slim';
import iconv from 'iconv-lite';
import JSON5 from 'json5';

const absolute = (value, base) => value ? new URL(value, base).href : '';
const jsonPath = rule => /^(@json:|\$[.[])/i.test(rule);

function select(root, rule) {
  if (jsonPath(rule)) {
    const path = rule.replace(/^@json:/i, '').replace(/^\$\.?/, '').replace(/\[(\d+|\*)\]/g, '.$1');
    let items = [root];
    for (const key of path.split('.').filter(Boolean)) {
      items = items.flatMap(x => key === '*' ? Object.values(x ?? {}) : [x?.[key]]).filter(x => x != null);
    }
    return items.flat();
  }
  if (!root?.find) throw Error('JSON 规则需使用 $. 路径');
  let nodes = root;
  for (const step of rule.replace(/^@css:/i, '').split('@').filter(Boolean)) {
    const [, selector, index, excluded] = /^(.+?)(?:\.(-?\d+)|!([0-9:]+))?$/.exec(step);
    const token = /^(class|id|tag|text)\.([^.]+)$/.exec(selector);
    if (token?.[1] === 'text') {
      const all = nodes.find('*');
      nodes = all.filter(i => all.eq(i).text().trim() === token[2]);
    } else {
      const css = token ? ({ class: '.', id: '#', tag: '' })[token[1]] + token[2] : selector;
      nodes = nodes.find(css);
    }
    if (index !== undefined) nodes = nodes.eq(Number(index));
    if (excluded) {
      const omit = new Set(excluded.split(':').map(Number));
      nodes = nodes.filter(i => !omit.has(i));
    }
  }
  return Array.from(nodes, (_, i) => nodes.eq(i));
}

function field(item, expression = '') {
  if (!expression) return '';
  for (const part of expression.split('||')) {
    const [rule, regex, replacement = ''] = part.split('##');
    if (!rule) continue;
    let values;
    if (jsonPath(rule)) values = select(item, rule);
    else {
      const at = rule.lastIndexOf('@');
      const nodes = at > 0 ? select(item, rule.slice(0, at)) : [item];
      const attr = at > 0 ? rule.slice(at + 1) : rule;
      values = nodes.map(n => {
        if (attr === 'ownText') return n.clone().children().remove().end().text();
        if (['text', 'textNodes', 'html', 'all'].includes(attr)) {
          const clean = n.clone();
          clean.find('script,style,noscript').remove();
          clean.find('br,p,div').after('\n');
          return clean.text();
        }
        return n.attr(attr);
      });
    }
    const value = values.map(v => String(v ?? '').trim()).filter(Boolean).join('\n');
    const result = regex ? value.replace(new RegExp(regex, 'g'), replacement).trim() : value;
    if (result) return result;
  }
  return '';
}

export async function legado(source, action, args, request) {
  const { ruleSearch: search, ruleBookInfo: info, ruleToc: toc, ruleContent: content } = source;
  const rules = [source.searchUrl, search?.bookList, search?.bookUrl, search?.name, toc?.chapterList,
    toc?.chapterName, toc?.chapterUrl, content?.content];
  if (rules.some(r => typeof r !== 'string' || !r)) throw Error('缺少搜索、目录或正文规则');
  if ([...rules, info?.tocUrl, content.nextContentUrl, toc.nextTocUrl].some(r => /@js:|<js>|^\/\/|@xpath:|@put:|@get:|\{\{(?!key\}\}|page\}\})/i.test(r))) {
    throw Error('暂不支持此书源的 JS、XPath 或动态变量');
  }
  if (action === 'check') return { name: source.bookSourceName, key: new URL(source.bookSourceUrl).href };
  async function read(url, options = {}) {
    const headers = typeof source.header === 'string' && source.header ? JSON5.parse(source.header) : source.header;
    const response = await request(url, { ...options, headers: { ...headers, ...options.headers } });
    if (response.status !== 200) throw Error('源站未响应');
    const text = response.body.trim();
    const root = /^[\[{]/.test(text) ? JSON.parse(text) : load(text).root();
    return { root, url: response.url };
  }
  if (action === 'search') {
    const [path, raw] = source.searchUrl.split(/,(?=\s*\{)/);
    const options = raw ? JSON5.parse(raw) : {};
    const encoded = Array.from(iconv.encode(args.keyword, options.charset || 'utf8'), n =>
      '%' + n.toString(16).padStart(2, '0')).join('');
    const expand = s => s.replaceAll('{{key}}', encoded).replaceAll('{{page}}', '1');
    if (options.body) options.body = expand(options.body);
    const { root, url } = await read(absolute(expand(path), source.bookSourceUrl), options);
    const results = [];
    for (const item of select(root, search.bookList)) {
      const title = field(item, search.name);
      const author = field(item, search.author);
      const id = absolute(field(item, search.bookUrl), url);
      if (!id || !title) continue;
      if (!source.searchUrl.includes('{{key}}') && !(title + author).toLowerCase().includes(args.keyword.toLowerCase())) continue;
      results.push({ title, author, id, cover: absolute(field(item, search.coverUrl), url) });
      if (results.length >= 40) break;
    }
    // A unique hit can redirect straight to a book instead of returning a list.
    if (!results.length && info?.name && info.author) {
      const title = field(root, info.name);
      const author = field(root, info.author);
      if (title && author && (title.includes(args.keyword) || author.includes(args.keyword))) {
        results.push({ title, author, id: url });
      }
    }
    return results;
  }
  let page = await read(action === 'toc' ? args.id : args.chapter);
  if (action === 'toc' && info?.tocUrl) {
    const url = absolute(field(page.root, info.tocUrl), page.url);
    if (url && url !== page.url) page = await read(url);
  }
  const seen = new Set();
  const chapters = new Map();
  const parts = [];
  while (!seen.has(page.url)) {
    seen.add(page.url);
    let next;
    if (action === 'toc') {
      for (const item of select(page.root, toc.chapterList.replace(/^-/, ''))) {
        const id = absolute(field(item, toc.chapterUrl), page.url);
        const title = field(item, toc.chapterName);
        if (id && title) chapters.set(id, { id, title });
      }
      next = field(page.root, toc.nextTocUrl);
    } else {
      const text = field(page.root, content.content);
      if (!text) throw Error('正文为空');
      parts.push(text);
      next = field(page.root, content.nextContentUrl);
    }
    const url = absolute(next, page.url);
    if (!url || seen.has(url)) break;
    page = await read(url);
  }
  if (action === 'content') {
    let text = parts.join('\n');
    if (content.replaceRegex) {
      const [pattern, replacement = ''] = content.replaceRegex.replace(/^##/, '').split('##');
      text = text.replace(new RegExp(pattern, 'g'), replacement);
    }
    return { text };
  }
  const list = [...chapters.values()];
  return { chapters: toc.chapterList.startsWith('-') ? list.reverse() : list, url: args.id };
}
