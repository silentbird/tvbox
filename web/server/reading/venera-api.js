// Executed inside a fresh QuickJS VM for each operation.
class ComicSource {
  loadSetting(key) { return this.settings?.[key]?.default ?? null }
  loadData() { return null }
}
class Comic { constructor(data) { Object.assign(this, data) } }
class ComicDetails extends Comic {}
const console = { log() {}, error() {}, warn() {} }
const Convert = { decodeBase64: __decodeBase64, decodeUtf8: __decodeUtf8 }
const Network = {
  async fetch(method, url, headers, body) {
    const payload = body != null && typeof body === 'object' ? JSON.stringify(body) : body
    return JSON.parse(await __request(JSON.stringify([url, { method, headers, body: payload }])))
  },
  get(url, headers) { return this.fetch('GET', url, headers) },
  post(url, headers, body) { return this.fetch('POST', url, headers, body) }
}
async function fetch(url, options = {}) {
  const res = await Network.fetch(options.method || 'GET', url, options.headers, options.body)
  return { ...res, ok: res.status >= 200 && res.status < 300, json: async () => JSON.parse(res.body), text: async () => res.body }
}
function dom(...args) { return JSON.parse(__dom(JSON.stringify(args))) }
class HtmlElement {
  constructor(id) { this.id = id }
  querySelectorAll(selector) { return dom('query', this.id, selector).map(id => new HtmlElement(id)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  get attributes() { return dom('attributes', this.id) }
  get text() { return dom('text', this.id) }
  get innerHTML() { return dom('html', this.id) }
  get children() { return dom('children', this.id).map(id => new HtmlElement(id)) }
  dispose() {}
}
class HtmlDocument extends HtmlElement {
  constructor(html) { super(dom('parse', null, html)) }
  getElementById(id) { return this.querySelector('[id=' + JSON.stringify(String(id)) + ']') }
}
async function invoke(source, action, { keyword, id, chapter, url }) {
  if (action === 'check') {
    if (!(source.search?.load || source.search?.loadNext) || !source.comic?.loadInfo || !source.comic?.loadEp)
      throw Error('缺少搜索、详情或章节方法')
    return { name: source.name, key: source.key }
  }
  if (action === 'chart') return source.chart(url)
  if (action === 'search') {
    const options = (source.search.optionList || []).map(o => o.default ?? o.options?.[0]?.split('-')[0] ?? '')
    const page = source.search.load ? await source.search.load(keyword, options, 1) : await source.search.loadNext(keyword, options, null)
    return page.comics.slice(0, 40).map(c => ({
      id: String(c.id), title: c.title, author: c.author || c.subTitle || c.subtitle || '', cover: c.cover
    }))
  }
  if (action === 'toc') {
    const info = await source.comic.loadInfo(id)
    const chapters = []
    function collect(entries) {
      const pairs = entries instanceof Map ? entries : Object.entries(entries || {})
      for (const [key, item] of pairs) {
        if (typeof item === 'string') chapters.push({ id: String(key), title: item })
        else if (item && typeof item === 'object') collect(item)
      }
    }
    collect(info.chapters)
    if (info.chapters == null) chapters.push({ id: '', title: '全一话' })
    return { chapters, url: info.url, description: info.description }
  }
  async function resolvePage(image) {
    const config = await source.comic.onImageLoad?.(image, id, chapter)
    if (config?.modifyImage) throw Error('此源的图片需要额外处理')
    return { url: config?.url || image, referer: config?.headers?.Referer || config?.headers?.referer }
  }
  if (action === 'image') return resolvePage(url)
  const { images } = await source.comic.loadEp(id, chapter || null)
  // Some sources make a network request per page. Resolve those only as the reader scrolls.
  const deferred = source.comic.onImageLoad?.constructor.name === 'AsyncFunction'
  const pages = []
  for (const image of images.slice(0, 500)) {
    pages.push(deferred ? { url: image, deferred: true } : await resolvePage(image))
  }
  return { pages }
}
