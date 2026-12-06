import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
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

test('the fast SD worker publishes 240p or 360p after unlocking 144p', async (t) => {
  const cases = [
    { width: 426, height: 240, tier: 240 },
    { width: 640, height: 360, tier: 360 },
    { width: 640, height: 352, tier: 360 },
    { width: 240, height: 426, tier: 240, isHdr: true },
  ];
  const mediaToolsInstalled = ['ffmpeg', 'ffprobe'].every(
    (tool) => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0
  );
  for (const { width, height, tier, isHdr = false } of cases) {
    await t.test(`${width}×${height}${isHdr ? ' HDR source' : ''}`, async (caseTest) => {
      const output = new Set();
      const rows = [];
      const masters = [];
      let master;
      let sdArgs;
      const name = `${tier}p`;
      const worker = loadWorkerFunctions([
        'runLaneFastSd', 'normalizeQualitiesList', 'readRunQualitiesFromDb',
        'registerQualitiesAndPublishMaster', 'buildMasterM3U8', 'buildHlsKeyframeArgs',
      ], {
        path,
        getRenditionDimensions,
        supportsRendition,
        TRANSCODE_RUN_ID: 'sd-run',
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
          const playlist = args.find((arg) => /^\d+p\.m3u8$/.test(arg));
          assert.ok(playlist);
          output.add(playlist);
          output.add(args[args.indexOf('-hls_segment_filename') + 1].replace('%03d', '000'));
          if (args.includes('-hls_fmp4_init_filename')) output.add(args[args.indexOf('-hls_fmp4_init_filename') + 1]);
          if (playlist === `${name}.m3u8`) sdArgs = args;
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

      assert.deepEqual(rows.map(({ name: rendition, tier: quality }) => [rendition, quality]), [['144p', 144], [name, tier]]);
      assert.doesNotMatch(masters[0], new RegExp(`X-TUBELOCK-QUALITY=${tier}\\b`));
      assert.match(masters[1], new RegExp(`RESOLUTION=${width}x${height},X-TUBELOCK-QUALITY=${tier}\\b[^\\n]*\\n${name}\\.m3u8`));
      if (isHdr) assert.match(masters[1], /X-TUBELOCK-QUALITY=240,CODECS="avc1\.64001e",VIDEO-RANGE=SDR/);
      assert.ok(sdArgs);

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
        const playlistPath = path.join(dir, `${name}.m3u8`);
        assert.match(readFileSync(playlistPath, 'utf8'), /#EXT-X-ENDLIST/);
        const probe = execFileSync('ffprobe', [
          '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,level',
          '-of', 'json', playlistPath,
        ], { encoding: 'utf8' });
        assert.deepEqual(JSON.parse(probe).streams[0], { width, height, level: 30 });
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
