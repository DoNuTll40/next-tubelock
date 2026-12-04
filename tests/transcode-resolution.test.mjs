import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import {
  getRenditionDimensions,
  getSourceResolutionLabel,
  supportsRendition,
} from '../src/lib/transcodeResolution.mjs';
import { detectResolutionLabel } from '../src/lib/videoUtils.js';

const workerSource = readFileSync(new URL('../scripts/transcode-worker.js', import.meta.url), 'utf8');
const laneTiers = { hd: 720, fhd: 1080, qhd: 1440, uhd: 2160 };

function loadWorkerFunctions(names, dependencies) {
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
  getDolbyVisionSource: () => null,
  resolveAudioProfile: () => ({}),
  extractHdr10Metadata: () => ({}),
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

test('rendition dimensions preserve orientation and fit cropped sources without upscaling', () => {
  assert.deepEqual(getRenditionDimensions(1080, 1920, 1080), { width: 1080, height: 1920 });
  assert.deepEqual(getRenditionDimensions(1080, 1920, 720), { width: 720, height: 1280 });
  assert.deepEqual(getRenditionDimensions(1080, 1920, 480), { width: 480, height: 852 });
  assert.deepEqual(getRenditionDimensions(1080, 1920, 360), { width: 360, height: 640 });
  assert.deepEqual(getRenditionDimensions(1440, 2560, 1440), { width: 1440, height: 2560 });
  assert.deepEqual(getRenditionDimensions(2160, 3840, 2160), { width: 2160, height: 3840 });
  assert.deepEqual(getRenditionDimensions(3840, 1600, 2160), { width: 3840, height: 1600 });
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

test('the 2K worker skips portrait Full HD before downloading the source', async (t) => {
  const updateLaneProgress = t.mock.fn(async () => {});
  const probe = { streams: [{ codec_type: 'video', width: 1080, height: 1920 }] };
  const { main } = loadWorkerFunctions(['main'], {
    path,
    console: { log: () => {}, error: () => {} },
    fs: { existsSync: () => false },
    versionNum: null,
    vidNum: 917,
    TRANSCODE_LANE: 'qhd',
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
    selectOptimalWorkDir: () => assert.fail('The worker tried to prepare a source download'),
    recordLaneError: async (error) => assert.fail(error),
  });

  await main();
  assert.deepEqual(updateLaneProgress.mock.calls.map(({ arguments: args }) => args), [[
    { lane: 'qhd', lanePct: 100, status: 'PROCESSING', stageDetail: null },
  ]]);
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
