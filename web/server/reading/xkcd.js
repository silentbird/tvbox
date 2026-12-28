// xkcd by Randall Munroe · https://xkcd.com/license.html · CC BY-NC 2.5
class Xkcd extends ComicSource {
  name = 'xkcd 中文站'
  key = 'xkcd-cn'
  search = {
    load: async keyword => {
      const response = await Network.get('https://xkcd.com.cn/archive')
      if (response.status !== 200) throw Error('漫画目录加载失败')
      const doc = new HtmlDocument(response.body)
      const comics = doc.querySelectorAll('a[title]').map(a => ({
        id: a.attributes.href?.match(/^\/(\d+)\/?$/)?.[1], title: a.text.trim(), subTitle: 'Randall Munroe'
      })).filter(c => c.id && (keyword === c.id || c.title.includes(keyword) || keyword.toLowerCase() === 'xkcd'))
      return { comics }
    }
  }
  comic = {
    loadInfo: async id => ({ chapters: { [id]: '第 ' + id + ' 则' }, url: 'https://xkcd.com.cn/' + id + '/' }),
    loadEp: async id => {
      const doc = new HtmlDocument((await Network.get('https://xkcd.com.cn/' + id + '/')).body)
      const src = doc.querySelector('#comic img').attributes.src
      return { images: [src.startsWith('//') ? 'https:' + src : src] }
    }
  }
}
