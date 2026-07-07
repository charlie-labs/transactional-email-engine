import { describe, expect, test } from "bun:test";
import type { HubSpotContact } from "../src/hubspot/client";
import { BUNDLED_RUNTIME_ASSETS, type RuntimeAssetRegistry, type RuntimeWorkflowAsset } from "../src/runtime/assets";
import {
  processScheduledStepDelivery,
  runCronEvaluation,
  type CronDependencies,
  type DeliveryDependencies,
  type RuntimeEnvironment,
} from "../src/runtime/orchestrator";
import type {
  AppendAttemptInput,
  AppendEventInput,
  EnrollmentRecord,
  RuntimeRepository,
  ScheduledStepRecord,
  WorkflowVersionRecord,
} from "../src/runtime/repository";
import {
  APPROVED_AUTOMATIC_FOLLOWUP_STEPS,
  AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER,
  LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS,
} from "../src/runtime/safety";

const NOW = Date.parse("2026-07-10T00:00:00.000Z");
const FIRST_STEP_EARLY_CUTOFF = "2026-07-03T00:00:00.000Z";
const FIRST_STEP_LATE_CUTOFF = "2026-07-05T00:00:00.000Z";

function liveAssets(): RuntimeAssetRegistry {
  const bundled = BUNDLED_RUNTIME_ASSETS.getWorkflow("example-onboarding", 1)!;
  const workflow: RuntimeWorkflowAsset = {
    ...bundled,
    definition: {
      ...bundled.definition,
      safety: { ...bundled.definition.safety, dry_run: false },
    },
    dryRun: false,
  };
  return {
    getTemplate: (key) => BUNDLED_RUNTIME_ASSETS.getTemplate(key),
    getWorkflow: (id, version) => id === workflow.definition.id && (version === undefined || version === workflow.definition.version)
      ? workflow
      : undefined,
    listWorkflows: () => [workflow],
  };
}

function environment(overrides: Partial<RuntimeEnvironment> = {}): RuntimeEnvironment {
  return {
    AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: APPROVED_AUTOMATIC_FOLLOWUP_STEPS.join(","),
    EMAIL_FROM: "notifications@example.test",
    EMAIL_REPLY_TO: "reply@example.test",
    EVALUATION_BATCH_SIZE: "25",
    FIRST_STEP_ROLLOUT_CREATED_AFTER: FIRST_STEP_EARLY_CUTOFF,
    GLOBAL_DRY_RUN: "false",
    GLOBAL_SEND_ENABLED: "true",
    HUBSPOT_UNSUBSCRIBE_SCOPE: "global_email",
    RECIPIENT_ROLLOUT_MODE: "created-after",
    ROLLOUT_CREATED_AFTER: AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER,
    SEND_BATCH_SIZE: "5",
    ...overrides,
  };
}

function contact(createdate: string): HubSpotContact {
  return {
    archived: false,
    id: "contact-1",
    properties: {
      createdate,
      email: "person@example.test",
      hs_email_bad_address: "false",
      hs_email_bounce: "0",
      hs_email_hard_bounce_reason: null,
      hs_email_hard_bounce_reason_enum: null,
      hs_email_optout: "false",
      setup_completed_at: null,
    },
  };
}

function scheduledStep(status: ScheduledStepRecord["status"] = "pending"): ScheduledStepRecord {
  const template = BUNDLED_RUNTIME_ASSETS.getTemplate("example-onboarding-after-24h")!;
  return {
    attemptCount: 0,
    dueAt: NOW - 1,
    enrollmentId: "enrollment-1",
    hubspotContactId: "contact-1",
    id: "scheduled-step-1",
    lastErrorCode: null,
    lastErrorMessage: null,
    nextAttemptAt: null,
    queuedAt: status === "queued" || status === "sending" ? NOW - 1 : null,
    sentAt: null,
    skippedAt: null,
    skipReason: null,
    status,
    stepId: "after-24h",
    templateHash: template.templateHash,
    templateKey: template.bundle.key,
    updatedAt: NOW - 1,
    workflowId: "example-onboarding",
    workflowVersion: 1,
  };
}

function repositoryFixture(assets: RuntimeAssetRegistry) {
  let step = scheduledStep();
  const events: AppendEventInput[] = [];
  const attempts: AppendAttemptInput[] = [];
  const workflow = assets.getWorkflow(step.workflowId, step.workflowVersion)!;
  const enrollment: EnrollmentRecord = {
    anchorAt: NOW - 86_400_000,
    anchorField: "createdate",
    completedAt: null,
    exitReason: null,
    exitedAt: null,
    hubspotContactId: step.hubspotContactId,
    id: step.enrollmentId,
    status: "active",
    updatedAt: NOW - 1,
    workflowId: step.workflowId,
    workflowVersion: step.workflowVersion,
  };
  const workflowRow: WorkflowVersionRecord = {
    definitionHash: workflow.definitionHash,
    enabled: true,
    version: workflow.definition.version,
    workflowId: workflow.definition.id,
  };
  const repository: RuntimeRepository = {
    appendAttempt: async (input) => { attempts.push(input); },
    appendEvent: async (input) => { events.push(input); },
    cancelOpenSteps: async () => 0,
    claimQueuedStep: async (id, now) => {
      if (step.id !== id || step.status !== "queued") return false;
      step = { ...step, status: "sending", updatedAt: now };
      return true;
    },
    completeEnrollmentIfFinished: async () => true,
    createOrLoadEnrollment: async () => enrollment,
    createScheduledStep: async () => step,
    deadLetterStep: async () => true,
    exitEnrollment: async () => true,
    getEnrollment: async () => enrollment,
    getEnrollmentForContact: async () => undefined,
    getScanCursor: async () => undefined,
    getScheduledStep: async (id) => id === step.id ? step : undefined,
    getWorkflowVersion: async () => workflowRow,
    hasSuccessfulSend: async () => false,
    listDueSteps: async () => step.status === "pending" ? [step] : [],
    markStepSent: async () => true,
    markStepSkipped: async (id, now, reason) => {
      if (id !== step.id) return false;
      step = { ...step, skipReason: reason, skippedAt: now, status: "skipped", updatedAt: now };
      return true;
    },
    queuePendingStep: async (id, now) => {
      if (id !== step.id || step.status !== "pending") return false;
      step = { ...step, queuedAt: now, status: "queued", updatedAt: now };
      return true;
    },
    reconcileQueuedStepBeforeAcknowledgedDelivery: async () => "none",
    recoverSendingStepAfterRuntimeFailure: async () => "none",
    recoverStaleSendingStep: async () => "none",
    releaseQueueClaim: async () => true,
    replayDeadLetter: async () => false,
    scheduleRetry: async () => true,
    setScanCursor: async () => undefined,
    syncWorkflowVersion: async () => undefined,
    touchEnrollmentEvaluation: async () => undefined,
  };
  return { attempts, events, getStep: () => step, repository };
}

