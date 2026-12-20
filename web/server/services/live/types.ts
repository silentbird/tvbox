export type LivePlatform = 'bilibili' | 'huya' | 'douyu' | 'douyin' | 'iptv' | 'direct';
export type WebLivePlatform = 'bilibili' | 'huya' | 'douyu' | 'douyin';

export interface LiveCategoryItem {
  id: string;
  label: string;
  bilibili?: { parentAreaId: number; areaId: number };
  huya?: { gameId: number };
  douyu?: { cate2: string };
  douyin?: { key: string; label?: string };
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
  type: 'flv' | 'hls';
  quality: number;
  line?: string;
  headers?: Record<string, string>;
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
  id: string; // `${platform}:${roomId}`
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

export interface LiveSettings {
  bilibiliCookie: string;
  douyinCookie: string;
  defaultBaseBuffer: 3 | 5 | 8;
}
