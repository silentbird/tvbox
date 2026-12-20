import type { LiveDanmakuEvent, LiveDanmakuSegment, WebLivePlatform } from './liveTypes';

export interface ActiveSuperchatItem {
  key: string;
  id?: string;
  platform: WebLivePlatform;
  roomId: string;
  source?: 'a' | 'b';
  user: string;
  uid?: string;
  avatar?: string;
  text: string;
  segments?: LiveDanmakuSegment[];
  color?: string;
  bgColor?: string;
  price: number;
  duration: number;
  receivedAt: number;
  expiresAt: number;
  scLabel: string;
  scPriority: number;
}

export interface SuperchatTheme {
  headFrom: string;
  headTo: string;
  bodyBg: string;
  pillBg: string;
  border: string;
  accent: string;
  badgeBg: string;
  badgeText: string;
}

export const SUPERCHAT_PLATFORM_LABEL: Record<WebLivePlatform, string> = {
  bilibili: 'B站',
  huya: '虎牙',
  douyu: '斗鱼',
  douyin: '抖音',
};

const TIER_BLUE: SuperchatTheme = {
  headFrom: '#1d6fa5',
  headTo: '#2b8cc4',
  bodyBg: 'rgba(20, 48, 74, 0.82)',
  pillBg: 'rgba(29, 82, 122, 0.5)',
  border: 'rgba(56, 189, 248, 0.56)',
  accent: '#38bdf8',
  badgeBg: '#38bdf8',
  badgeText: '#082032',
};

const TIER_CYAN: SuperchatTheme = {
  headFrom: '#0f766e',
  headTo: '#14b8a6',
  bodyBg: 'rgba(14, 54, 54, 0.82)',
  pillBg: 'rgba(15, 92, 86, 0.5)',
  border: 'rgba(45, 212, 191, 0.56)',
  accent: '#2dd4bf',
  badgeBg: '#2dd4bf',
  badgeText: '#042f2e',
};

const TIER_AMBER: SuperchatTheme = {
  headFrom: '#b45309',
  headTo: '#d97706',
  bodyBg: 'rgba(62, 38, 12, 0.84)',
  pillBg: 'rgba(146, 64, 14, 0.5)',
  border: 'rgba(251, 191, 36, 0.6)',
  accent: '#fbbf24',
  badgeBg: '#fbbf24',
  badgeText: '#1c1104',
};

const TIER_ORANGE: SuperchatTheme = {
  headFrom: '#c2410c',
  headTo: '#ea580c',
  bodyBg: 'rgba(68, 27, 13, 0.84)',
  pillBg: 'rgba(154, 52, 18, 0.52)',
  border: 'rgba(251, 146, 60, 0.62)',
  accent: '#fb923c',
  badgeBg: '#fb923c',
  badgeText: '#230d05',
};

const TIER_RED: SuperchatTheme = {
  headFrom: '#9f1239',
  headTo: '#dc2626',
  bodyBg: 'rgba(64, 15, 25, 0.86)',
  pillBg: 'rgba(159, 18, 57, 0.52)',
  border: 'rgba(248, 113, 113, 0.64)',
  accent: '#f87171',
  badgeBg: '#f87171',
  badgeText: '#29070d',
};

const TIER_DOUYIN_PRIV: SuperchatTheme = {
  headFrom: '#9d174d',
  headTo: '#db2777',
  bodyBg: 'rgba(64, 16, 42, 0.85)',
  pillBg: 'rgba(131, 24, 67, 0.52)',
  border: 'rgba(244, 114, 182, 0.62)',
  accent: '#f472b6',
  badgeBg: '#f472b6',
  badgeText: '#2b0719',
};

const TIER_DOUYIN_SCREEN: SuperchatTheme = {
  headFrom: '#4338ca',
  headTo: '#7c3aed',
  bodyBg: 'rgba(34, 24, 68, 0.84)',
  pillBg: 'rgba(76, 29, 149, 0.5)',
  border: 'rgba(167, 139, 250, 0.58)',
  accent: '#a78bfa',
  badgeBg: '#a78bfa',
  badgeText: '#140c2e',
};

