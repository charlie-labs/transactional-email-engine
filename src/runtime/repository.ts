import { CLOUDFLARE_EMAIL_SERVICE_SENDER } from "../email/cloudflare-sender";
import { redactErrorMessage, toRedactedAuditJson, type EnrollmentState, type ScheduledStepState } from "../db/runtime-state";
import type { EnrollmentExitReason, EnrollmentStatus, EventSeverity, SendAttemptStatus } from "../db/schema";
import type { RuntimeWorkflowAsset } from "./assets";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/;
const SAFE_CURSOR = /^[^\r\n]{1,1024}$/;

export interface WorkflowVersionRecord {
  definitionHash: string;
  enabled: boolean;
  version: number;
  workflowId: string;
}

export interface EnrollmentRecord extends EnrollmentState {
  anchorAt: number;
  anchorField: string;
  hubspotContactId: string;
  workflowId: string;
  workflowVersion: number;
}

export interface ScheduledStepRecord extends ScheduledStepState {
  enrollmentId: string;
  hubspotContactId: string;
  stepId: string;
  templateHash: string | null;
  templateKey: string;
  workflowId: string;
  workflowVersion: number;
}

export interface CreateEnrollmentInput {
  anchorAt: number;
  anchorField: string;
  hubspotContactId: string;
  now: number;
  workflowId: string;
  workflowVersion: number;
}

export interface CreateScheduledStepInput {
  dueAt: number;
  enrollmentId: string;
  hubspotContactId: string;
  now: number;
  stepId: string;
  templateHash: string;
  templateKey: string;
  workflowId: string;
  workflowVersion: number;
}

export interface AppendEventInput {
  enrollmentId?: string;
  eventType: string;
  hubspotContactId?: string;
  message?: string;
  metadata?: unknown;
  now: number;
  scheduledStepId?: string;
  severity: EventSeverity;
  workflowId?: string;
  workflowVersion?: number;
}

export interface AppendAttemptInput {
  errorCode?: string;
  errorMessage?: string;
  id: string;
  idempotencyKey: string;
  now: number;
  providerMessageId?: string;
  status: SendAttemptStatus;
  step: ScheduledStepRecord;
}

export type SendingStepRecoveryOutcome = "held-for-manual-review" | "none" | "requeued-for-redelivery";
export type EarlyAcknowledgedDeliveryReconciliationMode = "manual-review" | "retryable";
export type EarlyAcknowledgedDeliveryReconciliationOutcome = "held-for-manual-review" | "none" | "released-for-retry";

const MAX_EARLY_ACKNOWLEDGED_DELIVERY_RETRIES = 3;

