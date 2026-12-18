import { compileFunction } from 'node:vm';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { videoPlan } from '../scripts/video-plan.mjs';

const meta = { srcWidth: 3840, srcHeight: 2160, duration: 10800, fps: 60 };
test('short #979 and targeted repairs use every configured slot, including both SD encoders', () => {
  const clip = { ...meta, duration: 308, fps: 25, isHdr: false, copyTier: null };
  const plan = videoPlan(clip);
  assert.deepEqual(Object.values(plan).map(p => p.parallel), [1, 2, 2, 2, 4, 5]);
  assert.deepEqual(plan.sd.matrix.map(part => part.startSec), [0, 156]);
  assert.deepEqual(Object.values(videoPlan(clip, 'standard,fhd,uhd')).map(p => p.parallel), [2, 2, 5]);
  for (const duration of [20, 22.6, 60, 125, 308, 499, 500, 501, 601, 1081]) {
    const upload = videoPlan({ ...clip, duration });
    assert.deepEqual(Object.values(upload).map(p => p.count), [1, 2, 2, 2, 4, 5]);
    for (const { matrix } of Object.values(upload)) {
      for (const [i, part] of matrix.entries()) {
        assert.equal(part.startSec, i ? matrix[i - 1].endSec : 0);
        assert.equal(part.startSec % 4, 0);
        assert.ok((part.endSec || duration) - part.startSec >= 4);
      }
      assert.equal(matrix.at(-1).endSec, '');
    }
  }
  const tiny = videoPlan({ ...clip, duration: 3.5 });
  assert.ok(Object.values(tiny).every(p => p.count === 1));
});

test('short uploads only redistribute the slots freed by a native copy', () => {
  for (const [height, slots] of [[720,[2,2,1]], [1080,[2,2,2,1]], [1440,[2,3,3,2,1]], [2160,[2,3,3,3,4,1]]]) {
    const clip = { srcWidth: height * 16 / 9, srcHeight: height, duration: 308, fps: 25, copyTier: height };
    const plans = Object.values(videoPlan(clip));
    assert.deepEqual(plans.map(p => p.parallel), slots);
    assert.deepEqual(plans.map(p => p.count), slots);
    assert.equal(plans.at(-1).matrix[0].copy, true);
    assert.ok(plans.slice(0, -1).every(p => p.matrix.every(part => !part.copy)));
  }
});

test('repair #957 uses fixed per-lane limits and preserves the long-job guard', () => {
  const plan = videoPlan({ ...meta, duration: 9464, fps: 59.94 }, 'hd,fhd,uhd');
  assert.deepEqual(Object.keys(plan), ['hd', 'fhd', 'uhd']);
  assert.deepEqual(Object.values(plan).map(p => p.parallel), [2, 2, 5]);
  for (const p of Object.values(plan)) {
    assert.ok(p.count >= p.parallel);
    assert.equal(p.matrix.length, p.count);
    assert.equal(p.matrix.at(-1).endSec, '');
    p.matrix.forEach((part, i) => assert.equal(part.startSec, i ? p.matrix[i - 1].endSec : 0));
  }
  const long = videoPlan({ ...meta, duration: 36000 }, 'uhd').uhd;
  assert.equal(long.parallel, 5);
  assert.ok(long.count > long.parallel);
  const copy = videoPlan({ ...meta, copyTier: 2160 }, 'hd,fhd,uhd');
  assert.equal(copy.uhd.count, 1);
  assert.deepEqual(Object.values(copy).map(p => p.matrix[0].copy), [false, false, true]);
  assert.deepEqual(Object.values(copy).map(p => p.parallel), [2, 2, 1]);
  const all = videoPlan(meta, 'fast_sd,hd,fhd,qhd,uhd');
  assert.deepEqual(Object.values(all).map(p => p.parallel), [1, 2, 2, 2, 4, 5]);
  assert.equal(videoPlan(meta, 'uhd').uhd.parallel, 5);
});
test('repair #961 uses one job per slot, retaining duration limits for longer videos', () => {
  const video = { srcWidth: 1920, srcHeight: 1080, duration: 8789, fps: 59.94, copyTier: 1080 };
  const repair = videoPlan(video, 'fast_sd,hd');
  assert.deepEqual(Object.keys(repair), ['fast_sd', 'sd', 'hd']);
  assert.deepEqual(Object.values(repair).map(p => [p.parallel, p.count]), [[1,1], [2,2], [2,2]]);
  assert.deepEqual(repair.sd.matrix.map(p => p.startSec), [0, 4500]);
  const long = videoPlan({ ...video, duration: 36000 }, 'fast_sd,hd');
  assert.deepEqual(Object.values(long).map(p => p.parallel), [1,2,2]);
  for (const lane of [long.fast_sd, long.sd]) {
    assert.ok(lane.count > lane.parallel);
    assert.deepEqual(lane.matrix.map(p => p.startSec), [0, 9000, 18000, 27000]);
  }
  assert.ok(long.hd.count > long.hd.parallel);
});
test('one workflow, six bounded matrices and independent merges', () => {
  const source = fs.readFileSync(new URL('../.github/workflows/transcode.yml', import.meta.url), 'utf8');
  const { jobs } = yaml.load(source);
  assert.doesNotMatch(source, /enqueue|transcode-slot/);
  for (const [height, expected] of [[2160,[1,2,2,2,4,5]], [1440,[1,2,2,2,4]], [1080,[1,2,2,2]]]) {
    const plan = videoPlan({ ...meta, srcWidth: height * 16 / 9, srcHeight: height });
    assert.deepEqual(Object.values(plan).map(p => p.parallel), expected);
    for (const [name, lane] of Object.entries(plan)) {
      assert.equal(jobs[name].strategy['fail-fast'], false);
      assert.ok(jobs[name].strategy['max-parallel'].includes('outputs.' + name + ')'));
      assert.ok(jobs.finalize.needs.includes('merge_' + name));
      assert.ok(lane.count >= lane.parallel);
      for (const [i, part] of lane.matrix.entries()) {
        assert.equal(part.startSec, i ? lane.matrix[i - 1].endSec : 0);
      }
      assert.equal(lane.matrix.at(-1).endSec, '');
    }
  }
});
test('new uploads redistribute only native copy slots', () => {
  for (const [height, expected] of [[720,[2,2,1]], [1080,[2,2,2,1]], [1440,[2,3,3,2,1]], [2160,[2,3,3,3,4,1]]]) {
    const plan = videoPlan({ ...meta, srcWidth: height * 16 / 9, srcHeight: height, duration: 8789, copyTier: height });
    assert.deepEqual(Object.values(plan).map(p => p.parallel), expected);
    if (height === 1080) assert.deepEqual(Object.values(plan).map(p => p.count), expected);
    for (const lane of [plan.fast_sd, plan.sd]) {
      assert.ok(lane.matrix.every(part => part.startSec % 500 === 0));
    }
  }
});

