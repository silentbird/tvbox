export type SportCategory =
  | 'all'
  | 'tennis'
  | 'football'
  | 'basketball'
  | 'table_tennis'
  | 'badminton'
  | 'f1'
  | 'snooker'
  | 'other';

export interface SportsConfig {
  zhibo90BaseUrl: string;
  jrskanBaseUrl: string;
  relayUrl: string;
  relayToken: string;
  enableZhibo90: boolean;
  enableJrskan: boolean;
  enable365Scores: boolean;
}

export interface SportsExternalSignal {
  id: string;
  provider: '90zhibo' | 'jrskan';
  label: string;
  rawId: string;
  fallbackUrl: string;
  pageUrl?: string;
  resolvedUrl?: string;
}

export interface SportsScorePeriod {
  label: string;
  home: string;
  away: string;
}

export interface SportsScoreDetail {
  homeScore: string;
  awayScore: string;
  summary: string;
  periods: SportsScorePeriod[];
  statusText: string;
  source: '365scores' | 'jrskan';
  externalId?: string;
}

export interface SportsMatch {
  id: string;
  sport: Exclude<SportCategory, 'all'>;
  date: string; // YYYY-MM-DD (Asia/Shanghai)
  dateLabel: string;
  time: string; // HH:mm
  startTs: number;
  league: string;
  title: string;
  home: string;
  away: string;
  homeLogo?: string;
  awayLogo?: string;
  homeCode?: string;
  awayCode?: string;
  homeColor?: string;
  awayColor?: string;
  isHot?: boolean;
  status: 'live' | 'upcoming' | 'ended';
  stage?: string;
  score?: SportsScoreDetail;
  externalSignals: SportsExternalSignal[];
  sources: Array<'90zhibo' | 'jrskan' | '365scores'>;
}

export interface SportsScheduleStatus {
  zhibo90: {
    enabled: boolean;
    ok: boolean;
    blocked: boolean;
    via: 'relay' | 'direct' | 'none';
    count: number;
    error?: string;
  };
  jrskan: {
    enabled: boolean;
    ok: boolean;
    count: number;
    error?: string;
    stale?: boolean;
    baseUrl?: string;
  };
  scores365: {
    enabled: boolean;
    ok: boolean;
    count: number;
    error?: string;
  };
  updatedAt: number;
}

export interface SportsScheduleResponse {
  sport: SportCategory;
  matches: SportsMatch[];
  status: SportsScheduleStatus;
  configSummary: {
    zhibo90BaseUrl: string;
    jrskanBaseUrl: string;
    relayUrl: string;
    hasRelay: boolean;
    enableZhibo90: boolean;
    enableJrskan: boolean;
    enable365Scores: boolean;
  };
}

export type JrskanChannelKind = 'kbs' | 'mgxl' | 'sm' | 'pao' | 'oo' | 'wen' | 'txf' | 'other';

export interface JrskanChannel {
  id: string;
  steamId: string;
  label: string;
  playPath: string;
  kind: JrskanChannelKind;
  priority: number;
  directPlayable: boolean;
  pageUrl: string;
}

export interface JrskanChannelsResponse {
  ok: boolean;
  steamId: string;
  playHost?: string;
  pageUrl?: string;
  channels: JrskanChannel[];
  cached?: boolean;
  error?: string;
}

export interface JrskanResolveResponse {
  ok: boolean;
  steamId: string;
  playPath: string;
  kind?: JrskanChannelKind;
  url?: string;
  type?: 'hls';
  headers?: Record<string, string>;
  expiresAt?: number;
  pageUrl?: string;
  offline?: boolean;
  cached?: boolean;
  error?: string;
}
