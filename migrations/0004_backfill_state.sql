-- Generic, default-disabled manual backfill state. Subject identifiers and cursors must never be logged.
-- A run's complete item set is immutable after staging; executor outcomes are terminal and never auto-retried.
PRAGMA foreign_keys = ON;

CREATE TABLE backfill_runs (
  id TEXT PRIMARY KEY NOT NULL,
  plan_digest TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  workflow_hash TEXT NOT NULL,
  source_snapshot_hash TEXT NOT NULL,
  as_of INTEGER NOT NULL,
  lower_bound_inclusive INTEGER,
  upper_bound_exclusive INTEGER NOT NULL,
  item_count INTEGER NOT NULL CHECK (item_count >= 0),
  snapshot_complete INTEGER NOT NULL DEFAULT 0 CHECK (snapshot_complete IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN ('staging', 'active', 'completed', 'held')),
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  completed_at INTEGER,
  held_at INTEGER
);
CREATE UNIQUE INDEX backfill_runs_plan_digest_unique ON backfill_runs (plan_digest);
CREATE INDEX backfill_runs_state_created_idx ON backfill_runs (state, created_at, id);

CREATE TABLE backfill_items (
  run_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  subject_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action = 'enroll'),
  state TEXT NOT NULL CHECK (state IN ('pending', 'processing', 'sent', 'skipped', 'dead_lettered')),
  executor_boundary_at INTEGER,
  terminal_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, ordinal),
  FOREIGN KEY (run_id) REFERENCES backfill_runs (id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX backfill_items_run_subject_unique ON backfill_items (run_id, subject_id);
CREATE UNIQUE INDEX backfill_items_run_ordinal_unique ON backfill_items (run_id, ordinal);
CREATE INDEX backfill_items_claim_idx ON backfill_items (run_id, state, ordinal);

CREATE TRIGGER backfill_runs_immutable_plan BEFORE UPDATE OF plan_digest, workflow_id, workflow_version, workflow_hash, source_snapshot_hash, as_of, lower_bound_inclusive, upper_bound_exclusive, item_count, created_at ON backfill_runs
BEGIN SELECT RAISE(ABORT, 'immutable backfill run plan'); END;
CREATE TRIGGER backfill_items_immutable_identity BEFORE UPDATE OF run_id, ordinal, subject_id, action, created_at ON backfill_items
BEGIN SELECT RAISE(ABORT, 'immutable backfill item identity'); END;
CREATE TRIGGER backfill_items_require_boundary BEFORE UPDATE OF state ON backfill_items
WHEN NEW.state IN ('sent', 'skipped', 'dead_lettered') AND NEW.executor_boundary_at IS NULL
BEGIN SELECT RAISE(ABORT, 'executor boundary required'); END;
