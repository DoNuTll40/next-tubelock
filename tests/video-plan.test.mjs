import { compileFunction } from 'node:vm';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { videoPlan } from '../scripts/video-plan.mjs';

const meta = { srcWidth: 3840, srcHeight: 2160, duration: 10800, fps: 60 };
test('one workflow, six bounded matrices and independent merges', () => {
  const source = fs.readFileSync(new URL('../.github/workflows/transcode.yml', import.meta.url), 'utf8');
  const { jobs } = yaml.load(source);
  assert.doesNotMatch(source, /enqueue|transcode-slot/);
  for (const [height, expected] of [[2160,[1,2,2,2,4,5]], [1440,[1,2,2,4,7]], [1080,[1,2,5,8]]]) {
    const plan = videoPlan({ ...meta, srcWidth: height * 16 / 9, srcHeight: height });
    assert.deepEqual(Object.values(plan).map(p => p.parallel), expected);
    for (const [name, lane] of Object.entries(plan)) {
      assert.equal(jobs[name].strategy['fail-fast'], false);
      assert.ok(jobs[name].strategy['max-parallel'].includes('outputs.' + name + ')'));
      assert.ok(jobs.finalize.needs.includes('merge_' + name));
      assert.ok(lane.count > 1);
      for (const [i, part] of lane.matrix.entries()) {
        assert.equal(part.startSec, i ? lane.matrix[i - 1].endSec : 0);
      }
      assert.equal(lane.matrix.at(-1).endSec, '');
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
