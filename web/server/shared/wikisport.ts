// ah.html 把 ?url= 之后的全部内容传给 HLS。URLSearchParams 会截断内层 &，并把 + 转为空格。
export const WIKISPORT_HLS_SOURCE = /^(?:(?:https:\/\/wikisport\.cc)?\/p\/ah\.html\?url=(.+)|https:\/\/[^?#]+\.m3u8(?:[?#].*)?)$/i;

export function parseWikisportHlsUrl(input: string): string | null {
  const match = WIKISPORT_HLS_SOURCE.exec(input);
  if (!match) return null;
  try {
    const value = match[1] || input;
    const url = new URL(/^https:\/\//i.test(value) ? value : decodeURIComponent(value));
    if (url.protocol !== 'https:' || !/\.m3u8$/i.test(url.pathname) || url.username || url.password) {
      return null;
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host === 'host.docker.internal' || /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) ||
      /^\[(?:fc|fd|fe[89ab]|ff|::)/i.test(host)
    ) return null;
    return url.href;
  } catch {
    return null;
  }
}
