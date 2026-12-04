import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { compileFunction } from 'node:vm';
import test from 'node:test';

const source = await fs.readFile(new URL('../src/lib/uploadLimits.js', import.meta.url), 'utf8');

function loadUploadLimits() {
  const body = source
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/export\s+async\s+function\s+/g, 'async function ')
    .replace(/export\s+function\s+/g, 'function ')
    .replace(/export\s+const\s+/g, 'const ');
  const factory = compileFunction(
    `${body}\nreturn { GIB, MAX_UPLOAD_BYTES, USER_STORAGE_QUOTA_BYTES, formatQuotaGiB, getAccountQuotaSummary };`,
    ['getGraphToken', 'getUserDriveId']
  );
  return factory(
    async () => 'fixture-token',
    async () => 'fixture-drive'
  );
}

test('default upload limits allow 64 GiB per file and 128 GiB per account', () => {
  const { GIB, MAX_UPLOAD_BYTES, USER_STORAGE_QUOTA_BYTES, formatQuotaGiB } = loadUploadLimits();
  assert.equal(MAX_UPLOAD_BYTES, 64 * GIB);
  assert.equal(USER_STORAGE_QUOTA_BYTES, 128 * GIB);
  assert.equal(formatQuotaGiB(MAX_UPLOAD_BYTES), '64');
  assert.equal(formatQuotaGiB(USER_STORAGE_QUOTA_BYTES), '128');
  assert.equal(formatQuotaGiB(1.5 * GIB), '1.5');
});

test('getAccountQuotaSummary combines allocated video bytes and active upload reservations', async () => {
  const { GIB, getAccountQuotaSummary } = loadUploadLimits();
  const queries = [];
  const sql = async (strings) => {
    const query = strings.join('?');
    queries.push(query);
    if (/FROM upload_reservations/i.test(query)) {
      return [{ active_reservations: 1, reserved_bytes: String(5 * GIB) }];
    }
    return [{ video_count: 4, allocated_bytes: String(15 * GIB) }];
  };

  const summary = await getAccountQuotaSummary(sql, 7, {
    preloadedStorageUsage: { videoBytes: { 10: 15 * GIB }, rawBytes: {} },
  });

  assert.equal(queries.length, 2);
  assert.equal(summary.videoCount, 4);
  assert.equal(summary.activeReservations, 1);
  assert.equal(summary.allocatedGB, 15);
  assert.equal(summary.reservedGB, 5);
  assert.equal(summary.usedGB, 20);
  assert.equal(summary.quotaGB, 128);
  assert.equal(summary.remainingGB, 108);
  assert.equal(summary.maxUploadGB, 64);
  assert.equal(summary.usedPercentage, Number(((20 / 128) * 100).toFixed(1)));
});
