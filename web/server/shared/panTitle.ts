export interface VodPlaySourceLike {
  episodes: Array<{ name: string; url: string }>;
}

const GENERIC_PAN_FOLDER_RE =
  /^(?:s0*\d{1,2}|第?\s*[0-9一二三四五六七八九十两]+\s*季|season\s*\d+|4k|2k|2160p|1080p|720p|hdr\d*\+?|dv|sdr|全集|正片|合集|国语|粤语|中字|字幕|电影|剧集|电视剧|综艺|动漫|短剧|资源|视频|新建文件夹)$/i;

function decodePathComponentSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * 从百度网盘分享 JSON URL 的 path 字段中提取分享根目录名。
 * 例如 "/sharelink.../天.赋（2026）/S01/Gift.S01E01.mkv" -> "天.赋（2026）"。
 * 可避免部分外部百度盘搜爬虫并发拉取详情时串用其他条目的 vod_name。
 */
export function extractBaiduShareFolderTitle(
  sources: ReadonlyArray<VodPlaySourceLike> | undefined,
): string | null {
  if (!sources || sources.length === 0) return null;
  for (const src of sources) {
    const sample = src.episodes.slice(0, 3);
    for (const ep of sample) {
      const url = ep.url?.trim();
      if (!url || !url.startsWith('{') || !url.includes('"path"')) continue;
      try {
        const parsed = JSON.parse(url) as { path?: unknown };
        if (typeof parsed.path !== 'string' || !parsed.path) continue;
        const decoded = decodePathComponentSafe(parsed.path).replace(/\+/g, ' ');
        const segments = decoded
          .split('/')
          .map(s => s.trim())
          .filter(Boolean);
        if (segments.length < 3) continue;
        if (!/^sharelink/i.test(segments[0])) continue;
        const folder = segments[1];
        if (!folder || GENERIC_PAN_FOLDER_RE.test(folder)) continue;
        return folder;
      } catch {
        // ignore malformed JSON
      }
    }
  }
  return null;
}

export function getEffectiveVodName(vodInfo: {
  vod_name: string;
  sources?: ReadonlyArray<VodPlaySourceLike>;
}): string {
  return extractBaiduShareFolderTitle(vodInfo.sources) || vodInfo.vod_name;
}
