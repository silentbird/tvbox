import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSmartSearchVariants,
  checkMediaTypeMismatch,
  extractBaiduShareFolderTitle,
  extractSourceYear,
  getEffectiveVodName,
  groupEpisodesByTmdb,
  isAmbiguousMixedVariety,
  isMovieEditionLabel,
  isPanOrPrioritySite,
  matchEpisodesBatch,
  matchSource,
  parsePlausibleYear,
  parseTitle,
  shouldNumberByOrder,
  stripSearchPunctuation,
  verifyResolvedSourceMatch,
  type SourceMatchTarget,
} from '../src/lib/tmdbMatcher';
import { prioritizePendingDetails } from '../src/lib/tmdbScanManager';
import { cleanPanSouNoteTitle, extractExplicitYearFromText } from '../server/services/pansou';
import { parseQuarkShareUrl } from '../server/services/quarkPan';
import { parseBaiduShareUrl } from '../server/services/baiduPan';
import {
  buildRankContext,
  compareRankedSources,
  detectDurationMismatch,
  evaluateSourceRank,
  isHardSourceMismatch,
  isShortDramaMismatch,
} from '../src/lib/sourceRanking';
import {
  estimateHlsDurationSec,
  makeRouteProbeKey,
  type HlsProbeResult,
} from '../src/lib/clientHlsProbe';
import { estimateHlsDurationSec as estimateServerHlsDurationSec } from '../server/services/hlsProbe';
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

// 两组片源只收录了首周正片，完整度比较应固定在第二周开播前。
const firstWeekNow = Date.parse('2026-12-15T03:00:00Z');

