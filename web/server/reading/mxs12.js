// 漫小肆 (mxs12.cc) Venera 漫画源
// 移植自 dddinmx/MangaDock-extensions 与 MangaDock (providers/mxs.py)
class Mxs12 extends ComicSource {
  name = '漫小肆'
  key = 'mxs12'
  version = '1.0.0'
  minAppVersion = '1.0.0'
  url = 'https://mxs12.cc'

  static BASE = 'https://mxs12.cc'
  static UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

  headers(referer = Mxs12.BASE + '/') {
    return {
      'User-Agent': Mxs12.UA,
      'Referer': referer,
      'Accept-Language': 'zh-CN,zh;q=0.9',
    }
  }

  absUrl(raw) {
    const s = String(raw || '').trim()
    if (!s) return ''
    if (s.startsWith('//')) return 'https:' + s
    if (s.startsWith('http://') || s.startsWith('https://')) return s
    return Mxs12.BASE + (s.startsWith('/') ? s : '/' + s)
  }

  search = {
    load: async (keyword) => {
      const kw = String(keyword || '').trim()
      if (!kw) return { comics: [], maxPage: 1 }
      const url = `${Mxs12.BASE}/search?keyword=${encodeURIComponent(kw)}`
      const res = await Network.get(url, this.headers())
      if (res.status !== 200) throw Error(`HTTP ${res.status}`)

      const doc = new HtmlDocument(res.body)
      const comics = []
      const seen = new Set()
      for (const item of doc.querySelectorAll('ul.mh-list li .mh-item')) {
        const link = item.querySelector('h2.title a') || item.querySelector('a[href*="/book/"]')
        const href = String(link?.attributes?.href || '').trim()
        const m = /\/book\/(\d+)/.exec(href)
        if (!m) continue
        const id = m[1]
        if (seen.has(id)) continue
        const title = (link?.attributes?.title || link?.text || '').replace(/\s+/g, ' ').trim()
        if (!title) continue
        seen.add(id)
        const coverEl = item.querySelector('p.mh-cover')
        const style = String(coverEl?.attributes?.style || '')
        const cm = /url\((['"]?)([^'")]+)\1\)/.exec(style)
        const cover = cm ? this.absUrl(cm[2]) : `${Mxs12.BASE}/static/upload/book/${id}/cover.jpg`
        comics.push(new Comic({ id, title, cover }))
      }
      doc.dispose()
      return { comics, maxPage: 1 }
    },
  }

  comic = {
    loadInfo: async (id) => {
      const bid = String(id || '').replace(/\D+/g, '')
      if (!bid) throw Error('无效作品 ID')
      const pageUrl = `${Mxs12.BASE}/book/${bid}`
      const res = await Network.get(pageUrl, this.headers())
      if (res.status !== 200) throw Error(`HTTP ${res.status}`)

      const doc = new HtmlDocument(res.body)
      const title = (doc.querySelector('h1')?.text || '').replace(/\s+/g, ' ').trim() || bid
      const desc = (doc.querySelector('p.content')?.text || doc.querySelector('.detail-desc')?.text || '').replace(/\s+/g, ' ').trim()
      const coverImg = doc.querySelector('.banner_detail_form .cover img') || doc.querySelector('.cover img')
      const cover = this.absUrl(coverImg?.attributes?.src || coverImg?.attributes?.['data-original'] || `/static/upload/book/${bid}/cover.jpg`)

      const chapters = new Map()
      for (const a of doc.querySelectorAll('ul#detail-list-select li a')) {
        const href = String(a.attributes.href || '').trim()
        const m = /\/chapter\/(\d+)/.exec(href)
        if (!m) continue
        const cid = m[1]
        const name = (a.text || '').replace(/\s+/g, ' ').trim() || `第${chapters.size + 1}话`
        if (!chapters.has(cid)) chapters.set(cid, name)
      }
      doc.dispose()

      return new ComicDetails({ title, cover, description: desc, url: pageUrl, chapters })
    },

    loadEp: async (_comicId, epId) => {
      const cid = String(epId || '').replace(/\D+/g, '')
      if (!cid) throw Error('无效章节 ID')
      const url = `${Mxs12.BASE}/chapter/${cid}`
      const res = await Network.get(url, this.headers())
      if (res.status !== 200) throw Error(`HTTP ${res.status}`)

      const doc = new HtmlDocument(res.body)
      const images = []
      for (const img of doc.querySelectorAll('img.lazy')) {
        const src = this.absUrl(img.attributes['data-original'] || img.attributes.src || '')
        if (src) images.push(src)
      }
      doc.dispose()
      return { images }
    },

    onImageLoad: () => ({
      headers: {
        'Referer': Mxs12.BASE + '/',
        'User-Agent': Mxs12.UA,
      },
    }),
  }
}
