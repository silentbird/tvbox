export type IptvSourceType = 'm3u' | 'txt' | 'tvbox_lives' | 'inline';

export interface IptvSourceConfig {
  id: string;
  name: string;
  type: IptvSourceType;
  url: string;
  /** Inline raw M3U / TXT content when type === 'inline' */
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
  start: number; // epoch ms
  end: number;   // epoch ms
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
