import type { CloudflareEmailPreSendGate, NormalizedTransactionalEmail, SafeCloudflareEmailResult } from "../email/cloudflare-sender";
import { EXPLICIT_RUNTIME_SEND_AUTHORIZATION } from "../email/cloudflare-sender";
import type { HubSpotConsentCheckOptions, HubSpotConsentDecision } from "../hubspot/consent";
import {
  assertHubSpotSubscriptionId,
  loadHubSpotUnsubscribePolicy,
  requiredSelectedSubscriptionContactProperties,
  requiredSuppressionOnlyContactProperties,
  type HubSpotUnsubscribePolicy,
} from "../hubspot/config";
import type { HubSpotContact, HubSpotContactPage } from "../hubspot/client";
import { buildSendIdempotencyKey } from "../db/runtime-state";
import { evaluateMatch } from "../workflows/evaluator";
import { renderTemplatePreview } from "../workflows/templates";
import { buildRecipientUnsubscribeUrl } from "../unsubscribe/tokens";
import type { RuntimeAssetRegistry, RuntimeWorkflowAsset } from "./assets";
import type { EnrollmentRecord, RuntimeRepository, ScheduledStepRecord } from "./repository";
import {
  evaluateAutomaticRuntimeSafety,
  evaluateRecipientRollout,
  evaluateWorkflowStepAllowlist,
  parseRuntimeSafetyConfig,
  rolloutConfigForStep,
  type RuntimeSafetyConfig,
  type RuntimeSafetyBlockedReason,
} from "./safety";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/;
const STRICT_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const DEFAULT_MAX_PAGES = 2;
const DEFAULT_MAX_ATTEMPTS = 3;
const BASE_RETRY_MILLISECONDS = 60_000;
const MAX_RETRY_MILLISECONDS = 60 * 60_000;
const DELIVERY_CLAIM_STALE_MILLISECONDS = 5 * 60_000;

export interface ScheduledStepQueuePayload {
  kind: "scheduled-step";
  scheduledStepId: string;
  version: 1;
}

export class ScheduledStepClaimedDeliveryError extends Error {
  constructor(readonly scheduledStepId: string) {
    super("scheduled step delivery failed after this invocation claimed it");
    this.name = "ScheduledStepClaimedDeliveryError";
  }
}

export class ScheduledStepDeliveryInFlightError extends Error {
  constructor(readonly scheduledStepId: string) {
    super("scheduled step delivery claim is still active");
    this.name = "ScheduledStepDeliveryInFlightError";
  }
}

export interface RuntimeQueue {
  send(payload: ScheduledStepQueuePayload): Promise<void>;
}

export interface RuntimeContactClient {
  checkConsent(options: HubSpotConsentCheckOptions): Promise<HubSpotConsentDecision>;
  getContactById(contactId: string, properties: readonly string[]): Promise<HubSpotContact>;
  listContactsPage(properties: readonly string[], after?: string, limit?: number): Promise<HubSpotContactPage>;
}

export interface RuntimeEnvironment {
  AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST?: string;
  EMAIL_FROM: string;
  EMAIL_REPLY_TO: string;
  EVALUATION_BATCH_SIZE: string;
  FIRST_STEP_ROLLOUT_CREATED_AFTER?: string;
  GLOBAL_DRY_RUN: string;
  GLOBAL_SEND_ENABLED: string;
  HUBSPOT_SUBSCRIPTION_ID?: string;
  HUBSPOT_UNSUBSCRIBE_SCOPE?: string;
  HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID?: string;
  RECIPIENT_ALLOWLIST?: string;
  RECIPIENT_ROLLOUT_MODE?: string;
  ROLLOUT_CREATED_AFTER?: string;
  SEND_BATCH_SIZE: string;
  UNSUBSCRIBE_BASE_URL?: string;
  UNSUBSCRIBE_TOKEN_SECRET?: string;
}

export interface RuntimeSender {
  send(email: NormalizedTransactionalEmail, gate: CloudflareEmailPreSendGate): Promise<RuntimeSendResult>;
}

export type RuntimeSendResult = SafeCloudflareEmailResult | {
  category: "safe-transient";
  errorCode: string;
  retryDecision: "retry";
  summary: string;
};

export interface TemplateContextProvider {
  build(contact: HubSpotContact, step: ScheduledStepRecord): Promise<Readonly<Record<string, unknown>>>;
}

