import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { compileFunction } from 'node:vm';
import test from 'node:test';

const source = await fs.readFile(new URL('../src/lib/uploadLimits.js', import.meta.url), 'utf8');

function loadUploadLimits(envOverride = {}) {
  const previous = {};
  for (const [k, v] of Object.entries(envOverride)) {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    const body = source
      .replace(/^import .*;\r?\n/gm, '')
      .replace(/export\s+async\s+function\s+/g, 'async function ')
      .replace(/export\s+function\s+/g, 'function ')
      .replace(/export\s+const\s+/g, 'const ');
    const factory = compileFunction(
      `${body}\nreturn { GIB, MAX_UPLOAD_BYTES, USER_STORAGE_QUOTA_BYTES, IS_ACCOUNT_QUOTA_UNLIMITED, formatQuotaGiB, getAccountQuotaSummary, reserveUploadCapacity };`,
      ['getGraphToken', 'getUserDriveId']
    );
    return factory(
      async () => 'fixture-token',
      async () => 'fixture-drive'
    );
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('default upload limits allow 64 GiB per file and unlimited storage per account', () => {
  const {
    GIB,
    MAX_UPLOAD_BYTES,
    USER_STORAGE_QUOTA_BYTES,
    IS_ACCOUNT_QUOTA_UNLIMITED,
    formatQuotaGiB,
  } = loadUploadLimits({ TUBELOCK_USER_STORAGE_GIB: undefined, TUBELOCK_MAX_UPLOAD_GIB: undefined });
  assert.equal(MAX_UPLOAD_BYTES, 64 * GIB);
  assert.equal(USER_STORAGE_QUOTA_BYTES, null);
  assert.equal(IS_ACCOUNT_QUOTA_UNLIMITED, true);
  assert.equal(formatQuotaGiB(MAX_UPLOAD_BYTES), '64');
  assert.equal(formatQuotaGiB(1.5 * GIB), '1.5');

  // Optional env cap still works if explicitly configured
  const capped = loadUploadLimits({ TUBELOCK_USER_STORAGE_GIB: '512' });
  assert.equal(capped.USER_STORAGE_QUOTA_BYTES, 512 * GIB);
  assert.equal(capped.IS_ACCOUNT_QUOTA_UNLIMITED, false);
});

test('getAccountQuotaSummary returns unlimited metadata and combines allocated + reserved bytes', async () => {
  const { GIB, getAccountQuotaSummary } = loadUploadLimits({ TUBELOCK_USER_STORAGE_GIB: undefined });
  const queries = [];
  const sql = async (strings) => {
    const query = strings.join('?');
    queries.push(query);
    if (/FROM upload_reservations/i.test(query)) {
      return [{ active_reservations: 1, reserved_bytes: String(5 * GIB) }];
    }
    return [{ video_count: 4, allocated_bytes: String(150 * GIB) }];
  };

  const summary = await getAccountQuotaSummary(sql, 7, {
    preloadedStorageUsage: { videoBytes: { 10: 150 * GIB }, rawBytes: {} },
  });

  assert.equal(queries.length, 2);
  assert.equal(summary.unlimited, true);
  assert.equal(summary.videoCount, 4);
  assert.equal(summary.activeReservations, 1);
  assert.equal(summary.allocatedGB, 150);
  assert.equal(summary.reservedGB, 5);
  assert.equal(summary.usedGB, 155);
  assert.equal(summary.quotaBytes, null);
  assert.equal(summary.quotaGB, null);
  assert.equal(summary.remainingBytes, null);
  assert.equal(summary.remainingGB, null);
  assert.equal(summary.usedPercentage, null);
  assert.equal(summary.maxUploadGB, 64);
});

test('reserveUploadCapacity records reservation directly without per-account cap when unlimited', async () => {
  const { GIB, reserveUploadCapacity } = loadUploadLimits({ TUBELOCK_USER_STORAGE_GIB: undefined });
  const calls = [];
  const sql = async (strings, ...values) => {
    calls.push({ query: strings.join('?'), values });
    return [];
  };

  const allowed = await reserveUploadCapacity(sql, 7, 'uuid_clip.mp4', 40 * GIB);
  assert.equal(allowed, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].query, /INSERT INTO upload_reservations/i);
  assert.deepEqual(calls[0].values, ['uuid_clip.mp4', 7, 40 * GIB]);

  assert.equal(await reserveUploadCapacity(sql, 7, 'bad.mp4', 0), false);
});
