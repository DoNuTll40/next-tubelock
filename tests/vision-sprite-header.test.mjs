import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import sharp from 'sharp';
import { renderVisionSpriteHeader, restoreVisionSpriteFrames } from '../scripts/vision-sprite-header.mjs';

test('adds a Unicode metadata header above the frames and restores the original grid for a rerun', async (t) => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'tubelock-vision-sprite-test-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const framesPath = path.join(workDir, 'frames.jpg');
  const gridPath = path.join(workDir, 'vision_sprite_grid.jpg');
  const previewPath = path.join(workDir, 'vision_sprite_preview.jpg');
  const restoredPath = path.join(workDir, 'restored.jpg');
  const width = 1200;
  const height = 675;
  await sharp({ create: { width, height, channels: 3, background: '#da4432' } })
    .jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toFile(framesPath);

  const options = {
    framesPath, gridPath, previewPath,
    title: 'ชื่อไทย 日本語 & <Final> “100%”\n字幕',
    resolution: '1080×1920', fps: 59.94, sizeBytes: 45.2 * 1024 ** 2, duration: 197,
  };
  await renderVisionSpriteHeader(options);

  const grid = await sharp(gridPath).metadata();
  const declaredHeader = grid.exif?.toString('latin1').match(/TubeLock:VisionSpriteHeaderHeight=(\d+)/);
  const headerHeight = grid.height - height;
  assert.equal(grid.width, width);
  assert.ok(headerHeight > 0, 'the grid adds space above the first frame');
  assert.equal(Number(declaredHeader?.[1]), headerHeight, 'the JPEG identifies the exact height to strip');
  const preview = await sharp(previewPath).metadata();
  assert.equal(preview.width, 960);
  assert.equal(preview.height, Math.round(grid.height * 960 / width));

  const headerPixels = await sharp(gridPath).extract({ left: 0, top: 0, width, height: headerHeight }).raw().toBuffer();
  assert.ok(headerPixels.some((value) => value > 225), 'the header contains bright lettering');
  assert.ok(headerPixels.includes(0), 'the header has a black background');

  await restoreVisionSpriteFrames(gridPath, restoredPath);
  const restored = await sharp(restoredPath).metadata();
  assert.equal(restored.width, width);
  assert.equal(restored.height, height);
  const [red, green, blue] = await sharp(restoredPath).extract({ left: 100, top: 100, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(red > 200 && green < 90 && blue < 90, 'the restored content comes from the original frames');

  const rerunGridPath = path.join(workDir, 'rerun_grid.jpg');
  await renderVisionSpriteHeader({
    ...options,
    framesPath: restoredPath,
    gridPath: rerunGridPath,
    previewPath: path.join(workDir, 'rerun_preview.jpg'),
  });
  assert.equal((await sharp(rerunGridPath).metadata()).height, grid.height, 'reruns add one header');
});

test('preserves legacy sprite JPEG bytes when no header was recorded', async (t) => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'tubelock-vision-sprite-test-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const original = path.join(workDir, 'legacy.jpg');
  const restored = path.join(workDir, 'frames.jpg');
  await sharp({ create: { width: 320, height: 180, channels: 3, background: '#1a2130' } })
    .withExif({ IFD0: { ImageDescription: 'Existing storyboard' } })
    .jpeg().toFile(original);

  await restoreVisionSpriteFrames(original, restored);
  assert.deepEqual(await readFile(restored), await readFile(original));
});

test('sprite metadata reads the displayed orientation and preserves fractional frame rate', async () => {
  const workerSource = await readFile(new URL('../scripts/sprite-rating-worker.js', import.meta.url), 'utf8');
  const functions = ['parseFrameRate', 'probeVideoMetadata'].map((name) => {
    const match = workerSource.match(new RegExp(`^function ${name}\\([^]*?^\\}\\r?$`, 'm'));
    assert.ok(match, `Missing worker function ${name}`);
    return match[0];
  });
  const spawn = (command, args) => {
    assert.equal(command, 'ffprobe');
    assert.equal(args.at(-1), 'portrait.mp4');
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = { resume: () => {} };
    queueMicrotask(() => {
      proc.stdout.emit('data', JSON.stringify({
        streams: [{
          width: 1920, height: 1080, avg_frame_rate: '24000/1001', r_frame_rate: '24/1',
          side_data_list: [{ rotation: -90 }],
        }],
        format: { duration: '197.2' },
      }));
      proc.emit('close', 0);
    });
    return proc;
  };
  const probeVideoMetadata = compileFunction(`${functions.join('\n')}\nreturn probeVideoMetadata;`, ['spawn'])(spawn);
  assert.deepEqual(await probeVideoMetadata('portrait.mp4'), {
    width: 1080, height: 1920, fps: 24000 / 1001, duration: 197.2,
  });
});