function dependencies(createdate: string, env: RuntimeEnvironment) {
  const assets = liveAssets();
  const state = repositoryFixture(assets);
  const queuedPayloads: unknown[] = [];
  let contactReads = 0;
  let consentChecks = 0;
  let sends = 0;
  const contacts = {
    checkConsent: async () => { consentChecks += 1; return { canSend: true, outcome: "allowed" as const, reason: "allowed" as const }; },
    getContactById: async () => { contactReads += 1; return contact(createdate); },
    listContactsPage: async () => ({ contacts: [] }),
  };
  const cron: CronDependencies = {
    assets,
    contacts,
    environment: env,
    queue: { send: async (payload) => { queuedPayloads.push(payload); } },
    repository: state.repository,
  };
  const delivery: DeliveryDependencies = {
    assets,
    contacts,
    environment: env,
    repository: state.repository,
    sender: { send: async () => { sends += 1; throw new Error("sender must not be reached in safety tests"); } },
    templateContext: { build: async () => ({}) },
  };
  return {
    cron,
    delivery,
    getConsentChecks: () => consentChecks,
    getContactReads: () => contactReads,
    getSends: () => sends,
    queuedPayloads,
    resetContactReads: () => { contactReads = 0; },
    state,
  };
}

describe("runtime orchestration step authorization", () => {
  test("does not queue an unauthorized due step", async () => {
    const env = environment({
      AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS.join(","),
      FIRST_STEP_ROLLOUT_CREATED_AFTER: undefined,
    });
    const fixture = dependencies("2026-07-06T00:00:00.000Z", env);

    const result = await runCronEvaluation(fixture.cron, new Date(NOW));

    expect(result.queued).toBe(0);
    expect(fixture.queuedPayloads).toHaveLength(0);
    expect(fixture.getContactReads()).toBe(0);
    expect(fixture.state.getStep()).toMatchObject({ skipReason: "workflow_step_not_allowlisted", status: "skipped" });
  });

  test("re-checks an allowlist change after claim before contact or sender work", async () => {
    const env = environment();
    const fixture = dependencies("2026-07-04T00:00:00.000Z", env);
    expect((await runCronEvaluation(fixture.cron, new Date(NOW))).queued).toBe(1);
    fixture.resetContactReads();
    env.AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST = LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS.join(",");
    env.FIRST_STEP_ROLLOUT_CREATED_AFTER = undefined;

    const result = await processScheduledStepDelivery(fixture.queuedPayloads[0], fixture.delivery, new Date(NOW + 1));

    expect(result).toMatchObject({ outcome: "skipped", reason: "workflow_step_not_allowlisted" });
    expect(fixture.getContactReads()).toBe(0);
    expect(fixture.getConsentChecks()).toBe(0);
    expect(fixture.getSends()).toBe(0);
  });
});

describe("runtime orchestration per-step rollout", () => {
  test("does not queue a first-step recipient between the broad and first-step cutoffs", async () => {
    const fixture = dependencies("2026-07-02T12:00:00.000Z", environment());

    const result = await runCronEvaluation(fixture.cron, new Date(NOW));

    expect(result.queued).toBe(0);
    expect(fixture.queuedPayloads).toHaveLength(0);
    expect(fixture.state.getStep()).toMatchObject({ skipReason: "recipient_before_or_at_rollout_cutoff", status: "skipped" });
  });

  test("re-checks a stricter first-step cutoff after enqueue and before send", async () => {
    const env = environment();
    const fixture = dependencies("2026-07-04T00:00:00.000Z", env);
    expect((await runCronEvaluation(fixture.cron, new Date(NOW))).queued).toBe(1);
    env.FIRST_STEP_ROLLOUT_CREATED_AFTER = FIRST_STEP_LATE_CUTOFF;

    const result = await processScheduledStepDelivery(fixture.queuedPayloads[0], fixture.delivery, new Date(NOW + 1));

    expect(result).toMatchObject({ outcome: "skipped", reason: "recipient_before_or_at_rollout_cutoff" });
    expect(fixture.getConsentChecks()).toBe(0);
    expect(fixture.getSends()).toBe(0);
  });
});
