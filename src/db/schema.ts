import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const ENROLLMENT_STATUSES = ["active", "completed", "exited", "suppressed", "failed"] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

export const ENROLLMENT_EXIT_REASONS = [
  "match_became_false",
  "sequence_completed",
  "workflow_disabled",
  "kill_switch",
  "manual",
  "error",
] as const;
export type EnrollmentExitReason = (typeof ENROLLMENT_EXIT_REASONS)[number];

export const SCHEDULED_STEP_STATUSES = [
  "pending",
  "queued",
  "sending",
  "sent",
  "skipped",
  "canceled",
  "failed",
  "dead_lettered",
] as const;
export type ScheduledStepStatus = (typeof SCHEDULED_STEP_STATUSES)[number];

export const SEND_ATTEMPT_STATUSES = ["attempted", "sent", "failed", "skipped", "suppressed"] as const;
export type SendAttemptStatus = (typeof SEND_ATTEMPT_STATUSES)[number];

export const EVENT_SEVERITIES = ["debug", "info", "warn", "error"] as const;
export type EventSeverity = (typeof EVENT_SEVERITIES)[number];

export const BACKFILL_RUN_STATUSES = ["staging", "active", "completed", "held"] as const;
export type BackfillRunStatus = (typeof BACKFILL_RUN_STATUSES)[number];
export const BACKFILL_ITEM_STATUSES = ["pending", "processing", "sent", "skipped", "dead_lettered"] as const;
export type BackfillItemStatus = (typeof BACKFILL_ITEM_STATUSES)[number];

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export const workflowVersions = sqliteTable(
  "workflow_versions",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id").notNull(),
    version: integer("version").notNull(),
    definitionHash: text("definition_hash").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    definitionJson: text("definition_json"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("workflow_versions_workflow_id_version_unique").on(table.workflowId, table.version),
    index("workflow_versions_enabled_idx").on(table.enabled, table.workflowId),
    check("workflow_versions_enabled_check", sql`${table.enabled} in (0, 1)`),
    check(
      "workflow_versions_definition_json_check",
      sql`${table.definitionJson} is null or json_valid(${table.definitionJson})`,
    ),
  ],
);


