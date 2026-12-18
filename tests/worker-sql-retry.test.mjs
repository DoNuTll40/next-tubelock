import test from 'node:test';
import assert from 'node:assert/strict';
import { retryWorkerSql } from '../scripts/worker-sql-retry.mjs';

test('merge retries nested Neon connection timeouts with the original bindings', async () => {
    const delays = [];
    let calls = 0;
    const sql = retryWorkerSql(async (strings, id) => {
        assert.equal(id, 980);
        if (++calls < 4) throw { sourceError: { cause: new AggregateError([{ code: 'ETIMEDOUT' }]) } };
        return [{ onedrive_folder_id: 'folder' }];
    }, ms => delays.push(ms));
    assert.deepEqual(await sql`SELECT onedrive_folder_id FROM videos WHERE id = ${980}`, [{ onedrive_folder_id: 'folder' }]);
    assert.deepEqual(delays.map(ms => Math.floor(ms / 1000)), [1, 2, 4]);
});

test('bounded retries preserve final error and never replay uncertain writes or SQL errors', async () => {
    for (const [error, expected] of [
        [{ code: 'ETIMEDOUT', syscall: 'connect' }, 4],
        [{ code: 'ECONNRESET' }, 1],
        [{ code: '22P02' }, 1],
    ]) {
        let calls = 0;
        const sql = retryWorkerSql(async () => { calls++; throw error; }, () => {});
        await assert.rejects(sql`UPDATE videos SET fps = ${25}`, e => e === error);
        assert.equal(calls, expected);
    }
});
