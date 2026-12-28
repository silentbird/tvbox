import { isAndroidDevice, isIosDevice } from './mobile';

export function buildAbsoluteUrl(relativePath: string): string {
  return new URL(relativePath, window.location.origin).toString();
}

export interface ExternalPlayerLink {
  name: string;
  href: string;
  hint: string;
}

export function getExternalPlayerLinks(proxyPath: string): ExternalPlayerLink[] {
  const absolute = buildAbsoluteUrl(proxyPath);
  const encoded = encodeURIComponent(absolute);
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';

  const iina: ExternalPlayerLink = {
    name: 'IINA (macOS)',
    href: `iina://weblink?url=${encoded}`,
    hint: 'Mac 本地最强开源播放器',
  };
  const infuse: ExternalPlayerLink = {
    name: 'Infuse',
    href: `infuse://x-callback-url/play?url=${encoded}`,
    hint: 'iOS / macOS / Apple TV',
  };
  const vlc: ExternalPlayerLink = {
    name: 'VLC',
    href: `vlc://${absolute}`,
    hint: '跨平台播放器',
  };
  const potplayer: ExternalPlayerLink = {
    name: 'PotPlayer',
    href: `potplayer://${absolute}`,
    hint: 'Windows 播放器',
  };

  if (isIosDevice()) {
    return [infuse, vlc];
  }
  if (isAndroidDevice()) {
    return [vlc];
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return [iina, infuse, vlc];
  }
  if (/Windows/i.test(ua)) {
    return [potplayer, vlc];
  }
  return [vlc, iina, infuse, potplayer];
}

export function formatRelativeDate(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