test('limit runners without exceeding available work or enabling excluded lanes', () => {
  for (const height of [480,720,1080,1440,2160]) {
    for (const duration of [60, 1800, 7515, 14400]) {
      for (const copyTier of [null, height]) {
        for (const only of ['', 'fast_sd', 'hd,fhd', 'uhd']) {
          const plan = videoPlan({ ...meta, srcWidth: height * 16 / 9, srcHeight: height, duration, copyTier }, only);
          const jobs = Object.values(plan);
          const count = jobs.reduce((n,p) => n + p.matrix.length, 0);
          const slots = jobs.reduce((n,p) => n + p.parallel, 0);
          if (!only) assert.ok(slots <= Math.min({480:3,720:5,1080:7,1440:11,2160:16}[height], count));
          else assert.ok(slots <= Math.min(16, count));
          assert.ok(jobs.every(p => p.parallel >= 1 && p.parallel <= p.count));
          if (only) assert.ok(Object.keys(plan).every(name => only.split(',').includes(name === 'sd' ? 'fast_sd' : name)));
        }
      }
    }
  }
});

test('copy, partial retry and missing duration', () => {
  const plan = videoPlan({ ...meta, copyTier: 2160 });
  assert.equal(plan.uhd.count, 1);
  assert.equal(Object.values(plan).reduce((n,p) => n + p.parallel, 0), 16);
  assert.deepEqual(Object.keys(videoPlan(meta, 'fhd')), ['fhd']);
  assert.throws(() => videoPlan({ ...meta, duration: 0 }));
});

test('FFmpeg code 183 retains earlier I/O error despite lengthy encoder summary', async () => {
  const source = fs.readFileSync(new URL('../scripts/transcode-worker.js', import.meta.url), 'utf8');
  const fn = source.match(/^function runFFmpeg\([^]*?^\}\r?$/m)[0];
  const proc = new EventEmitter();
  proc.stderr = new EventEmitter();
  const run = compileFunction(fn + '\nreturn runFFmpeg;', ['spawn'])(() => proc);
  const result = run([]);
  proc.stderr.emit('data', 'Input/output error https://example.test/private-token\n');
  proc.stderr.emit('data', '[libx264] summary\n'.repeat(800) + 'Conversion failed!');
  proc.emit('close', 183);
  await assert.rejects(result, err => /183: Input\/output error/.test(err.message) && !err.message.includes('private-token'));
});
