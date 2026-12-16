import assert from 'node:assert/strict';
import test from 'node:test';
import {
  groupEpisodesByTmdb,
  isAmbiguousMixedVariety,
  matchEpisodesBatch,
} from '../src/lib/tmdbMatcher';
import { buildRankContext, compareRankedSources, evaluateSourceRank } from '../src/lib/sourceRanking';
import type { VodInfo, VodMetadata } from '../src/lib/types';

const meta: VodMetadata = {
  title: '好好生活', tmdbID: 343957, mediaType: 'tv', genreIds: [10764],
  genres: ['真人秀'], cast: [], seasons: [], imageBase: '',
  episodes: [
    { number: 1, airDate: '2026-11-28', name: '第1期：好好生活的公约' },
    { number: 2, airDate: '2026-12-05', name: '第2期：3小时听我的' },
    { number: 3, airDate: '2026-12-12', name: '第3期：“好好家族”的诞生' },
  ],
  specials: [
    { number: 1, airDate: '2026-11-28', name: '正片加码第1期' },
    { number: 2, airDate: '2026-11-29', name: '好好聊天第1期' },
    { number: 3, airDate: '2026-12-06', name: '好好聊天第2期' },
    { number: 4, airDate: '2026-12-13', name: '好好聊天第3期' },
  ],
};
const names = ['1', '2', '3', '4', '5', '6', '7'];
const source = names.map(name => ({ name, url: name }));

test('混排综艺的第4条对应第2期，正片切集跳过加码和聊天', () => {
  const group = groupEpisodesByTmdb(source, meta);
  assert.equal(group.byEpisodeIndex.get(3)?.ref, 'E2');
  assert.deepEqual(group.playableItems.map(item => item.primary?.idx), [0, 3, 5, 1, 2, 4, 6]);
  assert.equal(group.overflowCount, 0);
  assert.equal(matchEpisodesBatch(names, meta)[3], meta.episodes[1]);
});

test('手动对应优先于混排推断', () => {
  const group = groupEpisodesByTmdb(source, meta, { '4': 'S0E3' });
  assert.equal(group.byEpisodeIndex.get(3)?.ref, 'S0E3');
});

test('详情页缓存缺最后一个次日特别篇时，续播和选集仍指向第2期', () => {
  const group = groupEpisodesByTmdb(source.slice(0, 6), meta);
  assert.equal(group.byEpisodeIndex.get(3)?.title, '第2期：3小时听我的');
  assert.equal(group.byRef.get('E2')?.primary?.idx, 3);
  assert.equal(group.regularCount, 3);
  assert.equal(group.specialCount, 3);
  assert.equal(group.byRef.get('S0E4')?.primary, null);
});

test('普通剧集、缺正片、明确集号或日期缺失时保留原集号', () => {
  const drama = { ...meta, genreIds: [18], genres: ['剧情'] };
  const undated = { ...meta, specials: [{ number: 1 }, ...meta.specials.slice(1)] };
  const labeled = source.map(ep => ({ ...ep, name: '第' + ep.name + '集' }));
  for (const group of [
    groupEpisodesByTmdb(source, drama),
    groupEpisodesByTmdb(source.slice(0, 5), meta),
    groupEpisodesByTmdb(labeled, meta),
    groupEpisodesByTmdb(source, undated),
  ]) {
    assert.equal(group.byEpisodeIndex.get(3)?.ref, 'E4');
  }
});

const xirenS3Meta: VodMetadata = {
  title: '喜人奇妙夜',
  tmdbID: 257161,
  mediaType: 'tv',
  season: 3,
  genreIds: [10764, 35],
  genres: ['真人秀', '喜剧'],
  cast: [],
  seasons: [],
  imageBase: '',
  episodes: [
    { number: 1, airDate: '2026-12-11', name: '第1期上：初舞台排位赛！快乐回归～' },
    { number: 2, airDate: '2026-12-12', name: '第1期下：新老喜人大混战！笑就完了' },
    { number: 3, airDate: '2026-12-18', name: '第2期上' },
    { number: 4, airDate: '2026-12-19', name: '第2期下' },
    { number: 5, airDate: '2026-12-25', name: '第3期上' },
    { number: 6, airDate: '2026-12-26', name: '第3期下' },
  ],
  specials: [
    { number: 245, airDate: '2026-11-13', name: '第3季 回顾特辑' },
    { number: 251, airDate: '2026-12-04', name: '第3季 先导片' },
    { number: 255, airDate: '2026-12-11', name: '第3季 第1期上纯享版' },
    { number: 257, airDate: '2026-12-12', name: '第3季 第1期下纯享版' },
  ],
};

