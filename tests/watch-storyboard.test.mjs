import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { canViewVideo } from '../src/lib/videoVisibility.js';
import { isMatureVideo } from '../src/lib/videoUtils.js';
import { loadWatchStoryboard, resolveStoryboardFrame } from '../src/lib/playbackResolver.js';

const route = readFileSync(new URL('../src/app/api/videos/[id]/storyboard/route.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const params = { params: Promise.resolve({ id: '998' }) };
const endpoint = '/api/videos/998/storyboard';
const video = { id: 998, content_rating: 'mature', visibility: 'private', user_id: 7, onedrive_folder_id: 'folder' };
const files = ['thumbnails_sd.vtt','thumbnails_hd.vtt','sprite_sd_001.jpg','sprite_hd_003.jpg',
  'poster.jpg','subtitles.vtt','subtitle_asr_checkpoint.json','master.m3u8'];
function handlers(overrides = {}) {
  const deps = {
    canViewVideo, isMatureVideo, getSessionUserId: async () => 7, isAdmin: () => false,
    getDb: () => async () => [video],
    resolveVideoSourceServer: async (_id, options) => {
      const names = options.preferFull && options.showAdultPreviews ? files : ['master.m3u8'];
      return { data: { items: names.map(name => ({ name, downloadUrl: 'signed-secret' })) } };
    },
    ...overrides,
  };
  return compileFunction(route + '\nreturn { GET, POST }', Object.keys(deps))(...Object.values(deps));
}

test('cold watch #998 resolves authenticated SD and HD cues at 5:39 without exposing the poster or direct links', async t => {
  const { POST } = handlers();
  const response = await POST(new Request('https://fixture.invalid' + endpoint), params);
  const body = await response.json();
  assert.deepEqual(body.items.map(i => i.name), files.slice(0,4));
  assert.doesNotMatch(JSON.stringify(body), /signed-secret/);
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (opts?.method === 'POST') return Response.json(body);
    const hd = url.includes('_hd.vtt');
    const cue = hd ? 'sprite_hd_003.jpg#xywh=640,540,320,180' : 'sprite_sd_001.jpg#xywh=1120,540,160,90';
    return new Response('WEBVTT\n\n00:05:35.000 --> 00:05:40.000\n' + cue);
  });
  const storyboard = await loadWatchStoryboard(endpoint, new AbortController().signal);
  const frame = resolveStoryboardFrame(storyboard, 339);
  assert.equal(frame.sd.url, endpoint + '?asset=sprite_sd_001.jpg');
  assert.equal(frame.hd.url, endpoint + '?asset=sprite_hd_003.jpg');
  assert.equal(frame.hd.style.backgroundPosition, '50% 75%');
});

test('empty initial response recovers with only the HD grid and preserves version selection', async t => {
  const { POST } = handlers({ getDb: () => async () => [{ ...video, version_id: 12 }] });
  const url = endpoint + '?v=12';
  const { items } = await (await POST(new Request('https://fixture.invalid' + url), params)).json();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    items: calls++ ? items.filter(i => i.name === 'sprite_hd_003.jpg') : [],
  }));
  const frame = resolveStoryboardFrame(await loadWatchStoryboard(url, new AbortController().signal), 339);
  assert.equal(calls, 2);
  assert.equal(frame.sd.url, endpoint + '?asset=sprite_hd_003.jpg&v=12');
  assert.equal(frame.sd.style.backgroundSize, '500% 500%');
  assert.equal(frame.sd.style.backgroundPosition, '50% 75%');
});

test('restricted assets require permission and the player stops on denial or navigation', async t => {
  const { GET, POST } = handlers({ getSessionUserId: async () => 9 });
  const req = new Request('https://fixture.invalid' + endpoint + '?asset=sprite_sd_001.jpg');
  assert.equal((await GET(req, params)).status, 404);
  assert.equal((await POST(req, params)).status, 404);
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  const controller = new AbortController();
  assert.equal(await loadWatchStoryboard(endpoint, controller.signal), null);
  controller.abort();
  assert.equal(await loadWatchStoryboard(endpoint, controller.signal), null);
  assert.equal(mock.mock.callCount(), 1);
});
