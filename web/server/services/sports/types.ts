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
  relayUrl: string;
  relayToken: string;
  enableZhibo90: boolean;
  enable365Scores: boolean;
}

export interface SportsExternalSignal {
  id: string;
  provider: '90zhibo';
  label: string;
  rawId: string;
  fallbackUrl: string;
  resolvedUrl?: string;
}

export interface SportsIptvMatch {
  channelId: string;
  name: string;
  group: string;
  logo?: string;
  program?: string;
  confidence: number;
  lineCount: number;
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
  source: '365scores';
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
  status: 'live' | 'upcoming' | 'ended';
  stage?: string;
  score?: SportsScoreDetail;
  externalSignals: SportsExternalSignal[];
  iptvSignals: SportsIptvMatch[];
  sources: Array<'90zhibo' | '365scores'>;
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
    relayUrl: string;
    hasRelay: boolean;
    enableZhibo90: boolean;
    enable365Scores: boolean;
  };
}