test('喜人奇妙夜S3 纯数字混排（苹果22条/橘汁3条）不再误绑正片与待播集，并降权于规范命名源', () => {
  const bare22 = Array.from({ length: 22 }, (_, i) => ({ name: String(i + 1), url: `u${i + 1}` }));
  const bare3 = Array.from({ length: 3 }, (_, i) => ({ name: String(i + 1), url: `u${i + 1}` }));
  const bare2 = Array.from({ length: 2 }, (_, i) => ({ name: String(i + 1), url: `u${i + 1}` }));
  const midSeasonNow = Date.parse('2026-12-17T03:00:00Z');
  const postSeasonNow = Date.parse('2027-02-01T00:00:00Z');

  assert.equal(isAmbiguousMixedVariety(bare22.map(e => e.name), xirenS3Meta, midSeasonNow), true);
  assert.equal(isAmbiguousMixedVariety(bare3.map(e => e.name), xirenS3Meta, midSeasonNow), true);
  // 恰好等于已播正片数的纯数字（如仅收录2期正片）保持正常匹配
  assert.equal(isAmbiguousMixedVariety(bare2.map(e => e.name), xirenS3Meta, midSeasonNow), false);
  // 整季播完后，只要存在早于首播日的先导/回顾特别篇且纯数字超出正片集数，依然判定为混排未对齐
  assert.equal(isAmbiguousMixedVariety(bare22.map(e => e.name), xirenS3Meta, postSeasonNow), true);

  const grp22 = groupEpisodesByTmdb(bare22, xirenS3Meta);
  assert.equal(grp22.isTmdbCanonical, false);
  assert.deepEqual(
    matchEpisodesBatch(bare22.map(e => e.name), xirenS3Meta),
    Array(22).fill(null),
  );

  // 选源排序：规范命名源（可精确匹配第1期上/下）必须排在纯数字混排源之前
  const ctx = buildRankContext('tv', xirenS3Meta);
  const pingguoInfo: VodInfo = {
    vod_id: '3375',
    vod_name: '喜人奇妙夜3',
    sources: [{ flag: '独家4k', episodes: bare22 }],
  };
  const namedInfo: VodInfo = {
    vod_id: '598640',
    vod_name: '喜人奇妙夜3',
    sources: [
      {
        flag: 'B超高清',
        episodes: [
          { name: '20261106直播回放：吕严化妆间突袭笑料不断', url: 'n1' },
          { name: '20261204先导片', url: 'n2' },
          { name: '20261211第1期上', url: 'n3' },
          { name: '20261212第1期下', url: 'n4' },
        ],
      },
    ],
  };
  const pingguoRank = evaluateSourceRank('WexAiPingGuo', '苹果┃秒播', pingguoInfo, ctx);
  const namedRank = evaluateSourceRank('cy_huayi', '初忆┃华谊影视', namedInfo, ctx);
  assert.equal(pingguoRank.bestFlag?.completeness.isComplete, false);
  assert.equal(pingguoRank.bestFlag?.completeness.score, 0);
  assert.equal(namedRank.bestFlag?.completeness.isComplete, true);
  assert.equal(namedRank.bestFlag?.completeness.score, 2);
  assert.ok(
    compareRankedSources(
      { confidence: 'sure', rank: namedRank },
      { confidence: 'sure', rank: pingguoRank },
    ) < 0,
  );
});

test('纯路透短视频线路不再击败规范正片线路', () => {
  const ctx = buildRankContext('tv', xirenS3Meta);
  const xianyuInfo: VodInfo = {
    vod_id: '130755573',
    vod_name: '喜人奇妙夜第三季',
    sources: [
      {
        flag: 'z360m3u8',
        episodes: [
          { name: '第20261204期先导片', url: 'z1' },
          { name: '第20261211期上', url: 'z2' },
          { name: '第20261212期下', url: 'z3' },
        ],
      },
      {
        flag: 'zhuzhu',
        episodes: [
          { name: '路透：这个胡先煦就这么跟喜宝打着一把伞～', url: 'l1' },
          { name: '路透：胡先煦现身喜人录制现场！期待住', url: 'l2' },
          { name: '路透：王安宇上班饭拍', url: 'l3' },
        ],
      },
    ],
  };
  const rank = evaluateSourceRank('LG_xianyu', '龍哥┃咸鱼影视', xianyuInfo, ctx);
  assert.equal(rank.bestFlag?.source.flag, 'z360m3u8');
  assert.equal(rank.bestFlag?.completeness.isComplete, true);
});
