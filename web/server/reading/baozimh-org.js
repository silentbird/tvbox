// 包子漫画.org (baozimh.org) Venera 漫画源
// 移植自 dddinmx/MangaDock-extensions (aidoku/baozimhorg) 与 MangaDock (providers/baozimh_org.py)
class BaozimhOrg extends ComicSource {
  name = '包子漫画.org'
  key = 'baozimh_org'
  version = '1.0.0'
  minAppVersion = '1.0.0'
  url = 'https://baozimh.org'

  static BASE = 'https://baozimh.org'
  static API = 'https://v2.apikk.top'
  static IMG_HOST_LINE2 = 'https://c-nd2-1.6wm.top'
  static IMG_HOST_DEFAULT = 'https://c-nd3-1.6wm.top'
  static UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
  static SRC_ALPHA = '_-9876543210abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  static DST_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

  headers(referer = BaozimhOrg.BASE + '/') {
    return {
      'User-Agent': BaozimhOrg.UA,
      'Referer': referer,
      'Accept-Language': 'zh-CN,zh;q=0.9',
    }
  }

  absUrl(raw, host) {
    const s = String(raw || '').trim()
    if (!s) return ''
    if (s.startsWith('//')) return 'https:' + s
    if (s.startsWith('http://') || s.startsWith('https://')) return s
    return host.replace(/\/+$/, '') + (s.startsWith('/') ? s : '/' + s)
  }

  decodeImagePayload(encoded) {
    const prefix = 'J7r'
    const innerMarker = 'kD'
    const splitMarker = 'W4s'
    const suffix = 'nQ'
    const chunkSize = 7

    if (typeof encoded !== 'string' || !encoded.startsWith(prefix) || !encoded.endsWith(suffix)) {
      throw Error('章节图片数据格式无效')
    }
    const body = encoded.slice(prefix.length, encoded.length - suffix.length)
    const payloadLen = body.length - innerMarker.length - splitMarker.length
    if (payloadLen <= 0) throw Error('章节图片数据格式无效')

    const trailingLen = Math.floor(payloadLen / 3)
    const leadingLen = Math.floor((payloadLen - trailingLen) / 2)
    const middleLen = payloadLen - trailingLen - leadingLen

    const leading = body.slice(0, leadingLen)
    const inner = body.slice(leadingLen, leadingLen + innerMarker.length)
    const middleStart = leadingLen + innerMarker.length
    const middle = body.slice(middleStart, middleStart + middleLen)
    const splitStart = middleStart + middleLen
    const split = body.slice(splitStart, splitStart + splitMarker.length)
    const trailing = body.slice(splitStart + splitMarker.length)

    if (inner !== innerMarker || split !== splitMarker || trailing.length !== trailingLen) {
      throw Error('章节图片数据格式无效')
    }

    const mixed = trailing + leading + middle
    let restored = ''
    for (let idx = 0, pos = 0; pos < mixed.length; idx++, pos += chunkSize) {
      const chunk = mixed.slice(pos, pos + chunkSize)
      restored += idx % 2 === 1 ? chunk.split('').reverse().join('') : chunk
    }

    let translated = ''
    for (let i = 0; i < restored.length; i++) {
      const ch = restored[i]
      const idx = BaozimhOrg.SRC_ALPHA.indexOf(ch)
      translated += idx >= 0 ? BaozimhOrg.DST_ALPHA[idx] : ch
    }
    let b64 = translated.replace(/-/g, '+').replace(/_/g, '/')
    const pad = (4 - (b64.length % 4)) % 4
    if (pad) b64 += '='.repeat(pad)

    const text = Convert.decodeUtf8(Convert.decodeBase64(b64))
    const list = JSON.parse(text)
    if (!Array.isArray(list)) throw Error('章节图片数据格式无效')
    return list
  }

