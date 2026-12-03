import type AVPlayer from '@libmedia/avplayer';

export type AVPlayerClass = typeof AVPlayer;

let avPlayerPromise: Promise<AVPlayerClass> | null = null;

/**
 * 按需从 /vendor/avplayer/avplayer.js 加载 @libmedia/avplayer 预编译 ESM，
 * 正常 MP4/HLS 原生播放时 0 KB 额外开销，仅在需要前端 WASM 拆封装/音频软解时动态加载。
 */
export function loadAVPlayer(): Promise<AVPlayerClass> {
  if (!avPlayerPromise) {
    const entryUrl = '/vendor/avplayer/avplayer.js';
    avPlayerPromise = import(/* @vite-ignore */ entryUrl)
      .then(mod => {
        const cls = (mod.default ?? mod.AVPlayer ?? mod) as AVPlayerClass;
        if (typeof cls !== 'function') {
          throw new Error('AVPlayer 模块导出异常');
        }
        return cls;
      })
      .catch(err => {
        avPlayerPromise = null;
        throw err;
      });
  }
  return avPlayerPromise;
}
