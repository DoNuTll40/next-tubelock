import { sdSliceArgs, publishStoryboard } from '../scripts/sd-slices.mjs';
import { assertAudioSamples } from '../scripts/audio-check.mjs';
import { copyTier, copyHlsArgs, checkCopyPlaylist } from '../scripts/copy-hls.mjs';
import { formatHevcCodec, readHevcConfiguration } from '../scripts/dolby-vision.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { EventEmitter } from 'node:events';
import {
  getActiveRenditionTiers,
  getRenditionBitratePlan,
  getRenditionDimensions,
  getSdEncodeProfile,
  getSdRenditionTiers,
  getSourceResolutionLabel,
  getSourceTier,
  tierLabel,
  isAtMost480pSource,
  isAtMost720pSource,
  supportsRendition,
} from '../src/lib/transcodeResolution.mjs';
import { classifyResolution, detectResolutionLabel, formatResolutionBadge } from '../src/lib/videoUtils.js';
import { getQualityHeight, getVisibleQualityLevels } from '../src/lib/playerQuality.mjs';
import { extractWatchMediaCapabilities, parseMasterStreamCapabilities } from '../src/lib/mediaBadges.mjs';
import { readSourceTracks } from '../src/lib/sourceTracks.mjs';
import { videoPlan } from '../scripts/video-plan.mjs';
import { Level, M3U8Parser } from 'hls.js';
import {
  computeLaneShardPlan, shardFmp4Args, getShardInitFileName, getShardManifestFileName, getShardSegmentPrefix,
} from '../src/lib/uhdShards.mjs';

const workerSource = readFileSync(new URL('../scripts/transcode-worker.js', import.meta.url), 'utf8');
const laneTiers = { hd: 720, fhd: 1080, qhd: 1440, uhd: 2160 };

