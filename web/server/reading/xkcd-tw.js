// xkcd by Randall Munroe · https://xkcd.com/license.html · CC BY-NC 2.5
class XkcdTW extends ComicSource {
  name = 'xkcd 繁中站'
  key = 'xkcd-tw'
  async archive() {
    return JSON.parse((await Network.get('https://xkcd.tw/api/strips.json')).body)
  }
  search = {
    load: async keyword => ({
      comics: Object.values(await this.archive()).reverse()
        .filter(c => c.img_url && (keyword === String(c.id) || c.title.includes(keyword) || keyword.toLowerCase() === 'xkcd'))
        .map(c => new Comic({ id: String(c.id), title: c.title, subTitle: 'Randall Munroe' }))
    })
  }
  comic = {
    loadInfo: async id => ({ chapters: { [id]: '第 ' + id + ' 则' }, url: 'https://xkcd.tw/' + id }),
    loadEp: async id => {
      const src = (await this.archive())[id].img_url
      return { images: [src.startsWith('/') ? 'https://xkcd.tw' + src : src] }
    }
  }
}