export interface CronDependencies {
  assets: RuntimeAssetRegistry;
  contacts: RuntimeContactClient;
  environment: RuntimeEnvironment;
  queue: RuntimeQueue;
  repository: RuntimeRepository;
}

export interface DeliveryDependencies {
  assets: RuntimeAssetRegistry;
  contacts: RuntimeContactClient;
  environment: RuntimeEnvironment;
  repository: RuntimeRepository;
  sender: RuntimeSender;
  templateContext: TemplateContextProvider;
}

export interface CronResult {
  blockedReasons: string[];
  contactsEvaluated: number;
  enrollmentsCreatedOrLoaded: number;
  pagesScanned: number;
  queued: number;
  queueFailures: number;
  workflowsScanned: number;
  outcome: "blocked" | "completed";
}

export interface DeliveryResult {
  outcome: "dead-lettered" | "ignored" | "retry-scheduled" | "sent" | "skipped";
  reason: string;
  scheduledStepId: string;
}

function safeId(value: string, label: string): string {
  if (!SAFE_ID.test(value)) throw new Error(`${label} must be a safe opaque identifier`);
  return value;
}

function nowMilliseconds(now: Date): number {
  const value = now.getTime();
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("now must be a valid non-negative timestamp");
  return value;
}

function positiveBound(value: number | undefined, fallback: number, maximum: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result <= 0 || result > maximum) throw new Error(`${label} must be between 1 and ${maximum}`);
  return result;
}

function parseAnchor(value: string | null | undefined): number | undefined {
  if (value === undefined || value === null || !STRICT_UTC_TIMESTAMP.test(value)) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds)) return undefined;
  const canonical = new Date(milliseconds).toISOString();
  return canonical === value || canonical.replace(".000Z", "Z") === value ? milliseconds : undefined;
}

function safetySkipReason(reason: RuntimeSafetyBlockedReason | undefined): string {
  return reason?.replaceAll("-", "_") ?? "runtime_safety_blocked";
}

function selectedSubscriptionIdForWorkflow(
  definition: RuntimeWorkflowAsset["definition"],
  environment: RuntimeEnvironment,
): string | undefined {
  if (definition.consent.mode !== "selected_subscription") return undefined;
  const value = environment.HUBSPOT_SUBSCRIPTION_ID;
  if (value === undefined || value.trim() === "") return undefined;
  try { return assertHubSpotSubscriptionId(value); }
  catch { return undefined; }
}

export function resolveWorkflowUnsubscribePolicy(
  definition: RuntimeWorkflowAsset["definition"],
  environment: RuntimeEnvironment,
): HubSpotUnsubscribePolicy | undefined {
  if (
    definition.unsubscribe.source !== "hubspot" ||
    definition.unsubscribe.scope_env !== "HUBSPOT_UNSUBSCRIBE_SCOPE" ||
    definition.unsubscribe.subscription_id_env !== "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID"
  ) {
    return undefined;
  }
  try {
    return loadHubSpotUnsubscribePolicy(environment);
  } catch {
    return undefined;
  }
}

function requiredContactPropertiesForWorkflow(
  definition: RuntimeWorkflowAsset["definition"],
  environment: RuntimeEnvironment,
): string[] | undefined {
  if (definition.consent.mode === "suppression_only") {
    return requiredSuppressionOnlyContactProperties(definition.hubspot.required_properties);
  }
  const subscriptionId = selectedSubscriptionIdForWorkflow(definition, environment);
  return subscriptionId === undefined
    ? undefined
    : requiredSelectedSubscriptionContactProperties(subscriptionId, definition.hubspot.required_properties);
}

function consentOptionsForWorkflow(
  definition: RuntimeWorkflowAsset["definition"],
  environment: RuntimeEnvironment,
  input: Pick<HubSpotConsentCheckOptions, "contactId" | "rolloutCreatedAfter">,
): HubSpotConsentCheckOptions | undefined {
  if (definition.consent.mode === "suppression_only") {
    return { ...input, mode: "suppression_only", workflowProperties: definition.hubspot.required_properties };
  }
  const subscriptionId = selectedSubscriptionIdForWorkflow(definition, environment);
  return subscriptionId === undefined
    ? undefined
    : { ...input, mode: "selected_subscription", subscriptionId, workflowProperties: definition.hubspot.required_properties };
}


