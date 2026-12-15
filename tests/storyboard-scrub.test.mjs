import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getStoryboardSdPreloadUrls,
  isFetchableStoryboardUrl,
  resolveStoryboard,
  resolveStoryboardFrame,
} from '../src/lib/playbackResolver.js';

test('resolveStoryboard ignores subtitle VTT files when only subtitles.vtt is present', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response('WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nHello subtitle\n', { status: 200 });
  };
  try {
    const sb = await resolveStoryboard([
      { name: 'subtitles.vtt', downloadUrl: 'https://cdn.example/subtitles.vtt' },
      { name: 'subtitles_original.vtt', downloadUrl: 'https://cdn.example/subtitles_original.vtt' },
    ]);
    assert.equal(sb, null);
    assert.equal(fetchCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getStoryboardSdPreloadUrls deduplicates both https and relative proxy SD sprite URLs', () => {
  assert.equal(isFetchableStoryboardUrl('https://cdn.example/sprite_sd_001.jpg'), true);
  assert.equal(isFetchableStoryboardUrl('/api/videos/887/storyboard?asset=sprite_sd_001.jpg'), true);
  assert.equal(isFetchableStoryboardUrl('sprite_sd_001.jpg'), false);

  const httpsUrls = getStoryboardSdPreloadUrls({
    cuesSD: [
      { url: 'https://cdn.example/sprite_sd_001.jpg' },
      { url: 'https://cdn.example/sprite_sd_001.jpg' },
      { url: 'https://cdn.example/sprite_sd_002.jpg' },
      { url: 'unresolved_sprite.jpg' },
    ],
  });
  assert.deepEqual(httpsUrls, [
    'https://cdn.example/sprite_sd_001.jpg',
    'https://cdn.example/sprite_sd_002.jpg',
  ]);

  const proxyUrls = getStoryboardSdPreloadUrls({
    spriteMap: {
      'sprite_sd_001.jpg': '/api/videos/884/storyboard?asset=sprite_sd_001.jpg',
      'sprite_001.jpg': '/api/videos/884/storyboard?asset=sprite_sd_001.jpg',
      'sprite_hd_001.jpg': '/api/videos/884/storyboard?asset=sprite_hd_001.jpg',
      'sprite_sd_002.jpg': '/api/videos/884/storyboard?asset=sprite_sd_002.jpg',
    },
  });
  assert.deepEqual(proxyUrls, [
    '/api/videos/884/storyboard?asset=sprite_sd_001.jpg',
    '/api/videos/884/storyboard?asset=sprite_sd_002.jpg',
  ]);
});

test('resolveStoryboardFrame resolves SD and HD cues including relative proxy URLs without 404 fallbacks', () => {
  assert.deepEqual(resolveStoryboardFrame(null, 120), { sd: null, hd: null });
  assert.deepEqual(resolveStoryboardFrame({ cuesSD: [], spriteMap: {} }, 120), { sd: null, hd: null });

  const storyboard = {
    interval: 5,
    cuesSD: [
      { start: 0, end: 5, url: '/api/videos/884/storyboard?asset=sprite_sd_001.jpg', col: 0, row: 0, cols: 10 },
      { start: 390, end: 395, url: '/api/videos/884/storyboard?asset=sprite_sd_001.jpg', col: 8, row: 7, cols: 10 },
    ],
    cuesHD: [
      { start: 390, end: 395, url: '/api/videos/884/storyboard?asset=sprite_hd_004.jpg', col: 3, row: 1, cols: 5 },
    ],
    spriteMap: {},
  };

  const frame = resolveStoryboardFrame(storyboard, 394);
  assert.equal(frame.sd?.url, '/api/videos/884/storyboard?asset=sprite_sd_001.jpg');
  assert.equal(frame.sd?.style.backgroundSize, '1000% 1000%');
  assert.equal(frame.sd?.style.backgroundPosition, `${(8 / 9) * 100}% ${(7 / 9) * 100}%`);
  assert.equal(frame.hd?.url, '/api/videos/884/storyboard?asset=sprite_hd_004.jpg');
  assert.equal(frame.hd?.style.backgroundSize, '500% 500%');
  assert.equal(frame.hd?.style.backgroundPosition, '75% 25%');

  // Math fallback from spriteMap works when VTT cues are absent, without fabricating /streams/ paths.
  const mathFrame = resolveStoryboardFrame({
    interval: 5,
    cuesSD: [],
    spriteMap: {
      'sprite_sd_001.jpg': 'https://cdn.example/sprite_sd_001.jpg',
    },
  }, 394);
  assert.equal(mathFrame.sd?.url, 'https://cdn.example/sprite_sd_001.jpg');
  assert.equal(mathFrame.hd, null);

  // Sheet 2 missing from spriteMap returns null rather than a broken /streams/.../thumbnails/ 404 URL.
  const missingSheet = resolveStoryboardFrame({
    interval: 5,
    cuesSD: [],
    spriteMap: {
      'sprite_sd_001.jpg': 'https://cdn.example/sprite_sd_001.jpg',
    },
  }, 600);
  assert.deepEqual(missingSheet, { sd: null, hd: null });
});
