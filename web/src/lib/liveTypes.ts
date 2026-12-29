import { accountKey } from './accountSession';
export type LivePlatform = 'bilibili' | 'huya' | 'douyu' | 'douyin' | 'iptv' | 'direct';
export type WebLivePlatform = 'bilibili' | 'huya' | 'douyu' | 'douyin';

export interface LiveCategoryItem {
  id: string;
  label: string;
}

export interface LiveRoomCard {
  platform: WebLivePlatform;
  roomId: string;
  title: string;
  anchorName: string;
  avatar: string;
  cover: string;
  category: string;
  online: number;
  isLive: boolean;
}

export interface LiveQualityOption {
  value: number;
  label: string;
}

export interface LiveLineOption {
  value: string;
  label: string;
}

export interface LiveStreamSource {
  url: string;
  proxyUrl?: string;
  headers?: Record<string, string>;
  type: 'flv' | 'hls';
  quality: number;
  line?: string;
}

export interface LiveResolvedRoom {
  platform: LivePlatform;
  roomId: string;
  inputId: string;
  title: string;
  anchorName: string;
  anchorId: string;
  avatar: string;
  cover: string;
  isLive: boolean;
  online: number;
  qualities: LiveQualityOption[];
  requestedQuality: number;
  lines: LiveLineOption[];
  line?: string;
  sources: LiveStreamSource[];
}

export interface LiveRoomStatus {
  platform: LivePlatform;
  roomId: string;
  isLive: boolean;
  title: string;
  anchorName: string;
  avatar: string;
  cover: string;
  online: number;
}

export type LiveDanmakuSegment =
  | { type: 'text'; text: string }
  | {
      type: 'emoji';
      alt: string;
      url: string;
      width?: number;
      height?: number;
      isBig?: boolean;
    };

export interface LiveDanmakuEvent {
  type: 'message' | 'superchat' | 'superchat_delete' | 'status';
  platform: WebLivePlatform;
  roomId: string;
  id?: string;
  user?: string;
  uid?: string;
  avatar?: string;
  text: string;
  segments?: LiveDanmakuSegment[];
  color?: string;
  bgColor?: string;
  price?: number;
  duration?: number;
  expiresAt?: number;
  scLabel?: string;
  scPriority?: number;
  deleteIds?: string[];
  receivedAt: number;
}

export interface LiveSourceRef {
  platform: LivePlatform;
  roomId: string;
  anchorName: string;
  avatar?: string;
  title?: string;
}

export interface LiveFavoriteItem {
  id: string;
  platform: LivePlatform;
  roomId: string;
  anchorName: string;
  avatar: string;
  title: string;
  addedAt: number;
}

