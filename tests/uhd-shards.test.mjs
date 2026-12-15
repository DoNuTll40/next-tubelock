import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeFhdShardPlan,
  computeLaneShardPlan,
  computeQhdShardPlan,
  computeUhdShardPlan,
  getShardInitFileName,
  getShardManifestFileName,
  getShardSegmentPrefix,
  mergeHlsShardManifests,
  parseHlsShardManifest,
  parseOnlyLanes,
} from '../src/lib/uhdShards.mjs';

test('1080p changes runner count only after each duration threshold, including at 48 fps', () => {
  for (const [isHdr, fps, singleMinutes, doubleMinutes] of [
    [false, 47.95, 60, 90],
    [false, 48, 45, 70],
    [true, 30, 30, 50],
    [true, 60, 24, 40],
  ]) {
    const counts = (durationSec) => computeFhdShardPlan({ durationSec, isHdr, fps }).shardCount;
    const single = singleMinutes * 60;
    const double = doubleMinutes * 60;
    assert.deepEqual(
      [single, single + 0.5, double, double + 0.5].map(counts),
      [1, 2, 2, 3],
      `${isHdr ? 'HDR' : 'SDR'} at ${fps} fps`
    );
  }
});

test('1080p honors smaller runner limits and caps even long HDR encodes at three', () => {
  const options = { durationSec: 4 * 3600, isHdr: true, fps: 60 };
  assert.deepEqual(parseOnlyLanes('1080p, fhd, 2k'), ['fhd', 'qhd']);
  assert.equal(computeFhdShardPlan({ durationSec: 0 }).isSharded, false);
  assert.equal(computeFhdShardPlan({ ...options, maxShards: 1 }).shardCount, 1);
  assert.equal(computeFhdShardPlan({ ...options, maxShards: 2 }).shardCount, 2);
  const plan = computeLaneShardPlan({ ...options, lane: 'fhd', maxShards: 12 });
  assert.equal(plan.lane, 'fhd');
  assert.equal(plan.shardCount, 3);
  assert.deepEqual(plan, computeFhdShardPlan(options));
});

test('1080p shards cover the whole source contiguously on 4s HLS boundaries', () => {
  for (const durationSec of [3601, 5541]) {
    const { shards, shardCount } = computeFhdShardPlan({ durationSec });
    assert.equal(shards.length, durationSec === 3601 ? 2 : 3);
    assert.equal(shards[0].startSec, 0);
    assert.equal(shards.at(-1).endSec, null);
    for (const [i, shard] of shards.entries()) {
      assert.equal(shard.index, i);
      assert.equal(shard.count, shardCount);
      assert.equal(shard.startSec % 4, 0);
      if (i) assert.equal(shard.startSec, shards[i - 1].endSec);
      assert.equal(shard.durationSec, (shard.endSec ?? durationSec) - shard.startSec);
      assert.ok(Math.abs(shard.durationSec - durationSec / shardCount) <= 4);
    }
  }
});

test('1080p SDR and HDR playlists keep their own segments and init files across both joins', () => {
  for (const qualityName of ['1080p', '1080p_hdr']) {
    const shards = [2, 0, 1].map((index) => parseHlsShardManifest([
      '#EXTM3U',
      `#EXT-X-MAP:URI="${getShardInitFileName(qualityName, index)}"`,
      '#EXTINF:4.000000,',
      `${getShardSegmentPrefix(qualityName, index)}000.m4s`,
      '#EXT-X-ENDLIST',
    ].join('\n'), { qualityName, shardIndex: index, shardCount: 3, isFmp4: true }));
    const merged = mergeHlsShardManifests(shards);
    assert.equal(merged.totalDurationSec, 12);
    const parts = merged.playlistText.split('#EXT-X-DISCONTINUITY\n');
    assert.equal(parts.length, 3);
    for (const [i, part] of parts.entries()) {
      assert.ok(part.includes(`#EXT-X-MAP:URI="init_${qualityName}_s${i}.mp4"\n`));
      assert.ok(part.includes(`stream_${qualityName}_s${i}_000.m4s\n`));
    }
  }
});

