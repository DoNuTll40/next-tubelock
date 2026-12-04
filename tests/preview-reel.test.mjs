import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHlsHighlightPlaylist,
  computePreviewDimensions,
  computePreviewReelPlan,
  getPreviewSegmentState,
  getSegmentProgressFromDurations,
  parseHlsHighlightPlan,
  selectPreviewHlsPlaylistFromMap,
  selectPreviewHlsPlaylistItem,
} from '../src/lib/previewReel.mjs';

test('computePreviewReelPlan adapts clip count and duration across short, medium, long, and 3h+ videos', () => {
  assert.equal(computePreviewReelPlan(0), null);
  assert.equal(computePreviewReelPlan(1), null);

  // Short clip (< 30s): single continuous highlight
  const shortPlan = computePreviewReelPlan(18);
  assert.equal(shortPlan.mode, 'single');
  assert.equal(shortPlan.clipCount, 1);
  assert.ok(shortPlan.clipDurationSec >= 5 && shortPlan.clipDurationSec <= 10);

  // Regular clip (10 min): 8 x 1.5s = 12s across 6% -> 92%
  const regular = computePreviewReelPlan(600);
  assert.equal(regular.clipCount, 8);
  assert.equal(regular.clipDurationSec, 1.5);
  assert.equal(regular.totalDurationSec, 12);
  assert.ok(regular.starts[0] >= 35 && regular.starts[0] <= 37);
  assert.ok(regular.starts.at(-1) <= 600 - 1.5);

  // 52:43 video (3163s): 10 x 1.8s = 18s
  const long52 = computePreviewReelPlan(3163);
  assert.equal(long52.clipCount, 10);
  assert.equal(long52.clipDurationSec, 1.8);
  assert.equal(long52.totalDurationSec, 18);
  for (let i = 1; i < long52.starts.length; i++) {
    assert.ok(long52.starts[i] > long52.starts[i - 1], 'starts must strictly increase');
  }

  // 3h30m video (12654s): 12 x 1.8s = 21.6s
  const extraLong = computePreviewReelPlan(12654);
  assert.equal(extraLong.clipCount, 12);
  assert.equal(extraLong.clipDurationSec, 1.8);
  assert.equal(extraLong.totalDurationSec, 21.6);

  // HLS fallback maxClips cap works cleanly
  const capped = computePreviewReelPlan(12654, { maxClips: 8 });
  assert.equal(capped.clipCount, 8);
});

test('computePreviewDimensions produces even H.264-safe dimensions preserving orientation', () => {
  assert.deepEqual(computePreviewDimensions(1920, 1080), { width: 480, height: 270 });
  assert.deepEqual(computePreviewDimensions(3840, 2160), { width: 480, height: 270 });
  assert.deepEqual(computePreviewDimensions(1080, 1920), { width: 270, height: 480 });
  const ultra = computePreviewDimensions(2560, 1080);
  assert.equal(ultra.width, 480);
  assert.equal(ultra.height % 2, 0);
  assert.deepEqual(computePreviewDimensions(0, 0), { width: 480, height: 270 });
});

test('getPreviewSegmentState maps reel playback time back to original timestamp and segment progress', () => {
  const plan = computePreviewReelPlan(3163); // 10 x 1.8s = 18s
  const startState = getPreviewSegmentState(0.9, 18, plan);
  assert.equal(startState.segmentIndex, 0);
  assert.equal(startState.segmentCount, 10);
  assert.ok(Math.abs(startState.segmentProgress - 0.5) < 0.01);
  assert.equal(startState.sourceTimeSec, Math.round(plan.starts[0] + 0.9));

  const midState = getPreviewSegmentState(9.0, 18, plan);
  assert.equal(midState.segmentIndex, 5);
  assert.equal(midState.sourceTimeSec, Math.round(plan.starts[5]));

  const endState = getPreviewSegmentState(18, 18, plan);
  assert.equal(endState.segmentIndex, 9);
});

test('selectPreviewHlsPlaylistItem prefers low-bandwidth SDR playlists and skips HDR/audio playlists', () => {
  const items = [
    { name: 'master.m3u8', downloadUrl: 'https://od/master.m3u8' },
    { name: '2160p_hdr.m3u8', downloadUrl: 'https://od/2160p_hdr.m3u8' },
    { name: 'atmos.m3u8', downloadUrl: 'https://od/atmos.m3u8' },
    { name: '144p.m3u8', downloadUrl: 'https://od/144p.m3u8' },
    { name: '360p.m3u8', downloadUrl: 'https://od/360p.m3u8' },
    { name: '720p.m3u8', downloadUrl: 'https://od/720p.m3u8' },
  ];
  assert.equal(selectPreviewHlsPlaylistItem(items)?.name, '360p.m3u8');
  assert.equal(selectPreviewHlsPlaylistItem(items.filter((i) => i.name !== '360p.m3u8'))?.name, '144p.m3u8');
});