function queuePayload(scheduledStepId: string): ScheduledStepQueuePayload {
  return { kind: "scheduled-step", scheduledStepId: safeId(scheduledStepId, "scheduledStepId"), version: 1 };
}

export function recoverScheduledStepIdFromQueuePayload(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const scheduledStepId = (value as Record<string, unknown>).scheduledStepId;
  return typeof scheduledStepId === "string" && SAFE_ID.test(scheduledStepId) ? scheduledStepId : undefined;
}

export function validateScheduledStepQueuePayload(value: unknown): ScheduledStepQueuePayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("queue payload must be an object");
  const payload = value as Record<string, unknown>;
  const keys = Object.keys(payload).sort();
  if (keys.join(",") !== "kind,scheduledStepId,version" || payload.kind !== "scheduled-step" || payload.version !== 1 || typeof payload.scheduledStepId !== "string") {
    throw new Error("queue payload must contain only kind, version, and a safe scheduledStepId");
  }
  return queuePayload(payload.scheduledStepId);
}

export function retryDelayMilliseconds(attemptCount: number): number {
  if (!Number.isSafeInteger(attemptCount) || attemptCount < 0) throw new Error("attemptCount must be a non-negative safe integer");
  return Math.min(BASE_RETRY_MILLISECONDS * (2 ** attemptCount), MAX_RETRY_MILLISECONDS);
}

async function safeEvent(repository: RuntimeRepository, input: Parameters<RuntimeRepository["appendEvent"]>[0]): Promise<void> {
  await repository.appendEvent(input);
}

async function exitIfActive(repository: RuntimeRepository, enrollment: EnrollmentRecord | undefined, now: number): Promise<void> {
  if (enrollment?.status !== "active") return;
  if (await repository.exitEnrollment(enrollment.id, now, "match_became_false")) {
    await repository.cancelOpenSteps(enrollment.id, now, "enrollment_exited");
    await safeEvent(repository, { enrollmentId: enrollment.id, eventType: "enrollment_exited", hubspotContactId: enrollment.hubspotContactId,
      metadata: { reason: "match_became_false" }, now, severity: "info", workflowId: enrollment.workflowId, workflowVersion: enrollment.workflowVersion });
  }
}

async function evaluateContact(
  deps: CronDependencies,
  asset: RuntimeWorkflowAsset,
  contact: HubSpotContact,
  config: RuntimeSafetyConfig,
  cronRunId: string,
  now: number,
): Promise<boolean> {
  safeId(contact.id, "hubspotContactId");
  const definition = asset.definition;
  const existing = await deps.repository.getEnrollmentForContact(definition.id, contact.id);
  if (contact.archived) {
    await exitIfActive(deps.repository, existing, now);
    return false;
  }
  const rollout = evaluateRecipientRollout(contact.properties.email, contact.properties.createdate, config);
  if (!rollout.authorized) {
    await safeEvent(deps.repository, { eventType: "contact_rollout_blocked", hubspotContactId: contact.id,
      metadata: { correlationId: cronRunId, reasons: rollout.reasons }, now, severity: "info", workflowId: definition.id, workflowVersion: definition.version });
    return false;
  }
  const match = evaluateMatch(definition.match, contact.properties, new Date(now));
  if (match.outcome !== "match") {
    if (match.outcome === "blocked") {
      await safeEvent(deps.repository, { eventType: "contact_evaluation_blocked", hubspotContactId: contact.id,
        metadata: { correlationId: cronRunId, reason: match.reason }, now, severity: "warn", workflowId: definition.id, workflowVersion: definition.version });
    }
    if (definition.exit.when_match_becomes_false) await exitIfActive(deps.repository, existing, now);
    return false;
  }
  const anchorAt = parseAnchor(contact.properties[definition.anchor.field]);
  if (anchorAt === undefined) {
    await safeEvent(deps.repository, { eventType: "contact_anchor_blocked", hubspotContactId: contact.id,
      metadata: { anchorField: definition.anchor.field, correlationId: cronRunId, reason: "invalid_anchor" }, now, severity: "warn", workflowId: definition.id, workflowVersion: definition.version });
    return false;
  }
  const enrollment = await deps.repository.createOrLoadEnrollment({ anchorAt, anchorField: definition.anchor.field,
    hubspotContactId: contact.id, now, workflowId: definition.id, workflowVersion: definition.version });
  if (enrollment.status !== "active") return false;
  await deps.repository.touchEnrollmentEvaluation(enrollment.id, now);
  if (existing === undefined) {
    await safeEvent(deps.repository, { enrollmentId: enrollment.id, eventType: "enrollment_created", hubspotContactId: contact.id,
      metadata: { correlationId: cronRunId }, now, severity: "info", workflowId: definition.id, workflowVersion: definition.version });
  }
  for (const step of definition.steps) {
    const template = deps.assets.getTemplate(step.template);
    if (template === undefined) throw new Error(`${definition.id}.${step.id}: bundled template is missing`);
    const dueAt = anchorAt + step.delay.milliseconds;
    if (!Number.isSafeInteger(dueAt)) throw new Error(`${definition.id}.${step.id}: due_at is not a safe integer`);
    const scheduled = await deps.repository.createScheduledStep({ dueAt, enrollmentId: enrollment.id, hubspotContactId: contact.id, now,
      stepId: step.id, templateHash: template.templateHash, templateKey: step.template, workflowId: definition.id, workflowVersion: definition.version });
    if (existing === undefined) {
      await safeEvent(deps.repository, { enrollmentId: enrollment.id, eventType: "step_scheduled", hubspotContactId: contact.id,
        metadata: { correlationId: cronRunId, scheduledStepId: scheduled.id, stepId: step.id }, now, scheduledStepId: scheduled.id, severity: "info", workflowId: definition.id, workflowVersion: definition.version });
    }
  }
  return true;
}