export interface RuntimeRepository {
  appendAttempt(input: AppendAttemptInput): Promise<void>;
  appendEvent(input: AppendEventInput): Promise<void>;
  cancelOpenSteps(enrollmentId: string, now: number, reason: string): Promise<number>;
  claimQueuedStep(stepId: string, now: number): Promise<boolean>;
  completeEnrollmentIfFinished(enrollmentId: string, now: number): Promise<boolean>;
  createOrLoadEnrollment(input: CreateEnrollmentInput): Promise<EnrollmentRecord>;
  createScheduledStep(input: CreateScheduledStepInput): Promise<ScheduledStepRecord>;
  deadLetterStep(stepId: string, now: number, errorCode: string, errorMessage: string): Promise<boolean>;
  exitEnrollment(enrollmentId: string, now: number, reason: Exclude<EnrollmentExitReason, "sequence_completed">): Promise<boolean>;
  getEnrollment(id: string): Promise<EnrollmentRecord | undefined>;
  getEnrollmentForContact(workflowId: string, hubspotContactId: string): Promise<EnrollmentRecord | undefined>;
  getScanCursor(workflowId: string): Promise<string | undefined>;
  getScheduledStep(id: string): Promise<ScheduledStepRecord | undefined>;
  getWorkflowVersion(workflowId: string, version: number): Promise<WorkflowVersionRecord | undefined>;
  hasSuccessfulSend(workflowId: string, hubspotContactId: string, stepId: string): Promise<boolean>;
  listDueSteps(now: number, limit: number): Promise<ScheduledStepRecord[]>;
  markStepSent(stepId: string, now: number): Promise<boolean>;
  markStepSkipped(stepId: string, now: number, reason: string): Promise<boolean>;
  queuePendingStep(stepId: string, now: number): Promise<boolean>;
  releaseQueueClaim(stepId: string, now: number, retryAt: number, errorCode: string, errorMessage: string): Promise<boolean>;
  reconcileQueuedStepBeforeAcknowledgedDelivery(
    stepId: string,
    now: number,
    retryAt: number,
    reason: "queue_delivery_blocked_global_safety" | "queue_payload_suspicious_manual_review",
    mode: EarlyAcknowledgedDeliveryReconciliationMode,
  ): Promise<EarlyAcknowledgedDeliveryReconciliationOutcome>;
  recoverSendingStepAfterRuntimeFailure(stepId: string, now: number): Promise<SendingStepRecoveryOutcome>;
  recoverStaleSendingStep(stepId: string, now: number, staleBefore: number): Promise<SendingStepRecoveryOutcome>;
  replayDeadLetter(stepId: string, now: number): Promise<boolean>;
  scheduleRetry(stepId: string, now: number, retryAt: number, errorCode: string, errorMessage: string): Promise<boolean>;
  setScanCursor(workflowId: string, after: string | undefined, now: number): Promise<void>;
  syncWorkflowVersion(asset: RuntimeWorkflowAsset, now: number): Promise<void>;
  touchEnrollmentEvaluation(enrollmentId: string, now: number): Promise<void>;
}

function safeId(value: string, label: string): string {
  if (!SAFE_ID.test(value)) throw new Error(`${label} must be a safe opaque identifier`);
  return value;
}