test('buildHlsHighlightPlaylist emits discontinuity-separated VOD playlists for both TS and fMP4', () => {
  // 40 x 4s = 160s fMP4 playlist (like 360p SDR on an HDR source)
  const fmp4Lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:4', '#EXT-X-MAP:URI="init_360p.mp4"'];
  for (let i = 0; i < 40; i++) {
    fmp4Lines.push('#EXTINF:4.000,', `stream_360p_${String(i).padStart(3, '0')}.m4s`);
  }
  fmp4Lines.push('#EXT-X-ENDLIST');

  const builtFmp4 = buildHlsHighlightPlaylist(
    fmp4Lines.join('\n'),
    (uri) => `https://cdn.example/${uri}`
  );
  assert.equal(builtFmp4.segmentCount, 6);
  assert.equal(builtFmp4.totalDurationSec, 24);
  assert.match(builtFmp4.playlistText, /#EXT-X-VERSION:7/);
  assert.match(builtFmp4.playlistText, /#EXT-X-INDEPENDENT-SEGMENTS/);
  assert.equal((builtFmp4.playlistText.match(/#EXT-X-DISCONTINUITY/g) || []).length, 5);
  assert.equal((builtFmp4.playlistText.match(/#EXT-X-MAP:URI="https:\/\/cdn\.example\/init_360p\.mp4"/g) || []).length, 6);
  assert.match(builtFmp4.playlistText, /#EXT-X-ENDLIST$/);

  // Short 3-segment TS clip keeps all segments contiguous with 0 discontinuities
  const shortTs = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXTINF:4.0,', 's0.ts', '#EXTINF:4.0,', 's1.ts', '#EXTINF:4.0,', 's2.ts', '#EXT-X-ENDLIST'].join('\n');
  const builtTs = buildHlsHighlightPlaylist(shortTs, (uri) => `https://cdn.example/${uri}`);
  assert.equal(builtTs.segmentCount, 3);
  assert.deepEqual(builtTs.segmentDurations, [4, 4, 4]);
  assert.equal((builtTs.playlistText.match(/#EXT-X-DISCONTINUITY/g) || []).length, 0);
});

test('parseHlsHighlightPlan & selectPreviewHlsPlaylistFromMap extract minimal Graph $batch file list', () => {
  const m3u8Map = {
    'master.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n360p.m3u8',
    '2160p_hdr.m3u8': '#EXTM3U\n#EXTINF:4,\nuhd_000.m4s\n#EXT-X-ENDLIST',
    '360p.m3u8': [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-MAP:URI="init_360p.mp4"',
      ...Array.from({ length: 50 }, (_, i) => `#EXTINF:4.000,\nseg_360p_${String(i).padStart(3, '0')}.m4s`),
      '#EXT-X-ENDLIST',
    ].join('\n'),
  };

  const selected = selectPreviewHlsPlaylistFromMap(m3u8Map);
  assert.equal(selected?.name, '360p.m3u8');

  const plan = parseHlsHighlightPlan(selected.content);
  assert.equal(plan.initUri, 'init_360p.mp4');
  assert.equal(plan.picked.length, 6);
  // Only init + 6 segments = 7 files total (fits inside a single Graph $batch request!)
  assert.equal(plan.requiredFiles.length, 7);
  assert.equal(plan.requiredFiles[0], 'init_360p.mp4');
});

test('getSegmentProgressFromDurations tracks smooth progress across variable segment lengths', () => {
  const durations = [4, 4, 4, 2];
  assert.deepEqual(getSegmentProgressFromDurations(2, durations), {
    segmentIndex: 0,
    segmentCount: 4,
    segmentProgress: 0.5,
  });
  assert.deepEqual(getSegmentProgressFromDurations(6, durations), {
    segmentIndex: 1,
    segmentCount: 4,
    segmentProgress: 0.5,
  });
  assert.deepEqual(getSegmentProgressFromDurations(13, durations), {
    segmentIndex: 3,
    segmentCount: 4,
    segmentProgress: 0.5,
  });
  assert.deepEqual(getSegmentProgressFromDurations(99, durations), {
    segmentIndex: 3,
    segmentCount: 4,
    segmentProgress: 1,
  });
});