  parseListing(html) {
    const doc = new HtmlDocument(html)
    const comics = []
    const seen = new Set()
    for (const a of doc.querySelectorAll('a[href*="/manga/"]')) {
      const href = String(a.attributes.href || '').trim()
      const m = /\/manga\/([^/?#]+)/.exec(href)
      if (!m) continue
      const slug = m[1]
      if (!slug || seen.has(slug)) continue
      const titleEl = a.querySelector('h3.cardtitle') || a.querySelector('h3')
      const img = a.querySelector('img')
      const title = (titleEl?.text || a.attributes.title || img?.attributes?.alt || '').trim()
      if (!title) continue
      seen.add(slug)
      const cover = this.absUrl(img?.attributes?.['data-src'] || img?.attributes?.src || '', BaozimhOrg.BASE)
      comics.push({ id: slug, title, cover })
    }
    doc.dispose()
    return comics
  }

  chart = async (url) => {
    const res = await Network.get(url, this.headers())
    if (res.status !== 200) throw Error(`HTTP ${res.status}`)
    return this.parseListing(res.body).slice(0, 30).map(item => ({
      id: item.id,
      title: item.title,
      author: '',
      genre: '热门漫画',
      cover: item.cover,
    }))
  }

  search = {
    load: async (keyword, _options, page) => {
      const kw = String(keyword || '').trim()
      if (!kw) return { comics: [], maxPage: 1 }
      const p = Number(page) > 0 ? Number(page) : 1
      const url = `${BaozimhOrg.BASE}/s/${encodeURIComponent(kw)}?page=${p}`
      const res = await Network.get(url, this.headers())
      if (res.status !== 200) throw Error(`HTTP ${res.status}`)
      const comics = this.parseListing(res.body).map(item => new Comic(item))
      return { comics, maxPage: comics.length >= 20 ? p + 1 : p }
    },
  }

  comic = {
    loadInfo: async (id) => {
      const slug = String(id || '').replace(/^.*\/manga\//, '').replace(/[/?#].*$/, '')
      const pageUrl = `${BaozimhOrg.BASE}/manga/${slug}`
      const res = await Network.get(pageUrl, this.headers())
      if (res.status !== 200) throw Error(`HTTP ${res.status}`)

      const midMatch = /data-mid="(\d+)"/.exec(res.body)
      if (!midMatch) throw Error('未找到作品 mid')
      const mid = midMatch[1]

      const doc = new HtmlDocument(res.body)
      const h1 = doc.querySelector('h1')
      const pageTitle = (h1?.text || '').replace(/\s+/g, ' ').trim()
      const descEl = doc.querySelector('p.line-clamp-4')
      const pageDesc = (descEl?.text || '').trim()
      const authors = doc.querySelectorAll('a[href*="/manga-author/"]').map(a => a.text.trim()).filter(Boolean)
      doc.dispose()

      const apiRes = await Network.get(`${BaozimhOrg.API}/api/manga/get?mid=${mid}&mode=all`, this.headers(pageUrl))
      if (apiRes.status !== 200) throw Error(`API HTTP ${apiRes.status}`)
      const payload = JSON.parse(apiRes.body)
      if (Number(payload?.code) !== 200 || !payload?.data) throw Error('获取作品目录失败')

      const data = payload.data
      const rawChapters = Array.isArray(data.chapters) ? data.chapters.slice() : []
      rawChapters.sort((a, b) => Number(a?.attributes?.order ?? 0) - Number(b?.attributes?.order ?? 0))

      const chapters = new Map()
      for (let i = 0; i < rawChapters.length; i++) {
        const ch = rawChapters[i]
        const cid = String(ch?.id || '').trim()
        if (!cid) continue
        const order = ch?.attributes?.order ?? (i + 1)
        const title = String(ch?.attributes?.title || `第${order}话`).trim()
        chapters.set(`${mid}:${cid}`, title)
      }

      return new ComicDetails({
        title: String(data.title || pageTitle || slug).trim(),
        cover: this.absUrl(data.cover || '', BaozimhOrg.BASE),
        description: String(data.desc || data.description || pageDesc || '').trim(),
        tags: authors.length ? { '作者': authors } : {},
        url: pageUrl,
        chapters,
      })
    },

    loadEp: async (_comicId, epId) => {
      const [mid, cid] = String(epId || '').split(':')
      if (!mid || !cid) throw Error('无效章节标识')
      const res = await Network.get(
        `${BaozimhOrg.API}/api/v2/chapter/getinfo?m=${encodeURIComponent(mid)}&c=${encodeURIComponent(cid)}`,
        this.headers(),
      )
      if (res.status !== 200) throw Error(`HTTP ${res.status}`)
      const payload = JSON.parse(res.body)
      if (Number(payload?.code) !== 200) throw Error('获取章节图片失败')

      const imgInfo = payload?.data?.info?.images || {}
      const host = Number(imgInfo.line) === 2 ? BaozimhOrg.IMG_HOST_LINE2 : BaozimhOrg.IMG_HOST_DEFAULT
      const raw = typeof imgInfo.images === 'string' ? this.decodeImagePayload(imgInfo.images) : imgInfo.images
      if (!Array.isArray(raw)) throw Error('章节图片列表为空')

      const items = raw
        .map((item, idx) => ({
          order: Number(item?.order ?? idx + 1),
          idx,
          url: this.absUrl(typeof item === 'string' ? item : item?.url, host),
        }))
        .filter(item => item.url)
        .sort((a, b) => a.order - b.order || a.idx - b.idx)

      return { images: items.map(item => item.url) }
    },

    onImageLoad: () => ({
      headers: {
        'Referer': BaozimhOrg.BASE + '/',
        'User-Agent': BaozimhOrg.UA,
      },
    }),
  }
}
