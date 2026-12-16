import { hostname } from 'node:os';

// The per-drive UPSERT serializes simultaneous reports. Both connections of
// a Copy job and retries on the same runner count as a single reporter.
export function driveCooldown(sql, drive, now = Date.now, runner = hostname()) {
  let ready, pending, nextCheck = 0;
  async function init() {
    ready ??= sql`CREATE TABLE IF NOT EXISTS hls_drive_pressure (
      drive_id text PRIMARY KEY, reporter text NOT NULL,
      reported_at timestamptz NOT NULL, local_until timestamptz NOT NULL,
      resume_at timestamptz NOT NULL DEFAULT '-infinity'
    )`.then(() => true).catch(error => {
      ready = null;
      throw error;
    });
    await ready;
  }
  return {
    async publish(ms) {
      await init();
      await sql`INSERT INTO hls_drive_pressure AS p (drive_id, reporter, reported_at, local_until)
        VALUES (${drive}, ${runner}, clock_timestamp(), clock_timestamp() + ${ms}::double precision * interval '1 millisecond')
        ON CONFLICT (drive_id) DO UPDATE SET
          resume_at = CASE WHEN p.reporter <> excluded.reporter
            AND p.reported_at >= clock_timestamp() - interval '30 seconds'
            THEN greatest(p.resume_at, p.local_until, excluded.local_until)
            ELSE p.resume_at END,
          local_until = CASE WHEN p.reporter = excluded.reporter
            THEN greatest(p.local_until, excluded.local_until) ELSE excluded.local_until END,
          reporter = excluded.reporter, reported_at = clock_timestamp()`;
      nextCheck = 0;
    },
    async remaining() {
      if (now() < nextCheck) return 0;
      await init();
      pending ??= sql`SELECT ceil(extract(epoch FROM (resume_at - clock_timestamp())) * 1000) AS ms
        FROM hls_drive_pressure WHERE drive_id = ${drive} AND resume_at > clock_timestamp()`.then(rows => {
        const ms = Math.max(0, Number(rows[0]?.ms || 0));
        if (!ms) nextCheck = now() + 2000;
        return ms;
      }).finally(() => { pending = null; });
      return pending;
    },
  };
}