export function getSuperchatTheme(sc: {
  platform: WebLivePlatform;
  price?: number;
  scLabel?: string;
  scPriority?: number;
}): SuperchatTheme {
  const price = Number(sc.price) || 0;
  if (price >= 1000) return TIER_RED;
  if (price >= 500) return TIER_ORANGE;
  if (price >= 100) return TIER_AMBER;
  if (price >= 50) return TIER_CYAN;
  if (price > 0) return TIER_BLUE;

  if (sc.platform === 'douyin') {
    if ((sc.scPriority ?? 0) >= 20 || sc.scLabel?.includes('特权')) {
      return TIER_DOUYIN_PRIV;
    }
    return TIER_DOUYIN_SCREEN;
  }
  if (sc.platform === 'douyu') return TIER_ORANGE;
  if (sc.platform === 'huya') return TIER_AMBER;
  return TIER_BLUE;
}

export function formatSuperchatBadge(sc: { price?: number; scLabel?: string }): string {
  const price = Number(sc.price) || 0;
  if (price > 0) {
    const formatted = Number.isInteger(price) ? String(price) : price.toFixed(1).replace(/\.0$/, '');
    return `¥${formatted}`;
  }
  return sc.scLabel || '醒目留言';
}

export function formatSuperchatRemaining(remainSec: number): string {
  const sec = Math.max(0, Math.ceil(remainSec));
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return m > 0 ? `${h}h${m}m` : `${h}h`;
  }
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }
  return `${sec}s`;
}

/** 金额高 -> 低；同金额时按优先级高 -> 低；再按发送时间新 -> 旧 */
export function compareSuperchats(a: ActiveSuperchatItem, b: ActiveSuperchatItem): number {
  if (b.price !== a.price) return b.price - a.price;
  if (b.scPriority !== a.scPriority) return b.scPriority - a.scPriority;
  return b.receivedAt - a.receivedAt;
}

export function toActiveSuperchatItem(
  ev: LiveDanmakuEvent,
  source?: 'a' | 'b',
): ActiveSuperchatItem {
  const duration = Math.max(10, Math.min(7200, Number(ev.duration) || 60));
  const receivedAt = ev.receivedAt || Date.now();
  const expiresAt =
    typeof ev.expiresAt === 'number' && ev.expiresAt > receivedAt
      ? ev.expiresAt
      : receivedAt + duration * 1000;
  const stableId = ev.id ? String(ev.id) : `${receivedAt}_${ev.user || ''}_${ev.text.slice(0, 16)}`;
  const key = `${source ? `${source}:` : ''}${ev.platform}:${ev.roomId}:${stableId}`;
  return {
    key,
    id: ev.id,
    platform: ev.platform,
    roomId: ev.roomId,
    source,
    user: ev.user || '观众',
    uid: ev.uid,
    avatar: ev.avatar,
    text: ev.text,
    segments: ev.segments,
    color: ev.color,
    bgColor: ev.bgColor,
    price: Number(ev.price) || 0,
    duration,
    receivedAt,
    expiresAt,
    scLabel: ev.scLabel || '醒目留言',
    scPriority: Number(ev.scPriority) || 0,
  };
}

export function upsertSuperchatList(
  prev: ActiveSuperchatItem[],
  item: ActiveSuperchatItem,
  now = Date.now(),
  maxItems = 30,
): ActiveSuperchatItem[] {
  if (item.expiresAt <= now) {
    return prev.filter(x => x.expiresAt > now);
  }
  const map = new Map<string, ActiveSuperchatItem>();
  for (const existing of prev) {
    if (existing.expiresAt > now) {
      map.set(existing.key, existing);
    }
  }
  map.set(item.key, item);
  return Array.from(map.values()).sort(compareSuperchats).slice(0, maxItems);
}

export function removeSuperchatsByIds(
  prev: ActiveSuperchatItem[],
  platform: WebLivePlatform,
  roomId: string,
  deleteIds: string[],
  source?: 'a' | 'b',
): ActiveSuperchatItem[] {
  if (!deleteIds.length) return prev;
  const delSet = new Set(deleteIds.map(String));
  return prev.filter(item => {
    if (item.platform !== platform || item.roomId !== roomId) return true;
    if (source && item.source !== source) return true;
    return !item.id || !delSet.has(String(item.id));
  });
}
