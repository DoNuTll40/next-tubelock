-- The first playlist request and first HLS worker used to supply these
-- dependencies at runtime. Migrations may run before either one on a new DB.
CREATE TABLE IF NOT EXISTS playlists (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility VARCHAR(20) NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'unlisted', 'public')),
  kind VARCHAR(20) NOT NULL DEFAULT 'normal' CHECK (kind IN ('normal', 'watch_later', 'liked')),
  custom_thumbnail_url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS playlist_items (
  id SERIAL PRIMARY KEY,
  playlist_id INT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  video_id INT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position INT NOT NULL DEFAULT 0,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (playlist_id, video_id)
);

ALTER TABLE videos ADD COLUMN IF NOT EXISTS lane_progress JSONB DEFAULT '{}'::jsonb;
ALTER TABLE video_versions ADD COLUMN IF NOT EXISTS lane_progress JSONB DEFAULT '{}'::jsonb;

-- Insert in the same transaction as the action, including updates from workers
-- outside Next.js. Re-following/re-liking must not reset a read notification.
CREATE FUNCTION notify_channel_follow() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO notifications (recipient_id, kind, actor_id, dedupe_key)
  VALUES (NEW.channel_id, 'new_follower', NEW.subscriber_id, 'follow:' || NEW.subscriber_id)
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notify_channel_follow
AFTER INSERT ON subscriptions
FOR EACH ROW WHEN (NEW.channel_id <> NEW.subscriber_id)
EXECUTE FUNCTION notify_channel_follow();

-- The watch page records likes in a system playlist. Recommendation feedback
-- and normal/private playlist saves must never be reported to the uploader.
CREATE FUNCTION notify_video_like() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO notifications (recipient_id, kind, actor_id, video_id, dedupe_key)
  SELECT v.user_id, 'like', p.user_id, v.id, 'like:' || v.id || ':' || p.user_id
  FROM playlists p JOIN videos v ON v.id = NEW.video_id
  WHERE p.id = NEW.playlist_id AND p.kind = 'liked' AND p.user_id <> v.user_id
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notify_video_like
AFTER INSERT ON playlist_items
FOR EACH ROW EXECUTE FUNCTION notify_video_like();

-- Use the same visibility and playability rules as the channel feed. HLS can
-- become playable before all lanes finish. Do not fan out on each progress
-- update, a later repair, or an edit that preserves public visibility.
CREATE FUNCTION notify_video_published() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.status = 'READY' OR OLD.status IS NULL)
      AND COALESCE(OLD.visibility, 'public') = 'public' THEN
    RETURN NEW;
  END IF;

  INSERT INTO notifications (recipient_id, kind, actor_id, video_id, dedupe_key)
  SELECT subscriber_id, 'new_video', NEW.user_id, NEW.id, 'video:' || NEW.id
  FROM subscriptions
  WHERE channel_id = NEW.user_id AND subscriber_id <> NEW.user_id AND notifications_enabled
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notify_video_published
AFTER INSERT OR UPDATE OF status, visibility ON videos
FOR EACH ROW WHEN (
  NEW.user_id IS NOT NULL AND (NEW.status = 'READY' OR NEW.status IS NULL)
  AND COALESCE(NEW.visibility, 'public') = 'public'
)
EXECUTE FUNCTION notify_video_published();

-- Only finalize reaches 100%. A partial finalize is still READY, with failed
-- lanes in lane_progress or a warning in error_message (also for versions).
-- Never put raw worker errors, source URLs or private filenames in the inbox.
CREATE FUNCTION notify_transcode_result() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  owner_id INT;
  clip_id INT;
  event_kind TEXT;
  detail TEXT;
BEGIN
  IF TG_TABLE_NAME = 'video_versions' THEN
    clip_id := NEW.video_id;
    SELECT user_id INTO owner_id FROM videos WHERE id = clip_id;
  ELSE
    clip_id := NEW.id;
    owner_id := NEW.user_id;
  END IF;
  IF owner_id IS NULL THEN RETURN NEW; END IF;

  IF NEW.status = 'FAILED' THEN
    event_kind := 'transcode_failed';
  ELSIF NULLIF(BTRIM(NEW.error_message), '') IS NOT NULL
      OR NEW.lane_progress->'failed_jobs'->0 IS NOT NULL THEN
    event_kind := 'transcode_failed';
    detail := 'พร้อมรับชมบางความละเอียด';
  ELSE
    event_kind := 'transcode_ready';
  END IF;

  INSERT INTO notifications (recipient_id, kind, video_id, message, dedupe_key)
  VALUES (owner_id, event_kind, clip_id, detail,
    concat_ws(':', event_kind, TG_TABLE_NAME, NEW.id, NEW.lane_progress->>'run_id'))
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notify_video_transcode
AFTER UPDATE OF status, transcode_progress ON videos
FOR EACH ROW WHEN (
  (NEW.status = 'FAILED' AND OLD.status IS DISTINCT FROM 'FAILED')
  OR (NEW.status = 'READY' AND NEW.transcode_progress = 100
    AND (OLD.status IS DISTINCT FROM 'READY' OR OLD.transcode_progress IS DISTINCT FROM 100))
)
EXECUTE FUNCTION notify_transcode_result();

CREATE TRIGGER notify_version_transcode
AFTER UPDATE OF status, transcode_progress ON video_versions
FOR EACH ROW WHEN (
  (NEW.status = 'FAILED' AND OLD.status IS DISTINCT FROM 'FAILED')
  OR (NEW.status = 'READY' AND NEW.transcode_progress = 100
    AND (OLD.status IS DISTINCT FROM 'READY' OR OLD.transcode_progress IS DISTINCT FROM 100))
)
EXECUTE FUNCTION notify_transcode_result();

-- Only auto-generated subtitles have an active worker phase. Saving an
-- uploaded track, editing a caption or cancelling a job is not a result.
CREATE FUNCTION notify_subtitle_result() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  event_kind TEXT := CASE WHEN NEW.subtitle_status = 'ready' THEN 'subtitle_ready' ELSE 'subtitle_failed' END;
BEGIN
  INSERT INTO notifications (recipient_id, kind, video_id, message, dedupe_key)
  VALUES (NEW.user_id, event_kind, NEW.id,
    CASE WHEN NEW.subtitle_status = 'paused_quota' THEN 'พักการสร้างซับชั่วคราวเนื่องจากโควตาเต็ม' END,
    concat_ws(':', event_kind, NEW.id, NEW.subtitle_job_id))
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notify_subtitle_result
AFTER UPDATE OF subtitle_status ON videos
FOR EACH ROW WHEN (
  NEW.user_id IS NOT NULL AND OLD.subtitle_status IN ('extracting', 'processing')
  AND NEW.subtitle_status IN ('ready', 'failed', 'paused_quota')
)
EXECUTE FUNCTION notify_subtitle_result();