export async function runCronEvaluation(deps: CronDependencies, nowDate = new Date(), options: { dueLimit?: number; maxPages?: number; pageSize?: number } = {}): Promise<CronResult> {
  const now = nowMilliseconds(nowDate);
  const cronRunId = safeId(`cron:${crypto.randomUUID()}`, "cronRunId");
  const result: CronResult = { blockedReasons: [], contactsEvaluated: 0, enrollmentsCreatedOrLoaded: 0, outcome: "completed", pagesScanned: 0, queued: 0, queueFailures: 0, workflowsScanned: 0 };
  let config: RuntimeSafetyConfig;
  try {
    config = parseRuntimeSafetyConfig(deps.environment);
  } catch {
    result.blockedReasons = ["runtime-safety-config-invalid"];
    result.outcome = "blocked";
    await safeEvent(deps.repository, { eventType: "runtime_safety_config_blocked", metadata: { correlationId: cronRunId, reasons: result.blockedReasons }, now, severity: "error" });
    return result;
  }
  const automatic = evaluateAutomaticRuntimeSafety(config);
  if (!automatic.authorized) {
    result.blockedReasons = automatic.reasons;
    result.outcome = "blocked";
    await safeEvent(deps.repository, { eventType: "automatic_runtime_blocked", metadata: { correlationId: cronRunId, reasons: automatic.reasons }, now, severity: "info" });
    return result;
  }
  const pageSize = Math.min(positiveBound(options.pageSize, config.evaluationBatchSize, 100, "pageSize"), config.evaluationBatchSize);
  const maxPages = positiveBound(options.maxPages, DEFAULT_MAX_PAGES, 25, "maxPages");
  const dueLimit = Math.min(positiveBound(options.dueLimit, config.sendBatchSize, 500, "dueLimit"), config.sendBatchSize);

  await safeEvent(deps.repository, { eventType: "cron_run_started", metadata: { correlationId: cronRunId }, now, severity: "info" });
  for (const asset of deps.assets.listWorkflows()) {
    await deps.repository.syncWorkflowVersion(asset, now);
    if (!asset.enabled || asset.dryRun) {
      await safeEvent(deps.repository, { eventType: "workflow_processing_blocked", metadata: { correlationId: cronRunId, reason: asset.enabled ? "workflow_dry_run" : "workflow_disabled" },
        now, severity: "info", workflowId: asset.definition.id, workflowVersion: asset.definition.version });
      continue;
    }
    const definition = asset.definition;
    const properties = requiredContactPropertiesForWorkflow(definition, deps.environment);
    if (properties === undefined) {
      await safeEvent(deps.repository, { eventType: "workflow_processing_blocked", metadata: { correlationId: cronRunId, reason: "selected_subscription_config_invalid" },
        now, severity: "error", workflowId: definition.id, workflowVersion: definition.version });
      continue;
    }
    result.workflowsScanned += 1;
    let after = await deps.repository.getScanCursor(definition.id);
    for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
      const page = await deps.contacts.listContactsPage(properties, after, pageSize);
      result.pagesScanned += 1;
      for (const contact of page.contacts) {
        result.contactsEvaluated += 1;
        if (await evaluateContact(deps, asset, contact, config, cronRunId, now)) result.enrollmentsCreatedOrLoaded += 1;
      }
      await deps.repository.setScanCursor(definition.id, page.after, now);
      if (page.after === undefined) break;
      after = page.after;
    }
  }

  const selected = new Set<string>();
  for (const step of await deps.repository.listDueSteps(now, dueLimit)) {
    const workflow = deps.assets.getWorkflow(step.workflowId, step.workflowVersion);
    if (workflow === undefined || !workflow.enabled || workflow.dryRun) {
      await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "step_enqueue_blocked", hubspotContactId: step.hubspotContactId,
        metadata: { correlationId: cronRunId, reason: workflow?.dryRun ? "workflow_dry_run" : "workflow_disabled", scheduledStepId: step.id }, now,
        scheduledStepId: step.id, severity: "info", workflowId: step.workflowId, workflowVersion: step.workflowVersion });
      continue;
    }
    const stepAllowlist = evaluateWorkflowStepAllowlist({
      stepId: step.stepId,
      workflowId: step.workflowId,
      workflowVersion: step.workflowVersion,
    }, config);
    if (!stepAllowlist.authorized) {
      const reason = safetySkipReason(stepAllowlist.reasons[0]);
      await deps.repository.markStepSkipped(step.id, now, reason);
      await deps.repository.completeEnrollmentIfFinished(step.enrollmentId, now);
      await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "step_enqueue_blocked", hubspotContactId: step.hubspotContactId,
        metadata: { correlationId: cronRunId, reason, scheduledStepId: step.id }, now, scheduledStepId: step.id, severity: "info",
        workflowId: step.workflowId, workflowVersion: step.workflowVersion });
      continue;
    }
    const properties = requiredContactPropertiesForWorkflow(workflow.definition, deps.environment);
    if (properties === undefined) {
      await deps.repository.markStepSkipped(step.id, now, "selected_subscription_config_invalid");
      await deps.repository.completeEnrollmentIfFinished(step.enrollmentId, now);
      continue;
    }
    const contact = await deps.contacts.getContactById(step.hubspotContactId, properties);
    const stepRollout = evaluateRecipientRollout(
      contact.properties.email,
      contact.properties.createdate,
      rolloutConfigForStep(step.stepId, workflow.definition.steps[0]?.id, config),
    );
    if (contact.archived || contact.id !== step.hubspotContactId || !stepRollout.authorized) {
      const reason = contact.archived || contact.id !== step.hubspotContactId
        ? "contact_no_longer_matches"
        : safetySkipReason(stepRollout.reasons[0]);
      await deps.repository.markStepSkipped(step.id, now, reason);
      await deps.repository.completeEnrollmentIfFinished(step.enrollmentId, now);
      await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "step_enqueue_blocked", hubspotContactId: step.hubspotContactId,
        metadata: { correlationId: cronRunId, reason, scheduledStepId: step.id }, now, scheduledStepId: step.id, severity: "info",
        workflowId: step.workflowId, workflowVersion: step.workflowVersion });
      continue;
    }
    const contactWorkflow = `${step.workflowId}:${step.hubspotContactId}`;
    if (selected.has(contactWorkflow)) continue;
    selected.add(contactWorkflow);
    if (!await deps.repository.queuePendingStep(step.id, now)) continue;
    try {
      await deps.queue.send(queuePayload(step.id));
      result.queued += 1;
      await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "step_queued", hubspotContactId: step.hubspotContactId,
        metadata: { correlationId: cronRunId, scheduledStepId: step.id }, now, scheduledStepId: step.id, severity: "info", workflowId: step.workflowId, workflowVersion: step.workflowVersion });
    } catch {
      result.queueFailures += 1;
      await deps.repository.releaseQueueClaim(step.id, now, now + retryDelayMilliseconds(step.attemptCount), "queue_enqueue_failed", "queue enqueue failed");
      await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "queue_enqueue_failed", hubspotContactId: step.hubspotContactId,
        metadata: { correlationId: cronRunId, scheduledStepId: step.id }, now, scheduledStepId: step.id, severity: "warn", workflowId: step.workflowId, workflowVersion: step.workflowVersion });
    }
  }
  await safeEvent(deps.repository, { eventType: "cron_run_completed", metadata: { correlationId: cronRunId, contactsEvaluated: result.contactsEvaluated,
    enrollmentsCreatedOrLoaded: result.enrollmentsCreatedOrLoaded, pagesScanned: result.pagesScanned, queued: result.queued, queueFailures: result.queueFailures,
    workflowsScanned: result.workflowsScanned }, now, severity: "info" });
  return result;
}

