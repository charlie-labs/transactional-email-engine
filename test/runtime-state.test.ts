import { describe, expect, test } from "bun:test";
import {
  beginSendDelivery,
  buildSendIdempotencyKey,
  cancelOpenStepsForEnrollment,
  completeEnrollment,
  deadLetterStep,
  exitEnrollment,
  queueDueStep,
  recordSuccessfulSend,
  redactErrorMessage,
  scheduleRetry,
  skipStep,
  toRedactedAuditJson,
  type EnrollmentState,
  type ScheduledStepState,
} from "../src/db/runtime-state";

const NOW = Date.UTC(2026, 5, 2, 18, 30, 0);

function step(overrides: Partial<ScheduledStepState> = {}): ScheduledStepState {
  return {
    id: "step-row-1",
    status: "pending",
    dueAt: NOW - 1,
    queuedAt: null,
    sentAt: null,
    skippedAt: null,
    skipReason: null,
    attemptCount: 0,
    nextAttemptAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    updatedAt: NOW - 10,
    ...overrides,
  };
}

function enrollment(overrides: Partial<EnrollmentState> = {}): EnrollmentState {
  return {
    id: "enrollment-1",
    status: "active",
    exitedAt: null,
    completedAt: null,
    exitReason: null,
    updatedAt: NOW - 10,
    ...overrides,
  };
}

describe("fail-closed scheduled-step transitions", () => {
  test("makes duplicate cron queue decisions idempotent", () => {
    const firstQueue = queueDueStep(step(), NOW);
    expect(firstQueue.outcome).toBe("transitioned");
    expect(firstQueue.value.status).toBe("queued");

    expect(queueDueStep(firstQueue.value, NOW + 1)).toEqual({
      outcome: "ignored",
      reason: "already-in-flight",
      value: firstQueue.value,
    });
  });

  test("makes duplicate queue delivery fail closed before a send", () => {
    const queued = queueDueStep(step(), NOW).value;
    const firstDelivery = beginSendDelivery(queued, NOW + 1);
    expect(firstDelivery.outcome).toBe("transitioned");
    expect(firstDelivery.value.status).toBe("sending");

    expect(beginSendDelivery(firstDelivery.value, NOW + 2)).toEqual({
      outcome: "ignored",
      reason: "already-sending",
      value: firstDelivery.value,
    });
  });

  test("models bounded retry then sent state", () => {
    const sending = beginSendDelivery(queueDueStep(step(), NOW).value, NOW + 1).value;
    const retry = scheduleRetry(
      sending,
      NOW + 2,
      NOW + 60_000,
      "provider_timeout",
      "provider timeout for person@example.com at https://example.test/reset?token=secret",
    );
    expect(retry).toMatchObject({
      status: "pending",
      attemptCount: 1,
      nextAttemptAt: NOW + 60_000,
      lastErrorCode: "provider_timeout",
    });
    expect(retry.lastErrorMessage).toBe(
      "provider timeout for [REDACTED_EMAIL] at [REDACTED_URL]",
    );
    expect(queueDueStep(retry, NOW + 59_999)).toMatchObject({ outcome: "ignored", reason: "not-due" });

    const requeued = queueDueStep(retry, NOW + 60_000).value;
    const resent = beginSendDelivery(requeued, NOW + 60_001).value;
    expect(recordSuccessfulSend(resent, NOW + 60_002)).toMatchObject({
      status: "sent",
      attemptCount: 2,
      sentAt: NOW + 60_002,
    });
  });

  test("models terminal skipped and dead-letter states", () => {
    expect(skipStep(step(), NOW, "consent_missing")).toMatchObject({
      status: "skipped",
      skipReason: "consent_missing",
      skippedAt: NOW,
    });
    expect(deadLetterStep(step({ status: "queued" }), NOW, "retry_exhausted", "fatal")).toMatchObject({
      status: "dead_lettered",
      attemptCount: 1,
      lastErrorCode: "retry_exhausted",
    });
  });
});

describe("enrollment transitions", () => {
  test("models exits and cancels remaining open steps", () => {
    expect(exitEnrollment(enrollment(), NOW, "match_became_false")).toMatchObject({
      outcome: "transitioned",
      value: { status: "exited", exitedAt: NOW, exitReason: "match_became_false" },
    });
    expect(
      cancelOpenStepsForEnrollment(
        [step(), step({ id: "queued", status: "queued" }), step({ id: "sent", status: "sent" })],
        NOW,
        "enrollment_exited",
      ).map(({ id, status }) => ({ id, status })),
    ).toEqual([
      { id: "step-row-1", status: "canceled" },
      { id: "queued", status: "canceled" },
      { id: "sent", status: "sent" },
    ]);
  });

  test("models sequence completion as an idempotent terminal state", () => {
    const completed = completeEnrollment(enrollment(), NOW);
    expect(completed).toMatchObject({
      outcome: "transitioned",
      value: { status: "completed", completedAt: NOW, exitReason: "sequence_completed" },
    });
    expect(completeEnrollment(completed.value, NOW + 1)).toMatchObject({
      outcome: "ignored",
      reason: "already-completed",
    });
  });
});

describe("audit minimization", () => {
  test("builds stable contact-workflow-step idempotency keys", () => {
    expect(
      buildSendIdempotencyKey({
        hubspotContactId: "contact-1",
        workflowId: "welcome",
        stepId: "after-48h",
      }),
    ).toBe("contact-1:welcome:after-48h");
  });

  test("redacts PII, links, bodies, and secret-like metadata before audit retention", () => {
    expect(
      JSON.parse(
        toRedactedAuditJson({
          hubspotContactId: "contact-1",
          recipientEmail: "person@example.com",
          recipientEmailHash: "sha256:safe",
          resetUrl: "https://example.test/reset?token=secret",
          note: "email person@example.com via https://example.test/path",
          html: "<p>private body</p>",
        }),
      ),
    ).toEqual({
      hubspotContactId: "contact-1",
      recipientEmail: "[REDACTED]",
      recipientEmailHash: "sha256:safe",
      resetUrl: "[REDACTED]",
      note: "email [REDACTED_EMAIL] via [REDACTED_URL]",
      html: "[REDACTED]",
    });
    expect(redactErrorMessage("failed for person@example.com")).toBe("failed for [REDACTED_EMAIL]");
  });
});