test('喜人奇妙夜S3 纯数字混排（苹果22条/橘汁3条）不再误绑正片与待播集，并降权于规范命名源', t => {
  t.mock.method(Date, 'now', () => firstWeekNow);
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

test('纯路透短视频线路不再击败规范正片线路', t => {
  t.mock.method(Date, 'now', () => firstWeekNow);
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

test('百度盘搜详情二次校验：排除错片/教程并修正并发串名，保留合法网盘与SEO片名', () => {
  const giftTarget: SourceMatchTarget = {
    mediaType: 'tv',
    titles: ['天赋', '기프트'],
    season: 1,
    year: 2026,
    episodeCount: 12,
  };
  const hitSure = matchSource('天赋', undefined, giftTarget);
  assert.deepEqual(hitSure, { confidence: 'sure', reason: null });

  const makeBaiduInfo = (vodName: string, sharePath: string): VodInfo => ({
    vod_id: 'surl',
    vod_name: vodName,
    sources: [
      {
        flag: '嘟嘟无限',
        episodes: [
          {
            name: '[4.63GB]ep01.mp4',
            url: JSON.stringify({ path: encodeURIComponent(sharePath) }),
          },
        ],
      },
    ],
  });

  // 1) 真实目录为 T.天赋异禀 / AI教程 / 2025电影《天赋的代价》 -> 彻底排除
  const giftedWrong = makeBaiduInfo(
    '2025动作惊悚片《天赋的代价》',
    '/sharelink0-426/T.天赋异禀/T.天赋异禀S01-S02.4K/S01/the.gifted.s01e01.mp4',
  );
  assert.equal(extractBaiduShareFolderTitle(giftedWrong.sources), 'T.天赋异禀');
  assert.equal(verifyResolvedSourceMatch(giftedWrong, hitSure!, giftTarget), null);

  const courseWrong = makeBaiduInfo(
    '2025动作惊悚片《天赋的代价》',
    '/sharelink289-252/AI短篇+网文通关攻略：让写作变现不再依赖天赋与文笔/01.mp4',
  );
  assert.equal(verifyResolvedSourceMatch(courseWrong, hitSure!, giftTarget), null);

  const movieWrong = makeBaiduInfo(
    '2025动作惊悚片《天赋的代价》',
    '/sharelink110-960/2025动作惊悚片《天赋的代价》/天赋的代价.2025.mp4',
  );
  assert.equal(verifyResolvedSourceMatch(movieWrong, hitSure!, giftTarget), null);

  // 2) 外部爬虫并发串名但真实网盘根目录为 天.赋（2026） -> 正确识别为精准匹配并还原展示名
  const realGiftPolluted = makeBaiduInfo(
    '2025动作惊悚片《天赋的代价》',
    '/sharelink110-817/天.赋（2026）/S01/Gift.S01E01.2026.mkv',
  );
  assert.equal(getEffectiveVodName(realGiftPolluted), '天.赋（2026）');
  assert.deepEqual(verifyResolvedSourceMatch(realGiftPolluted, hitSure!, giftTarget), {
    confidence: 'sure',
    reason: null,
  });

  // 3) 合法 SEO 尾巴 / 占位名 / URL 标题保持匹配；真正换了片名则排除
  for (const okName of ['天赋电视剧免费高清完整版在线观看', '天赋 剧情简介', '【韩剧】天赋(2026)', '未知片名', '', 'https://pan.quark.cn/s/abc']) {
    assert.deepEqual(
      verifyResolvedSourceMatch({ vod_name: okName, sources: [] }, hitSure!, giftTarget),
      { confidence: 'sure', reason: null },
    );
  }
  assert.equal(
    verifyResolvedSourceMatch({ vod_name: '高手下山,一拳定乾坤', sources: [] }, hitSure!, giftTarget),
    null,
  );
  assert.equal(
    verifyResolvedSourceMatch({ vod_name: '2025动作惊悚片《天赋的代价》', sources: [] }, hitSure!, giftTarget),
    null,
  );
});

test('详情年份补检、括号季数解析与网盘双语目录名', () => {
  const haohaoTarget: SourceMatchTarget = {
    mediaType: 'tv',
    titles: ['好好生活'],
    season: 1,
    year: 2026,
    episodeCount: 12,
  };
  const hitSure = { confidence: 'sure' as const, reason: null };

  // 搜索列表无年份，详情返回 2021 或尾部年份 2011 -> 降级为可能相关并标年份不符
  assert.deepEqual(
    verifyResolvedSourceMatch({ vod_name: '好好生活', vod_year: '2021', sources: [] }, hitSure, haohaoTarget),
    { confidence: 'possible', reason: '年份不符 · 2021' },
  );
  assert.deepEqual(
    verifyResolvedSourceMatch({ vod_name: '好好生活2011', sources: [] }, hitSure, haohaoTarget),
    { confidence: 'possible', reason: '年份不符 · 2011' },
  );
  // 1970-01-01 占位时间戳与 88855 异常数字不视为有效年份；"年份：2016" 可正确解析
  assert.equal(parsePlausibleYear('1970-01-01'), null);
  assert.equal(parsePlausibleYear('88855'), null);
  assert.equal(parsePlausibleYear('类型：剧情 / 地区：韩国 / 年份：2016'), 2016);

  // 括号内季数不再丢失：极速前进（第二季）在第 39 季应被排除
  assert.deepEqual(parseTitle('极速前进（第二季）'), { query: '极速前进', season: 2 });
  assert.equal(
    matchSource('极速前进（第二季）', undefined, {
      mediaType: 'tv',
      titles: ['极速前进'],
      season: 39,
      year: 2026,
      episodeCount: 12,
    }),
    null,
  );

  // 书名号带季数 & 网盘前缀/双语目录
  const signalS2: SourceMatchTarget = {
    mediaType: 'tv',
    titles: ['信号'],
    season: 2,
    year: 2026,
    episodeCount: 8,
  };
  assert.deepEqual(
    verifyResolvedSourceMatch({ vod_name: '| 悬疑犯罪剧《信号》第二季', sources: [] }, hitSure, signalS2),
    { confidence: 'sure', reason: null },
  );

  const obsessionTarget: SourceMatchTarget = {
    mediaType: 'movie',
    titles: ['痴迷', 'Obsession'],
    season: null,
    year: 2026,
    episodeCount: null,
  };
  for (const okName of ['C痴迷', '痴迷  4K恐怖', '痴迷 Obsession 2026']) {
    assert.deepEqual(
      verifyResolvedSourceMatch({ vod_name: okName, sources: [] }, hitSure, obsessionTarget),
      { confidence: 'sure', reason: null },
    );
  }
});

test('漫剧/短剧专站对常规长剧降权，但对动画/漫剧保留精准匹配', () => {
  const giftDramaMeta: VodMetadata = {
    title: '天赋',
    tmdbID: 302987,
    mediaType: 'tv',
    season: 1,
    runtime: 67,
    genreIds: [18],
    genres: ['剧情'],
    cast: [],
    seasons: [],
    episodes: [],
    specials: [],
    imageBase: '',
  };
  const donghuaMeta: VodMetadata = {
    ...giftDramaMeta,
    title: '持械入宋',
    runtime: 5,
    genreIds: [16, 10759, 18],
    genres: ['动画'],
  };
  assert.equal(isShortDramaMismatch('nodejs_manjuxifan', '漫剧|小喜', 'tv', giftDramaMeta), true);
  assert.equal(isShortDramaMismatch('nodejs_manjuxifan', '漫剧|小喜', 'movie', null), true);
  assert.equal(isShortDramaMismatch('nodejs_manjuxifan', '漫剧|小喜', 'tv', donghuaMeta), false);
  assert.equal(isShortDramaMismatch('花卷', '💓花卷┃4K💓‍', 'tv', giftDramaMeta), false);
});

test('大样本综艺多源排序复用完整性缓存且实测探针更新即时生效', () => {
  const largeVarietyMeta: VodMetadata = {
    title: '现在就出发',
    tmdbID: 231620,
    mediaType: 'tv',
    season: 4,
    genreIds: [10764, 35],
    genres: ['真人秀', '喜剧'],
    cast: [],
    seasons: [],
    imageBase: '',
    episodes: Array.from({ length: 50 }, (_, i) => ({
      number: i + 1,
      airDate: `2026-10-${String((i % 28) + 1).padStart(2, '0')}`,
      name: `第${Math.floor(i / 2) + 1}期${i % 2 === 0 ? '上' : '下'}`,
    })),
    specials: Array.from({ length: 40 }, (_, i) => ({
      number: i + 1,
      airDate: `2026-10-${String((i % 28) + 1).padStart(2, '0')}`,
      name: `第${Math.floor(i / 2) + 1}期纯享·片段${i + 1}`,
    })),
  };

  const varietyEpisodes = Array.from({ length: 60 }, (_, i) => ({
    name: `[2.1GB]2026.10.${String((i % 28) + 1).padStart(2, '0')}_第${Math.floor(i / 2) + 1}期${i % 2 === 0 ? '上' : '下'}`,
    url: `https://example.com/ep${i + 1}.m3u8`,
  }));
  const info: VodInfo = {
    vod_id: 'v1',
    vod_name: '现在就出发第四季',
    sources: [
      { flag: '线路A', episodes: varietyEpisodes },
      { flag: '线路B', episodes: varietyEpisodes.map(e => ({ ...e, url: e.url.replace('example.com', 'cdn2.example.com') })) },
    ],
  };

  const ctx1 = buildRankContext('tv', largeVarietyMeta);
  const rank1 = evaluateSourceRank('siteA', '测试站', info, ctx1);
  assert.ok(rank1.bestFlag && rank1.bestFlag.completeness.covered > 0);
  assert.equal(rank1.probedCount, 0);

  // 更新 hlsProbes 后，completeness 复用缓存，probe 状态与画质排序立即更新
  const probes = new Map<string, HlsProbeResult>();
  const keyA = makeRouteProbeKey('siteA', '线路A', info.sources[0].episodes[0].url);
  const keyB = makeRouteProbeKey('siteA', '线路B', info.sources[1].episodes[0].url);
  probes.set(keyA, {
    url: info.sources[0].episodes[0].url,
    ok: false,
    dead: true,
    latencyMs: -1,
    width: 0,
    height: 0,
    label: null,
    probedAt: Date.now(),
  });
  probes.set(keyB, {
    url: info.sources[1].episodes[0].url,
    ok: true,
    dead: false,
    latencyMs: 120,
    width: 1920,
    height: 1080,
    label: '1080P',
    probedAt: Date.now(),
  });
  const ctx2 = buildRankContext('tv', largeVarietyMeta, { hlsProbes: probes });
  const rank2 = evaluateSourceRank('siteA', '测试站', info, ctx2);
  assert.equal(rank2.bestFlag?.source.flag, '线路B');
  assert.equal(rank2.bestFlag?.quality.label, '1080P');
  assert.equal(rank2.deadCount, 1);
  assert.equal(rank2.probedCount, 2);
});

test('哈利·波特 2026 剧集防错配 2001 电影版：电影标签/分类/网盘年份/实测时长全面拦截', () => {
  const hpTvMeta: VodMetadata = {
    title: '哈利·波特',
    originalTitle: 'Harry Potter',
    tmdbID: 224377,
    mediaType: 'tv',
    season: 1,
    releaseDate: '2026-12-25',
    runtime: 62,
    episodeCount: 8,
    genreIds: [10765, 10759],
    genres: ['Sci-Fi & Fantasy', '动作冒险'],
    cast: [],
    seasons: [{ number: 1, name: '哈利·波特与魔法石', episodeCount: 8, airDate: '2026-12-25' }],
    episodes: [
      { number: 1, name: '大难不死的男孩', airDate: '2026-12-25', runtime: 62 },
      { number: 2, name: '分院帽', airDate: '2026-12-25', runtime: 66 },
      { number: 3, name: '第3集', airDate: '2027-01-03', runtime: 54 },
    ],
    specials: [],
    imageBase: '',
  };
  const hpTarget: SourceMatchTarget = {
    mediaType: 'tv',
    titles: ['哈利·波特', 'Harry Potter', '哈利·波特与魔法石'],
    season: 1,
    year: 2026,
    episodeCount: 8,
  };

  // 1) 纯电影版本标签不再被 shouldNumberByOrder 误映射为 E01/E02，并被 checkMediaTypeMismatch 识别为疑似电影版
  assert.equal(isMovieEditionLabel('HD中字'), true);
  assert.equal(isMovieEditionLabel('HD国语'), true);
  assert.equal(isMovieEditionLabel('BD双语双字'), true);
  assert.equal(isMovieEditionLabel('英语高清正片'), true);
  assert.equal(isMovieEditionLabel('第01集'), false);
  assert.equal(isMovieEditionLabel('大难不死的男孩'), false);
  assert.equal(shouldNumberByOrder(['HD中字', 'HD国语']), false);
  assert.equal(shouldNumberByOrder(['英语', '国语']), false);
  assert.equal(shouldNumberByOrder(['大难不死的男孩', '分院帽']), true);

  const rrMovieInfo: VodInfo = {
    vod_id: 'rr_420514',
    vod_name: '哈利·波特与魔法石 剧情简介',
    vod_year: '',
    sources: [
      {
        flag: '高清②',
        episodes: [
          { name: 'HD中字', url: 'https://cdn.example.com/hp2001_sub.m3u8' },
          { name: 'HD国语', url: 'https://cdn.example.com/hp2001_dub.m3u8' },
        ],
      },
      {
        flag: '极速④',
        episodes: [{ name: 'HD中字', url: 'https://cdn.example.com/hp2001_fast.m3u8' }],
      },
    ],
  };
  assert.equal(checkMediaTypeMismatch(rrMovieInfo, hpTarget), '疑似电影版');

  // 2) 电影分类（剧情片/科幻电影）直接拦截
  assert.equal(
    checkMediaTypeMismatch(
      {
        type_name: '剧情片',
        sources: [{ flag: 'ffm3u8', episodes: [{ name: 'HD中字', url: 'u1' }] }],
      },
      hpTarget,
    ),
    '电影分类',
  );

  // 3) 网盘片名和 vod_year 均无年份，但文件名内嵌 2001 -> 提取年份并标记年份不符
  const quarkMovie2001: VodInfo = {
    vod_id: 'q1',
    vod_name: '哈利波特与魔法石',
    sources: [
      {
        flag: '夸父原',
        episodes: [
          {
            name: '[3.48GB] 哈利波特与魔法石 Top141.Harry.Potter.2001.Bluray.1080p.mkv',
            url: 'u1',
          },
        ],
      },
    ],
  };
  assert.equal(extractSourceYear(quarkMovie2001, hpTarget), 2001);
  assert.deepEqual(
    verifyResolvedSourceMatch(quarkMovie2001, { confidence: 'sure', reason: null }, hpTarget),
    { confidence: 'possible', reason: '年份不符 · 2001' },
  );

  // 4) 实测时长比对：62分钟 HBO 剧集测出 152 分钟电影 -> 标记疑似电影版并降权，不触发综艺误判
  const probes = new Map<string, HlsProbeResult>();
  const movieUrl = 'https://cdn.example.com/hp2001_sub.m3u8';
  const tvUrl = 'https://cdn.example.com/hp2026_e01.m3u8';
  probes.set(makeRouteProbeKey('drjs_人人影视', '高清②', movieUrl), {
    url: movieUrl,
    ok: true,
    dead: false,
    latencyMs: 687,
    width: 1080,
    height: 608,
    label: '608P',
    durationSec: 152 * 60,
    probedAt: Date.now(),
  });
  probes.set(makeRouteProbeKey('site_2026', '极速①', tvUrl), {
    url: tvUrl,
    ok: true,
    dead: false,
    latencyMs: 420,
    width: 1920,
    height: 1080,
    label: '1080P',
    durationSec: 62 * 60,
    probedAt: Date.now(),
  });

  const ctx = buildRankContext('tv', hpTvMeta, { hlsProbes: probes });
  const rrRank = evaluateSourceRank('drjs_人人影视', '雷蒙影视 | 人人影视', rrMovieInfo, ctx);
  assert.equal(rrRank.durationMismatchReason, '疑似电影版 · 实测152分钟');
  assert.equal(isHardSourceMismatch('疑似电影版 · 实测152分钟', rrRank), true);

  const realTvInfo: VodInfo = {
    vod_id: 'tv2026',
    vod_name: '哈利·波特',
    vod_year: '2026',
    type_name: '欧美剧',
    sources: [
      {
        flag: '极速①',
        episodes: [
          { name: '第01集', url: tvUrl },
          { name: '第02集', url: 'https://cdn.example.com/hp2026_e02.m3u8' },
        ],
      },
    ],
  };
  assert.equal(checkMediaTypeMismatch(realTvInfo, hpTarget), null);
  const tvRank = evaluateSourceRank('site_2026', '测试2026站', realTvInfo, ctx);
  assert.equal(tvRank.durationMismatchReason, null);
  assert.equal(tvRank.yearMatchState, 'exact');
  assert.equal(isHardSourceMismatch(null, tvRank), false);

  // 反向测试：152 分钟电影测出 62 分钟剧集 -> 标记时长不符
  const hpMovieMeta: VodMetadata = {
    ...hpTvMeta,
    mediaType: 'movie',
    releaseDate: '2001-11-16',
    runtime: 152,
    episodes: [],
  };
  const movieCtx = buildRankContext('movie', hpMovieMeta);
  const movieMismatch = detectDurationMismatch(
    { flag: 'm3u8', episodes: [{ name: '正片', url: 'u' }] },
    {
      url: 'u',
      ok: true,
      latencyMs: 100,
      width: 1920,
      height: 1080,
      label: '1080P',
      durationSec: 62 * 60,
      probedAt: Date.now(),
    },
    movieCtx,
  );
  assert.equal(movieMismatch?.reason, '时长不符 · 实测62分钟');

  // 综艺正片长达 140 分钟不应被 TMDB 60 分钟误判为电影版
  const varietyMeta: VodMetadata = {
    ...hpTvMeta,
    genreIds: [10764],
    runtime: 60,
    episodes: [{ number: 1, name: '第1期', runtime: 60 }],
  };
  const varietyCtx = buildRankContext('tv', varietyMeta);
  assert.equal(
    detectDurationMismatch(
      { flag: 'm3u8', episodes: [{ name: '第1期', url: 'u' }] },
      {
        url: 'u',
        ok: true,
        latencyMs: 100,
        width: 1920,
        height: 1080,
        label: '1080P',
        durationSec: 140 * 60,
        probedAt: Date.now(),
      },
      varietyCtx,
    ),
    null,
  );

  // 同为可能相关时，年份更接近的片源排在 25 年前老片之前
  const source2025Rank = evaluateSourceRank(
    's2025',
    '近邻年份站',
    { ...realTvInfo, vod_year: '2024' },
    buildRankContext('tv', hpTvMeta),
  );
  const source2001Rank = evaluateSourceRank(
    's2001',
    '老电影站',
    { ...realTvInfo, vod_year: '2001' },
    buildRankContext('tv', hpTvMeta),
  );
  assert.ok(
    compareRankedSources(
      { confidence: 'possible', rank: source2025Rank },
      { confidence: 'possible', rank: source2001Rank },
    ) < 0,
  );
});

test('HLS M3U8 清单时长统计：准确累加 #EXTINF 并忽略短窗直播流', () => {
  const vodM3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:10',
    '#EXTINF:600.5,',
    'seg1.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:15.0,',
    'ad.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:3104.5,',
    'seg2.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  assert.equal(estimateHlsDurationSec(vodM3u8), 3720);
  assert.equal(estimateServerHlsDurationSec(vodM3u8), 3720);

  const liveM3u8 = ['#EXTM3U', '#EXTINF:6.0,', 'live1.ts', '#EXTINF:6.0,', 'live2.ts'].join('\n');
  assert.equal(estimateHlsDurationSec(liveM3u8), undefined);
  assert.equal(estimateServerHlsDurationSec(liveM3u8), undefined);
});

test('扩展搜索：智能去标点/原名/年份变体、网盘详情配额保底与 PanSou 链接解析', () => {
  // 1. 去标点与多词变体生成
  assert.equal(stripSearchPunctuation('哈利·波特'), '哈利波特');
  assert.equal(stripSearchPunctuation('蜘蛛侠：英雄无归'), '蜘蛛侠英雄无归');

  const variants = buildSmartSearchVariants(
    {
      title: '哈利·波特',
      originalTitle: 'Harry Potter',
      alternativeTitles: ['哈利波特剧版', '魔法世界'],
      releaseDate: '2026-12-25',
      mediaType: 'tv',
    },
    1,
    '哈利·波特',
  );
  assert.ok(variants.includes('哈利波特'));
  assert.ok(variants.includes('Harry Potter'));
  assert.ok(variants.includes('哈利波特 2026'));
  assert.ok(variants.includes('Harry Potter S01'));

  // 2. 网盘详情配额保底：100 条无年份老电影不会挤掉 builtin_pansou / pansou / 观影|4K，单站 10 条无年份也不会独占
  assert.equal(isPanOrPrioritySite('builtin_pansou', 'PanSou┃网盘聚合'), true);
  assert.equal(isPanOrPrioritySite('pansou', '盘搜|集合'), true);
  assert.equal(isPanOrPrioritySite('generic_cms', '普通影视站'), false);

  const pending = [
    ...Array.from({ length: 100 }, (_, i) => ({
      movie: {
        vod_id: `old_${i}`,
        vod_name: '哈利·波特与魔法石',
        sourceKey: `cms_${i}`,
        sourceName: `普通采集站${i}`,
      },
    })),
    ...Array.from({ length: 10 }, (_, i) => ({
      movie: {
        vod_id: `tz_${i}`,
        vod_name: '哈利·波特',
        sourceKey: 'drjs_tzfile_PG',
        sourceName: '雷蒙影视 | 📀团长资源(DRPY)',
      },
    })),
    {
      movie: {
        vod_id: 'ps_q1',
        vod_name: '哈利·波特',
        sourceKey: 'pansou',
        sourceName: '盘搜|集合',
      },
    },
    {
      movie: {
        vod_id: 'builtin_1',
        vod_name: '哈利波特 2026 S01E01 4K',
        sourceKey: 'builtin_pansou',
        sourceName: 'PanSou┃网盘聚合',
      },
    },
    {
      movie: {
        vod_id: 'new_2026',
        vod_name: '哈利·波特',
        vod_year: '2026',
        sourceKey: 'cms_new',
        sourceName: '新剧直链站',
      },
    },
  ];

  const picked = prioritizePendingDetails(pending, {
    targetYear: 2026,
    quota: 20,
    panReserve: 10,
    maxPerSiteUnyeared: 4,
  });
  const pickedKeys = picked.map(x => `${x.movie.sourceKey}|${x.movie.vod_id}`);
  assert.equal(pickedKeys[0], 'cms_new|new_2026', '年份匹配(2026)必须排第一位');
  assert.equal(pickedKeys[1], 'builtin_pansou|builtin_1', 'PanSou 聚合网盘优先入队');
  assert.ok(pickedKeys.includes('pansou|ps_q1'), '盘搜|集合不被 100 条老电影或 10 条团长资源挤出');
  const tzCount = picked.filter(x => x.movie.sourceKey === 'drjs_tzfile_PG').length;
  assert.equal(tzCount, 4, '单站无年份条目首轮上限 4 条');

  // 3. PanSou 标题清洗、年份提取与夸克/百度分享链接解析
  assert.equal(
    cleanPanSouNoteTitle('【美剧】🔥名称：《哈利·波特 (2026) S01E01》\n简介：HBO新版剧集'),
    '哈利·波特 (2026) S01E01',
  );
  assert.equal(extractExplicitYearFromText('哈利波特(2026) 4K 2160p 中英双字'), '2026');
  assert.equal(extractExplicitYearFromText('哈利波特 1080p 2160p 无年份'), undefined);
  assert.deepEqual(parseQuarkShareUrl('https://pan.quark.cn/s/ab12cd34ef56?pwd=8899'), {
    pwdId: 'ab12cd34ef56',
    passcode: '8899',
  });
  assert.deepEqual(parseBaiduShareUrl('https://pan.baidu.com/s/1abcDEF_234?pwd=xyzw'), {
    surl: '1abcDEF_234',
    pwd: 'xyzw',
  });
});

test('系列电影合集防误判剧集：拦截 8 部哈利波特电影合集与多年份合集，放行正规剧集', () => {
  const hpTarget: SourceMatchTarget = {
    mediaType: 'tv',
    titles: ['哈利·波特', 'Harry Potter', '哈利·波特与魔法石'],
    season: 1,
    year: 2026,
    episodeCount: 8,
    episodeNames: ['大难不死的男孩', '消失的玻璃', '猫头鹰来信'],
  };

  // 真实截图案例：移动|4K 网盘 8 部哈利波特电影合集
  const boxSetInfo: VodInfo = {
    vod_id: 'yidong_hp_8',
    vod_name: '哈利波特',
    sources: [
      {
        flag: '移动原画',
        episodes: [
          { name: '[911.5MB]1、哈利波特与魔法石.mp4「哈利波特」', url: 'u1' },
          { name: '[1001.0MB]2、哈利波特与密室.mp4「哈利波特」', url: 'u2' },
          { name: '[813.3MB]3、哈利波特与阿兹卡班的囚徒.mp4「哈利波特」', url: 'u3' },
          { name: '[901.5MB]4、哈利波特与火焰杯.mp4「哈利波特」', url: 'u4' },
          { name: '[793.2MB]5、哈利波特与凤凰社.mp4「哈利波特」', url: 'u5' },
          { name: '[877.8MB]6、哈利波特与混血王子.mp4「哈利波特」', url: 'u6' },
          { name: '[845.1MB]7、哈利波特与死亡圣器(上).mp4「哈利波特」', url: 'u7' },
          { name: '[812.0MB]8、哈利波特与死亡圣器(下).mp4「哈利波特」', url: 'u8' },
        ],
      },
    ],
  };
  assert.equal(checkMediaTypeMismatch(boxSetInfo, hpTarget), '疑似电影合集');
  assert.equal(
    isHardSourceMismatch('疑似电影合集', evaluateSourceRank('yidong', '移动|4K', boxSetInfo, buildRankContext('tv', meta))),
    true,
  );

  // 多年份电影合集（2001..2007）
  const multiYearBoxSet: VodInfo = {
    vod_id: 'box_years',
    vod_name: '哈利波特',
    sources: [
      {
        flag: '夸克原画',
        episodes: [
          { name: 'Harry.Potter.1.2001.2160p.mkv', url: 'u1' },
          { name: 'Harry.Potter.2.2002.2160p.mkv', url: 'u2' },
          { name: 'Harry.Potter.3.2004.2160p.mkv', url: 'u3' },
          { name: 'Harry.Potter.4.2005.2160p.mkv', url: 'u4' },
        ],
      },
    ],
  };
  assert.equal(checkMediaTypeMismatch(multiYearBoxSet, hpTarget), '疑似电影合集');

  // 正规 2026 剧集（带 S01E01 或命中 TMDB 单集标题）绝不误杀
  const realTv: VodInfo = {
    vod_id: 'real_hp_tv',
    vod_name: '哈利·波特',
    vod_year: '2026',
    sources: [
      {
        flag: '夸克原画',
        episodes: [
          { name: 'Harry.Potter.2026.S01E01.2160p.HDR.mkv', url: 'u1' },
          { name: 'Harry.Potter.2026.S01E02.2160p.HDR.mkv', url: 'u2' },
          { name: 'Harry.Potter.2026.S01E03.2160p.HDR.mkv', url: 'u3' },
        ],
      },
    ],
  };
  assert.equal(checkMediaTypeMismatch(realTv, hpTarget), null);
});
