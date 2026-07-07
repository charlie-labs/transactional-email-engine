-- Read-only operations UI: support bounded activity, successful-send account/history,
-- workflow-involvement, and masked-recipient candidate queries without avoidable sorting.
PRAGMA foreign_keys = ON;

CREATE INDEX scheduled_steps_updated_idx
  ON scheduled_steps (updated_at DESC, id DESC);

CREATE INDEX scheduled_steps_status_updated_idx
  ON scheduled_steps (status, updated_at DESC, id DESC);

CREATE INDEX scheduled_steps_workflow_updated_idx
  ON scheduled_steps (workflow_id, updated_at DESC, id DESC);

CREATE INDEX scheduled_steps_workflow_status_updated_idx
  ON scheduled_steps (workflow_id, status, updated_at DESC, id DESC);

CREATE INDEX send_attempts_sent_contact_created_idx
  ON send_attempts (hubspot_contact_id, created_at DESC, id DESC)
  WHERE status = 'sent';

CREATE INDEX send_attempts_sent_contact_workflow_idx
  ON send_attempts (hubspot_contact_id, workflow_id)
  WHERE status = 'sent';
