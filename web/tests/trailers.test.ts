import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('影片和剧集随详情获取官方预告、剧照和相似作品，兼容旧缓存', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tvbox-preview-'));
  process.env.TVBOX_DATA_DIR = dir;
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const key = Buffer.from('tmdb|movie:31|0|zh-CN').toString('base64url');
  mkdirSync(join(dir, 'tmdb-cache'));
  writeFileSync(join(dir, 'tmdb-cache', key + '.json'), JSON.stringify({
    date: Date.now(), metadata: { tmdbID: 31, title: '旧资料', alternativeTitles: [], mediaType: 'movie' },
  }));

  const calls: URL[] = [];
  const trailer = { type: 'Trailer', site: 'YouTube', iso_639_1: 'zh', official: true, key: 'cnOfficial1' };
  const unrelated = [
    { ...trailer, key: '../../video' },
    { ...trailer, key: 'fanTrailer1', official: false },
    { ...trailer, key: 'otherHost12', site: 'Other' },
    { ...trailer, key: 'musicVideo1', type: 'Featurette' },
  ];
  const teaser = { ...trailer, type: 'Teaser', key: 'cnTeaser001' };
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    const url = new URL(input);
    calls.push(url);
    const extra = url.pathname.endsWith('/31')
      ? [teaser, { ...trailer, key: 'enOfficial1', iso_639_1: 'en' }, trailer]
      : url.pathname.endsWith('/32') ? [teaser] : [];
    return Response.json({
      title: '电影', name: '剧集', original_language: 'en', status: 'Ended', origin_country: ['US'],
      videos: { results: [...unrelated, ...extra] },
      images: { backdrops: [{ file_path: '/a.jpg' }, { file_path: '/a.jpg' }, { file_path: '/b.jpg' }] },
      similar: { results: [{ id: 31, title: '自身', poster_path: '/a.jpg' }, { id: 8, title: '另一部', poster_path: '/b.jpg' }] },
    });
  });
  const { tmdbService } = await import('../server/services/tmdb.js');
  const movie = await tmdbService.loadById('movie', 31);
  assert.equal(movie?.trailerKey, trailer.key);
  assert.equal(movie?.country, '美国');
  assert.deepEqual(movie?.backdropPaths, ['/a.jpg', '/b.jpg']);
  assert.deepEqual(movie?.similar?.map(entry => entry.tmdbID), [8]);
  assert.equal((await tmdbService.loadById('tv', 32))?.trailerKey, teaser.key);
  assert.equal((await tmdbService.loadById('movie', 33))?.trailerKey, null);
  assert.equal((await tmdbService.loadById('movie', 33))?.trailerKey, null);
  assert.equal(calls.length, 3);
  for (const url of calls) {
    assert.ok(url.searchParams.get('append_to_response')?.split(',').includes('videos'));
    assert.ok(url.searchParams.get('include_video_language')?.includes('en'));
  }
});