test('computeUhdShardPlan keeps short 4K clips single-runner and shards long videos on 4s boundaries', () => {
  // Short 20m SDR -> 1 shard
  const shortSdr = computeUhdShardPlan({ durationSec: 1200, isHdr: false });
  assert.equal(shortSdr.shardCount, 1);
  assert.equal(shortSdr.isSharded, false);
  assert.equal(shortSdr.shards[0].startSec, 0);
  assert.equal(shortSdr.shards[0].endSec, null);

  // 92m 21s SDR (like #924: 5541s) -> 4 parallel shards (~23m each, 4s-aligned!)
  const movie92 = computeUhdShardPlan({ durationSec: 5541, isHdr: false });
  assert.equal(movie92.shardCount, 4);
  assert.equal(movie92.isSharded, true);
  assert.equal(movie92.shards[0].startSec, 0);
  assert.equal(movie92.shards.at(-1).endSec, null);
  for (let i = 1; i < movie92.shards.length; i++) {
    assert.equal(movie92.shards[i].startSec % 4, 0, 'boundary must align to 4s HLS segment grid');
    assert.equal(movie92.shards[i].startSec, movie92.shards[i - 1].endSec, 'shards must be contiguous');
  }

  // 92m HDR -> 7 parallel shards (more shards because each runs SDR + HEVC HDR10)
  const hdr92 = computeUhdShardPlan({ durationSec: 5541, isHdr: true });
  assert.equal(hdr92.shardCount, 7);
  assert.equal(hdr92.isSharded, true);

  // 4-hour 4K movie caps cleanly at maxShards (default 8)
  const epic = computeUhdShardPlan({ durationSec: 4 * 3600, isHdr: false });
  assert.equal(epic.shardCount, 8);
});

test('computeQhdShardPlan & 60fps awareness shard long 2K/4K 60fps videos (like #927) safely under 6h', () => {
  // Short 45m 30fps 2K stays 1 runner
  const short2k = computeQhdShardPlan({ durationSec: 45 * 60, isHdr: false, fps: 30 });
  assert.equal(short2k.shardCount, 1);
  assert.equal(short2k.isSharded, false);

  // 92m 30fps 2K (like #924) -> 3 parallel shards (~31m each)
  const qhd92 = computeQhdShardPlan({ durationSec: 5541, isHdr: false, fps: 30 });
  assert.equal(qhd92.shardCount, 3);
  assert.equal(qhd92.isSharded, true);

  // 102m 30s 60fps (like #927: 6150s 4K60fps) -> 4 parallel shards for 2K (~25.6m each) & 6 parallel shards for 4K (~17m each)
  const qhd60 = computeQhdShardPlan({ durationSec: 6150, isHdr: false, fps: 60 });
  assert.equal(qhd60.lane, 'qhd');
  assert.equal(qhd60.isHighFps, true);
  assert.equal(qhd60.shardCount, 4);
  for (let i = 1; i < qhd60.shards.length; i++) {
    assert.equal(qhd60.shards[i].startSec % 4, 0);
    assert.equal(qhd60.shards[i].startSec, qhd60.shards[i - 1].endSec);
  }

  const uhd60 = computeUhdShardPlan({ durationSec: 6150, isHdr: false, fps: 60 });
  assert.equal(uhd60.lane, 'uhd');
  assert.equal(uhd60.isHighFps, true);
  assert.equal(uhd60.shardCount, 6);

  // Multi-lane `only_lane` parsing supports aliases & combined 2K+4K recovery
  assert.deepEqual(parseOnlyLanes(''), []);
  assert.deepEqual(parseOnlyLanes('uhd'), ['uhd']);
  assert.deepEqual(parseOnlyLanes('qhd,uhd'), ['qhd', 'uhd']);
  assert.deepEqual(parseOnlyLanes('2k, 4k'), ['qhd', 'uhd']);
  assert.deepEqual(parseOnlyLanes('1440p+2160p'), ['qhd', 'uhd']);
});

test('shard helper names use .json for intermediate manifests to keep *.m3u8 scanners clean', () => {
  assert.equal(getShardSegmentPrefix('2160p', 2), 'stream_2160p_s2_');
  assert.equal(getShardInitFileName('2160p_hdr', 1), 'init_2160p_hdr_s1.mp4');
  assert.equal(getShardManifestFileName('2160p', 0), 'shard_2160p_s0.json');
  assert.ok(!getShardManifestFileName('2160p', 0).endsWith('.m3u8'));
});

