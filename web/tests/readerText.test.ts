import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTextCleanup, convertChinese, decodeTextAnchor, DEFAULT_CLEANUP_RULES,
  encodeTextAnchor, estimateBookProgress, searchChapters, splitText,
} from '../src/lib/readerText.js';

test('TXT 支持多种内置分章预设、自定义正则及无标题大文件均分', () => {
  const sample = [
    '序章 风起',
    '山雨欲来风满楼。',
    '001 初入江湖',
    '少年背剑出门。',
    '002 客栈风波',
    '杯酒未尽，剑光已起。',
  ].join('\n');

  const auto = splitText(sample, 'auto');
  assert.equal(auto.length, 3);
  assert.equal(auto[0].title, '序章 风起');
  assert.equal(auto[1].title, '001 初入江湖');

  const numbered = splitText('1. 第一段故事\n正文A\n2. 第二段故事\n正文B', 'numbered');
  assert.equal(numbered.length, 2);
  assert.equal(numbered[1].text, '正文B');

  const custom = splitText('【节一】甲\n内容1\n【节二】乙\n内容2', 'custom:^【节.+】');
  assert.equal(custom.length, 2);
  assert.equal(custom[0].title, '【节一】甲');

  const huge = Array.from({ length: 1200 }, (_, i) => `这是第${i}行没有任何章节标记的长正文内容用于测试均分。`).join('\n');
  const chunked = splitText(huge, 'standard');
  assert.ok(chunked.length > 1);

  const byLen = splitText(huge, 'none');
  assert.ok(byLen.length >= 4);
});

test('正文净化规则可清理网文推广行与段首空格，支持自定义规则并忽略错误正则', () => {
  const dirty = [
    '　　第一段正文。',
    '请收藏本站最新章节请访问 m.example.com',
    '本章未完，请点击下一页继续阅读！',
    '   第二段正文包含坏词。',
  ].join('\n');

  const cleaned = applyTextCleanup(dirty, true, [
    ...DEFAULT_CLEANUP_RULES,
    { id: 'u1', name: '替换坏词', pattern: '坏词', replacement: '好词', isRegex: false, enabled: true },
    { id: 'u2', name: '非法正则', pattern: '[未闭合', replacement: '', isRegex: true, enabled: true },
  ]);
  assert.equal(cleaned, '第一段正文。\n第二段正文包含好词。');
  assert.equal(applyTextCleanup(dirty, false, DEFAULT_CLEANUP_RULES), dirty);
});

test('OpenCC 按需繁简互转正确转换常见字词', async () => {
  const simplified = await convertChinese('歡迎來到電子書閱讀器，電腦與軟體。', 't2s');
  assert.ok(simplified.includes('欢迎') && simplified.includes('电子书阅读器'));

  const traditional = await convertChinese('欢迎来到电子书阅读器', 's2t');
  assert.ok(traditional.includes('歡迎') && traditional.includes('閱讀器'));

  assert.equal(await convertChinese('原文不变', 'none'), '原文不变');
});

test('段落锚点编解码、书内全文搜索与全书字数/时长估算', () => {
  assert.equal(encodeTextAnchor(12, 0), 'p:12');
  assert.equal(encodeTextAnchor(12, 34), 'p:12:34');
  assert.deepEqual(decodeTextAnchor('p:12'), { paragraph: 12, charOffset: 0 });
  assert.deepEqual(decodeTextAnchor('p:12:34'), { paragraph: 12, charOffset: 34 });
  assert.equal(decodeTextAnchor('epubcfi(/6/4!/4/2)'), null);

  const chapters = [
    { title: '第一章', text: '清晨阳光照进书房。\n林青翻开一本旧书。' },
    { title: '第二章', text: '夜色深沉，林青仍在灯下读书。\n书页沙沙作响。' },
  ];
  const hits = searchChapters(chapters, '林青');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].chapterIndex, 0);
  assert.equal(hits[0].paragraphIndex, 1);
  assert.equal(hits[1].chapterIndex, 1);
  assert.equal(hits[1].match, '林青');

  const stats = estimateBookProgress(chapters, 1, 0.5);
  assert.ok(stats.bookPercent > 60 && stats.bookPercent < 90);
  assert.ok(stats.chapterRemainingMins >= 1);
  assert.ok(stats.totalChars > 20);
});
