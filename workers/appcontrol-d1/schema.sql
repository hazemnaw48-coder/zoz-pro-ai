-- ZOZ App Control — device control plane on Cloudflare D1 (SQLite).
-- Table and column names mirror the production Supabase tables 1:1 so a future
-- migration/rollback is a row copy, not a redesign. No Supabase role, no RLS:
-- access is decided by the Worker (device token or owner session).

CREATE TABLE IF NOT EXISTS zoz_pro_device_registry (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  app_package TEXT NOT NULL,
  app_version TEXT NOT NULL,
  device_status TEXT NOT NULL DEFAULT 'active',
  capabilities TEXT NOT NULL DEFAULT '[]',
  intake_source_id TEXT,
  last_seen_at TEXT,
  last_heartbeat_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS zoz_pro_device_credentials (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cred_token ON zoz_pro_device_credentials(token_hash);

CREATE TABLE IF NOT EXISTS zoz_pro_device_pairing_challenges (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_challenge_hash ON zoz_pro_device_pairing_challenges(code_hash);

CREATE TABLE IF NOT EXISTS zoz_pro_device_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  approval_required INTEGER NOT NULL DEFAULT 0,
  approval_status TEXT NOT NULL DEFAULT 'not_required',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  priority INTEGER NOT NULL DEFAULT 3,
  idempotency_key TEXT,
  scheduled_at TEXT NOT NULL,
  lease_expires_at TEXT,
  result TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_queue ON zoz_pro_device_jobs(device_id, status, scheduled_at);

CREATE TABLE IF NOT EXISTS zoz_pro_device_job_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  device_id TEXT,
  job_id TEXT,
  event_type TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS zoz_pro_video_intake_sources (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS zoz_pro_managed_channels (
  owner_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (owner_id, channel_id)
);

CREATE TABLE IF NOT EXISTS zoz_pro_agent_work_items (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS zoz_pro_video_intake_assets (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Notification plane (event-driven ingest). Separate credential plane from the
-- device control plane: a notification credential can never call a device action
-- and a device token can never post a notification event.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS zoz_pro_notif_devices (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL UNIQUE,
  credential_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS zoz_pro_notif_enroll_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

-- Metadata only. There is no column that could hold message text, a sender, a
-- number, a preview or an attachment: the schema itself cannot store content.
CREATE TABLE IF NOT EXISTS zoz_pro_notif_events (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  key TEXT NOT NULL,
  event TEXT NOT NULL,
  package TEXT NOT NULL,
  posted_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE (device_id, key)
);
CREATE INDEX IF NOT EXISTS idx_notif_events_device ON zoz_pro_notif_events(device_id, received_at);

CREATE TABLE IF NOT EXISTS zoz_pro_engine_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