test('parseHlsShardManifest & mergeHlsShardManifests stitch TS and fMP4 shards seamlessly', () => {
  const s0Ts = parseHlsShardManifest(
    ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXTINF:4.000000,', 'stream_2160p_s0_000.ts', '#EXTINF:4.000000,', 'stream_2160p_s0_001.ts', '#EXT-X-ENDLIST'].join('\n'),
    { shardIndex: 0, shardCount: 2, qualityName: '2160p', isFmp4: false }
  );
  const s1Ts = parseHlsShardManifest(
    ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXTINF:4.000000,', 'stream_2160p_s1_000.ts', '#EXTINF:3.250000,', 'stream_2160p_s1_001.ts', '#EXT-X-ENDLIST'].join('\n'),
    { shardIndex: 1, shardCount: 2, qualityName: '2160p', isFmp4: false }
  );

  // Out-of-order input still sorts deterministically by shardIndex
  const mergedTs = mergeHlsShardManifests([s1Ts, s0Ts]);
  assert.equal(mergedTs.totalSegments, 4);
  assert.equal(mergedTs.totalDurationSec, 15.25);
  assert.equal(mergedTs.isFmp4, false);
  assert.equal((mergedTs.playlistText.match(/#EXT-X-DISCONTINUITY/g) || []).length, 1);
  assert.ok(mergedTs.playlistText.indexOf('stream_2160p_s0_001.ts') < mergedTs.playlistText.indexOf('#EXT-X-DISCONTINUITY'));
  assert.ok(mergedTs.playlistText.indexOf('#EXT-X-DISCONTINUITY') < mergedTs.playlistText.indexOf('stream_2160p_s1_000.ts'));
  assert.match(mergedTs.playlistText, /#EXT-X-ENDLIST\n$/);

  // fMP4 HDR shards include per-shard #EXT-X-MAP after each discontinuity
  const s0Hdr = parseHlsShardManifest(
    ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:4', '#EXT-X-MAP:URI="init_2160p_hdr_s0.mp4"', '#EXTINF:4.0,', 'stream_2160p_hdr_s0_000.m4s', '#EXT-X-ENDLIST'].join('\n'),
    { shardIndex: 0, shardCount: 2, qualityName: '2160p_hdr', isFmp4: true }
  );
  const s1Hdr = parseHlsShardManifest(
    ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:4', '#EXT-X-MAP:URI="init_2160p_hdr_s1.mp4"', '#EXTINF:4.0,', 'stream_2160p_hdr_s1_000.m4s', '#EXT-X-ENDLIST'].join('\n'),
    { shardIndex: 1, shardCount: 2, qualityName: '2160p_hdr', isFmp4: true }
  );
  const mergedHdr = mergeHlsShardManifests([s0Hdr, s1Hdr]);
  assert.equal(mergedHdr.isFmp4, true);
  assert.match(mergedHdr.playlistText, /#EXT-X-VERSION:7/);
  assert.match(mergedHdr.playlistText, /#EXT-X-MAP:URI="init_2160p_hdr_s0\.mp4"/);
  assert.match(mergedHdr.playlistText, /#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init_2160p_hdr_s1\.mp4"/);

  // Rejects incomplete shard sets
  assert.throws(() => mergeHlsShardManifests([s0Ts]), /Incomplete shards/);
});

test('FFmpeg end-to-end 2-shard HLS slice and merge produces exact duration', {
  skip: spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0 && 'FFmpeg unavailable',
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tubelock-uhd-shard-'));
  try {
    const src = path.join(dir, 'src.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=12:size=320x180:rate=25',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ar', '48000',
      src,
    ]);

    const encodeShard = (idx, startSec, durSec) => {
      const m3u8 = `2160p_s${idx}.m3u8`;
      execFileSync('ffmpeg', [
        '-v', 'error', '-y',
        ...(startSec > 0 ? ['-ss', String(startSec)] : []),
        '-i', src,
        ...(durSec != null ? ['-t', String(durSec)] : []),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-g', '100', '-force_key_frames', 'expr:gte(t,n_forced*4)',
        '-c:a', 'aac', '-ar', '48000',
        '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod',
        '-hls_flags', 'independent_segments', '-hls_segment_type', 'mpegts',
        '-hls_segment_filename', `${getShardSegmentPrefix('2160p', idx)}%03d.ts`,
        m3u8,
      ], { cwd: dir });
      return parseHlsShardManifest(fs.readFileSync(path.join(dir, m3u8), 'utf8'), {
        shardIndex: idx,
        shardCount: 2,
        qualityName: '2160p',
        isFmp4: false,
      });
    };

    const m0 = encodeShard(0, 0, 8);
    const m1 = encodeShard(1, 8, null);
    const merged = mergeHlsShardManifests([m0, m1]);
    assert.ok(merged.totalDurationSec >= 11.5 && merged.totalDurationSec <= 12.5, `Got ${merged.totalDurationSec}s`);
    assert.equal((merged.playlistText.match(/#EXT-X-DISCONTINUITY/g) || []).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
