import type Hls from 'hls.js';
import type mpegts from 'mpegts.js';

let hlsPromise: Promise<typeof Hls> | null = null;
let mpegtsPromise: Promise<typeof mpegts> | null = null;

/**
 * 按流类型懒加载 hls.js / mpegts.js：
 * - 避免 860KB+ 流媒体引擎阻塞 PlayPage / LiveWatchPage / LiveIptvPage 首次挂载；
 * - 网盘 MP4 直链零加载，HLS 直播不加载 mpegts，FLV 直播不加载 hls.js。
 */
export function loadHls(): Promise<typeof Hls> {
  if (!hlsPromise) {
    hlsPromise = import('hls.js')
      .then(m => m.default)
      .catch(err => {
        hlsPromise = null;
        throw err;
      });
  }
  return hlsPromise;
}

export function loadMpegts(): Promise<typeof mpegts> {
  if (!mpegtsPromise) {
    mpegtsPromise = import('mpegts.js')
      .then(m => m.default)
      .catch(err => {
        mpegtsPromise = null;
        throw err;
      });
  }
  return mpegtsPromise;
}
