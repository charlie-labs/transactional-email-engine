import type { EnrollmentExitReason, EnrollmentStatus, ScheduledStepStatus } from "./schema";

const TERMINAL_STEP_STATUSES = new Set<ScheduledStepStatus>([
  "sent",
  "skipped",
  "canceled",
  "failed",
  "dead_lettered",
]);
const SENSITIVE_METADATA_KEY =
  /(authorization|cookie|credential|email|html|message_body|password|phone|recipient|reset|secret|subject|template_data|text|token|url)/i;
const SAFE_HASH_KEY = /hash$/i;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const URL_PATTERN = /https?:\/\/[^\s"']+/gi;
const MAX_AUDIT_STRING_LENGTH = 512;
const MAX_AUDIT_JSON_LENGTH = 4_096;
const MAX_OBJECT_KEYS = 50;
const MAX_ARRAY_ITEMS = 20;
const MAX_DEPTH = 4;

export type RedactedJsonValue =
  | boolean
  | number
  | string
  | null
  | RedactedJsonValue[]
  | { [key: string]: RedactedJsonValue };

export interface ScheduledStepState {
  id: string;
  status: ScheduledStepStatus;
  dueAt: number;
  queuedAt: number | null;
  sentAt: number | null;
  skippedAt: number | null;
  skipReason: string | null;
  attemptCount: number;
  nextAttemptAt: number | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  updatedAt: number;
}

export interface EnrollmentState {
  id: string;
  status: EnrollmentStatus;
  exitedAt: number | null;
  completedAt: number | null;
  exitReason: EnrollmentExitReason | null;
  updatedAt: number;
}

export type TransitionResult<T> =
  | { outcome: "transitioned"; value: T }
  | { outcome: "ignored"; reason: string; value: T };

export class InvalidRuntimeTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRuntimeTransitionError";
  }
}

