export type ShellPlatform = 'android' | 'ios' | 'windows' | 'macos' | 'macosX64';

export interface ShellReleaseAsset {
  platform: ShellPlatform;
  version: string;
  fileName: string;
  downloadUrl: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface ShellLatestReleaseInfo {
  repo: string;
  tagName: string;
  releaseUrl: string;
  releaseTitle: string;
  releaseNotes: string;
  publishedAt: string;
  defaultMirrorPrefix: string;
  checkedAt: number;
  platforms: Partial<Record<ShellPlatform, ShellReleaseAsset>>;
}

interface GithubReleaseAssetRaw {
  name?: string;
  browser_download_url?: string;
  size?: number;
  updated_at?: string;
}

interface GithubReleaseRaw {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  assets?: GithubReleaseAssetRaw[];
}

const DEFAULT_REPO = 'silentbird/tvbox';
const CACHE_TTL_MS = 10 * 60 * 1000;

let cachedRelease: ShellLatestReleaseInfo | null = null;
let cachedAt = 0;
let inflightPromise: Promise<ShellLatestReleaseInfo> | null = null;

function parseVersionParts(raw: string): number[] {
  const cleaned = raw.trim().replace(/^v/i, '').split(/[-+]/)[0] || '';
  return cleaned
    .split('.')
    .map(part => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
}

export function compareReleaseVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

function normalizeMirrorPrefix(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function pickBestAsset(
  assets: GithubReleaseAssetRaw[],
  platform: ShellPlatform,
  matcher: RegExp,
  priorityScore: (name: string) => number,
): ShellReleaseAsset | undefined {
  let best: { item: ShellReleaseAsset; score: number } | null = null;
  for (const raw of assets) {
    const name = (raw.name || '').trim();
    const url = (raw.browser_download_url || '').trim();
    if (!name || !url) continue;
    const m = name.match(matcher);
    if (!m?.[1]) continue;
    const version = m[1];
    const score = priorityScore(name);
    const candidate: ShellReleaseAsset = {
      platform,
      version,
      fileName: name,
      downloadUrl: url,
      sizeBytes: typeof raw.size === 'number' && Number.isFinite(raw.size) ? raw.size : 0,
      updatedAt: raw.updated_at || '',
    };
    if (!best) {
      best = { item: candidate, score };
      continue;
    }
    const cmp = compareReleaseVersions(candidate.version, best.item.version);
    if (cmp > 0 || (cmp === 0 && score > best.score)) {
      best = { item: candidate, score };
    }
  }
  return best?.item;
}

async function fetchGithubReleaseJson(repo: string): Promise<GithubReleaseRaw> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'CineBox-Web-Updater/1.0',
  };
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const endpoints = [
    `https://api.github.com/repos/${repo}/releases/latest`,
    `https://api.github.com/repos/${repo}/releases/tags/latest`,
  ];

  let lastError = '无法连接 GitHub Release API';
  for (const endpoint of endpoints) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const resp = await fetch(endpoint, { headers, signal: ctrl.signal });
      if (resp.ok) {
        return (await resp.json()) as GithubReleaseRaw;
      }
      lastError = `GitHub API 返回 HTTP ${resp.status}`;
      if (resp.status !== 404) {
        break;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(lastError);
}

export async function getShellLatestRelease(options?: {
  force?: boolean;
}): Promise<ShellLatestReleaseInfo> {
  const force = Boolean(options?.force);
  const now = Date.now();
  if (!force && cachedRelease && now - cachedAt < CACHE_TTL_MS) {
    return cachedRelease;
  }

  if (inflightPromise) {
    return inflightPromise;
  }

  const repo = (process.env.GITHUB_RELEASE_REPO || DEFAULT_REPO).trim() || DEFAULT_REPO;
  const defaultMirrorPrefix = normalizeMirrorPrefix(process.env.GITHUB_MIRROR_PREFIX);

  const task = (async (): Promise<ShellLatestReleaseInfo> => {
    try {
      const raw = await fetchGithubReleaseJson(repo);
      const assets = Array.isArray(raw.assets) ? raw.assets : [];

      const android = pickBestAsset(
        assets,
        'android',
        /^CineBox-Android-v([0-9]+(?:\.[0-9]+)*).*\.apk$/i,
        name => {
          const low = name.toLowerCase();
          if (low.includes('release')) return 10;
          if (low.includes('debug')) return 1;
          return 5;
        },
      );

      const ios = pickBestAsset(
        assets,
        'ios',
        /^CineBox-iOS-v([0-9]+(?:\.[0-9]+)*).*\.ipa$/i,
        name => {
          const low = name.toLowerCase();
          return low.includes('avplayer') ? 2 : 10;
        },
      );

      const windows = pickBestAsset(
        assets,
        'windows',
        /^CineBox-Desktop-v([0-9]+(?:\.[0-9]+)*).*\.exe$/i,
        name => {
          const low = name.toLowerCase();
          if (low.includes('setup')) return 10;
          return 5;
        },
      );

      const macos = pickBestAsset(
        assets,
        'macos',
        /^CineBox-Desktop-v([0-9]+(?:\.[0-9]+)*).*macOS.*\.dmg$/i,
        name => {
          const low = name.toLowerCase();
          if (low.includes('universal')) return 12;
          if (low.includes('arm64') || low.includes('aarch64')) return 10;
          if (low.includes('x64') || low.includes('x86_64')) return 2;
          return 6;
        },
      );

      const macosX64 = pickBestAsset(
        assets,
        'macosX64',
        /^CineBox-Desktop-v([0-9]+(?:\.[0-9]+)*).*macOS.*(?:x64|x86_64|universal).*\.dmg$/i,
        name => {
          const low = name.toLowerCase();
          if (low.includes('x64') || low.includes('x86_64')) return 10;
          if (low.includes('universal')) return 8;
          return 4;
        },
      );

      const info: ShellLatestReleaseInfo = {
        repo,
        tagName: raw.tag_name || 'latest',
        releaseUrl: raw.html_url || `https://github.com/${repo}/releases/latest`,
        releaseTitle: raw.name || 'CineBox Latest Builds',
        releaseNotes: (raw.body || '').trim(),
        publishedAt: raw.published_at || '',
        defaultMirrorPrefix,
        checkedAt: Date.now(),
        platforms: {
          ...(android ? { android } : {}),
          ...(ios ? { ios } : {}),
          ...(windows ? { windows } : {}),
          ...(macos ? { macos } : {}),
          ...(macosX64 ? { macosX64 } : {}),
        },
      };

      cachedRelease = info;
      cachedAt = Date.now();
      return info;
    } catch (err) {
      if (cachedRelease) {
        return cachedRelease;
      }
      throw err;
    } finally {
      inflightPromise = null;
    }
  })();

  inflightPromise = task;
  return task;
}