async function skip(deps: DeliveryDependencies, step: ScheduledStepRecord, now: number, reason: string): Promise<DeliveryResult> {
  await deps.repository.markStepSkipped(step.id, now, reason);
  await deps.repository.completeEnrollmentIfFinished(step.enrollmentId, now);
  await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "step_skipped", hubspotContactId: step.hubspotContactId,
    metadata: { correlationId: step.id, reason }, now, scheduledStepId: step.id, severity: "info", workflowId: step.workflowId, workflowVersion: step.workflowVersion });
  return { outcome: "skipped", reason, scheduledStepId: step.id };
}

async function deadLetter(deps: DeliveryDependencies, step: ScheduledStepRecord, now: number, code: string, summary: string): Promise<DeliveryResult> {
  await deps.repository.deadLetterStep(step.id, now, code, summary);
  await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "step_dead_lettered", hubspotContactId: step.hubspotContactId,
    metadata: { correlationId: step.id, errorCode: code, summary }, now, scheduledStepId: step.id, severity: "error", workflowId: step.workflowId, workflowVersion: step.workflowVersion });
  return { outcome: "dead-lettered", reason: code, scheduledStepId: step.id };
}

export async function processScheduledStepDelivery(rawPayload: unknown, deps: DeliveryDependencies, nowDate = new Date(), options: { maxAttempts?: number } = {}): Promise<DeliveryResult> {
  const payload = validateScheduledStepQueuePayload(rawPayload);
  const now = nowMilliseconds(nowDate);
  const maxAttempts = positiveBound(options.maxAttempts, DEFAULT_MAX_ATTEMPTS, 10, "maxAttempts");
  await deps.repository.recoverStaleSendingStep(payload.scheduledStepId, now, Math.max(0, now - DELIVERY_CLAIM_STALE_MILLISECONDS));
  if (!await deps.repository.claimQueuedStep(payload.scheduledStepId, now)) {
    const existing = await deps.repository.getScheduledStep(payload.scheduledStepId);
    if (existing?.status === "sending") throw new ScheduledStepDeliveryInFlightError(payload.scheduledStepId);
    return { outcome: "ignored", reason: "duplicate-or-not-queued", scheduledStepId: payload.scheduledStepId };
  }
  // The Queue handler may immediately recover only failures from a claim owned by this invocation.
  // Pre-claim failures and concurrent redeliveries must not reset another worker's active claim.
  try { return await processClaimedScheduledStepDelivery(payload, deps, now, maxAttempts); }
  catch { throw new ScheduledStepClaimedDeliveryError(payload.scheduledStepId); }
}

