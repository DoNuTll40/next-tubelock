import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { compileFunction } from 'node:vm';

const source = await fs.readFile(new URL('../src/app/api/videos/[id]/preview/route.js', import.meta.url), 'utf8');
const body = source
  .replace(/^import\s+[\s\S]+?\sfrom\s+['"][^'"]+['"];\s*/gm, '')
  .replace(/^export /gm, '');

const signedUrl = 'https://media.example.invalid/clip.mp4';
const directItemUrl = 'https://graph.microsoft.com/v1.0/drives/drive/items/file-item?select=id,@microsoft.graph.downloadUrl';
const request = new Request('https://fixture.invalid/api/videos/1/preview?format=json');
const context = { params: Promise.resolve({ id: '1' }) };

function loadPreviewHandler(overrides = {}) {
  const video = {
    id: 1,
    visibility: 'public',
    source_type: 'file',
    onedrive_item_id: 'file-item',
    duration: 58,
    ...overrides,
  };
  const graphRequests = [];
  const deps = {
    getSessionUserId: async () => null,
    canViewVideo: (row) => row.visibility === 'public',
    getDb: () => async () => [video],
    isMatureVideo: () => false,
    getGraphToken: async () => 'fixture-token',
    getUserDriveId: async () => 'drive',
    PREVIEW_FILE_NAME: 'preview.mp4',
    assetCache: new Map(),
    sourceCache: new Map(),
    globalThis: {},
    fetch: async (url) => {
      graphRequests.push(url);
      if (url === directItemUrl) return Response.json({ '@microsoft.graph.downloadUrl': signedUrl });
      if (url === 'https://graph.microsoft.com/v1.0/$batch') return Response.json({ responses: [] });
      return new Response(null, { status: 404 });
    },
  };
  const GET = compileFunction(`${body}\nreturn GET;`, Object.keys(deps))(...Object.values(deps));
  return { GET, graphRequests };
}

test('cold standalone file previews use the signed item URL for standard and legacy source types', async () => {
  for (const source_type of ['file', 'mp4']) {
    const { GET, graphRequests } = loadPreviewHandler({ source_type });
    const response = await GET(request, context);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      available: true,
      mode: 'direct_mp4',
      url: signedUrl,
      duration: 58,
    });
    assert.deepEqual(graphRequests, [directItemUrl]);
  }
});

test('file records with a stream folder still use the HLS preview lookup', async () => {
  const { GET, graphRequests } = loadPreviewHandler({ onedrive_folder_id: 'stream-folder' });
  const response = await GET(request, context);
  assert.deepEqual(await response.json(), { available: false });
  assert.deepEqual(graphRequests, ['https://graph.microsoft.com/v1.0/$batch']);
});

test('private standalone files do not request a signed item URL for guests', async () => {
  const { GET, graphRequests } = loadPreviewHandler({ visibility: 'private' });
  const response = await GET(request, context);
  assert.equal(response.status, 403);
  assert.deepEqual(graphRequests, []);
});
