import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { accessError, getSessionUserId, isAdmin } from '@/lib/access';
import { apiError } from '@/lib/apiError';
import { describeClip, legacyWorkers } from '@/lib/transcodeDashboard.mjs';

const cache = new Map();

// Pre-queue workflows have no worker tickets. Check the running jobs by run ID
// instead of assuming the number of planned shards equals active runners.
async function legacy(row, repo) {
  const id = row.lane_progress?.run_id;
  const token = process.env.GITHUB_TOKEN || process.env.GH_PAT || process.env.GITHUB_PAT;
  if (!token || !/^\d+$/.test(id || '')) return null;
  const cached = cache.get(id);
  if (cached && cached.until > Date.now()) return cached.data;
  const page = number => fetch(`https://api.github.com/repos/${repo}/actions/runs/${id}/jobs?per_page=100&page=${number}`, {
    headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: AbortSignal.timeout(3500),
  }).then(res => {
    if (!res.ok) throw Error('Cannot read workflow jobs');
    return res.json();
  });
  const data = page(1).then(async first => {
    const rest = await Promise.all(Array.from({ length: Math.ceil(first.total_count / 100) - 1 },
      (_, i) => page(i + 2)));
    return legacyWorkers([first, ...rest].flatMap(p => p.jobs), row.id);
  }).catch(() => null);
  if (cache.size > 100) cache.clear();
  cache.set(id, { until: Date.now() + 30000, data });
  return data;
}

export async function GET() {
  try {
    const sql = getDb();
    const userId = await getSessionUserId(sql);
    if (userId == null) return accessError(401);
    const admin = isAdmin(userId);
    const repo = process.env.GITHUB_REPO || 'DoNuTll40/next-tubelock';
    const pool = repo + ':refs/heads/' + (process.env.GITHUB_BRANCH || 'main');
    const [record] = await sql`SELECT body FROM transcode_queue WHERE lower(pool) = lower(${pool}) LIMIT 1`;
    const state = record?.body || { clips: [], slots: [] };
    const keys = state.clips.map(c => c.key);
    const rows = await sql`
      SELECT * FROM (
        SELECT id, title, NULL::bigint version_id, NULL::text version_label,
          status::text, transcode_progress, lane_progress, updated_at
        FROM videos WHERE (${admin} OR user_id = ${userId})
        UNION ALL
        SELECT v.id, v.title, vv.id, vv.label, vv.status::text,
          vv.transcode_progress, vv.lane_progress, vv.updated_at
        FROM video_versions vv JOIN videos v ON vv.video_id = v.id
        WHERE (${admin} OR v.user_id = ${userId})
      ) visible
      WHERE (id::text || '/' || coalesce(version_id::text, '')) = ANY(${keys}::text[])
        OR status IN ('QUEUED','PROCESSING','TRANSCODING')
        OR (status = 'READY' AND transcode_progress BETWEEN 1 AND 99)
      ORDER BY updated_at DESC NULLS LAST`;
    const now = Date.now();
    const clips = await Promise.all(rows.map(async row => {
      const inQueue = keys.includes(row.id + '/' + (row.version_id ?? ''));
      return describeClip(row, state, now, inQueue ? null : await legacy(row, repo));
    }));
    clips.sort((a, b) => (b.workers || 0) - (a.workers || 0) || Number(a.id) - Number(b.id));
    return NextResponse.json({ admin, clips, now }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return apiError(error, { context: 'Transcode dashboard' });
  }
}
