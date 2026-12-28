import assert from 'node:assert/strict';
import test from 'node:test';
import { groupEpisodesByTmdb, resolveEpisodeResume } from '../src/lib/tmdbMatcher';
import type { VodInfo, VodMetadata, WatchHistoryItem } from '../src/lib/types';

const meta: VodMetadata = {
  title: '现在就出发', mediaType: 'tv', tmdbID: 231620, season: 4,
  genreIds: [10764], genres: ['真人秀'], seasons: [], imageBase: '', cast: [],
  episodes: [
    { number: 1, name: '第1期上：看见蔚蓝生机', airDate: '2026-10-10' },
    { number: 2, name: '第1期下：神秘的热带雨林', airDate: '2026-10-11' },
    { number: 3, name: '第2期上：哞哞来了！', airDate: '2026-10-17' },
    { number: 4, name: '第2期下：热舞的哞哞', airDate: '2026-10-18' },
  ],
  specials: [
    { number: 131, name: '先导片上', airDate: '2026-10-01' },
    { number: 132, name: '先导片下', airDate: '2026-10-01' },
    { number: 145, name: '第2期下纯享', airDate: '2026-10-18' },
  ],
};

const history: WatchHistoryItem = {
  id: 'a', siteKey: 'old', vodId: 'a', vodName: meta.title,
  tmdbType: 'tv', tmdbId: 231620, tmdbSeason: 4,
  sourceIndex: 0, playFlag: '咕噜4K', episodeIndex: 7, episodeName: '第2期下',
  episodeTitle: '第2期下：热舞的哞哞', progress: 3640.336917, duration: 4003.78, updatedAt: 1000,
};

const names = [
  '260905回顾特辑', '260906回顾特辑', '260913回顾特辑', '260919回顾特辑', '260920回顾特辑',
  '260926回顾特辑', '260927回顾特辑', '先导片上', '先导片下', '沙滩小黑脚纯享',
  '第1期上', '第1期上纯享', '第1期上纯享', '第1期下', '第1期下纯享', '第1期下纯享',
  '加更第1期', '第1期还有加更', '第1期花絮特辑', '第2期上', '第2期下', '第2期下纯享',
];

function resolve(list: string[], h = history, metadata = meta) {
  const episodes = list.map((name, i) => ({ name, url: 'video-' + i }));
  const info: VodInfo = {
    siteKey: 'new', vod_id: 'b', vod_name: metadata.title,
    sources: [{ flag: 'jinyingyun', episodes }, { flag: 'jinyingm3u8', episodes }],
  };
  return resolveEpisodeResume(h, info, 1, metadata, groupEpisodesByTmdb(episodes, metadata));
}

test('跨站续播第2期下，旧站下标 7 在金鹰是先导片，正确下标为 20', () => {
  const resume = resolve(names);
  assert.equal(resume?.episodeIndex, 20);
  assert.equal(resume?.episodeName, '第2期下');
  assert.equal(resume?.playFlag, 'jinyingm3u8');
  assert.equal(resume?.progress, history.progress);
  assert.equal(resume?.duration, history.duration);
  assert.equal(history.episodeIndex, 7);
});

test('同站换线、旧记录没有标题或分集顺序更新时，按当前分集匹配', () => {
  const old = { ...history, siteKey: 'new', vodId: 'b', episodeTitle: undefined };
  assert.equal(resolve(names, old)?.episodeIndex, 20);
  assert.equal(resolve(names, { ...old, playFlag: 'jinyingm3u8', sourceIndex: 1 })?.episodeIndex, 20);
  assert.equal(resolve(['先导片上', '20261018(第2期下)', '第2期上'], old)?.episodeIndex, 1);
});

test('记录与目标站命名不同也能按 TMDB 标题识别；分集缺失不借用上期、纯享或旧序号', () => {
  assert.equal(resolve(names, { ...history, episodeName: '8' })?.episodeIndex, 20);
  assert.equal(resolve(names.filter(n => n !== '第2期下')), null);
  assert.equal(resolve(names, { ...history, episodeName: undefined, episodeTitle: undefined }), null);
  assert.equal(resolve(names, { ...history, tmdbSeason: 3 }), null);
  assert.equal(resolve(names, { ...history, tmdbId: 77 }), null);
});

test('不把综艺数字顺序当跨站集号；同线路可保留没有名称的旧记录', () => {
  assert.equal(resolve(names, { ...history, episodeName: '4', episodeTitle: undefined }), null);
  const same = { ...history, siteKey: 'new', vodId: 'b', playFlag: 'jinyingm3u8', sourceIndex: 1,
    episodeIndex: 19, episodeName: undefined, episodeTitle: undefined };
  assert.equal(resolve(names, same)?.episodeIndex, 19);
  assert.equal(resolve(names, { ...same, episodeIndex: 100 }), null);
});

