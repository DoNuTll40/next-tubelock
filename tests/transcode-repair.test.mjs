import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { hlsAvailability } from '../src/lib/transcodeRepair.mjs';
import { videoPlan, planExtras } from '../scripts/video-plan.mjs';

const partial = {
  id: 959, status: 'READY', transcode_progress: 100, raw_file_name: 'original.mp4',
  ready_qualities: ['240p', '360p', '480p', '1080p', '144p'].map(name => ({ name })),
  stage_detail: 'พร้อมรับชมบางความละเอียด (144p, 240p, 360p, 480p, 1080p)',
  error_message: 'บาง Lane ล้มเหลว (hd(failure)): [hd] FFmpeg exited with code 183: fhd(failure)',
  lane_progress: { run_id: 'old' },
};
const meta = { srcWidth: 3840, srcHeight: 2160, duration: 7515, fps: 60 };

test('legacy partial READY reports playable qualities and only the failed 720p lane', () => {
  const result = hlsAvailability(partial);
  assert.deepEqual(result.ready, ['144p', '240p', '360p', '480p', '1080p']);
  assert.deepEqual(result.failed, ['720p']);
  assert.equal(result.onlyLane, 'hd');
  assert.deepEqual(Object.keys(videoPlan(meta, result.onlyLane)), ['hd']);
  assert.equal(hlsAvailability({ ...partial, stage_detail: 'เสร็จสมบูรณ์', error_message: '' }), null);
  assert.equal(hlsAvailability({ ...partial, status: 'FAILED' }), null);
});

test('combined Lane 1 repair keeps its SD and audio scope in Studio', () => {
  const lane_progress = { failed_jobs: ['combined_sd', 'hd'] };
  const result = hlsAvailability({ ...partial, lane_progress });
  assert.equal(result.onlyLane, 'fast_sd,hd');
  assert.deepEqual(result.failed, ['SD + Storyboard + Hi-Res / Dolby', '720p']);
  const repair = { at: 1000, lanes: result.onlyLane.split(',') };
  const queued = hlsAvailability({ ...partial, lane_progress: { ...lane_progress, repair } }, 1100);
  assert.deepEqual(queued.repairing, result.failed);
});

test('plan, matrix and merge failures are deduplicated without matching the diagnostic suffix', () => {
  const error_message = 'บาง Lane ล้มเหลว (merge_hd(failure), fhd(cancelled), plan_uhd(failure), hd(failure)): qhd(failure)';
  assert.equal(hlsAvailability({ ...partial, error_message }).onlyLane, 'hd,fhd,uhd');
  const lane_progress = { failed_jobs: ['merge_qhd', 'uhd'] };
  assert.equal(hlsAvailability({ ...partial, lane_progress }).onlyLane, 'qhd,uhd');
  for (const error_message of ['[hd] timeout', 'บาง Lane ล้มเหลว (hd(failure), other(failure))', 'บาง Lane ล้มเหลว (hd(skipped))']) {
    assert.equal(hlsAvailability({ ...partial, error_message }).onlyLane, null);
  }
});

test('isolated storyboard and audio repairs do not reschedule sibling jobs', () => {
  for (const [job, lane, matrices] of [
    ['fast_sd', 'preview', ['fast_sd']], ['merge_sd', 'standard', ['sd']], ['sd_extras', 'sd_extras', []],
  ]) {
    const { onlyLane } = hlsAvailability({ ...partial, lane_progress: { failed_jobs: [job] } });
    assert.equal(onlyLane, lane);
    const plan = videoPlan(meta, onlyLane);
    assert.deepEqual(Object.keys(plan), matrices);
    assert.equal(planExtras(plan, onlyLane, true), job === 'sd_extras');
  }
  assert.deepEqual(Object.keys(videoPlan(meta, 'fast_sd')), ['fast_sd', 'sd']);
  assert.equal(planExtras(videoPlan(meta, ''), '', true), true);
  assert.deepEqual(Object.keys(videoPlan(meta, 'preview,hd,standard')), ['fast_sd', 'sd', 'hd']);
});

test('queued repair, in-flight and older sticky 100% runs stay playable without a second repair', () => {
  const row = { ...partial, lane_progress: { repair: { at: 1000, lanes: ['hd'] } } };
  for (const state of [
    hlsAvailability(row, 1100),
    hlsAvailability({ ...row, transcode_progress: 95 }, 1e7),
    hlsAvailability({ ...partial, error_message: '', stage_detail: '⚡ กำลังหั่น 720p HD [Shard 1/6]' }),
  ]) {
    assert.equal(state.active, true);
    assert.deepEqual(state.repairing, ['720p']);
    assert.equal(state.onlyLane, null);
  }
  assert.equal(hlsAvailability(row, 1e7).onlyLane, 'hd');
  assert.equal(hlsAvailability({ ...partial, raw_file_name: '' }).onlyLane, null);
});

const route = fs.readFileSync(new URL('../src/app/api/upload/dispatch-action/route.js', import.meta.url), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');

async function dispatch(body = {}, options = {}) {
  const events = [];
  const deps = {
    hlsAvailability, NextResponse: Response,
    getSessionUserId: () => 1, isAdmin: () => false,
    getRawUploadMismatch: async () => null, appendWorkerLog: async () => {},
    getDb: () => async (strings) => {
      const sql = strings.join('?');
      if (sql.includes('SELECT id')) return options.hidden ? [] : [options.row || partial];
      if (sql.includes('RETURNING id')) {
        events.push('claim');
        return options.race ? [] : [{ id: 959 }];
      }
      if (sql.includes("lane_progress - 'repair'")) events.push('release');
    },
    hasActiveTranscode: async () => options.running,
    triggerGitHubWorkflow: async (name, inputs) => {
      events.push([name, inputs]);
      if (options.unavailable) throw Error('offline');
    },
    apiError: () => Response.json({}, { status: 502 }),
  };
  const post = compileFunction(route + '\nreturn POST;', Object.keys(deps))(...Object.values(deps));
  const res = await post({ json: async () => ({
    videoId: 959, workflowType: 'repair_hls', onlyLane: 'hd', rawFileName: 'untrusted.mp4', ...body,
  }) });
  return { status: res.status, events };
}

test('dispatch claims once, uses only the authorized DB source and releases on GitHub failure', async () => {
  const events = ['claim', ['transcode.yml', { video_id: '959', raw_file_name: 'original.mp4', only_lane: 'hd' }]];
  assert.deepEqual(await dispatch(), { status: 200, events });
  assert.deepEqual(await dispatch({}, { unavailable: true }), { status: 502, events: [...events, 'release'] });
  assert.deepEqual(await dispatch({}, { race: true }), { status: 409, events: ['claim'] });
});

test('stale, forged, duplicate, wrong-version and inaccessible requests never trigger a full run', async () => {
  for (const payload of [{ onlyLane: '' }, { onlyLane: 'hd,uhd' }, { versionId: 1 }]) {
    assert.deepEqual(await dispatch(payload), { status: 409, events: [] });
  }
  assert.deepEqual(await dispatch({}, { hidden: true }), { status: 404, events: [] });
  assert.deepEqual(await dispatch({}, { running: true }), { status: 409, events: [] });
  assert.deepEqual(await dispatch({}, { row: { ...partial, transcode_progress: 90 } }), { status: 409, events: [] });
});
