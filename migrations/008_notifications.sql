CREATE TABLE IF NOT EXISTS subscriptions (
  subscriber_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (subscriber_id, channel_id)
);

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS subscriptions_notifications_idx
  ON subscriptions (channel_id, subscriber_id) WHERE notifications_enabled;

-- Refer to the live channel/video so edits, visibility changes and deletions
-- apply to old entries too. Only store text for system messages.
CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  recipient_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'new_video', 'new_follower', 'like', 'comment', 'reply',
    'transcode_ready', 'transcode_failed', 'subtitle_ready', 'subtitle_failed',
    'announcement'
  )),
  actor_id INT REFERENCES users(id) ON DELETE CASCADE,
  video_id INT REFERENCES videos(id) ON DELETE CASCADE,
  comment_id INT,
  dedupe_key TEXT NOT NULL,
  message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ,
  UNIQUE (recipient_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS notifications_inbox_idx ON notifications (recipient_id, id DESC);
CREATE INDEX IF NOT EXISTS notifications_unread_idx
  ON notifications (recipient_id, id) INCLUDE (video_id, kind) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS notifications_video_idx ON notifications (video_id) WHERE video_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_actor_idx ON notifications (actor_id) WHERE actor_id IS NOT NULL;