test('明确记录的特别篇和电影单片都能续播，正片与先导片互不混用', () => {
  assert.equal(resolve(names, { ...history, episodeIndex: 0, episodeName: '先导片上', episodeTitle: '先导片上' })?.episodeIndex, 7);
  const movie = { ...meta, mediaType: 'movie' as const, season: undefined, episodes: [], specials: [] };
  assert.equal(resolve(['正片'], { ...history, tmdbType: 'movie', episodeName: '蓝光', episodeTitle: undefined }, movie)?.episodeIndex, 0);
});

const stored = { ...history, siteKey: 'new', vodId: 'b', playFlag: 'jinyingm3u8', sourceIndex: 1 };
function catalog(...lines: [string, string[]][]): VodInfo {
  return {
    siteKey: 'new', vod_id: 'b', vod_name: meta.title,
    sources: lines.map(([flag, list]) => ({
      flag, episodes: list.map((name, i) => ({ name, url: flag + '-' + i })),
    })),
  };
}

test('首页、历史续播先找原线路，再查同一集；线路及分集顺序变化不能沿用旧下标', async () => {
  const { resolveHistoryPlayback } = await import('../src/lib/tmdbMatcher');
  const info = catalog(['jinyingm3u8', names], ['其它', ['第2期下']]);
  const match = resolveHistoryPlayback(stored, info, meta);
  assert.equal(match?.sourceIndex, 0);
  assert.equal(match?.episodeIndex, 20);
  assert.equal(match?.progress, 3640.336917);
  const latest = catalog(['jinyingm3u8', ['节目预告', ...names]]);
  assert.equal(resolveHistoryPlayback(stored, latest, meta)?.episodeIndex, 21);
});

test('原线路缺集时只切换到已核实的同集，所有线路都缺集时停止续播', async () => {
  const { resolveHistoryPlayback } = await import('../src/lib/tmdbMatcher');
  const missing = names.filter(n => n !== '第2期下');
  const info = catalog(['备用', ['先导片上', '20261018(第2期下)']], ['jinyingm3u8', missing]);
  assert.equal(resolveHistoryPlayback(stored, info, meta)?.playFlag, '备用');
  assert.equal(resolveHistoryPlayback(stored, info, meta)?.episodeIndex, 1);
  assert.equal(resolveHistoryPlayback(stored, catalog(['其它', missing]), meta), null);
  assert.equal(resolveHistoryPlayback({ ...stored, tmdbSeason: 2 }, info, meta), null);
  assert.equal(resolveHistoryPlayback({ ...stored, vodId: 'c' }, info, meta), null);
});

test('无 TMDB 目录时按同名分集续播，不能把纯数字混排或上一季当成当前集', async () => {
  const { resolveHistoryPlayback } = await import('../src/lib/tmdbMatcher');
  const info = catalog(['jinyingm3u8', names]);
  assert.equal(resolveHistoryPlayback({ ...stored, episodeTitle: undefined }, info, null)?.episodeIndex, 20);
  assert.equal(resolveHistoryPlayback({ ...stored, episodeName: '8' }, info, null), null);
  const numeric = catalog(['jinyingm3u8', names.map((_, i) => String(i + 1))]);
  assert.equal(resolveHistoryPlayback({ ...stored, episodeName: '8' }, numeric, meta), null);
  assert.equal(resolveHistoryPlayback({ ...stored, episodeName: '8' }, info, meta)?.episodeIndex, 20);
});

test('等节目目录确认原线路的带日期标题后再决定是否切线', async () => {
  const { resolveHistoryPlayback } = await import('../src/lib/tmdbMatcher');
  const info = catalog(['备用', ['第2期下']], ['jinyingm3u8', ['先导片上', '20261018(第2期下)']]);
  assert.equal(resolveHistoryPlayback(stored, info, null, true), null);
  assert.equal(resolveHistoryPlayback(stored, info, meta)?.sourceIndex, 1);
  assert.equal(resolveHistoryPlayback(stored, info, null)?.sourceIndex, 0);
});

test('分集名相同但目录尚未确认季数时，不用未校验的顺序起播', async () => {
  const { resolveHistoryPlayback } = await import('../src/lib/tmdbMatcher');
  const info = catalog(['jinyingm3u8', names]);
  assert.equal(resolveHistoryPlayback(stored, info, null, true), null);
  assert.equal(resolveHistoryPlayback(stored, info, { ...meta, season: 3 }), null);
  assert.equal(resolveHistoryPlayback(stored, info, meta)?.episodeIndex, 20);
});
