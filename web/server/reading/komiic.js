// Komiic (komiic.cc) Venera 漫画源
// 镜像域名 komiic.cc 在大陆服务端可直连，原域名 komiic.com / public.komiic.com 会被重置。
// 正文使用 imagesByChapterId + /api/image/{kid}（带章节页 Referer）按页取图，
// 避免 imageTicketsByChapterId 在打开章节时一次性预扣整章游客额度（按 IP 限 300 张/24h）。
class Komiic extends ComicSource {
  name = 'Komiic'
  key = 'komiic'
  version = '1.0.0'
  minAppVersion = '1.0.0'
  url = 'https://komiic.cc'

  static BASE = 'https://komiic.cc'
  static UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

  headers(referer = Komiic.BASE + '/') {
    return {
      'User-Agent': Komiic.UA,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: Komiic.BASE,
      Referer: referer,
    }
  }

  rewriteUrl(raw) {
    const s = String(raw || '').trim()
    if (!s) return ''
    const abs = /^https?:\/\//i.test(s) ? s : `${Komiic.BASE}${s.startsWith('/') ? '' : '/'}${s}`
    return abs.replace(/^(https?:\/\/)([^/]*?)komiic\.com(?=\/|$)/i, '$1$2komiic.cc')
  }

  async gql(operationName, query, variables = {}) {
    const res = await Network.post(`${Komiic.BASE}/api/query`, this.headers(), {
      operationName,
      variables,
      query,
    })
    if (res.status !== 200) throw Error(`Komiic HTTP ${res.status}`)
    const payload = JSON.parse(res.body)
    if (Array.isArray(payload?.errors) && payload.errors.length) {
      const msg = String(payload.errors[0]?.message || '接口错误')
      if (/quota|image limit|daily image|rate limit/i.test(msg)) {
        throw Error('Komiic 游客每日图片额度（300 张/天）已用尽')
      }
      throw Error(msg)
    }
    return payload?.data || {}
  }

  formatSerial(raw) {
    const s = String(raw ?? '').trim()
    if (/^\d+$/.test(s)) return String(Number(s))
    return s
  }

  formatChapterTitle(ch) {
    const serial = this.formatSerial(ch?.serial)
    const title = String(ch?.title || '').trim()
    if (ch?.type === 'book') return title ? `第${serial}卷 ${title}` : `第${serial}卷`
    if (ch?.type === 'chapter') return title ? `第${serial}话 ${title}` : `第${serial}话`
    return title || `番外 ${serial || ''}`.trim()
  }

  search = {
    load: async (keyword) => {
      const kw = String(keyword || '').trim()
      if (!kw) return { comics: [], maxPage: 0 }
      const data = await this.gql(
        'searchComicAndAuthorQuery',
        `query searchComicAndAuthorQuery($keyword: String!) {
          searchComicsAndAuthors(keyword: $keyword) {
            comics {
              id
              title
              status
              year
              imageUrl
              authors { id name }
              categories { id name }
            }
          }
        }`,
        { keyword: kw },
      )
      const list = Array.isArray(data?.searchComicsAndAuthors?.comics)
        ? data.searchComicsAndAuthors.comics
        : []
      return {
        comics: list.map(c => new Comic({
          id: String(c.id),
          title: String(c.title || '').trim(),
          subTitle: Array.isArray(c.authors) && c.authors.length ? String(c.authors[0]?.name || '').trim() : '',
          cover: this.rewriteUrl(c.imageUrl),
          tags: Array.isArray(c.categories) ? c.categories.map(t => String(t?.name || '').trim()).filter(Boolean) : [],
        })),
        maxPage: 1,
      }
    },
    optionList: [],
  }

  comic = {
    loadInfo: async (id) => {
      const comicId = String(id || '').trim()
      if (!comicId) throw Error('无效作品标识')
      const [detailData, chapterData] = await Promise.all([
        this.gql(
          'comicById',
          `query comicById($comicId: ID!) {
            comicById(comicId: $comicId) {
              id
              title
              status
              year
              imageUrl
              description
              authors { id name }
              categories { id name }
            }
          }`,
          { comicId },
        ),
        this.gql(
          'chapterByComicId',
          `query chapterByComicId($comicId: ID!) {
            chaptersByComicId(comicId: $comicId, includeSpecials: true) {
              id
              serial
              type
              title
              size
            }
          }`,
          { comicId },
        ),
      ])
      const info = detailData?.comicById
      if (!info) throw Error('未找到作品详情')
      const rawChapters = Array.isArray(chapterData?.chaptersByComicId)
        ? chapterData.chaptersByComicId.slice()
        : []
      const rank = { book: 0, chapter: 1, special: 2 }
      rawChapters.sort((a, b) => {
        const ra = rank[a?.type] ?? 3
        const rb = rank[b?.type] ?? 3
        if (ra !== rb) return ra - rb
        const sa = parseFloat(String(a?.serial ?? ''))
        const sb = parseFloat(String(b?.serial ?? ''))
        if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb
        return String(a?.id || '').localeCompare(String(b?.id || ''))
      })
      const chapters = new Map()
      for (const ch of rawChapters) {
        const cid = String(ch?.id || '').trim()
        if (!cid) continue
        chapters.set(cid, this.formatChapterTitle(ch))
      }
      const authors = Array.isArray(info.authors) ? info.authors.map(a => String(a?.name || '').trim()).filter(Boolean) : []
      const categories = Array.isArray(info.categories) ? info.categories.map(c => String(c?.name || '').trim()).filter(Boolean) : []
      const tags = {}
      if (authors.length) tags['作者'] = authors
      if (categories.length) tags['标签'] = categories
      return new ComicDetails({
        title: String(info.title || '').trim(),
        cover: this.rewriteUrl(info.imageUrl),
        description: String(info.description || '').trim(),
        tags,
        url: `${Komiic.BASE}/comic/${comicId}`,
        chapters,
      })
    },

    loadEp: async (_comicId, epId) => {
      const chapterId = String(epId || '').trim()
      if (!chapterId) throw Error('无效章节标识')
      const data = await this.gql(
        'imagesByChapterId',
        `query imagesByChapterId($chapterId: ID!) {
          imagesByChapterId(chapterId: $chapterId) {
            id
            kid
            height
            width
          }
        }`,
        { chapterId },
      )
      const list = Array.isArray(data?.imagesByChapterId) ? data.imagesByChapterId : []
      return {
        images: list
          .map(img => String(img?.kid || '').trim())
          .filter(Boolean)
          .map(kid => `${Komiic.BASE}/api/image/${kid}`),
      }
    },

    onImageLoad: (url, comicId, epId) => ({
      url,
      headers: {
        Referer: `${Komiic.BASE}/comic/${comicId}/chapter/${epId}/page/1`,
        'User-Agent': Komiic.UA,
      },
    }),
  }
}