function assertTimestamp(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative Unix epoch millisecond integer`);
  }
}

function assertReasonCode(value: string, field: string): string {
  if (!/^[a-z0-9][a-z0-9_.-]{0,127}$/.test(value)) {
    throw new Error(`${field} must be a compact lowercase reason code`);
  }

  return value;
}

function ignored<T>(value: T, reason: string): TransitionResult<T> {
  return { outcome: "ignored", reason, value };
}

function transitioned<T>(value: T): TransitionResult<T> {
  return { outcome: "transitioned", value };
}

function transitionStep(
  step: ScheduledStepState,
  allowed: ScheduledStepStatus[],
  status: ScheduledStepStatus,
  now: number,
  patch: Partial<ScheduledStepState> = {},
): ScheduledStepState {
  assertTimestamp(now, "now");
  if (!allowed.includes(step.status)) {
    throw new InvalidRuntimeTransitionError(`scheduled step ${step.id}: cannot transition ${step.status} -> ${status}`);
  }

  return { ...step, ...patch, status, updatedAt: now };
}

function transitionEnrollment(
  enrollment: EnrollmentState,
  status: EnrollmentStatus,
  now: number,
  patch: Partial<EnrollmentState>,
): EnrollmentState {
  assertTimestamp(now, "now");
  if (enrollment.status !== "active") {
    throw new InvalidRuntimeTransitionError(
      `enrollment ${enrollment.id}: cannot transition ${enrollment.status} -> ${status}`,
    );
  }

  return { ...enrollment, ...patch, status, updatedAt: now };
}

export function isTerminalStepStatus(status: ScheduledStepStatus): boolean {
  return TERMINAL_STEP_STATUSES.has(status);
}

/**
 * Cron-safe queue decision. Repeated cron scans become no-ops once the same stable step is queued.
 */
export function queueDueStep(step: ScheduledStepState, now: number): TransitionResult<ScheduledStepState> {
  assertTimestamp(now, "now");

  if (isTerminalStepStatus(step.status)) {
    return ignored(step, "terminal-step");
  }

  if (step.status === "queued" || step.status === "sending") {
    return ignored(step, "already-in-flight");
  }

  if (step.status !== "pending") {
    throw new InvalidRuntimeTransitionError(`scheduled step ${step.id}: cannot queue status ${step.status}`);
  }

  const eligibleAt = Math.max(step.dueAt, step.nextAttemptAt ?? 0);
  if (eligibleAt > now) {
    return ignored(step, "not-due");
  }

  return transitioned(
    transitionStep(step, ["pending"], "queued", now, {
      queuedAt: now,
      nextAttemptAt: null,
    }),
  );
}

/**
 * Queue-delivery-safe send claim. Duplicate deliveries fail closed while a prior claim is active or terminal.
 */
export function beginSendDelivery(
  step: ScheduledStepState,
  now: number,
): TransitionResult<ScheduledStepState> {
  assertTimestamp(now, "now");

  if (step.status === "sending") {
    return ignored(step, "already-sending");
  }

  if (isTerminalStepStatus(step.status)) {
    return ignored(step, "terminal-step");
  }

  if (step.status !== "queued") {
    return ignored(step, "not-queued");
  }

  return transitioned(transitionStep(step, ["queued"], "sending", now));
}

export function recordSuccessfulSend(step: ScheduledStepState, now: number): ScheduledStepState {
  return transitionStep(step, ["sending"], "sent", now, {
    attemptCount: step.attemptCount + 1,
    lastErrorCode: null,
    lastErrorMessage: null,
    nextAttemptAt: null,
    sentAt: now,
  });
}

export function scheduleRetry(
  step: ScheduledStepState,
  now: number,
  retryAt: number,
  errorCode: string,
  errorMessage: string,
): ScheduledStepState {
  assertTimestamp(retryAt, "retryAt");
  if (retryAt <= now) {
    throw new Error("retryAt must be later than now");
  }

  return transitionStep(step, ["queued", "sending"], "pending", now, {
    attemptCount: step.attemptCount + 1,
    lastErrorCode: assertReasonCode(errorCode, "errorCode"),
    lastErrorMessage: redactErrorMessage(errorMessage),
    nextAttemptAt: retryAt,
    queuedAt: null,
  });
}

export function skipStep(
  step: ScheduledStepState,
  now: number,
  reason: string,
): ScheduledStepState {
  return transitionStep(step, ["pending", "queued", "sending"], "skipped", now, {
    skipReason: assertReasonCode(reason, "skipReason"),
    skippedAt: now,
    nextAttemptAt: null,
  });
}

export function cancelStep(
  step: ScheduledStepState,
  now: number,
  reason: string,
): ScheduledStepState {
  return transitionStep(step, ["pending", "queued"], "canceled", now, {
    skipReason: assertReasonCode(reason, "skipReason"),
    skippedAt: now,
    nextAttemptAt: null,
  });
}

export function deadLetterStep(
  step: ScheduledStepState,
  now: number,
  errorCode: string,
  errorMessage: string,
): ScheduledStepState {
  return transitionStep(step, ["pending", "queued", "sending"], "dead_lettered", now, {
    attemptCount: step.attemptCount + 1,
    lastErrorCode: assertReasonCode(errorCode, "errorCode"),
    lastErrorMessage: redactErrorMessage(errorMessage),
    nextAttemptAt: null,
  });
}

export function exitEnrollment(
  enrollment: EnrollmentState,
  now: number,
  reason: Exclude<EnrollmentExitReason, "sequence_completed">,
): TransitionResult<EnrollmentState> {
  if (enrollment.status === "exited") {
    return ignored(enrollment, "already-exited");
  }

  if (enrollment.status !== "active") {
    return ignored(enrollment, "terminal-enrollment");
  }

  return transitioned(
    transitionEnrollment(enrollment, "exited", now, {
      exitReason: reason,
      exitedAt: now,
    }),
  );
}

export function completeEnrollment(
  enrollment: EnrollmentState,
  now: number,
): TransitionResult<EnrollmentState> {
  if (enrollment.status === "completed") {
    return ignored(enrollment, "already-completed");
  }

  if (enrollment.status !== "active") {
    return ignored(enrollment, "terminal-enrollment");
  }

  return transitioned(
    transitionEnrollment(enrollment, "completed", now, {
      completedAt: now,
      exitReason: "sequence_completed",
    }),
  );
}

export function cancelOpenStepsForEnrollment(
  steps: ScheduledStepState[],
  now: number,
  reason: string,
): ScheduledStepState[] {
  return steps.map((step) => {
    if (step.status === "pending" || step.status === "queued") {
      return cancelStep(step, now, reason);
    }

    return step;
  });
}

export function buildSendIdempotencyKey(input: {
  hubspotContactId: string;
  stepId: string;
  workflowId: string;
}): string {
  for (const [field, value] of Object.entries(input)) {
    if (!value || value.length > 200) {
      throw new Error(`${field} must be a non-empty stable identifier of at most 200 characters`);
    }
  }

  return [input.hubspotContactId, input.workflowId, input.stepId].map(encodeURIComponent).join(":");
}

export function redactErrorMessage(value: string): string {
  return redactAuditString(value).slice(0, MAX_AUDIT_STRING_LENGTH);
}

export function redactAuditMetadata(value: unknown): RedactedJsonValue {
  return redactAuditValue(value, undefined, 0);
}

export function toRedactedAuditJson(value: unknown): string {
  const serialized = JSON.stringify(redactAuditMetadata(value));
  if (serialized.length <= MAX_AUDIT_JSON_LENGTH) {
    return serialized;
  }

  return JSON.stringify({ reason: "metadata-too-large", redacted: true });
}

function redactAuditValue(value: unknown, key: string | undefined, depth: number): RedactedJsonValue {
  if (key && SENSITIVE_METADATA_KEY.test(key) && !SAFE_HASH_KEY.test(key)) {
    return "[REDACTED]";
  }

  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value;
  }

  if (typeof value === "string") {
    return redactAuditString(value);
  }

  if (depth >= MAX_DEPTH) {
    return "[REDACTED_DEPTH_LIMIT]";
  }

  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => redactAuditValue(item, undefined, depth + 1));
  }

  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, MAX_OBJECT_KEYS)
        .map(([nestedKey, nestedValue]) => [
          nestedKey,
          redactAuditValue(nestedValue, nestedKey, depth + 1),
        ]),
    );
  }

  return "[REDACTED_UNSUPPORTED_VALUE]";
}

function redactAuditString(value: string): string {
  return value
    .replace(EMAIL_PATTERN, "[REDACTED_EMAIL]")
    .replace(URL_PATTERN, "[REDACTED_URL]")
    .slice(0, MAX_AUDIT_STRING_LENGTH);
}
