import { readMediaBytes } from './clientHlsProbe';

// 浏览器只提前读点播清单文本。分片和密钥始终由正式播放器在用户切换后请求。
const MAX_BYTES = 512 * 1024;
let pending = 0;
const playlists = new Map<string, {
  expiresAt: number;
  promise: ReturnType<typeof fetchPlaylist>;
}>();

async function fetchPlaylist(url: string) {
  try {
    const response = await fetch(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(3000),
    });
    const bytes = await readMediaBytes(response, MAX_BYTES + 1);
    if (!bytes.length || bytes.length > MAX_BYTES) return;
    const data = new TextDecoder().decode(bytes);
    if (!data.startsWith('#EXTM3U') || !/^#EXT-X-(?:ENDLIST\s*$|STREAM-INF:)/m.test(data)) return;
    return { url: response.url || url, data, size: bytes.length };
  } catch {
    // 不支持跨域或超时时由播放器按原请求策略加载。
    return;
  }
}

export function warmVodPlaylist(url: string) {
  if (!/\.m3u8(?:[?#]|$)/i.test(url)) return;
  const hit = playlists.get(url);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;
  if (pending >= 2) return;
  playlists.delete(url);
  if (playlists.size >= 4) playlists.delete(playlists.keys().next().value!);
  pending++;
  const promise = fetchPlaylist(url);
  playlists.set(url, { expiresAt: Date.now() + 90_000, promise });
  void promise.then(result => {
    pending--;
    if (!result && playlists.get(url)?.promise === promise) playlists.delete(url);
  });
  return promise;
}

export function clearVodPlaylists() {
  playlists.clear();
}

export function takeVodPlaylist(url: string) {
  const hit = playlists.get(url);
  playlists.delete(url);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;
}