function timestamp(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a non-negative Unix epoch millisecond integer`);
  return value;
}

function positiveLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 500) throw new Error("limit must be between 1 and 500");
  return value;
}

function changes(result: D1Result<unknown>): number {
  return result.meta.changes ?? 0;
}

function enrollmentId(input: Pick<CreateEnrollmentInput, "workflowId" | "workflowVersion" | "hubspotContactId">): string {
  return safeId(`enrollment:${input.workflowId}:v${input.workflowVersion}:${input.hubspotContactId}`, "enrollment id");
}

function scheduledStepId(input: Pick<CreateScheduledStepInput, "enrollmentId" | "stepId">): string {
  return safeId(`step:${input.enrollmentId}:${input.stepId}`, "scheduled step id");
}

function bool(value: unknown): boolean {
  return value === 1 || value === true;
}

function enrollment(row: Record<string, unknown>): EnrollmentRecord {
  return {
    anchorAt: Number(row.anchor_at),
    anchorField: String(row.anchor_field),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
    exitReason: row.exit_reason === null ? null : row.exit_reason as EnrollmentExitReason,
    exitedAt: row.exited_at === null ? null : Number(row.exited_at),
    hubspotContactId: String(row.hubspot_contact_id),
    id: String(row.id),
    status: row.status as EnrollmentStatus,
    updatedAt: Number(row.updated_at),
    workflowId: String(row.workflow_id),
    workflowVersion: Number(row.workflow_version),
  };
}

function step(row: Record<string, unknown>): ScheduledStepRecord {
  return {
    attemptCount: Number(row.attempt_count),
    dueAt: Number(row.due_at),
    enrollmentId: String(row.enrollment_id),
    hubspotContactId: String(row.hubspot_contact_id),
    id: String(row.id),
    lastErrorCode: row.last_error_code === null ? null : String(row.last_error_code),
    lastErrorMessage: row.last_error_message === null ? null : String(row.last_error_message),
    nextAttemptAt: row.next_attempt_at === null ? null : Number(row.next_attempt_at),
    queuedAt: row.queued_at === null ? null : Number(row.queued_at),
    sentAt: row.sent_at === null ? null : Number(row.sent_at),
    skippedAt: row.skipped_at === null ? null : Number(row.skipped_at),
    skipReason: row.skip_reason === null ? null : String(row.skip_reason),
    status: row.status as ScheduledStepRecord["status"],
    stepId: String(row.step_id),
    templateHash: row.template_hash === null ? null : String(row.template_hash),
    templateKey: String(row.template_key),
    updatedAt: Number(row.updated_at),
    workflowId: String(row.workflow_id),
    workflowVersion: Number(row.workflow_version),
  };
}

export class D1RuntimeRepository implements RuntimeRepository {
  constructor(private readonly database: D1Database, private readonly idFactory: () => string = () => crypto.randomUUID()) {}

  async syncWorkflowVersion(asset: RuntimeWorkflowAsset, now: number): Promise<void> {
    timestamp(now, "now");
    const definition = asset.definition;
    await this.database.prepare(`INSERT INTO workflow_versions
      (id, workflow_id, version, definition_hash, enabled, definition_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET definition_hash = excluded.definition_hash, enabled = excluded.enabled,
        definition_json = excluded.definition_json`)
      .bind(safeId(`workflow:${definition.id}:v${definition.version}`, "workflow version id"), definition.id, definition.version,
        asset.definitionHash, asset.enabled ? 1 : 0, JSON.stringify(definition), now).run();
  }

  async getWorkflowVersion(workflowId: string, version: number): Promise<WorkflowVersionRecord | undefined> {
    const row = await this.database.prepare("SELECT workflow_id, version, definition_hash, enabled FROM workflow_versions WHERE workflow_id = ? AND version = ?")
      .bind(safeId(workflowId, "workflowId"), version).first<Record<string, unknown>>();
    return row === null ? undefined : { definitionHash: String(row.definition_hash), enabled: bool(row.enabled), version: Number(row.version), workflowId: String(row.workflow_id) };
  }

  async getScanCursor(workflowId: string): Promise<string | undefined> {
    const row = await this.database.prepare("SELECT after_cursor FROM workflow_scan_cursors WHERE workflow_id = ?")
      .bind(safeId(workflowId, "workflowId")).first<Record<string, unknown>>();
    return row === null || row.after_cursor === null ? undefined : String(row.after_cursor);
  }

  async setScanCursor(workflowId: string, after: string | undefined, now: number): Promise<void> {
    if (after !== undefined && !SAFE_CURSOR.test(after)) throw new Error("after cursor must be a bounded opaque single-line token");
    timestamp(now, "now");
    await this.database.prepare(`INSERT INTO workflow_scan_cursors (workflow_id, after_cursor, wrapped_at, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(workflow_id) DO UPDATE SET after_cursor = excluded.after_cursor,
      wrapped_at = excluded.wrapped_at, updated_at = excluded.updated_at`)
      .bind(safeId(workflowId, "workflowId"), after ?? null, after === undefined ? timestamp(now, "now") : null, now).run();
  }

  async createOrLoadEnrollment(input: CreateEnrollmentInput): Promise<EnrollmentRecord> {
    const id = enrollmentId(input);
    await this.database.prepare(`INSERT OR IGNORE INTO enrollments
      (id, workflow_id, workflow_version, hubspot_contact_id, anchor_field, anchor_at, status, first_matched_at, last_evaluated_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`)
      .bind(id, input.workflowId, input.workflowVersion, safeId(input.hubspotContactId, "hubspotContactId"), input.anchorField,
        timestamp(input.anchorAt, "anchorAt"), input.now, input.now, input.now, input.now).run();
    const loaded = await this.getEnrollment(id);
    if (loaded === undefined) throw new Error("enrollment insert did not produce a readable row");
    return loaded;
  }

  async getEnrollment(id: string): Promise<EnrollmentRecord | undefined> {
    const row = await this.database.prepare("SELECT * FROM enrollments WHERE id = ?").bind(safeId(id, "enrollmentId")).first<Record<string, unknown>>();
    return row === null ? undefined : enrollment(row);
  }

  async getEnrollmentForContact(workflowId: string, hubspotContactId: string): Promise<EnrollmentRecord | undefined> {
    const row = await this.database.prepare("SELECT * FROM enrollments WHERE workflow_id = ? AND hubspot_contact_id = ?")
      .bind(safeId(workflowId, "workflowId"), safeId(hubspotContactId, "hubspotContactId")).first<Record<string, unknown>>();
    return row === null ? undefined : enrollment(row);
  }

  async touchEnrollmentEvaluation(id: string, now: number): Promise<void> {
    await this.database.prepare("UPDATE enrollments SET last_evaluated_at = ?, updated_at = ? WHERE id = ? AND status = 'active'")
      .bind(timestamp(now, "now"), now, safeId(id, "enrollmentId")).run();
  }

  async createScheduledStep(input: CreateScheduledStepInput): Promise<ScheduledStepRecord> {
    const id = scheduledStepId(input);
    await this.database.prepare(`INSERT OR IGNORE INTO scheduled_steps
      (id, enrollment_id, workflow_id, workflow_version, hubspot_contact_id, step_id, template_key, template_hash, due_at, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
      .bind(id, input.enrollmentId, input.workflowId, input.workflowVersion, input.hubspotContactId, input.stepId,
        input.templateKey, input.templateHash, timestamp(input.dueAt, "dueAt"), input.now, input.now).run();
    const loaded = await this.getScheduledStep(id);
    if (loaded === undefined) throw new Error("scheduled step insert did not produce a readable row");
    return loaded;
  }

  async getScheduledStep(id: string): Promise<ScheduledStepRecord | undefined> {
    const row = await this.database.prepare("SELECT * FROM scheduled_steps WHERE id = ?").bind(safeId(id, "scheduledStepId")).first<Record<string, unknown>>();
    return row === null ? undefined : step(row);
  }

  async listDueSteps(now: number, limit: number): Promise<ScheduledStepRecord[]> {
    const result = await this.database.prepare(`SELECT candidate.* FROM scheduled_steps candidate
      WHERE candidate.status = 'pending' AND candidate.due_at <= ? AND (candidate.next_attempt_at IS NULL OR candidate.next_attempt_at <= ?)
      AND NOT EXISTS (SELECT 1 FROM scheduled_steps inflight WHERE inflight.workflow_id = candidate.workflow_id
        AND inflight.hubspot_contact_id = candidate.hubspot_contact_id AND inflight.status IN ('queued', 'sending'))
      ORDER BY candidate.due_at ASC, candidate.id ASC LIMIT ?`).bind(timestamp(now, "now"), now, positiveLimit(limit)).all<Record<string, unknown>>();
    return result.results.map(step);
  }

  async queuePendingStep(id: string, now: number): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'queued', queued_at = ?, next_attempt_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'pending' AND due_at <= ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`)
      .bind(now, now, safeId(id, "scheduledStepId"), now, now).run();
    return changes(result) === 1;
  }

  async releaseQueueClaim(id: string, now: number, retryAt: number, errorCode: string, errorMessage: string): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'pending', queued_at = NULL, next_attempt_at = ?,
      last_error_code = ?, last_error_message = ?, updated_at = ? WHERE id = ? AND status = 'queued'`)
      .bind(timestamp(retryAt, "retryAt"), safeId(errorCode, "errorCode"), redactErrorMessage(errorMessage), timestamp(now, "now"), safeId(id, "scheduledStepId")).run();
    return changes(result) === 1;
  }

  async claimQueuedStep(id: string, now: number): Promise<boolean> {
    const result = await this.database.prepare("UPDATE scheduled_steps SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'queued'")
      .bind(timestamp(now, "now"), safeId(id, "scheduledStepId")).run();
    return changes(result) === 1;
  }

  // A Queue delivery may need acknowledgement before the full runtime dependencies are safe to load.
  // Reconcile only the D1 row named by a validated opaque step id. Retryable safety blocks become
  // pending with bounded metadata; suspicious payloads and exhausted retries become explicit holds.
  async reconcileQueuedStepBeforeAcknowledgedDelivery(
    id: string,
    now: number,
    retryAt: number,
    reason: "queue_delivery_blocked_global_safety" | "queue_payload_suspicious_manual_review",
    mode: EarlyAcknowledgedDeliveryReconciliationMode,
  ): Promise<EarlyAcknowledgedDeliveryReconciliationOutcome> {
    const stepId = safeId(id, "scheduledStepId");
    const reconciledAt = timestamp(now, "now");
    const boundedRetryAt = timestamp(retryAt, "retryAt");
    if (mode === "retryable") {
      const released = await this.database.prepare(`UPDATE scheduled_steps SET status = 'pending', queued_at = NULL,
        attempt_count = attempt_count + 1, next_attempt_at = ?, last_error_code = ?,
        last_error_message = 'queue delivery acknowledged before runtime dependency loading; retry is gated by Cron safety checks', updated_at = ?
        WHERE id = ? AND status = 'queued' AND attempt_count + 1 < ?`)
        .bind(boundedRetryAt, safeId(reason, "reason"), reconciledAt, stepId, MAX_EARLY_ACKNOWLEDGED_DELIVERY_RETRIES).run();
      if (changes(released) === 1) {
        await this.appendEvent({ eventType: "queue_delivery_released_for_retry", metadata: { reason, scheduledStepId: stepId },
          now: reconciledAt, scheduledStepId: stepId, severity: "warn" });
        return "released-for-retry";
      }
    }

    const held = await this.database.prepare(`UPDATE scheduled_steps SET status = 'dead_lettered', queued_at = NULL,
      attempt_count = attempt_count + 1, next_attempt_at = NULL, last_error_code = ?,
      last_error_message = 'queue delivery requires explicit manual review before replay', updated_at = ?
      WHERE id = ? AND status = 'queued'`)
      .bind(safeId(reason, "reason"), reconciledAt, stepId).run();
    if (changes(held) === 1) {
      await this.appendEvent({ eventType: "queue_delivery_held", metadata: { reason, scheduledStepId: stepId },
        now: reconciledAt, scheduledStepId: stepId, severity: "error" });
      return "held-for-manual-review";
    }
    return "none";
  }

  async recoverSendingStepAfterRuntimeFailure(id: string, now: number): Promise<SendingStepRecoveryOutcome> {
    return this.recoverSendingStepAfterStoppedDelivery(id, now);
  }

  // A redelivery cannot prove the original worker stopped. Hold stale claims for manual review rather
  // than make them automatically sendable and risk concurrent provider touches.
  async recoverStaleSendingStep(id: string, now: number, staleBefore: number): Promise<SendingStepRecoveryOutcome> {
    const stepId = safeId(id, "scheduledStepId");
    const recoveredAt = timestamp(now, "now");
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'dead_lettered', attempt_count = attempt_count + 1,
      next_attempt_at = NULL, last_error_code = 'delivery_claim_stale_manual_review',
      last_error_message = 'stale delivery claim requires manual review', updated_at = ?
      WHERE id = ? AND status = 'sending' AND updated_at <= ?`)
      .bind(recoveredAt, stepId, timestamp(staleBefore, "staleBefore")).run();
    if (changes(result) !== 1) return "none";
    await this.appendEvent({ eventType: "delivery_claim_held", metadata: { reason: "delivery_claim_stale_manual_review", scheduledStepId: stepId },
      now: recoveredAt, scheduledStepId: stepId, severity: "error" });
    return "held-for-manual-review";
  }

  // This path is called only after the handler knows its own claimed delivery stopped. The append-only
  // attempted marker is the conservative provider boundary for deciding whether redelivery is safe.
  private async recoverSendingStepAfterStoppedDelivery(id: string, now: number): Promise<SendingStepRecoveryOutcome> {
    const stepId = safeId(id, "scheduledStepId");
    const recoveredAt = timestamp(now, "now");
    const currentAttemptMarker = "scheduled_steps.id || ':attempt:' || CAST(scheduled_steps.attempt_count + 1 AS TEXT) || ':attempted'";
    const beforeProvider = await this.database.prepare(`UPDATE scheduled_steps SET status = 'queued',
      last_error_code = 'delivery_runtime_failure_before_provider_touch',
      last_error_message = 'delivery runtime failure before provider touch; retrying queue delivery', updated_at = ?
      WHERE id = ? AND status = 'sending'
      AND NOT EXISTS (SELECT 1 FROM send_attempts WHERE scheduled_step_id = scheduled_steps.id AND id = ${currentAttemptMarker})`)
      .bind(recoveredAt, stepId).run();
    if (changes(beforeProvider) === 1) {
      await this.appendEvent({ eventType: "delivery_claim_requeued", metadata: { reason: "delivery_runtime_failure_before_provider_touch", scheduledStepId: stepId },
        now: recoveredAt, scheduledStepId: stepId, severity: "warn" });
      return "requeued-for-redelivery";
    }

    const afterProvider = await this.database.prepare(`UPDATE scheduled_steps SET status = 'dead_lettered', attempt_count = attempt_count + 1,
      next_attempt_at = NULL, last_error_code = 'delivery_runtime_failure_after_provider_boundary',
      last_error_message = 'delivery runtime failure after provider boundary; manual review required', updated_at = ?
      WHERE id = ? AND status = 'sending'
      AND EXISTS (SELECT 1 FROM send_attempts WHERE scheduled_step_id = scheduled_steps.id AND id = ${currentAttemptMarker})`)
      .bind(recoveredAt, stepId).run();
    if (changes(afterProvider) === 1) {
      await this.appendEvent({ eventType: "delivery_claim_held", metadata: { reason: "delivery_runtime_failure_after_provider_boundary", scheduledStepId: stepId },
        now: recoveredAt, scheduledStepId: stepId, severity: "error" });
      return "held-for-manual-review";
    }

    return "none";
  }

  async markStepSent(id: string, now: number): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'sent', sent_at = ?, attempt_count = attempt_count + 1,
      next_attempt_at = NULL, last_error_code = NULL, last_error_message = NULL, updated_at = ? WHERE id = ? AND status = 'sending'`)
      .bind(now, now, safeId(id, "scheduledStepId")).run();
    return changes(result) === 1;
  }

  async markStepSkipped(id: string, now: number, reason: string): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'skipped', skipped_at = ?, skip_reason = ?,
      next_attempt_at = NULL, updated_at = ? WHERE id = ? AND status IN ('pending', 'queued', 'sending')`)
      .bind(now, safeId(reason, "reason"), now, safeId(id, "scheduledStepId")).run();
    return changes(result) === 1;
  }

  async scheduleRetry(id: string, now: number, retryAt: number, errorCode: string, errorMessage: string): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'pending', queued_at = NULL, attempt_count = attempt_count + 1,
      next_attempt_at = ?, last_error_code = ?, last_error_message = ?, updated_at = ? WHERE id = ? AND status = 'sending'`)
      .bind(timestamp(retryAt, "retryAt"), safeId(errorCode, "errorCode"), redactErrorMessage(errorMessage), timestamp(now, "now"), safeId(id, "scheduledStepId")).run();
    return changes(result) === 1;
  }

  async deadLetterStep(id: string, now: number, errorCode: string, errorMessage: string): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'dead_lettered', attempt_count = attempt_count + 1,
      next_attempt_at = NULL, last_error_code = ?, last_error_message = ?, updated_at = ? WHERE id = ? AND status IN ('pending', 'queued', 'sending')`)
      .bind(safeId(errorCode, "errorCode"), redactErrorMessage(errorMessage), timestamp(now, "now"), safeId(id, "scheduledStepId")).run();
    return changes(result) === 1;
  }

  async replayDeadLetter(id: string, now: number): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'pending', queued_at = NULL, next_attempt_at = ?, updated_at = ?
      WHERE id = ? AND status = 'dead_lettered'`).bind(timestamp(now, "now"), now, safeId(id, "scheduledStepId")).run();
    return changes(result) === 1;
  }

  async hasSuccessfulSend(workflowId: string, hubspotContactId: string, stepId: string): Promise<boolean> {
    const row = await this.database.prepare(`SELECT 1 AS found FROM send_attempts WHERE workflow_id = ? AND hubspot_contact_id = ?
      AND step_id = ? AND status = 'sent' LIMIT 1`).bind(workflowId, hubspotContactId, stepId).first<Record<string, unknown>>();
    return row !== null;
  }

  async appendAttempt(input: AppendAttemptInput): Promise<void> {
    await this.database.prepare(`INSERT INTO send_attempts
      (id, scheduled_step_id, enrollment_id, workflow_id, workflow_version, hubspot_contact_id, step_id, sender,
       provider_message_id, template_key, template_hash, idempotency_key, status, error_code, error_message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(safeId(input.id, "sendAttemptId"), input.step.id, input.step.enrollmentId, input.step.workflowId, input.step.workflowVersion,
        input.step.hubspotContactId, input.step.stepId, CLOUDFLARE_EMAIL_SERVICE_SENDER, input.providerMessageId ?? null,
        input.step.templateKey, input.step.templateHash ?? "missing", input.idempotencyKey, input.status, input.errorCode ?? null,
        input.errorMessage === undefined ? null : redactErrorMessage(input.errorMessage), timestamp(input.now, "now")).run();
  }

  async appendEvent(input: AppendEventInput): Promise<void> {
    await this.database.prepare(`INSERT INTO workflow_events
      (id, workflow_id, workflow_version, hubspot_contact_id, enrollment_id, scheduled_step_id, event_type, severity, message, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(safeId(`event:${this.idFactory()}`, "eventId"), input.workflowId ?? null, input.workflowVersion ?? null,
        input.hubspotContactId ?? null, input.enrollmentId ?? null, input.scheduledStepId ?? null,
        safeId(input.eventType, "eventType"), input.severity, input.message === undefined ? null : redactErrorMessage(input.message),
        input.metadata === undefined ? null : toRedactedAuditJson(input.metadata), timestamp(input.now, "now")).run();
  }

  async exitEnrollment(id: string, now: number, reason: Exclude<EnrollmentExitReason, "sequence_completed">): Promise<boolean> {
    const result = await this.database.prepare("UPDATE enrollments SET status = 'exited', exited_at = ?, exit_reason = ?, updated_at = ? WHERE id = ? AND status = 'active'")
      .bind(now, reason, now, safeId(id, "enrollmentId")).run();
    return changes(result) === 1;
  }

  async cancelOpenSteps(enrollmentIdValue: string, now: number, reason: string): Promise<number> {
    const result = await this.database.prepare(`UPDATE scheduled_steps SET status = 'canceled', skipped_at = ?, skip_reason = ?, next_attempt_at = NULL, updated_at = ?
      WHERE enrollment_id = ? AND status IN ('pending', 'queued')`)
      .bind(now, safeId(reason, "reason"), now, safeId(enrollmentIdValue, "enrollmentId")).run();
    return changes(result);
  }

  async completeEnrollmentIfFinished(enrollmentIdValue: string, now: number): Promise<boolean> {
    const result = await this.database.prepare(`UPDATE enrollments SET status = 'completed', completed_at = ?, exit_reason = 'sequence_completed', updated_at = ?
      WHERE id = ? AND status = 'active' AND NOT EXISTS
      (SELECT 1 FROM scheduled_steps WHERE enrollment_id = ? AND status NOT IN ('sent', 'skipped', 'canceled', 'failed', 'dead_lettered'))`)
      .bind(now, now, safeId(enrollmentIdValue, "enrollmentId"), enrollmentIdValue).run();
    return changes(result) === 1;
  }
}