export interface LiveCropRect {
  enabled: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LiveDualMixState {
  main: 'a' | 'b';
  videoA: boolean;
  videoB: boolean;
  audioA: boolean;
  audioB: boolean;
  chatA: boolean;
  chatB: boolean;
  volumeA: number;
  volumeB: number;
  masterVolume: number;
  qualityA: number;
  qualityB: number;
  showStageDanmaku: boolean;
  danmakuColorA: string;
  danmakuColorB: string;
}

export interface LiveDualPreset {
  id: string;
  name: string;
  roomA: LiveSourceRef;
  roomB: LiveSourceRef;
  offset: number;
  baseBuffer: 3 | 5 | 8;
  chatOffset: number;
  mix: LiveDualMixState;
  miniCrop: { a: LiveCropRect; b: LiveCropRect };
  miniTransparency: number;
  createdAt: number;
  updatedAt: number;
}

export type LiveMultiLayout = '1+1' | '1+3' | '2x2' | '3x3';

export interface LiveMultiPreset {
  id: string;
  name: string;
  layout: LiveMultiLayout;
  slots: LiveSourceRef[];
  createdAt: number;
  updatedAt: number;
}

export interface LiveSettingsResponse {
  hasBilibiliCookie: boolean;
  bilibiliCookieMasked: string;
  hasDouyinCookie: boolean;
  douyinCookieMasked: string;
  defaultBaseBuffer: 3 | 5 | 8;
}

// ==================== IPTV Types ====================

export type IptvSourceType = 'm3u' | 'txt' | 'tvbox_lives' | 'inline';

export interface IptvSourceConfig {
  id: string;
  name: string;
  type: IptvSourceType;
  url: string;
  content?: string;
  epgUrl?: string;
  enabled: boolean;
  ua?: string;
  referer?: string;
  headers?: Record<string, string>;
  presetId?: string;
  repoUrl?: string;
  starsLabel?: string;
  builtin?: boolean;
  channelCount?: number;
  lastSyncAt?: number | null;
  lastError?: string | null;
}

export interface IptvPresetItem {
  id: string;
  name: string;
  description: string;
  repo: string;
  repoUrl: string;
  starsLabel: string;
  type: 'm3u' | 'txt' | 'inline';
  url: string;
  content?: string;
  epgUrl?: string;
  tags: string[];
  defaultEnabled: boolean;
}

export interface EpgProgram {
  channelId: string;
  title: string;
  desc?: string;
  start: number;
  end: number;
}

export interface IptvChannelLine {
  url: string;
  headers?: Record<string, string>;
  sourceId: string;
  sourceName: string;
  label?: string;
  protocol: 'https' | 'http';
  isIpv6: boolean;
  format: 'hls' | 'flv';
}

export interface IptvChannel {
  id: string;
  name: string;
  tvgId?: string;
  tvgName?: string;
  logo?: string;
  group: string;
  lines: IptvChannelLine[];
  hasHttps: boolean;
  hasIpv4: boolean;
  hasIpv6: boolean;
  currentProgram?: EpgProgram;
  nextProgram?: EpgProgram;
}

export interface IptvGroupSummary {
  name: string;
  count: number;
}

export interface IptvSettings {
  sources: IptvSourceConfig[];
  epgUrls: string[];
  autoSyncTvboxLives: boolean;
  hideIpv6: boolean;
}

export interface DiscoveredTvboxLive {
  name: string;
  url: string;
  epgUrl?: string;
  ua?: string;
  subscriptionName: string;
}

export interface IptvEpgStatus {
  dateKey: string;
  channelCount: number;
  updatedAt: number;
  loading: boolean;
  lastError: string | null;
}

export interface IptvSourcesResponse {
  settings: IptvSettings;
  discoveredTvboxLives: DiscoveredTvboxLive[];
  epgStatus: IptvEpgStatus;
  updatedAt: number;
  totalChannels: number;
  refreshing: boolean;
}

export interface IptvChannelsResponse {
  channels: IptvChannel[];
  groups: IptvGroupSummary[];
  total: number;
  updatedAt: number;
  epgStatus: IptvEpgStatus;
}

export const PLATFORM_META: Record<
  LivePlatform,
  { name: string; short: string; dotColor: string }
> = {
  bilibili: { name: '哔哩哔哩', short: 'B 站', dotColor: '#fb7299' },
  huya: { name: '虎牙', short: '虎牙', dotColor: '#f59e0b' },
  douyu: { name: '斗鱼', short: '斗鱼', dotColor: '#ff6b35' },
  douyin: { name: '抖音', short: '抖音', dotColor: '#fe2c55' },
  iptv: { name: '电视 IPTV', short: 'IPTV', dotColor: '#4cc38a' },
  direct: { name: '直播直链', short: '直链', dotColor: '#9ca3b4' },
};

// 斗鱼每次只返回当前 CDN 的流，换线需要用下一条线路的 ID 重新解析房间。
export function getNextDouyuLine(
  room: Pick<LiveResolvedRoom, 'platform' | 'lines' | 'line'> | null | undefined,
  selectedLine: string,
) {
  if (room?.platform !== 'douyu') return undefined;
  const current = selectedLine || room.line || room.lines[0]?.value;
  const index = room.lines.findIndex(line => line.value === current);
  return index >= 0 ? room.lines[index + 1]?.value : undefined;
}

export function formatOnlineCount(n?: number): string {
  if (!n || !Number.isFinite(n) || n <= 0) return '—';
  if (n >= 10000) {
    return `${(n / 10000).toFixed(1)}万`;
  }
  return n.toLocaleString('zh-CN');
}

export const DEFAULT_DUAL_MIX: LiveDualMixState = {
  main: 'b',
  videoA: true,
  videoB: true,
  audioA: true,
  audioB: true,
  chatA: true,
  chatB: false,
  volumeA: 100,
  volumeB: 45,
  masterVolume: 85,
  qualityA: 10000,
  qualityB: 10000,
  showStageDanmaku: true,
  danmakuColorA: '#5bb8f5',
  danmakuColorB: '#f59e0b',
};

export const FULL_CROP: LiveCropRect = {
  enabled: false,
  x: 0,
  y: 0,
  w: 1,
  h: 1,
};

// Local workspace persistence (multi-view slots & dual A/B working draft)
const MULTI_SLOTS_KEY = 'cinebox-live-multi-slots-v1';
const MULTI_LAYOUT_KEY = 'cinebox-live-multi-layout-v1';
const DUAL_DRAFT_KEY = 'cinebox-live-dual-draft-v1';

export interface DualDraft {
  roomA: LiveSourceRef | null;
  roomB: LiveSourceRef | null;
  offset: number;
  baseBuffer: 3 | 5 | 8;
  chatOffset: number;
  mix: LiveDualMixState;
  miniCrop: { a: LiveCropRect; b: LiveCropRect };
  miniTransparency: number;
}

export function loadMultiSlots(): LiveSourceRef[] {
  try {
    const raw = JSON.parse(localStorage.getItem(accountKey(MULTI_SLOTS_KEY)) || '[]');
    if (Array.isArray(raw)) {
      return raw.filter((x): x is LiveSourceRef => Boolean(x?.platform && x?.roomId)).slice(0, 9);
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveMultiSlots(slots: LiveSourceRef[]): void {
  try {
    localStorage.setItem(accountKey(MULTI_SLOTS_KEY), JSON.stringify(slots.slice(0, 9)));
  } catch {
    // ignore
  }
}

export function addRoomToMultiSlots(room: LiveSourceRef): LiveSourceRef[] {
  const current = loadMultiSlots();
  const exists = current.some(s => s.platform === room.platform && s.roomId === room.roomId);
  const next = exists ? current : [...current, room].slice(0, 9);
  saveMultiSlots(next);
  return next;
}

export function loadMultiLayout(): LiveMultiLayout {
  try {
    const v = localStorage.getItem(accountKey(MULTI_LAYOUT_KEY));
    if (v === '1+1' || v === '1+3' || v === '2x2' || v === '3x3') return v;
  } catch {
    // ignore
  }
  return '2x2';
}

export function saveMultiLayout(layout: LiveMultiLayout): void {
  try {
    localStorage.setItem(accountKey(MULTI_LAYOUT_KEY), layout);
  } catch {
    // ignore
  }
}

export function loadDualDraft(): DualDraft {
  const fallback: DualDraft = {
    roomA: null,
    roomB: null,
    offset: 0,
    baseBuffer: 3,
    chatOffset: 0,
    mix: { ...DEFAULT_DUAL_MIX },
    miniCrop: { a: { ...FULL_CROP }, b: { ...FULL_CROP } },
    miniTransparency: 0,
  };
  try {
    const raw = JSON.parse(localStorage.getItem(accountKey(DUAL_DRAFT_KEY)) || 'null') as Partial<DualDraft> | null;
    if (!raw || typeof raw !== 'object') return fallback;
    return {
      roomA: raw.roomA?.roomId ? raw.roomA : null,
      roomB: raw.roomB?.roomId ? raw.roomB : null,
      offset: Number.isFinite(raw.offset) ? Math.max(-60, Math.min(60, Number(raw.offset))) : 0,
      baseBuffer: raw.baseBuffer === 5 || raw.baseBuffer === 8 ? raw.baseBuffer : 3,
      chatOffset: Number.isFinite(raw.chatOffset) ? Math.max(-10, Math.min(30, Number(raw.chatOffset))) : 0,
      mix: { ...DEFAULT_DUAL_MIX, ...(raw.mix ?? {}) },
      miniCrop: {
        a: raw.miniCrop?.a ?? { ...FULL_CROP },
        b: raw.miniCrop?.b ?? { ...FULL_CROP },
      },
      miniTransparency: Number.isFinite(raw.miniTransparency)
        ? Math.max(0, Math.min(85, Number(raw.miniTransparency)))
        : 0,
    };
  } catch {
    return fallback;
  }
}

export function saveDualDraft(draft: DualDraft): void {
  try {
    localStorage.setItem(accountKey(DUAL_DRAFT_KEY), JSON.stringify(draft));
  } catch {
    // ignore
  }
}

export function assignDualSlot(slot: 'a' | 'b', room: LiveSourceRef): DualDraft {
  const draft = loadDualDraft();
  if (slot === 'a') draft.roomA = room;
  else draft.roomB = room;
  saveDualDraft(draft);
  return draft;
}
