-- Persist bounded HubSpot scan progress so repeated Cron cycles cannot starve later pages.
-- Cursor values are opaque provider pagination tokens. They are never copied into audit events or logs.
PRAGMA foreign_keys = ON;

CREATE TABLE workflow_scan_cursors (
  workflow_id TEXT PRIMARY KEY NOT NULL,
  after_cursor TEXT,
  wrapped_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX workflow_scan_cursors_updated_idx
  ON workflow_scan_cursors (updated_at, workflow_id);