async function processClaimedScheduledStepDelivery(payload: ScheduledStepQueuePayload, deps: DeliveryDependencies, now: number, maxAttempts: number): Promise<DeliveryResult> {
  const step = await deps.repository.getScheduledStep(payload.scheduledStepId);
  if (step === undefined || step.status !== "sending") return { outcome: "ignored", reason: "claim-not-readable", scheduledStepId: payload.scheduledStepId };
  let safety: RuntimeSafetyConfig;
  try { safety = parseRuntimeSafetyConfig(deps.environment); }
  catch { return skip(deps, step, now, "runtime_safety_config_invalid"); }
  const automatic = evaluateAutomaticRuntimeSafety(safety);
  if (!automatic.authorized) return skip(deps, step, now, safetySkipReason(automatic.reasons[0]));
  const stepAllowlist = evaluateWorkflowStepAllowlist({
    stepId: step.stepId,
    workflowId: step.workflowId,
    workflowVersion: step.workflowVersion,
  }, safety);
  if (!stepAllowlist.authorized) return skip(deps, step, now, safetySkipReason(stepAllowlist.reasons[0]));
  const enrollment = await deps.repository.getEnrollment(step.enrollmentId);
  if (enrollment?.status !== "active") return skip(deps, step, now, "enrollment_inactive");
  const workflowRow = await deps.repository.getWorkflowVersion(step.workflowId, step.workflowVersion);
  const workflow = deps.assets.getWorkflow(step.workflowId, step.workflowVersion);
  if (workflowRow === undefined || workflow === undefined || !workflowRow.enabled || !workflow.enabled || workflowRow.definitionHash !== workflow.definitionHash) return skip(deps, step, now, "workflow_inactive");
  if (workflow.dryRun) return skip(deps, step, now, "workflow_dry_run");
  const definition = workflow.definition;
  const stepSafety = rolloutConfigForStep(step.stepId, definition.steps[0]?.id, safety);
  const workflowStep = definition.steps.find((candidate) => candidate.id === step.stepId);
  const template = deps.assets.getTemplate(step.templateKey);
  if (workflowStep === undefined || template === undefined || workflowStep.template !== step.templateKey || step.templateHash !== template.templateHash) return skip(deps, step, now, "template_changed");
  if (await deps.repository.hasSuccessfulSend(step.workflowId, step.hubspotContactId, step.stepId)) return skip(deps, step, now, "idempotency_already_sent");

  const properties = requiredContactPropertiesForWorkflow(definition, deps.environment);
  if (properties === undefined) return skip(deps, step, now, "selected_subscription_config_invalid");
  const contact = await deps.contacts.getContactById(step.hubspotContactId, properties);
  if (contact.archived || contact.id !== step.hubspotContactId || evaluateMatch(definition.match, contact.properties, new Date(now)).outcome !== "match") return skip(deps, step, now, "contact_no_longer_matches");
  const rollout = evaluateRecipientRollout(contact.properties.email, contact.properties.createdate, stepSafety);
  if (!rollout.authorized) return skip(deps, step, now, safetySkipReason(rollout.reasons[0]));
  const rolloutCreatedAfter = stepSafety.rolloutCreatedAfter;
  if (rolloutCreatedAfter === undefined) return skip(deps, step, now, "rollout_cutoff_missing");
  const consentOptions = consentOptionsForWorkflow(definition, deps.environment, { contactId: step.hubspotContactId, rolloutCreatedAfter });
  if (consentOptions === undefined) return skip(deps, step, now, "selected_subscription_config_invalid");
  const consent: HubSpotConsentDecision = await deps.contacts.checkConsent(consentOptions);
  if (!consent.canSend) return skip(deps, step, now, "consent_blocked");
  if (await deps.repository.hasSuccessfulSend(step.workflowId, step.hubspotContactId, step.stepId)) return skip(deps, step, now, "idempotency_already_sent");

  const recipient = contact.properties.email;
  if (typeof recipient !== "string") return skip(deps, step, now, "recipient_missing");
  let unsubscribeUrl: string;
  try {
    const unsubscribePolicy = resolveWorkflowUnsubscribePolicy(definition, deps.environment);
    if (unsubscribePolicy === undefined) throw new Error("unsubscribe policy is invalid");
    unsubscribeUrl = await buildRecipientUnsubscribeUrl(
      deps.environment.UNSUBSCRIBE_BASE_URL ?? "",
      recipient,
      unsubscribePolicy,
      deps.environment.UNSUBSCRIBE_TOKEN_SECRET ?? "",
      { now: new Date(now) },
    );
  } catch {
    return skip(deps, step, now, "unsubscribe_config_invalid");
  }
  let rendered: Awaited<ReturnType<typeof renderTemplatePreview>>;
  try { rendered = await renderTemplatePreview(template.bundle, { ...(await deps.templateContext.build(contact, step)), unsubscribe_url: unsubscribeUrl }); }
  catch { return skip(deps, step, now, "template_render_blocked"); }
  if (rendered.templateHash !== template.templateHash) return skip(deps, step, now, "template_hash_mismatch");
  const idempotencyKey = buildSendIdempotencyKey({ hubspotContactId: step.hubspotContactId, stepId: step.stepId, workflowId: step.workflowId });
  const attemptId = safeId(`${step.id}:attempt:${step.attemptCount + 1}`, "sendAttemptId");
  const gate: CloudflareEmailPreSendGate = {
    d1Idempotency: "reserved", globalDryRun: safety.globalDryRun, globalSendEnabled: safety.globalSendEnabled,
    hubspotConsent: "sendable", recipientAllowlist: safety.recipientAllowlist, recipientCreatedAt: contact.properties.createdate ?? "",
    rolloutCreatedAfter, runtimeAuthorization: EXPLICIT_RUNTIME_SEND_AUTHORIZATION, workflowDryRun: workflow.dryRun, workflowEnabled: workflow.enabled,
  };
  const email: NormalizedTransactionalEmail = { from: deps.environment.EMAIL_FROM, html: rendered.html, idempotencyKey,
    metadata: { correlationId: step.id, scheduledStepId: step.id, sendAttemptId: attemptId, stepId: step.stepId, workflowId: step.workflowId, workflowVersion: step.workflowVersion },
    replyTo: deps.environment.EMAIL_REPLY_TO, subject: rendered.subject, text: rendered.text, to: recipient, unsubscribeUrl };
  await deps.repository.appendAttempt({ id: `${attemptId}:attempted`, idempotencyKey, now, status: "attempted", step });
  let sendResult: RuntimeSendResult;
  try {
    sendResult = await deps.sender.send(email, gate);
  } catch {
    await deps.repository.appendAttempt({ errorCode: "sender_ambiguous", errorMessage: "sender returned an ambiguous failure", id: `${attemptId}:failed`, idempotencyKey, now, status: "failed", step });
    return deadLetter(deps, step, now, "sender_ambiguous", "sender returned an ambiguous failure");
  }
  if (sendResult.category === "sent") {
    await deps.repository.appendAttempt({ id: `${attemptId}:sent`, idempotencyKey, now, providerMessageId: sendResult.providerMessageId, status: "sent", step });
    await deps.repository.markStepSent(step.id, now);
    await deps.repository.completeEnrollmentIfFinished(step.enrollmentId, now);
    await safeEvent(deps.repository, { enrollmentId: step.enrollmentId, eventType: "send_sent", hubspotContactId: step.hubspotContactId,
      metadata: { correlationId: step.id, providerMessageId: sendResult.providerMessageId, sendAttemptId: attemptId }, now, scheduledStepId: step.id, severity: "info", workflowId: step.workflowId, workflowVersion: step.workflowVersion });
    return { outcome: "sent", reason: "sent", scheduledStepId: step.id };
  }
  if (sendResult.category === "safe-transient") {
    await deps.repository.appendAttempt({ errorCode: sendResult.errorCode, errorMessage: sendResult.summary, id: `${attemptId}:failed`, idempotencyKey, now, status: "failed", step });
    if (step.attemptCount + 1 >= maxAttempts) return deadLetter(deps, step, now, "retry_exhausted", sendResult.summary);
    await deps.repository.scheduleRetry(step.id, now, now + retryDelayMilliseconds(step.attemptCount), sendResult.errorCode, sendResult.summary);
    return { outcome: "retry-scheduled", reason: sendResult.errorCode, scheduledStepId: step.id };
  }
  if (sendResult.category === "blocked") {
    await deps.repository.appendAttempt({ errorCode: "send_gate_blocked", errorMessage: sendResult.reasons.join(","), id: `${attemptId}:suppressed`, idempotencyKey, now, status: "suppressed", step });
    return skip(deps, step, now, "send_gate_blocked");
  }
  await deps.repository.appendAttempt({ errorCode: sendResult.providerErrorCode ?? "provider_ambiguous", errorMessage: sendResult.category,
    id: `${attemptId}:failed`, idempotencyKey, now, status: "failed", step });
  return deadLetter(deps, step, now, sendResult.category === "provider-ambiguous" ? "provider_ambiguous" : "provider_rejected", sendResult.category);
}

export async function replayDeadLetterStep(stepId: string, repository: RuntimeRepository, queue: RuntimeQueue, nowDate = new Date()): Promise<boolean> {
  const now = nowMilliseconds(nowDate);
  const id = safeId(stepId, "scheduledStepId");
  if (!await repository.replayDeadLetter(id, now) || !await repository.queuePendingStep(id, now)) return false;
  try { await queue.send(queuePayload(id)); return true; }
  catch { await repository.releaseQueueClaim(id, now, now + retryDelayMilliseconds(0), "queue_enqueue_failed", "queue enqueue failed during explicit replay"); return false; }
}
