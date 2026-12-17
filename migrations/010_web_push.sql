CREATE TABLE push_devices (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id INT NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE CHECK (octet_length(endpoint) <= 2048),
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  kinds TEXT[] NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX push_devices_user_idx ON push_devices(user_id);
CREATE INDEX push_devices_session_idx ON push_devices(session_id);

CREATE TABLE push_queue (
  device_id BIGINT NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
  notification_id BIGINT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  attempts SMALLINT NOT NULL DEFAULT 0,
  due_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (device_id, notification_id)
);
CREATE INDEX push_queue_due_idx ON push_queue(due_at);
CREATE INDEX push_queue_notification_idx ON push_queue(notification_id);

CREATE FUNCTION enqueue_web_push() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO push_queue (device_id, notification_id)
  SELECT d.id, NEW.id FROM push_devices d
  JOIN user_sessions s ON s.id = d.session_id AND s.user_id = d.user_id
  WHERE d.user_id = NEW.recipient_id AND NEW.kind = ANY(d.kinds)
    AND s.is_active AND s.expires_at > NOW();
  RETURN NEW;
END;
$$;
CREATE TRIGGER enqueue_web_push AFTER INSERT ON notifications
FOR EACH ROW WHEN (NEW.read_at IS NULL) EXECUTE FUNCTION enqueue_web_push();

CREATE FUNCTION remove_revoked_push_devices() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM push_devices WHERE session_id = NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER remove_revoked_push_devices AFTER UPDATE OF is_active ON user_sessions
FOR EACH ROW WHEN (NEW.is_active IS FALSE) EXECUTE FUNCTION remove_revoked_push_devices();