export const workflowScanCursors = sqliteTable(
  "workflow_scan_cursors",
  {
    workflowId: text("workflow_id").primaryKey(),
    afterCursor: text("after_cursor"),
    wrappedAt: timestamp("wrapped_at"),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [index("workflow_scan_cursors_updated_idx").on(table.updatedAt, table.workflowId)],
);

export const backfillRuns = sqliteTable(
  "backfill_runs",
  {
    id: text("id").primaryKey(),
    planDigest: text("plan_digest").notNull(),
    workflowId: text("workflow_id").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    workflowHash: text("workflow_hash").notNull(),
    sourceSnapshotHash: text("source_snapshot_hash").notNull(),
    asOf: timestamp("as_of").notNull(),
    lowerBoundInclusive: timestamp("lower_bound_inclusive"),
    upperBoundExclusive: timestamp("upper_bound_exclusive").notNull(),
    itemCount: integer("item_count").notNull(),
    snapshotComplete: integer("snapshot_complete", { mode: "boolean" }).notNull().default(false),
    state: text("state").$type<BackfillRunStatus>().notNull(),
    createdAt: timestamp("created_at").notNull(),
    activatedAt: timestamp("activated_at"),
    completedAt: timestamp("completed_at"),
    heldAt: timestamp("held_at"),
  },
  (table) => [
    uniqueIndex("backfill_runs_plan_digest_unique").on(table.planDigest),
    index("backfill_runs_state_created_idx").on(table.state, table.createdAt, table.id),
    check("backfill_runs_item_count_check", sql`${table.itemCount} >= 0`),
    check("backfill_runs_snapshot_complete_check", sql`${table.snapshotComplete} in (0, 1)`),
    check("backfill_runs_state_check", sql`${table.state} in ('staging', 'active', 'completed', 'held')`),
  ],
);

export const backfillItems = sqliteTable(
  "backfill_items",
  {
    runId: text("run_id").notNull().references(() => backfillRuns.id, { onDelete: "restrict" }),
    ordinal: integer("ordinal").notNull(),
    subjectId: text("subject_id").notNull(),
    action: text("action").$type<"enroll">().notNull(),
    state: text("state").$type<BackfillItemStatus>().notNull(),
    executorBoundaryAt: timestamp("executor_boundary_at"),
    terminalReason: text("terminal_reason"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("backfill_items_run_subject_unique").on(table.runId, table.subjectId),
    uniqueIndex("backfill_items_run_ordinal_unique").on(table.runId, table.ordinal),
    index("backfill_items_claim_idx").on(table.runId, table.state, table.ordinal),
    check("backfill_items_ordinal_check", sql`${table.ordinal} >= 0`),
    check("backfill_items_action_check", sql`${table.action} = 'enroll'`),
    check("backfill_items_state_check", sql`${table.state} in ('pending', 'processing', 'sent', 'skipped', 'dead_lettered')`),
  ],
);

export const enrollments = sqliteTable(
  "enrollments",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    hubspotContactId: text("hubspot_contact_id").notNull(),
    anchorField: text("anchor_field").notNull(),
    anchorAt: timestamp("anchor_at").notNull(),
    status: text("status").$type<EnrollmentStatus>().notNull(),
    firstMatchedAt: timestamp("first_matched_at").notNull(),
    lastEvaluatedAt: timestamp("last_evaluated_at"),
    exitedAt: timestamp("exited_at"),
    completedAt: timestamp("completed_at"),
    exitReason: text("exit_reason").$type<EnrollmentExitReason>(),
    matchSnapshotJson: text("match_snapshot_json"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("enrollments_workflow_id_hubspot_contact_id_unique").on(
      table.workflowId,
      table.hubspotContactId,
    ),
    index("enrollments_status_idx").on(table.status, table.workflowId, table.updatedAt),
    foreignKey({
      columns: [table.workflowId, table.workflowVersion],
      foreignColumns: [workflowVersions.workflowId, workflowVersions.version],
      name: "enrollments_workflow_version_fk",
    }).onDelete("restrict"),
    check(
      "enrollments_status_check",
      sql`${table.status} in ('active', 'completed', 'exited', 'suppressed', 'failed')`,
    ),
    check(
      "enrollments_exit_reason_check",
      sql`${table.exitReason} is null or ${table.exitReason} in ('match_became_false', 'sequence_completed', 'workflow_disabled', 'kill_switch', 'manual', 'error')`,
    ),
    check(
      "enrollments_match_snapshot_json_check",
      sql`${table.matchSnapshotJson} is null or json_valid(${table.matchSnapshotJson})`,
    ),
  ],
);

export const scheduledSteps = sqliteTable(
  "scheduled_steps",
  {
    id: text("id").primaryKey(),
    enrollmentId: text("enrollment_id")
      .notNull()
      .references(() => enrollments.id, { onDelete: "restrict" }),
    workflowId: text("workflow_id").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    hubspotContactId: text("hubspot_contact_id").notNull(),
    stepId: text("step_id").notNull(),
    templateKey: text("template_key").notNull(),
    templateHash: text("template_hash"),
    dueAt: timestamp("due_at").notNull(),
    status: text("status").$type<ScheduledStepStatus>().notNull(),
    queuedAt: timestamp("queued_at"),
    sentAt: timestamp("sent_at"),
    skippedAt: timestamp("skipped_at"),
    skipReason: text("skip_reason"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at"),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("scheduled_steps_enrollment_id_step_id_unique").on(table.enrollmentId, table.stepId),
    uniqueIndex("scheduled_steps_workflow_id_hubspot_contact_id_step_id_unique").on(
      table.workflowId,
      table.hubspotContactId,
      table.stepId,
    ),
    index("scheduled_steps_due_idx").on(table.status, table.nextAttemptAt, table.dueAt),
    index("scheduled_steps_enrollment_status_idx").on(table.enrollmentId, table.status, table.dueAt),
    index("scheduled_steps_updated_idx").on(sql`${table.updatedAt} desc`, sql`${table.id} desc`),
    index("scheduled_steps_status_updated_idx").on(table.status, sql`${table.updatedAt} desc`, sql`${table.id} desc`),
    index("scheduled_steps_workflow_updated_idx").on(table.workflowId, sql`${table.updatedAt} desc`, sql`${table.id} desc`),
    index("scheduled_steps_workflow_status_updated_idx").on(table.workflowId, table.status, sql`${table.updatedAt} desc`, sql`${table.id} desc`),
    check(
      "scheduled_steps_status_check",
      sql`${table.status} in ('pending', 'queued', 'sending', 'sent', 'skipped', 'canceled', 'failed', 'dead_lettered')`,
    ),
    check("scheduled_steps_attempt_count_check", sql`${table.attemptCount} >= 0`),
  ],
);

export const sendAttempts = sqliteTable(
  "send_attempts",
  {
    id: text("id").primaryKey(),
    scheduledStepId: text("scheduled_step_id")
      .notNull()
      .references(() => scheduledSteps.id, { onDelete: "restrict" }),
    enrollmentId: text("enrollment_id")
      .notNull()
      .references(() => enrollments.id, { onDelete: "restrict" }),
    workflowId: text("workflow_id").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    hubspotContactId: text("hubspot_contact_id").notNull(),
    stepId: text("step_id").notNull(),
    sender: text("sender").$type<"cloudflare_email_service">().notNull(),
    providerMessageId: text("provider_message_id"),
    recipientEmailHash: text("recipient_email_hash"),
    recipientEmailMasked: text("recipient_email_masked"),
    templateKey: text("template_key").notNull(),
    templateHash: text("template_hash").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").$type<SendAttemptStatus>().notNull(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    index("send_attempts_step_created_idx").on(table.scheduledStepId, table.createdAt),
    index("send_attempts_idempotency_key_idx").on(table.idempotencyKey, table.createdAt),
    uniqueIndex("send_attempts_successful_send_unique")
      .on(table.workflowId, table.hubspotContactId, table.stepId)
      .where(sql`${table.status} = 'sent'`),
    index("send_attempts_sent_contact_created_idx")
      .on(table.hubspotContactId, sql`${table.createdAt} desc`, sql`${table.id} desc`)
      .where(sql`${table.status} = 'sent'`),
    index("send_attempts_sent_contact_workflow_idx")
      .on(table.hubspotContactId, table.workflowId)
      .where(sql`${table.status} = 'sent'`),
    check("send_attempts_sender_check", sql`${table.sender} = 'cloudflare_email_service'`),
    check(
      "send_attempts_status_check",
      sql`${table.status} in ('attempted', 'sent', 'failed', 'skipped', 'suppressed')`,
    ),
  ],
);

export const workflowEvents = sqliteTable(
  "workflow_events",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id"),
    workflowVersion: integer("workflow_version"),
    hubspotContactId: text("hubspot_contact_id"),
    enrollmentId: text("enrollment_id").references(() => enrollments.id, { onDelete: "restrict" }),
    scheduledStepId: text("scheduled_step_id").references(() => scheduledSteps.id, {
      onDelete: "restrict",
    }),
    eventType: text("event_type").notNull(),
    severity: text("severity").$type<EventSeverity>().notNull(),
    message: text("message"),
    metadataJson: text("metadata_json"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    index("workflow_events_enrollment_created_idx").on(table.enrollmentId, table.createdAt),
    index("workflow_events_step_created_idx").on(table.scheduledStepId, table.createdAt),
    index("workflow_events_type_created_idx").on(table.eventType, table.createdAt),
    check(
      "workflow_events_severity_check",
      sql`${table.severity} in ('debug', 'info', 'warn', 'error')`,
    ),
    check(
      "workflow_events_metadata_json_check",
      sql`${table.metadataJson} is null or json_valid(${table.metadataJson})`,
    ),
  ],
);