function loadWorkerFunctions(names, dependencies) {
  dependencies = { assertAudioSamples: async () => {}, ...dependencies };
  const functions = names.map((name) => {
    const match = workerSource.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}\\r?$`, 'm'));
    assert.ok(match, `Missing worker function ${name}`);
    return match[0];
  });
  const body = `${functions.join('\n')}\nreturn { ${names.join(', ')} };`;
  return compileFunction(body, Object.keys(dependencies))(...Object.values(dependencies));
}

const { parseProbeMeta } = loadWorkerFunctions(['parseProbeMeta'], {
  getSourceResolutionLabel,
  copyTier,
  getDolbyVisionSource: () => null,
  resolveAudioProfile: () => ({}),
  extractHdr10Metadata: () => ({}),
});

test('HEVC native copy publishes decodable hvc1 fMP4 and retains codec after normalization', {
  skip: !spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout?.includes('libx265'),
}, async t => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'hevc-copy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = args => execFileSync('ffmpeg', ['-v', 'error', ...args], { cwd, encoding: 'utf8' });
  run(['-f','lavfi','-i','testsrc2=s=1280x720:r=12:d=6','-f','lavfi','-i','sine=d=6',
    '-c:v','libx265','-preset','ultrafast','-x265-params','log-level=error:pools=2',
    '-g','24','-c:a','aac','input.mkv']);
  let published;
  const worker = loadWorkerFunctions(['runHighQualityPass', 'normalizeQualitiesList', 'buildMasterM3U8'], {
    fs, path, assertAudioSamples, getRenditionDimensions, copyHlsArgs, checkCopyPlaylist, formatHevcCodec, readHevcConfiguration,
    buildAudioEncodeArgs: () => ['-c:a', 'aac'], buildHlsKeyframeArgs: () => [],
    logger: { log: async () => {} }, updateLaneProgress: async () => {},
    runFFmpeg: async args => {
      assert.equal(args[args.indexOf('-c:v') + 1], 'copy');
      run(args);
    },
    uploadBatchFilesAndCleanup: async () => {},
    registerQualitiesAndPublishMaster: async (_drive, _folder, _dir, list) => (published = list),
  });
  await worker.runHighQualityPass({
    lane: 'hd', tier: 720, qualityName: '720p', rawFilePath: 'input.mkv', hlsOutputDir: cwd,
    meta: { srcWidth: 1280, srcHeight: 720, sourceCodec: 'hevc', copyTier: 720, duration: 6, hasAudio: true, audioChannels: 1 },
  });
  const qualities = worker.normalizeQualitiesList(published);
  assert.equal(qualities[0].is_fmp4, true);
  const master = worker.buildMasterM3U8(qualities);
  assert.match(master, /CODECS="hvc1\.1\.[^"]+,mp4a\.40\.2",VIDEO-RANGE=SDR/);
  fs.writeFileSync(path.join(cwd, 'master.m3u8'), master);
  assert.match(run(['-i','master.m3u8','-map','0:v','-map','0:a','-progress','pipe:1','-f','null','-']), /frame=72\b/);
});

test('1080p Main 10 + PCM repair copies video, regenerates every AAC tier and exports a playable FLAC', {
  skip: !spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout?.includes('libx265'),
}, async t => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'hls-pcm-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const source = path.join(cwd, 'source.mp4');
  const run = args => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { cwd, timeout: 30000 });
  run(['-f', 'lavfi', '-i', 'color=s=1920x1080:r=30000/1001:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:r=48000:d=4',
    '-pix_fmt', 'yuv420p10le', '-c:v', 'libx265', '-preset', 'ultrafast',
    '-x265-params', 'log-level=error:pools=2', '-tag:v', 'hvc1', '-g', '60',
    '-ac', '2', '-c:a', 'pcm_s16le', source]);
  await assertAudioSamples(source, 'source');
  const uploaded = [];
  const published = [];
  let copied = false;
  const workerFor = SD_GROUP => loadWorkerFunctions([
    'runSdSlice', 'runLaneHd', 'runLaneFhd', 'runDualRangeLanePass', 'runHighQualityPass',
    'buildAudioEncodeArgs', 'buildHlsKeyframeArgs', 'finishSdExtras', 'buildHiResAudioEncodeArgs',
    'exportAndUploadHiResAudio', 'resolveAudioProfile', 'generateWebVTT', 'formatVttTime',
  ], {
    fs, path, assertAudioSamples, getRenditionDimensions, getRenditionBitratePlan, getSdEncodeProfile,
    SD_GROUP, sdSliceArgs, publishStoryboard, TRANSCODE_RUN_ID: '963', formatTime: String,
    // Keep local playlists for the decoder instead of sending shard manifests to OneDrive.
    stageSdSlice: (_dir, plan) => {
      published.push(...plan.qualities);
      return plan.qualities.map(q => q.name + '.m3u8');
    },
    supportsRendition, getSdRenditionTiers, copyHlsArgs, checkCopyPlaylist, formatHevcCodec, readHevcConfiguration,
    LANE_TIERS: laneTiers, versionNum: null, vidNum: 963, PREVIEW_FILE_NAME: 'preview.mp4',
    LOSSLESS_AUDIO_CODEC_RE: /^pcm_/, logger: { log: async () => {} }, updateLaneProgress: async () => {},
    sql: async () => [{ thumbnail_url: '/poster.jpg', ready_qualities: [{ name: '240p' }] }],
    prepareSdPreview: async () => {}, publishAtmosAudio: async () => {}, publishDolbyVisionRendition: async () => {},
    runFFmpeg: async args => {
      if (args.includes('1080p.m3u8')) copied = args[args.indexOf('-c:v') + 1] === 'copy';
      run(args);
    },
    uploadFileToOneDrive: async (_drive, _folder, name, file) => {
      assert.equal(name, 'audio_hires.flac');
      await assertAudioSamples(file, name);
      uploaded.push(name);
    },
    uploadBatchFilesAndCleanup: async (_drive, _folder, _dir, names) => uploaded.push(...names),
    registerQualitiesAndPublishMaster: async (_drive, _folder, _dir, list) => {
      published.push(...list);
      return published;
    },
  });
  const worker = workerFor('preview');
  // A short solid-color clip simulates the native dimensions and stream parameters of #963.
  const meta = parseProbeMeta({ streams: [{ codec_type: 'video', codec_name: 'hevc', profile: 'Main 10',
    width: 1920, height: 1080, pix_fmt: 'yuv420p10le', r_frame_rate: '30000/1001', bit_rate: '23044000' }],
    format: { duration: '4' } });
  Object.assign(meta, worker.resolveAudioProfile({ codec_name: 'pcm_s16le', channels: 2, sample_rate: 48000 }));
  assert.equal(meta.copyTier, 1080);
  const ctx = { rawFilePath: source, hlsOutputDir: cwd, meta };
  const shard = { index: 0, count: 1, label: '1/1', startSec: 0, endSec: null };
  await worker.runSdSlice(ctx, shard);
  await workerFor('standard').runSdSlice(ctx, shard);
  await worker.finishSdExtras(ctx);
  await worker.runLaneHd(ctx);
  await worker.runLaneFhd(ctx);
  assert.equal(copied, true);
  assert.ok(uploaded.includes('audio_hires.flac'));
  for (const name of ['144p', '240p', '360p', '480p', '720p', '1080p']) {
    assert.ok(uploaded.includes(name + '.m3u8'));
    assert.ok(published.some(q => q.name === name && q.audio_channels === 2));
    const pcm = run(['-i', name + '.m3u8', '-map', '0:a:0', '-t', '1', '-f', 's16le', 'pipe:1']);
    assert.ok(pcm.length > 0 && pcm.some(byte => byte !== 0), name);
  }
});

test('no HLS is uploaded or marked ready if expected audio cannot be decoded', async () => {
  const worker = loadWorkerFunctions(['runHighQualityPass'], {
    path, getRenditionDimensions, buildHlsKeyframeArgs: () => [], buildAudioEncodeArgs: () => [],
    logger: { log: async () => {} }, runFFmpeg: async () => {},
    assertAudioSamples: async () => { throw Error('missing AAC packets'); },
    uploadBatchFilesAndCleanup: () => assert.fail('published a broken playlist'),
    registerQualitiesAndPublishMaster: () => assert.fail('made a broken tier playable'),
  });
  await assert.rejects(worker.runHighQualityPass({
    lane: 'hd', tier: 720, qualityName: '720p', rawFilePath: 'source.mp4', hlsOutputDir: 'work',
    meta: { srcWidth: 1920, srcHeight: 1080, hasAudio: true, audioChannels: 2, duration: 60 },
  }), /missing AAC packets/);
});

test('portrait sources qualify for the same HLS tiers as their landscape equivalents', () => {
  const cases = [
    { width: 1280, height: 720, label: '720p', lanes: [720] },
    { width: 1920, height: 1080, label: '1080p', lanes: [720, 1080] },
    { width: 2560, height: 1440, label: '2K', lanes: [720, 1080, 1440] },
    { width: 3840, height: 2160, label: '4K', lanes: [720, 1080, 1440, 2160] },
    { width: 2560, height: 1080, label: '2K', lanes: [720, 1080, 1440] },
    { width: 3840, height: 1600, label: '4K', lanes: [720, 1080, 1440, 2160] },
  ];

  for (const { width, height, label, lanes } of cases) {
    for (const [w, h] of [[width, height], [height, width]]) {
      assert.deepEqual([720, 1080, 1440, 2160].filter((tier) => supportsRendition(w, h, tier)), lanes, `${w}×${h}`);
      assert.equal(getSourceResolutionLabel(w, h), label, `${w}×${h}`);
    }
  }
});

test('cropped vertical sources rank by height without inflating standard portrait tiers', () => {
  assert.equal(getSourceResolutionLabel(1080, 1920), '1080p');
  assert.equal(getSourceResolutionLabel(720, 1280), '720p');
  assert.deepEqual([720, 1080, 1440, 2160].filter((tier) => supportsRendition(1080, 1920, tier)), [720, 1080]);
  assert.deepEqual([720, 1080, 1440, 2160].filter((tier) => supportsRendition(720, 1280, tier)), [720]);

  assert.equal(getSourceResolutionLabel(606, 1080), '1080p');
  assert.equal(detectResolutionLabel(606, 1080), '1080p (Full HD)');
  assert.deepEqual([720, 1080, 1440, 2160].filter((tier) => supportsRendition(606, 1080, tier)), [720, 1080]);
  assert.equal(supportsRendition(606, 1080, 1440), false);
  assert.equal(isAtMost720pSource(606, 1080), false);
  assert.deepEqual(getRenditionDimensions(606, 1080, 1080), { width: 606, height: 1080 });
  assert.deepEqual(getRenditionDimensions(606, 1080, 720), { width: 404, height: 720 });
  assert.deepEqual(getRenditionDimensions(606, 1080, 480), { width: 268, height: 480 });

  assert.equal(getSourceResolutionLabel(404, 720), '720p');
  assert.deepEqual([720, 1080, 1440, 2160].filter((tier) => supportsRendition(404, 720, tier)), [720]);
  assert.equal(isAtMost720pSource(404, 720), true);
  assert.deepEqual(getRenditionDimensions(404, 720, 720), { width: 404, height: 720 });
});

test('rendition dimensions preserve orientation and fit cropped sources without upscaling', () => {
  assert.deepEqual(getRenditionDimensions(1080, 1920, 1080), { width: 1080, height: 1920 });
  assert.deepEqual(getRenditionDimensions(1080, 1920, 720), { width: 720, height: 1280 });
  assert.deepEqual(getRenditionDimensions(1080, 1920, 480), { width: 480, height: 852 });
  assert.deepEqual(getRenditionDimensions(1080, 1920, 360), { width: 360, height: 640 });
  assert.deepEqual(getRenditionDimensions(1440, 2560, 1440), { width: 1440, height: 2560 });
  assert.deepEqual(getRenditionDimensions(2160, 3840, 2160), { width: 2160, height: 3840 });
  assert.deepEqual(getRenditionDimensions(3840, 1600, 2160), { width: 3840, height: 1600 });
  assert.deepEqual(getRenditionDimensions(606, 1080, 1080), { width: 606, height: 1080 });
});

test('highest active rendition preserves native dimensions and the existing HD label', () => {
  for (const [width, height] of [[888, 1324], [1324, 888], [888, 1400], [1400, 888]]) {
    assert.equal(getSourceResolutionLabel(width, height), '720p');
    assert.deepEqual(getRenditionDimensions(width, height, 720), { width, height });
  }
  assert.deepEqual(getRenditionDimensions(888, 1400, 480), { width: 480, height: 756 });
  assert.deepEqual(getRenditionDimensions(2048, 1152, 1080), { width: 2048, height: 1152 });
});

test('native top size follows the active ladder across aspect ratios and tiers', () => {
  for (const [w, h] of [
    [320, 180], [512, 288], [720, 400], [1024, 576], [900, 900],
    [1920, 800], [2304, 1296], [3440, 1440], [4096, 2160], [889, 1325],
  ]) {
    for (const [width, height] of [[w, h], [h, w]]) {
      const top = getActiveRenditionTiers(width, height).at(-1);
      assert.deepEqual(getRenditionDimensions(width, height, top), {
        width: width - width % 2,
        height: height - height % 2,
      });
    }
  }
});

test('low SD labels and rendition eligibility honor the source dimensions', () => {
  for (const [width, height, tier] of [[426, 240, 240], [640, 360, 360], [640, 352, 360], [640, 272, 360], [256, 144, 144]]) {
    for (const [w, h] of [[width, height], [height, width]]) {
      assert.equal(getSourceResolutionLabel(w, h), `${tier}p`);
      assert.equal(detectResolutionLabel(w, h), `${tier}p`);
      assert.deepEqual(getRenditionDimensions(w, h, tier), { width: w, height: h });
      assert.equal([360, 240, 144].find((candidate) => supportsRendition(w, h, candidate)), tier);
    }
  }
});

test('the fast SD worker includes 240p for <=720p sources after unlocking 144p', async (t) => {
  const cases = [
    { width: 426, height: 240, tier: 240, expectedSdTiers: [240] },
    { width: 640, height: 360, tier: 360, expectedSdTiers: [240, 360] },
    { width: 640, height: 352, tier: 360, expectedSdTiers: [240, 360] },
    { width: 854, height: 480, tier: 480, expectedSdTiers: [240, 360, 480] },
    { width: 1280, height: 720, tier: 720, expectedSdTiers: [240, 360, 480] },
    { width: 240, height: 426, tier: 240, expectedSdTiers: [240], isHdr: true },
  ];
  const mediaToolsInstalled = ['ffmpeg', 'ffprobe'].every(
    (tool) => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0
  );
  for (const { width, height, tier, expectedSdTiers, isHdr = false } of cases) {
    await t.test(`${width}×${height}${isHdr ? ' HDR source' : ''}`, async (caseTest) => {
      const output = new Set();
      const rows = [];
      const masters = [];
      let master;
      let sdArgs;
      const topSdTier = expectedSdTiers[expectedSdTiers.length - 1];
      const name = `${topSdTier}p`;
      const worker = loadWorkerFunctions([
        'runLaneFastSd', 'prepareSdPreview', 'finishSdExtras', 'normalizeQualitiesList', 'readRunQualitiesFromDb',
        'registerQualitiesAndPublishMaster', 'buildMasterM3U8', 'buildHlsKeyframeArgs',
      ], {
        path,
        getRenditionBitratePlan,
        getRenditionDimensions,
        getSdEncodeProfile,
        getSdRenditionTiers,
        supportsRendition,
        TRANSCODE_RUN_ID: 'sd-run',
        sdSliceArgs, publishStoryboard: async () => false,
        versionNum: null,
        vidNum: 42,
        PREVIEW_FILE_NAME: 'preview.mp4',
        console: { log() {} },
        logger: { log: async () => {} },
        fs: {
          existsSync: () => false,
          readdirSync: () => [...output],
          writeFileSync: (file, data) => { if (file.endsWith('master.m3u8')) master = data; },
        },
        sql: (strings, ...values) => {
          const query = strings.join('?').trim();
          if (query.startsWith('SELECT thumbnail_url')) return Promise.resolve([{ thumbnail_url: '/existing-poster.jpg' }]);
          if (query.startsWith('UPDATE')) {
            rows.push(...JSON.parse(values.find((value) => typeof value === 'string' && value.startsWith('[{'))));
          }
          return [{ ready_qualities: rows }];
        },
        ensureDbSchemaOnce: async () => {},
        updateLaneProgress: async () => {},
        buildAudioEncodeArgs: () => ['-an'],
        buildHdrToSdrToneMapChain: () => 'null',
        generateWebVTT: () => '',
        generateHoverPreviewReel: async () => null,
        publishDolbyVisionRendition: async () => {},
        publishAtmosAudio: async () => {},
        runFFmpeg: async (args) => {
          const playlists = args.filter((arg) => /^\d+p\.m3u8$/.test(arg));
          assert.ok(playlists.length > 0);
          for (const pl of playlists) output.add(pl);
          for (let i = 0; i < args.length; i++) {
            if (args[i] === '-hls_segment_filename') output.add(args[i + 1].replace('%03d', '000'));
            if (args[i] === '-hls_fmp4_init_filename') output.add(args[i + 1]);
          }
          if (playlists.includes(`${name}.m3u8`)) sdArgs = args;
        },
        uploadBatchFilesAndCleanup: async (_drive, _folder, _dir, files) => {
          assert.ok(files.some((file) => /\.(ts|m4s)$/.test(file)));
          for (const file of files) output.delete(file);
        },
        uploadFileToOneDrive: async () => { masters.push(master); },
      });

      await worker.runLaneFastSd({
        hlsOutputDir: 'work',
        rawFilePath: 'clip.mp4',
        meta: {
          srcWidth: width, srcHeight: height, resolutionLabel: `${tier}p`,
          duration: 5, fps: 30, gopSize: 120, audioChannels: 0, isHdr,
        },
      });

      assert.deepEqual(
        rows.map(({ name: rendition, tier: quality }) => [rendition, quality]),
        [['144p', 144], ...expectedSdTiers.map((sdTier) => [`${sdTier}p`, sdTier])]
      );
      assert.doesNotMatch(masters[0], new RegExp(`X-TUBELOCK-QUALITY=${topSdTier}\\b`));
      const expectedTopDims = getRenditionDimensions(width, height, topSdTier);
      assert.match(
        masters[1],
        new RegExp(`RESOLUTION=${expectedTopDims.width}x${expectedTopDims.height},X-TUBELOCK-QUALITY=${topSdTier}\\b[^\\n]*\\n${name}\\.m3u8`)
      );
      assert.match(masters[1], /X-TUBELOCK-QUALITY=240\b[^\n]*\n240p\.m3u8/);
      if (isHdr) assert.match(masters[1], /X-TUBELOCK-QUALITY=240,CODECS="avc1\.64001e",VIDEO-RANGE=SDR/);
      assert.ok(sdArgs);
      const expectedPreset = isAtMost480pSource(width, height) ? 'veryslow' : 'veryfast';
      assert.equal(sdArgs[sdArgs.indexOf('-preset') + 1], expectedPreset);
      const filterArgIndex = sdArgs.includes('-filter_complex')
        ? sdArgs.indexOf('-filter_complex')
        : sdArgs.indexOf('-vf');
      const filterGraph = filterArgIndex >= 0 ? sdArgs[filterArgIndex + 1] : '';
      if (isAtMost480pSource(width, height)) {
        assert.equal(sdArgs[sdArgs.indexOf('-crf') + 1], '17');
        assert.equal(sdArgs.includes('-b:v'), false);
        assert.equal(sdArgs[sdArgs.indexOf('-x264-params') + 1], 'aq-mode=3:psy-rd=1.1,0.15');
        assert.doesNotMatch(filterGraph, /\bcas=/);
      } else {
        assert.equal(sdArgs.includes('-crf'), false);
        assert.equal(sdArgs.includes('-b:v'), true);
        assert.equal(sdArgs.includes('-x264-params'), false);
        assert.doesNotMatch(filterGraph, /\bcas=/);
      }

      if (mediaToolsInstalled) {
        const tempRoot = path.resolve(os.tmpdir());
        const dir = mkdtempSync(path.join(tempRoot, 'tubelock-low-sd-'));
        assert.equal(path.dirname(path.resolve(dir)), tempRoot);
        caseTest.after(() => rmSync(dir, { recursive: true, force: true }));

        const input = sdArgs.indexOf('-i');
        assert.ok(input >= 0);
        const args = [...sdArgs];
        args.splice(input, 2, '-f', 'lavfi', '-i', `color=s=${width}x${height}:r=30:d=1`);
        execFileSync('ffmpeg', ['-v', 'error', ...args], { cwd: dir });
        for (const sdTier of expectedSdTiers) {
          const playlistPath = path.join(dir, `${sdTier}p.m3u8`);
          assert.match(readFileSync(playlistPath, 'utf8'), /#EXT-X-ENDLIST/);
          const probe = execFileSync('ffprobe', [
            '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,level',
            '-of', 'json', playlistPath,
          ], { encoding: 'utf8' });
          const expectedDims = getRenditionDimensions(width, height, sdTier);
          assert.deepEqual(JSON.parse(probe).streams[0], {
            width: expectedDims.width,
            height: expectedDims.height,
            level: 30,
          });
        }
      }
    });
  }
});

test('source metadata uses display orientation and recognizes portrait Full HD', () => {
  const rotated = parseProbeMeta({ streams: [{
    codec_type: 'video', width: 1920, height: 1080,
    side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }],
  }] });
  assert.deepEqual([rotated.srcWidth, rotated.srcHeight, rotated.resolutionLabel], [1080, 1920, '1080p']);
  assert.equal(detectResolutionLabel(1080, 1920), '1080p (Full HD)');
  assert.equal(detectResolutionLabel(1080, 1920, { codec: 'hevc', fileSize: 100 * 1024 * 1024 }), '1080p (Full HD)');
});

test('upload, planner, master, Watch and hls.js agree on the complete ladder', () => {
  const { buildMasterM3U8 } = loadWorkerFunctions(['buildMasterM3U8'], {});
  for (const [width, height, top, label] of [
    [606, 1080, 1080, '1080p'], [608, 1080, 1080, '1080p'], [404, 720, 720, '720p'],
    [606, 1279, 1080, '1080p'], [606, 1280, 720, '720p'], [606, 1281, 720, '720p'],
    [479, 1080, 480, '480p'], [480, 1080, 1080, '1080p'], [719, 1080, 1080, '1080p'],
    [480, 1280, 720, '720p'], [719, 1280, 720, '720p'], [719, 1079, 480, '480p'],
    [720, 1080, 720, '720p'], [810, 1440, 720, '720p'], [1216, 2160, 1080, '1080p'],
    [720, 1280, 720, '720p'], [1080, 1920, 1080, '1080p'], [1080, 1080, 1080, '1080p'],
    [1080, 1350, 1080, '1080p'], [1920, 800, 1080, '1080p'], [1280, 536, 720, '720p'],
    [800, 1920, 1080, '1080p'], [2560, 1080, 1440, '2K'], [3840, 1600, 2160, '4K'],
    [1440, 2560, 1440, '2K'], [2160, 3840, 2160, '4K'], [480, 854, 480, '480p'],
    [240, 426, 240, '240p'], [360, 640, 360, '360p'], [144, 256, 144, '144p'],
  ]) {
    const id = width + 'x' + height;
    assert.equal(classifyResolution(width, height), label, id);
    assert.equal(formatResolutionBadge(id), label, id);
    assert.equal(detectResolutionLabel(width, height).split(' ')[0], label, id);
    const meta = parseProbeMeta({ streams: [{ codec_type: 'video', width, height, duration: 30 }] });
    assert.equal(meta.resolutionLabel, label, id);
    const plan = videoPlan(meta);
    for (const [lane, tier] of Object.entries(laneTiers)) assert.equal(Boolean(plan[lane]), tier <= top, id);
    const tiers = getActiveRenditionTiers(width, height);
    assert.equal(tiers.at(-1), top, id);
    const qualities = tiers.map(tier => ({
      name: tier + 'p', tier, bitrate: tier * 1000, ...getRenditionDimensions(width, height, tier),
    }));
    const master = buildMasterM3U8(qualities);
    const levels = M3U8Parser.parseMasterPlaylist(master, 'https://example.test/master.m3u8').levels.map(l => new Level(l));
    assert.deepEqual(getVisibleQualityLevels(levels, false).map(getQualityHeight), tiers.slice().reverse(), id);
    assert.equal(getQualityHeight({ width, height }), top, id);
    const capabilities = parseMasterStreamCapabilities(master);
    assert.equal(extractWatchMediaCapabilities({}, { streamMeta: { capabilities } }).resLabel, label, id);
    assert.equal(extractWatchMediaCapabilities({ ready_qualities: qualities }).resLabel, label, id);
  }
});

test('thresholds and odd dimensions never upscale or lose the native top rendition', () => {
  const edges = [144, 240, 256, 360, 426, 480, 640, 720, 854, 1080, 1280, 1440, 1920, 2160, 2560, 3840]
    .flatMap(n => [n - 1, n, n + 1]);
  for (const w of edges) for (const h of edges) {
    const tiers = getActiveRenditionTiers(w, h);
    const top = tiers.at(-1);
    assert.equal(getSourceResolutionLabel(w, h), top === 2160 ? '4K' : top === 1440 ? '2K' : top + 'p');
    let last = { width: 0, height: 0 };
    for (const tier of tiers) {
      const d = getRenditionDimensions(w, h, tier);
      assert.ok(d.width >= last.width && d.height >= last.height && d.width <= w && d.height <= h);
      assert.ok(!(d.width % 2 || d.height % 2));
      assert.ok(Math.abs(d.width * h - d.height * w) <= 2 * Math.max(w, h));
      last = d;
    }
    assert.deepEqual(last, { width: w - w % 2, height: h - h % 2 });
  }
  assert.deepEqual(getActiveRenditionTiers(0, 0), []);
  assert.equal(parseProbeMeta({ streams: [] }).hasDimensions, false);
});

test('probe ignores cover art, respects rotation tags and never direct-copies rotated frames', () => {
  for (const rotate of [90, -90, 270, 180, 0]) {
    const meta = parseProbeMeta({ streams: [
      { codec_type: 'video', width: 3000, height: 3000, disposition: { attached_pic: 1 } },
      { codec_type: 'video', width: 1080, height: 606, tags: { rotate: String(rotate) } },
    ] });
    assert.deepEqual([meta.srcWidth, meta.srcHeight], rotate % 180 ? [606, 1080] : [1080, 606]);
    assert.equal(meta.copyTier, null);
  }
});

function loadFallbackFunctions(file, names, dependencies) {
  const source = readFileSync(new URL('../src/lib/' + file, import.meta.url), 'utf8');
  const functions = names.map(name => {
    const match = source.match(new RegExp('^(?:export )?((?:async )?function ' + name + '\\([^]*?^\\})', 'm'));
    assert.ok(match, name);
    return match[1];
  });
  const body = functions.join('\n') + '\nreturn { ' + names.join(',') + ' };';
  return compileFunction(body, Object.keys(dependencies))(...Object.values(dependencies));
}

test('browser fallback avoids duplicate tiers and respects the encode ceiling and rotation', () => {
  const { generateDynamicLadder } = loadFallbackFunctions('ffmpegService.js', ['generateDynamicLadder'],
    { getActiveRenditionTiers, getRenditionDimensions });
  for (const [width, height, rotation, codec, expected] of [
    [606, 1080, 90, 'h264', [1080, 720, 480]],
    [720, 1280, 0, 'h264', [720, 480, 360]],
    [2160, 3840, 0, 'h264', [2160, 1080, 720]],
    [2160, 3840, 0, 'hevc', [1080, 720, 480]],
    [240, 426, 0, 'hevc', [240, 144]],
  ]) {
    const levels = generateDynamicLadder({ width, height, rotation, codec });
    assert.deepEqual(levels.map(l => l.tier), expected);
    assert.equal(levels[0].isOriginalCopy, !rotation && codec === 'h264');
    for (const level of levels) {
      assert.deepEqual({ width: level.width, height: level.height }, getRenditionDimensions(width, height, level.tier));
    }
  }
});

test('real rotated MP4 agrees with upload metadata, worker and encoded HLS segments', {
  skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0),
}, async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tubelock-rotation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (tool, args) => execFileSync(tool, ['-v', 'error', ...args], { cwd: dir, encoding: 'utf8' });
  const probe = file => JSON.parse(run('ffprobe', ['-show_streams', '-of', 'json', file]));
  run('ffmpeg', ['-f', 'lavfi', '-i', 'color=s=1080x606:r=4:d=1', '-c:v', 'libx264', '-preset', 'ultrafast', 'src.mp4']);
  const rotated = spawnSync('ffmpeg', ['-v', 'error', '-display_rotation:v:0', '90', '-i', 'src.mp4',
    '-c', 'copy', 'rotated.mp4'], { cwd: dir });
  if (rotated.status !== 0) {
    run('ffmpeg', ['-y', '-i', 'src.mp4', '-c', 'copy', '-metadata:s:v:0', 'rotate=90', 'rotated.mp4']);
  }
  const upload = await readSourceTracks(new Blob([readFileSync(path.join(dir, 'rotated.mp4'))]));
  const meta = parseProbeMeta(probe('rotated.mp4'));
  assert.deepEqual([upload.width, upload.height], [606, 1080]);
  assert.deepEqual([meta.srcWidth, meta.srcHeight, meta.resolutionLabel], [606, 1080, '1080p']);
  const native = loadFallbackFunctions('serverHlsTranscoder.js',
    ['probeVideoNative', 'sliceVideoToHlsNative', 'writeMasterPlaylist'],
    { fs, path, spawn, execFileAsync: promisify(execFile), getSourceTier, tierLabel, getRenditionDimensions });
  const input = path.join(dir, 'rotated.mp4');
  const nativeMeta = await native.probeVideoNative(input);
  assert.equal(nativeMeta.canCopy, false);
  assert.deepEqual(nativeMeta.output, { width: 606, height: 1080, tier: 1080 });
  await native.sliceVideoToHlsNative(input, dir, { meta: nativeMeta });
  native.writeMasterPlaylist(dir, nativeMeta);
  const master = readFileSync(path.join(dir, 'master.m3u8'), 'utf8');
  assert.match(master, /RESOLUTION=606x1080,X-TUBELOCK-QUALITY=1080/);
  const nativeStream = probe('master.m3u8').streams[0];
  assert.deepEqual([nativeStream.width, nativeStream.height], [606, 1080]);
  for (const [tier, w, h] of [[1080, 606, 1080], [720, 404, 720], [480, 268, 480]]) {
    const size = getRenditionDimensions(meta.srcWidth, meta.srcHeight, tier);
    run('ffmpeg', ['-i', 'rotated.mp4', '-vf', 'scale=' + size.width + ':' + size.height,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'hls', tier + '.m3u8']);
    const stream = probe(tier + '.m3u8').streams[0];
    assert.deepEqual([stream.width, stream.height], [w, h]);
  }
});

test('ffprobe excludes new Range pauses from its timeout while retaining a stall limit', async () => {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  let killed = false;
  proc.kill = () => { killed = true; };
  let timer;
  const { probeVideo } = loadWorkerFunctions(['probeVideo'], {
    spawn: () => proc,
    setTimeout: (call, ms) => { timer = { call, ms }; return timer; },
    clearTimeout: () => {},
  });
  const reader = { deferredMs: 5000 };
  const result = probeVideo('source', 30000, reader);
  assert.equal(timer.ms, 30000);
  reader.deferredMs += 129000;
  timer.call();
  assert.equal(timer.ms, 129000);
  assert.equal(killed, false);
  timer.call();
  assert.equal(killed, true);
  assert.deepEqual(await result, {});
});

test('the 2K worker skips portrait Full HD before downloading the source', async (t) => {
  const updateLaneProgress = t.mock.fn(async () => {});
  const probe = { streams: [{ codec_type: 'video', width: 1080, height: 1920 }] };
  const { main } = loadWorkerFunctions(['main'], {
    path,
    console: { log: () => {}, error: () => {} },
    fs: { existsSync: () => false },
    versionNum: null,
    vidNum: 917,
    TRANSCODE_LANE: 'qhd', ACTIVE_SHARD: null,
    openRangeSource: async () => ({ url: 'source', close() {} }),
    RAW_FILE_NAME: 'portrait.mp4',
    IS_PARALLEL_LANE: true,
    LANE_TIERS: laneTiers,
    LANE_DISPLAY_LABELS: { qhd: 'HLS Lane 4' },
    supportsRendition,
    ensureDbSchemaOnce: async () => {},
    getUserDriveId: async () => 'drive',
    getRunnerSpecs: () => ({}),
    logger: { log: async () => {} },
    getGraphToken: async () => 'fixture',
    locateRawSourceOnOneDrive: async () => ({ isMultipart: false, totalBytes: 0, downloadUrl: 'source', parts: null }),
    downloadRawSourceFromOneDrive: async () => assert.fail('The worker tried to download a skipped source'),
    probeVideo: async () => probe,
    parseProbeMeta,
    updateLaneProgress,
    driveCooldown: () => ({}), sql: {},
    recordLaneError: async (error) => assert.fail(error),
  });

  await main();
  assert.deepEqual(updateLaneProgress.mock.calls.map(({ arguments: args }) => args), [[
    { lane: 'qhd', lanePct: 100, status: 'PROCESSING', stageDetail: null },
  ]]);
});

test('720p planner selects one native copy or two encodes at the bitrate boundary', async () => {
  let output;
  const video = { codec_type: 'video', width: 1280, height: 720, codec_name: 'h264',
    profile: 'High', pix_fmt: 'yuv420p', bit_rate: '5000000' };
  const { runPlanShardedLane } = loadWorkerFunctions(['runPlanShardedLane'], {
    driveCooldown: () => ({}), sql: {}, openRangeSource: async () => ({ url: 'source', close() {} }),
    LANE_TIERS: laneTiers, SHARDED_LANES: { hd: { number: 2, shortRes: '720p', title: '720p HD' } },
    RAW_FILE_NAME: 'source.mp4', ensureDbSchemaOnce: async () => {}, getGraphToken: async () => '',
    locateRawSourceOnOneDrive: async () => ({ downloadUrl: 'source.mp4' }),
    probeVideo: async () => ({ streams: [video], format: { duration: '14435' } }),
    parseProbeMeta, supportsRendition, getSourceResolutionLabel, computeLaneShardPlan, formatTime: String,
    logger: { log: async () => {} }, writeGithubOutput: data => { output = data; },
  });
  await runPlanShardedLane({ targetLane: 'hd' });
  assert.equal(output.shard_count, '1');
  video.bit_rate = '4999999';
  await runPlanShardedLane({ targetLane: 'hd' });
  assert.equal(output.shard_count, '2');
  assert.equal(output.needs_hd, 'true');
  const [first, second] = JSON.parse(output.shard_matrix);
  assert.equal(Number(first.endSecStr), second.startSec);
  video.bit_rate = '9000000';
  video.color_transfer = 'smpte2084';
  await runPlanShardedLane({ targetLane: 'hd' });
  // Dual HDR passes need shorter slices, independent of the current number of runners.
  assert.equal(output.shard_count, '3');
  assert.equal(JSON.parse(output.shard_matrix).length, 3);
});

test('the 1080p planner emits GitHub matrix ranges for long sources and skips smaller inputs', async () => {
  let output;
  const meta = { hasDimensions: true, srcWidth: 3840, srcHeight: 2160, fps: 59.94, duration: 6625 };
  const { runPlanShardedLane } = loadWorkerFunctions(['runPlanShardedLane'], {
    driveCooldown: () => ({}), sql: {}, openRangeSource: async () => ({ url: 'source', close() {} }),
    LANE_TIERS: laneTiers,
    SHARDED_LANES: { fhd: { number: 3, shortRes: '1080p', title: '1080p FHD' } },
    RAW_FILE_NAME: 'source.mp4',
    ensureDbSchemaOnce: async () => {},
    getGraphToken: async () => '',
    locateRawSourceOnOneDrive: async () => ({ downloadUrl: 'source.mp4' }),
    probeVideo: async () => meta,
    parseProbeMeta: (probe) => probe,
    supportsRendition,
    getSourceResolutionLabel, computeLaneShardPlan,
    formatTime: String,
    logger: { log: async () => {} },
    updateLaneProgress: async () => {},
    writeGithubOutput: (data) => { output = data; },
  });
  await runPlanShardedLane({ targetLane: 'fhd' });
  assert.equal(output.needs_fhd, 'true');
  assert.equal(output.shard_count, '3');
  assert.deepEqual(JSON.parse(output.shard_matrix).map((s) => [s.startSec, s.endSecStr]), [
    [0, '2208'], [2208, '4416'], [4416, ''],
  ]);

  Object.assign(meta, { srcWidth: 720, srcHeight: 1280 });
  await runPlanShardedLane({ targetLane: 'fhd' });
  assert.equal(output.needs_fhd, 'false');
  assert.equal(output.shard_count, '0');
  assert.equal(JSON.parse(output.shard_matrix)[0].label, 'skip');
});

test('both 1080p passes use the same shard and keep the single-runner rate control', async () => {
  const shard = { index: 1, count: 3, startSec: 2208, endSec: 4416 };
  const passes = [];
  const manifests = [];
  const { runLaneFhd } = loadWorkerFunctions(['runLaneFhd', 'runDualRangeLanePass', 'runHighQualityPass'], {
    LANE_TIERS: laneTiers, TRANSCODE_LANE: 'fhd', ACTIVE_SHARD: shard,
    shardFmp4Args, TRANSCODE_RUN_ID: 'current', vidNum: 952, versionNum: 3,
    path, supportsRendition, getRenditionDimensions, getShardInitFileName, getShardManifestFileName,
    getShardSegmentPrefix, formatTime: String,
    buildAudioEncodeArgs: () => ['-an'],
    buildHlsKeyframeArgs: () => [],
    buildX265HdrParams: () => '',
    buildHdrToSdrToneMapChain: () => 'null',
    logger: { log: async () => {} },
    runFFmpeg: async (args) => { passes.push(args); },
    fs: {
      readFileSync: () => '',
      writeFileSync: (_file, data) => { manifests.push(JSON.parse(data)); },
      unlinkSync() {},
      readdirSync: () => [],
    },
    parseHlsShardManifest: (_, params) => ({ ...params, segments: [{}], totalDurationSec: 2208 }),
    uploadBatchFilesAndCleanup: async () => {},
    registerQualitiesAndPublishMaster: () => assert.fail('Shards must wait for the merger'),
  });
  await runLaneFhd({
    rawFilePath: 'source.mp4', hlsOutputDir: 'work',
    meta: { srcWidth: 3840, srcHeight: 2160, isHdr: true, duration: 6625 },
  });
  assert.deepEqual(manifests.map((m) => [m.qualityName, m.shardIndex, m.shardCount, m.qualityMeta.bitrate]),
    [['1080p', 1, 3, 8500000], ['1080p_hdr', 1, 3, 8500000]]);
  for (const m of manifests) assert.deepEqual([m.schema, m.videoId, m.versionId, m.startSec, m.endSec, m.seconds],
    [2, 952, 3, 2208, 4416, 2208]);
  assert.equal(passes.length, 2);
  for (const [i, args] of passes.entries()) {
    const value = (flag) => args[args.indexOf(flag) + 1];
    assert.deepEqual(['-ss', '-t', '-b:v', '-maxrate', '-bufsize'].map(value),
      ['2208', '2208', '8500k', '11000k', '16000k']);
    assert.deepEqual(['-c:v', '-preset', '-pix_fmt'].map(value),
      i ? ['libx265', 'faster', 'yuv420p10le'] : ['libx264', 'fast', 'yuv420p']);
    assert.equal(value('-avoid_negative_ts'), 'disabled');
    assert.equal(value('-hls_segment_options'), 'movflags=+negative_cts_offsets+frag_discont');
    assert.equal(value('-output_ts_offset'), '2208');
    assert.equal(value('-hls_fmp4_init_filename'), `init_${manifests[i].qualityName}_s1.mp4`);
    assert.equal(args.at(-1), `${manifests[i].qualityName}_s1.m3u8`);
  }
});

test('a stale 1080p shard cannot replace a published playlist', async () => {
  const { runMergeShardedLane } = loadWorkerFunctions(['runMergeShardedLane'], {
    LANE_TIERS: laneTiers, SHARDED_LANES: { fhd: { shortRes: '1080p', title: '1080p FHD' } },
    TRANSCODE_RUN_ID: 'current', SHARD_COUNT: 2,
    versionNum: null, vidNum: 952,
    ensureDbSchemaOnce: async () => {},
    sql: async () => [{ onedrive_folder_id: 'test' }],
    path, fs: { mkdirSync() {} },
    getShardManifestFileName,
    fetchStreamJsonFile: async (_drive, _folder, name) => {
      const index = name === 'shard_1080p_s0.json' ? 0 : 1;
      return { data: {
        runId: index ? 'previous' : 'current', shardIndex: index, shardCount: 2,
        qualityName: '1080p', qualityMeta: { name: '1080p' },
      } };
    },
    uploadFileToOneDrive: () => assert.fail('Unexpected playlist update'),
  });
  await assert.rejects(runMergeShardedLane({ targetLane: 'fhd', tempDir: 'work' }), /Shard 2\/2.*1080p/);
});

test('the 1080p portrait source skips 2K and 4K and publishes its 1080×1920 rendition', async (t) => {
  const published = [];
  const filters = [];
  const worker = loadWorkerFunctions([
    'runLaneFhd', 'runLaneQhd', 'runLaneUhd', 'runDualRangeLanePass', 'runHighQualityPass', 'buildMasterM3U8',
  ], {
    getRenditionDimensions,
    supportsRendition,
    LANE_TIERS: laneTiers,
    logger: { log: async () => {} },
    updateLaneProgress: async () => {},
    buildAudioEncodeArgs: () => ['-an'],
    buildHlsKeyframeArgs: () => [],
    runFFmpeg: async (args) => { filters.push(args[args.indexOf('-vf') + 1]); },
    fs: { readdirSync: () => ['1080p.m3u8', 'stream_1080p_000.ts'] },
    uploadBatchFilesAndCleanup: async () => {},
    registerQualitiesAndPublishMaster: async (_drive, _folder, _dir, qualities) => {
      published.push(...qualities);
      return published;
    },
  });
  const context = { meta: { srcWidth: 1080, srcHeight: 1920, resolutionLabel: '1080p', isHdr: false } };

  await worker.runLaneQhd(context);
  await worker.runLaneUhd(context);
  assert.equal(filters.length, 0);
  assert.equal(published.length, 0);

  await worker.runLaneFhd(context);
  assert.equal(filters.length, 1);
  assert.deepEqual(published.map(({ name, width, height }) => ({ name, width, height })), [
    { name: '1080p', width: 1080, height: 1920 },
  ]);
  assert.match(worker.buildMasterM3U8(published), /#EXT-X-STREAM-INF:(?=[^\n]*RESOLUTION=1080x1920\b)(?=[^\n]*X-TUBELOCK-QUALITY=1080\b)[^\n]*\n1080p\.m3u8\n/);

  const ffmpegInstalled = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  await t.test('the worker filter produces the dimensions advertised by the master', {
    skip: !ffmpegInstalled && 'FFmpeg is unavailable',
  }, () => {
    const output = execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=s=1080x1920:r=1',
      '-vf', filters[0], '-frames:v', '1', '-f', 'framecrc', '-',
    ], { encoding: 'utf8' });
    assert.match(output, /^#dimensions 0: 1080x1920\r?$/m);
  });
});

test('portrait HDR master advertises the rendition tier and its corresponding HEVC level', () => {
  const { buildMasterM3U8 } = loadWorkerFunctions(['buildMasterM3U8'], {});
  const master = buildMasterM3U8([{
    name: '720p_hdr', width: 720, height: 1280, tier: 720, bitrate: 3500000,
    is_hdr: true, hdr_codec: 'hevc', hdr_type: 'PQ', audio_channels: 0,
  }]);
  assert.match(master, /RESOLUTION=720x1280\b/);
  assert.match(master, /X-TUBELOCK-QUALITY=720\b/);
  assert.match(master, /CODECS="hvc1\.2\.4\.L93\.B0"/);
});

test('720p encodes double up to 5 Mbps and compatible video copies from 5 Mbps', () => {
  for (const [width, height] of [[1280, 720], [720, 1280]]) {
    const video = { width, height, codec_name: 'h264', pix_fmt: 'yuv420p', profile: 'High' };
    for (const [bps, expectedK] of [
      [1_000_000, 2000], [2_500_000, 5000], [3_000_000, 5000], [4_999_999, 5000],
    ]) {
      assert.equal(copyTier(video, bps), null);
      const plan = getRenditionBitratePlan({ width, height, sourceVideoBitrateBps: bps }, 720);
      assert.equal(plan.bitrateK, expectedK);
      assert.equal(plan.manifestBitrate, expectedK * 1000);
      assert.ok(plan.maxrateK >= expectedK && plan.maxrateK <= 5000);
    }
    assert.equal(copyTier(video, 5_000_000), 720);
    assert.equal(copyTier(video, 8_000_000), 720);
  }
});

test('720p cap preserves SD scaling and standard rates for >=1080p sources', async () => {
  // 1. Ladder checks (landscape & portrait)
  assert.equal(isAtMost720pSource(1280, 720), true);
  assert.equal(isAtMost720pSource(720, 1280), true);
  assert.equal(isAtMost720pSource(854, 480), true);
  assert.equal(isAtMost720pSource(1920, 1080), false);
  assert.equal(isAtMost720pSource(1080, 1920), false);
  assert.equal(isAtMost720pSource(3840, 2160), false);

  assert.deepEqual(getSdRenditionTiers(1280, 720), [240, 360, 480]);
  assert.deepEqual(getSdRenditionTiers(720, 1280), [240, 360, 480]);
  assert.deepEqual(getSdRenditionTiers(854, 480), [240, 360, 480]);
  assert.deepEqual(getSdRenditionTiers(640, 360), [240, 360]);
  assert.deepEqual(getSdRenditionTiers(426, 240), [240]);
  assert.deepEqual(getSdRenditionTiers(256, 144), []);
  assert.deepEqual(getSdRenditionTiers(1920, 1080), [360, 480]);
  assert.deepEqual(getSdRenditionTiers(3840, 2160), [360, 480]);

  assert.deepEqual(getActiveRenditionTiers(1280, 720), [144, 240, 360, 480, 720]);
  assert.deepEqual(getActiveRenditionTiers(1920, 1080), [144, 360, 480, 720, 1080]);

  // 2. 480p clip with 1,500 kbps source video bitrate -> top 480p = 3,000 kbps (3x standard 1000k)
  const src480 = { width: 854, height: 480, sourceVideoBitrateBps: 1_500_000 };
  assert.equal(getRenditionBitratePlan(src480, 480).bitrateK, 3000);
  assert.equal(getRenditionBitratePlan(src480, 360).bitrateK, 1800);
  assert.equal(getRenditionBitratePlan(src480, 240).bitrateK, 1050);
  assert.equal(getRenditionBitratePlan(src480, 144).bitrateK, 600);

  // 3. Only 720p is capped. SD still scales from 5,600 kbps.
  const src720 = { width: 1280, height: 720, sourceVideoBitrateBps: 2_800_000 };
  assert.equal(getRenditionBitratePlan(src720, 720).bitrateK, 5000);
  assert.equal(getRenditionBitratePlan(src720, 480).bitrateK, 1600);
  assert.equal(getRenditionBitratePlan(src720, 360).bitrateK, 960);
  assert.equal(getRenditionBitratePlan(src720, 240).bitrateK, 560);
  assert.equal(getRenditionBitratePlan(src720, 144).bitrateK, 320);

  // 4. A high bitrate source ineligible for copy still uses the encode cap.
  const high720 = getRenditionBitratePlan({ width: 1280, height: 720, sourceVideoBitrateBps: 12_000_000 }, 720);
  assert.equal(high720.bitrateK, 5000);
  assert.equal(high720.level, '3.1');

  // 5. Fallback when ffprobe cannot read source bitrate (0) -> uses standard bitrates
  const unknown720 = { width: 1280, height: 720, sourceVideoBitrateBps: 0 };
  assert.equal(getRenditionBitratePlan(unknown720, 720).bitrateK, 3500);
  assert.equal(getRenditionBitratePlan(unknown720, 480).bitrateK, 1000);
  assert.equal(getRenditionBitratePlan(unknown720, 240).bitrateK, 350);

  // 6. >=1080p clip ignores sourceVideoBitrateBps and keeps standard bitrates + no 240p
  const src1080 = { width: 1920, height: 1080, sourceVideoBitrateBps: 9_000_000 };
  assert.equal(getRenditionBitratePlan(src1080, 720).bitrateK, 3500);
  assert.equal(getRenditionBitratePlan(src1080, 480).bitrateK, 1000);
  assert.equal(getRenditionBitratePlan(src1080, 360).bitrateK, 600);
  assert.equal(getRenditionBitratePlan(src1080, 144).bitrateK, 200);

  // 7. End-to-end worker Lane 2 (runLaneHd) uses 2x source bitrate for 720p source, standard 3500k for 1080p source
  const recordedBv = [];
  const worker = loadWorkerFunctions([
    'runLaneHd', 'runDualRangeLanePass', 'runHighQualityPass',
  ], {
    LANE_TIERS: laneTiers,
    getRenditionBitratePlan,
    getRenditionDimensions,
    supportsRendition,
    logger: { log: async () => {} },
    updateLaneProgress: async () => {},
    buildAudioEncodeArgs: () => ['-an'],
    buildHlsKeyframeArgs: () => [],
    runFFmpeg: async (args) => {
      recordedBv.push(args[args.indexOf('-b:v') + 1]);
    },
    fs: { readdirSync: () => ['720p.m3u8', 'stream_720p_000.ts'] },
    uploadBatchFilesAndCleanup: async () => {},
    registerQualitiesAndPublishMaster: async (_drive, _folder, _dir, qualities) => qualities,
  });

  await worker.runLaneHd({
    hlsOutputDir: 'work',
    rawFilePath: '720p.mp4',
    meta: { srcWidth: 1280, srcHeight: 720, resolutionLabel: '720p', videoBitrate: 3_000_000, isHdr: false },
  });
  await worker.runLaneHd({
    hlsOutputDir: 'work',
    rawFilePath: '1080p.mp4',
    meta: { srcWidth: 1920, srcHeight: 1080, resolutionLabel: '1080p', videoBitrate: 5_000_000, isHdr: false },
  });
  assert.deepEqual(recordedBv, ['5000k', '3500k']);
});

test('<=480p sources use veryslow + CRF 17 + wide VBV headroom while 720p/1080p+ keep standard ABR presets', (t) => {
  assert.equal(isAtMost480pSource(854, 480), true);
  assert.equal(isAtMost480pSource(480, 854), true);
  assert.equal(isAtMost480pSource(640, 360), true);
  assert.equal(isAtMost480pSource(426, 240), true);
  assert.equal(isAtMost480pSource(256, 144), true);
  assert.equal(isAtMost480pSource(1280, 720), false);
  assert.equal(isAtMost480pSource(720, 1280), false);
  assert.equal(isAtMost480pSource(1920, 1080), false);

  const maxX264Params = 'aq-mode=3:psy-rd=1.1,0.15';

  assert.deepEqual(getSdEncodeProfile(854, 480), {
    preset: 'veryslow',
    crf: 17,
    x264Params: maxX264Params,
    sharpenFilter: null,
    isMaxSharpness: true,
  });
  assert.deepEqual(getSdEncodeProfile(854, 480, { isPass1: true }), {
    preset: 'ultrafast',
    crf: null,
    x264Params: null,
    sharpenFilter: null,
    isMaxSharpness: false,
  });
  assert.deepEqual(getSdEncodeProfile(256, 144, { isPass1: true }), {
    preset: 'veryslow',
    crf: 17,
    x264Params: maxX264Params,
    sharpenFilter: null,
    isMaxSharpness: true,
  });
  assert.deepEqual(getSdEncodeProfile(1280, 720), {
    preset: 'veryfast',
    crf: null,
    x264Params: null,
    sharpenFilter: null,
    isMaxSharpness: false,
  });
  assert.deepEqual(getSdEncodeProfile(1920, 1080), {
    preset: 'veryfast',
    crf: null,
    x264Params: null,
    sharpenFilter: null,
    isMaxSharpness: false,
  });

  // Wide VBV headroom for <=480p sources so fast-motion scenes do not macroblock
  const lowBitrate480 = getRenditionBitratePlan({ width: 854, height: 480, sourceVideoBitrateBps: 500_000 }, 480);
  assert.equal(lowBitrate480.bitrateK, 1000);
  assert.equal(lowBitrate480.maxrateK, 3500);
  assert.equal(lowBitrate480.bufsizeK, 7000);

  const lowBitrate360 = getRenditionBitratePlan({ width: 640, height: 360, sourceVideoBitrateBps: 400_000 }, 360);
  assert.equal(lowBitrate360.bitrateK, 800);
  assert.equal(lowBitrate360.maxrateK, 2500);
  assert.equal(lowBitrate360.bufsizeK, 5000);

  const ffmpegInstalled = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  return t.test('FFmpeg accepts <=480p CRF 17 + wide VBV + tuned x264-params', {
    skip: !ffmpegInstalled && 'FFmpeg is unavailable',
  }, () => {
    const profile = getSdEncodeProfile(854, 480);
    const result = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=854x480:r=1:d=1',
      '-vf', 'scale=w=854:h=480:flags=lanczos,format=yuv420p',
      '-c:v', 'libx264', '-preset', profile.preset,
      '-crf', String(profile.crf),
      '-maxrate', `${lowBitrate480.maxrateK}k`,
      '-bufsize', `${lowBitrate480.bufsizeK}k`,
      '-x264-params', profile.x264Params, '-frames:v', '1', '-f', 'null', '-',
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  });
});
