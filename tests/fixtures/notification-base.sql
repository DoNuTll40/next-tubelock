CREATE TYPE video_status AS ENUM ('UPLOADING','QUEUED','PROCESSING','TRANSCODING','READY','FAILED');
CREATE TABLE users (
  id INT PRIMARY KEY, name TEXT, handle TEXT, picture TEXT, email TEXT,
  is_admin BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE subscriptions (
  subscriber_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY (subscriber_id, channel_id)
);
CREATE TABLE videos (
  id INT PRIMARY KEY, user_id INT REFERENCES users(id), title TEXT, category TEXT,
  thumbnail_url TEXT, visibility TEXT DEFAULT 'public', content_rating TEXT DEFAULT 'all',
  status video_status DEFAULT 'UPLOADING', transcode_progress INT DEFAULT 0, error_message TEXT,
  subtitle_job_id TEXT, subtitle_status TEXT DEFAULT 'waiting',
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE video_versions (
  id INT PRIMARY KEY, video_id INT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  status VARCHAR(50) DEFAULT 'UPLOADING', transcode_progress INT DEFAULT 0,
  error_message TEXT
);
