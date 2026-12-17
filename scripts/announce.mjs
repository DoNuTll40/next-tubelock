// Preview by default. Run with --send only when ready to publish to every inbox.
// node --env-file=.env.local scripts/announce.mjs --id release-123 --message "..."
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';

export async function announce(sql, { id, message, send = false }) {
  if (!id || !/^[a-z0-9._-]{1,80}$/i.test(id) || !message?.trim() || message.length > 1000) {
    throw new Error('Provide --id (1-80 letters, digits, dot, dash or underscore) and --message (1-1000 characters).');
  }
  const key = 'announcement:' + id;
  if (!send) {
    const [result] = await sql`
      SELECT COUNT(*)::int AS recipients FROM users u
      WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.recipient_id = u.id AND n.dedupe_key = ${key})
    `;
    return result.recipients;
  }
  const [result] = await sql`
    WITH sent AS (
      INSERT INTO notifications (recipient_id, kind, message, dedupe_key)
      SELECT id, 'announcement', ${message.trim()}, ${key} FROM users
      ON CONFLICT (recipient_id, dedupe_key) DO NOTHING
      RETURNING 1
    ) SELECT COUNT(*)::int AS recipients FROM sent
  `;
  return result.recipients;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    id: { type: 'string' }, message: { type: 'string' }, send: { type: 'boolean' },
  } });
  const sql = neon(process.env.DATABASE_URL);
  const count = await announce(sql, values);
  if (values.send && count) {
    const { dispatchPush } = await import('../src/lib/webPush.js');
    await dispatchPush(sql);
  }
  console.log(values.send ? `Published to ${count} inboxes.` : `Preview for ${count} inboxes (add --send to publish)\n${values.message}`);
}
