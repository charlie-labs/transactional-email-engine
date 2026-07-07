-- Runtime state for enrollment, scheduling, sending, and audit.
-- Timestamps are Unix epoch milliseconds. JSON columns must contain compact redacted data only.
PRAGMA foreign_keys = ON;

CREATE TABLE workflow_versions (
  id TEXT PRIMARY KEY NOT NULL,
  workflow_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  definition_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  definition_json TEXT CHECK (definition_json IS NULL OR json_valid(definition_json)),
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX workflow_versions_workflow_id_version_unique
  ON workflow_versions (workflow_id, version);

CREATE INDEX workflow_versions_enabled_idx
  ON workflow_versions (enabled, workflow_id);

CREATE TABLE enrollments (
  id TEXT PRIMARY KEY NOT NULL,
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  hubspot_contact_id TEXT NOT NULL,
  anchor_field TEXT NOT NULL,
  anchor_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'exited', 'suppressed', 'failed')),
  first_matched_at INTEGER NOT NULL,
  last_evaluated_at INTEGER,
  exited_at INTEGER,
  completed_at INTEGER,
  exit_reason TEXT CHECK (
    exit_reason IS NULL OR exit_reason IN (
      'match_became_false',
      'sequence_completed',
      'workflow_disabled',
      'kill_switch',
      'manual',
      'error'
    )
  ),
  match_snapshot_json TEXT CHECK (match_snapshot_json IS NULL OR json_valid(match_snapshot_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (workflow_id, workflow_version)
    REFERENCES workflow_versions (workflow_id, version)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX enrollments_workflow_id_hubspot_contact_id_unique
  ON enrollments (workflow_id, hubspot_contact_id);

CREATE INDEX enrollments_status_idx
  ON enrollments (status, workflow_id, updated_at);

CREATE TABLE scheduled_steps (
  id TEXT PRIMARY KEY NOT NULL,
  enrollment_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  hubspot_contact_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  template_key TEXT NOT NULL,
  template_hash TEXT,
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'queued', 'sending', 'sent', 'skipped', 'canceled', 'failed', 'dead_lettered')
  ),
  queued_at INTEGER,
  sent_at INTEGER,
  skipped_at INTEGER,
  skip_reason TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at INTEGER,
  last_error_code TEXT,
  last_error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (enrollment_id)
    REFERENCES enrollments (id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX scheduled_steps_enrollment_id_step_id_unique
  ON scheduled_steps (enrollment_id, step_id);

CREATE UNIQUE INDEX scheduled_steps_workflow_id_hubspot_contact_id_step_id_unique
  ON scheduled_steps (workflow_id, hubspot_contact_id, step_id);

CREATE INDEX scheduled_steps_due_idx
  ON scheduled_steps (status, next_attempt_at, due_at);

CREATE INDEX scheduled_steps_enrollment_status_idx
  ON scheduled_steps (enrollment_id, status, due_at);

CREATE TABLE send_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  scheduled_step_id TEXT NOT NULL,
  enrollment_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  hubspot_contact_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  sender TEXT NOT NULL CHECK (sender = 'cloudflare_email_service'),
  provider_message_id TEXT,
  recipient_email_hash TEXT,
  recipient_email_masked TEXT,
  template_key TEXT NOT NULL,
  template_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('attempted', 'sent', 'failed', 'skipped', 'suppressed')),
  error_code TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (scheduled_step_id)
    REFERENCES scheduled_steps (id)
    ON DELETE RESTRICT,
  FOREIGN KEY (enrollment_id)
    REFERENCES enrollments (id)
    ON DELETE RESTRICT
);

CREATE INDEX send_attempts_step_created_idx
  ON send_attempts (scheduled_step_id, created_at);

CREATE INDEX send_attempts_idempotency_key_idx
  ON send_attempts (idempotency_key, created_at);

-- Append-only attempts may include retries, but only one attempt may ever be recorded as sent.
CREATE UNIQUE INDEX send_attempts_successful_send_unique
  ON send_attempts (workflow_id, hubspot_contact_id, step_id)
  WHERE status = 'sent';

CREATE TABLE workflow_events (
  id TEXT PRIMARY KEY NOT NULL,
  workflow_id TEXT,
  workflow_version INTEGER,
  hubspot_contact_id TEXT,
  enrollment_id TEXT,
  scheduled_step_id TEXT,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('debug', 'info', 'warn', 'error')),
  message TEXT,
  metadata_json TEXT CHECK (metadata_json IS NULL OR json_valid(metadata_json)),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (enrollment_id)
    REFERENCES enrollments (id)
    ON DELETE RESTRICT,
  FOREIGN KEY (scheduled_step_id)
    REFERENCES scheduled_steps (id)
    ON DELETE RESTRICT
);

CREATE INDEX workflow_events_enrollment_created_idx
  ON workflow_events (enrollment_id, created_at);

CREATE INDEX workflow_events_step_created_idx
  ON workflow_events (scheduled_step_id, created_at);

CREATE INDEX workflow_events_type_created_idx
  ON workflow_events (event_type, created_at);
