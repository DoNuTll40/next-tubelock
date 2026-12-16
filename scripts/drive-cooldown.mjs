// Use the database clock for comparisons across runners. One row per drive,
// shared by all video IDs, lanes and workflow runs.
export function driveCooldown(sql, drive, now = Date.now) {
  let ready, pending, nextCheck = 0;
  async function init() {
    ready ??= sql`CREATE TABLE IF NOT EXISTS hls_drive_cooldown (
      drive_id text PRIMARY KEY, resume_at timestamptz NOT NULL
    )`.then(() => true).catch(error => {
      ready = null;
      throw error;
    });
    await ready;
  }
  return {
    async publish(ms) {
      await init();
      await sql`INSERT INTO hls_drive_cooldown (drive_id, resume_at)
        VALUES (${drive}, clock_timestamp() + ${ms}::double precision * interval '1 millisecond')
        ON CONFLICT (drive_id) DO UPDATE
        SET resume_at = GREATEST(hls_drive_cooldown.resume_at, excluded.resume_at)`;
      nextCheck = 0;
    },
    async remaining() {
      if (now() < nextCheck) return 0;
      await init();
      pending ??= sql`SELECT ceil(extract(epoch FROM (resume_at - clock_timestamp())) * 1000) AS ms
        FROM hls_drive_cooldown WHERE drive_id = ${drive}`.then(rows => {
        const ms = Math.max(0, Number(rows[0]?.ms || 0));
        if (!ms) nextCheck = now() + 2000;
        return ms;
      }).finally(() => { pending = null; });
      return pending;
    },
  };
}
