import { PUBLIC_DEMO_RUNTIME_ASSETS, type RuntimeAssetRegistry } from "./assets";

const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STRICT_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const WORKFLOW_STEP_ALLOWLIST_ENTRY = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)@v([1-9]\d*):([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/;
const MAX_RECIPIENT_ALLOWLIST_ENTRIES = 100;
const MAX_WORKFLOW_STEP_ALLOWLIST_ENTRIES = 20;
const MAX_EVALUATION_BATCH_SIZE = 100;
const MAX_SEND_BATCH_SIZE = 100;
const STRICT_UTC_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const RECIPIENT_ROLLOUT_MODES = ["allowlist", "created-after"] as const;
export const DEFAULT_RECIPIENT_ROLLOUT_MODE = "allowlist" satisfies RuntimeRecipientRolloutMode;
export const AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER = "2026-07-02T04:00:00.000Z";
export function workflowStepAllowlistEntries(
  assets: RuntimeAssetRegistry = PUBLIC_DEMO_RUNTIME_ASSETS,
): readonly string[] {
  return assets.listWorkflows().flatMap((workflow) => workflow.definition.steps.map(
    (step) => `${workflow.definition.id}@v${workflow.definition.version}:${step.id}`,
  ));
}

export const APPROVED_AUTOMATIC_FOLLOWUP_STEPS = workflowStepAllowlistEntries();
export const LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS = APPROVED_AUTOMATIC_FOLLOWUP_STEPS.slice(1);
const SUPPORTED_WORKFLOW_STEP_PROFILES = [
  APPROVED_AUTOMATIC_FOLLOWUP_STEPS,
  LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS,
];
const SUPPORTED_WORKFLOW_STEP_ENTRIES = SUPPORTED_WORKFLOW_STEP_PROFILES.flat();

export type RuntimeRecipientRolloutMode = (typeof RECIPIENT_ROLLOUT_MODES)[number];
export type RuntimeWorkflowStepAllowlistEntry = string;
export type AutomaticFollowupProfile = "invalid" | "legacy" | "prospective";

export interface RuntimeWorkflowStepScope {
  stepId: string;
  workflowId: string;
  workflowVersion: number;
}

export type RuntimeSafetyBlockedReason =
  | "global-dry-run"
  | "global-send-disabled"
  | "invalid-recipient"
  | "invalid-automatic-followup-profile"
  | "missing-recipient-allowlist"
  | "missing-workflow-step-allowlist"
  | "missing-rollout-created-after"
  | "recipient-before-or-at-rollout-cutoff"
  | "recipient-not-allowlisted"
  | "workflow-step-not-allowlisted";

export interface RuntimeSafetyEnvironment {
  AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST?: string;
  EVALUATION_BATCH_SIZE: string;
  FIRST_STEP_ROLLOUT_CREATED_AFTER?: string;
  GLOBAL_DRY_RUN: string;
  GLOBAL_SEND_ENABLED: string;
  RECIPIENT_ROLLOUT_MODE?: string;
  RECIPIENT_ALLOWLIST?: string;
  ROLLOUT_CREATED_AFTER?: string;
  SEND_BATCH_SIZE: string;
}

export interface RuntimeSafetyConfig {
  evaluationBatchSize: number;
  firstStepRolloutCreatedAfter?: string;
  firstStepRolloutCreatedAfterMilliseconds?: number;
  globalDryRun: boolean;
  globalSendEnabled: boolean;
  recipientAllowlist?: readonly string[];
  recipientRolloutMode: RuntimeRecipientRolloutMode;
  rolloutCreatedAfter?: string;
  rolloutCreatedAfterMilliseconds?: number;
  sendBatchSize: number;
  workflowStepAllowlist?: readonly RuntimeWorkflowStepAllowlistEntry[];
}

export interface RuntimeSafetyDecision {
  authorized: boolean;
  reasons: RuntimeSafetyBlockedReason[];
}

export interface RuntimeSafetySummary {
  evaluationBatchSize: number;
  globalDryRun: boolean;
  globalSendEnabled: boolean;
  recipientAllowlistConfigured: boolean;
  recipientAllowlistCount: number;
  recipientRolloutMode: RuntimeRecipientRolloutMode;
  rolloutCreatedAfterConfigured: boolean;
  sendBatchSize: number;
  workflowStepAllowlistConfigured: boolean;
  workflowStepAllowlistCount: number;
}

export class RuntimeSafetyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeSafetyConfigError";
  }
}

function requiredBoolean(value: string | undefined, label: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new RuntimeSafetyConfigError(`${label} must be exactly true or false`);
}

function requiredPositiveInteger(value: string | undefined, label: string, maximum: number): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new RuntimeSafetyConfigError(`${label} must be a positive integer string`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maximum) {
    throw new RuntimeSafetyConfigError(`${label} must be between 1 and ${maximum}`);
  }
  return parsed;
}

function normalizedEmailAddress(value: string, label: string): string {
  if (value !== value.trim() || value !== value.toLowerCase() || !EMAIL_ADDRESS.test(value)) {
    throw new RuntimeSafetyConfigError(`${label} must contain normalized lowercase email addresses only`);
  }
  return value;
}

export function parseOptionalRecipientAllowlist(value: string | undefined): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (value === "" || value !== value.trim()) {
    throw new RuntimeSafetyConfigError("RECIPIENT_ALLOWLIST must be unset or a normalized comma-separated list");
  }
  const entries = value.split(",");
  if (entries.some((entry) => entry === "" || entry !== entry.trim())) {
    throw new RuntimeSafetyConfigError("RECIPIENT_ALLOWLIST must not contain empty or whitespace-padded entries");
  }
  if (entries.length > MAX_RECIPIENT_ALLOWLIST_ENTRIES) {
    throw new RuntimeSafetyConfigError(`RECIPIENT_ALLOWLIST must contain at most ${MAX_RECIPIENT_ALLOWLIST_ENTRIES} entries`);
  }
  const normalized = entries.map((entry) => normalizedEmailAddress(entry, "RECIPIENT_ALLOWLIST"));
  if (new Set(normalized).size !== normalized.length) {
    throw new RuntimeSafetyConfigError("RECIPIENT_ALLOWLIST must not contain duplicates");
  }
  return normalized;
}

export function parseManagedRecipientAllowlist(value: string | undefined): readonly string[] {
  const allowlist = parseOptionalRecipientAllowlist(value);
  if (allowlist === undefined) {
    throw new RuntimeSafetyConfigError("RECIPIENT_ALLOWLIST must be provided through managed environment injection");
  }
  return allowlist;
}

function parseRecipientRolloutMode(value: string | undefined): RuntimeRecipientRolloutMode {
  if (value === undefined) return DEFAULT_RECIPIENT_ROLLOUT_MODE;
  if (RECIPIENT_ROLLOUT_MODES.some((mode) => mode === value)) return value as RuntimeRecipientRolloutMode;
  throw new RuntimeSafetyConfigError(`RECIPIENT_ROLLOUT_MODE must be unset or one of ${RECIPIENT_ROLLOUT_MODES.join(", ")}`);
}

export function parseOptionalWorkflowStepAllowlist(
  value: string | undefined,
  allowedEntries: readonly string[] = SUPPORTED_WORKFLOW_STEP_ENTRIES,
): readonly RuntimeWorkflowStepAllowlistEntry[] | undefined {
  if (value === undefined) return undefined;
  if (value === "" || value !== value.trim()) {
    throw new RuntimeSafetyConfigError("AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST must be unset or a normalized comma-separated list");
  }
  const entries = value.split(",");
  if (entries.some((entry) => entry === "" || entry !== entry.trim())) {
    throw new RuntimeSafetyConfigError("AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST must not contain empty or whitespace-padded entries");
  }
  if (entries.length > MAX_WORKFLOW_STEP_ALLOWLIST_ENTRIES) {
    throw new RuntimeSafetyConfigError(`AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST must contain at most ${MAX_WORKFLOW_STEP_ALLOWLIST_ENTRIES} entries`);
  }
  const allowedEntrySet = new Set(allowedEntries);
  const normalized = entries.map((entry): RuntimeWorkflowStepAllowlistEntry => {
    const match = WORKFLOW_STEP_ALLOWLIST_ENTRY.exec(entry);
    if (match === null) {
      throw new RuntimeSafetyConfigError("AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST entries must use workflow-id@vN:step-id format");
    }
    const version = Number(match[2]);
    if (!Number.isSafeInteger(version) || version <= 0) {
      throw new RuntimeSafetyConfigError("AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST workflow versions must be positive safe integers");
    }
    if (!allowedEntrySet.has(entry)) {
      throw new RuntimeSafetyConfigError("AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST may contain only steps present in the selected workflow asset registry");
    }
    return entry as RuntimeWorkflowStepAllowlistEntry;
  });
  if (new Set(normalized).size !== normalized.length) {
    throw new RuntimeSafetyConfigError("AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST must not contain duplicates");
  }
  return normalized;
}

function optionalRolloutCreatedAfter(value: string | undefined, label: string): { normalized?: string; milliseconds?: number } {
  if (value === undefined) return {};
  if (value !== value.trim() || !STRICT_UTC_TIMESTAMP.test(value)) {
    throw new RuntimeSafetyConfigError(`${label} must be unset or a strict UTC timestamp`);
  }
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds)) {
    throw new RuntimeSafetyConfigError(`${label} must be a canonical UTC timestamp`);
  }
  const canonical = new Date(milliseconds).toISOString();
  if (canonical !== value && canonical.replace(".000Z", "Z") !== value) {
    throw new RuntimeSafetyConfigError(`${label} must be a canonical UTC timestamp`);
  }
  return { milliseconds, normalized: value };
}

function recipientTimestamp(value: string | null | undefined): number | undefined {
  if (typeof value !== "string" || !STRICT_UTC_TIMESTAMP.test(value)) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds)) return undefined;
  const canonical = new Date(milliseconds).toISOString();
  return canonical === value || canonical.replace(".000Z", "Z") === value ? milliseconds : undefined;
}

export function parseRuntimeSafetyConfig(environment: RuntimeSafetyEnvironment): RuntimeSafetyConfig {
  const rollout = optionalRolloutCreatedAfter(environment.ROLLOUT_CREATED_AFTER, "ROLLOUT_CREATED_AFTER");
  const firstStepRollout = optionalRolloutCreatedAfter(
    environment.FIRST_STEP_ROLLOUT_CREATED_AFTER,
    "FIRST_STEP_ROLLOUT_CREATED_AFTER",
  );
  return {
    evaluationBatchSize: requiredPositiveInteger(environment.EVALUATION_BATCH_SIZE, "EVALUATION_BATCH_SIZE", MAX_EVALUATION_BATCH_SIZE),
    firstStepRolloutCreatedAfter: firstStepRollout.normalized,
    firstStepRolloutCreatedAfterMilliseconds: firstStepRollout.milliseconds,
    globalDryRun: requiredBoolean(environment.GLOBAL_DRY_RUN, "GLOBAL_DRY_RUN"),
    globalSendEnabled: requiredBoolean(environment.GLOBAL_SEND_ENABLED, "GLOBAL_SEND_ENABLED"),
    recipientAllowlist: parseOptionalRecipientAllowlist(environment.RECIPIENT_ALLOWLIST),
    recipientRolloutMode: parseRecipientRolloutMode(environment.RECIPIENT_ROLLOUT_MODE),
    rolloutCreatedAfter: rollout.normalized,
    rolloutCreatedAfterMilliseconds: rollout.milliseconds,
    sendBatchSize: requiredPositiveInteger(environment.SEND_BATCH_SIZE, "SEND_BATCH_SIZE", MAX_SEND_BATCH_SIZE),
    workflowStepAllowlist: parseOptionalWorkflowStepAllowlist(environment.AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST),
  };
}

export function rolloutConfigForStep(
  stepId: string,
  firstStepId: string | undefined,
  config: RuntimeSafetyConfig,
): RuntimeSafetyConfig {
  if (firstStepId === undefined || stepId !== firstStepId) return config;
  return {
    ...config,
    rolloutCreatedAfter: config.firstStepRolloutCreatedAfter,
    rolloutCreatedAfterMilliseconds: config.firstStepRolloutCreatedAfterMilliseconds,
  };
}

export function workflowStepAllowlistKey(scope: RuntimeWorkflowStepScope): string {
  return `${scope.workflowId}@v${scope.workflowVersion}:${scope.stepId}`;
}

export function evaluateWorkflowStepAllowlist(
  scope: RuntimeWorkflowStepScope,
  config: RuntimeSafetyConfig,
): RuntimeSafetyDecision {
  if (config.workflowStepAllowlist === undefined || config.workflowStepAllowlist.length === 0) {
    return { authorized: false, reasons: ["missing-workflow-step-allowlist"] };
  }
  const key = workflowStepAllowlistKey(scope);
  return config.workflowStepAllowlist.includes(key as RuntimeWorkflowStepAllowlistEntry)
    ? { authorized: true, reasons: [] }
    : { authorized: false, reasons: ["workflow-step-not-allowlisted"] };
}

function exactWorkflowStepProfile(
  configured: readonly RuntimeWorkflowStepAllowlistEntry[] | undefined,
  reviewed: readonly RuntimeWorkflowStepAllowlistEntry[],
): boolean {
  return configured !== undefined
    && configured.length === reviewed.length
    && configured.every((entry, index) => entry === reviewed[index]);
}

function validProspectiveFirstStepCutoff(value: string | undefined): boolean {
  if (value === undefined || !STRICT_UTC_MILLISECONDS.test(value)) return false;
  const milliseconds = Date.parse(value);
  return Number.isSafeInteger(milliseconds)
    && new Date(milliseconds).toISOString() === value
    && milliseconds > Date.parse(AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER);
}

export function classifyAutomaticFollowupProfile(config: RuntimeSafetyConfig): AutomaticFollowupProfile {
  if (config.rolloutCreatedAfter !== AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER) return "invalid";
  const legacy = exactWorkflowStepProfile(config.workflowStepAllowlist, LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS)
    && config.firstStepRolloutCreatedAfter === undefined;
  if (legacy) return "legacy";
  const prospective = exactWorkflowStepProfile(config.workflowStepAllowlist, APPROVED_AUTOMATIC_FOLLOWUP_STEPS)
    && validProspectiveFirstStepCutoff(config.firstStepRolloutCreatedAfter);
  return prospective ? "prospective" : "invalid";
}

export function evaluateAutomaticRuntimeSafety(
  config: RuntimeSafetyConfig,
  options: { requireWorkflowStepAllowlist?: boolean } = {},
): RuntimeSafetyDecision {
  const reasons: RuntimeSafetyBlockedReason[] = [];
  const requireWorkflowStepAllowlist = options.requireWorkflowStepAllowlist ?? true;
  if (!config.globalSendEnabled) reasons.push("global-send-disabled");
  if (config.globalDryRun) reasons.push("global-dry-run");
  if (config.recipientRolloutMode === "allowlist"
    && (config.recipientAllowlist === undefined || config.recipientAllowlist.length === 0)) {
    reasons.push("missing-recipient-allowlist");
  }
  if (config.rolloutCreatedAfter === undefined) reasons.push("missing-rollout-created-after");
  if (requireWorkflowStepAllowlist && classifyAutomaticFollowupProfile(config) === "invalid") {
    const profileCombinationConfigured = config.firstStepRolloutCreatedAfter !== undefined
      || (config.rolloutCreatedAfter !== undefined && config.workflowStepAllowlist !== undefined);
    if (profileCombinationConfigured) reasons.push("invalid-automatic-followup-profile");
  }
  if (requireWorkflowStepAllowlist
    && (config.workflowStepAllowlist === undefined || config.workflowStepAllowlist.length === 0)) {
    reasons.push("missing-workflow-step-allowlist");
  }
  return { authorized: reasons.length === 0, reasons };
}

export function evaluateRecipientRollout(
  recipient: string | null | undefined,
  createdAt: string | null | undefined,
  config: RuntimeSafetyConfig,
): RuntimeSafetyDecision {
  const reasons: RuntimeSafetyBlockedReason[] = [];
  let normalizedRecipient: string | undefined;
  try {
    normalizedRecipient = typeof recipient === "string" ? normalizedEmailAddress(recipient, "recipient") : undefined;
  } catch {
    normalizedRecipient = undefined;
  }
  if (normalizedRecipient === undefined) reasons.push("invalid-recipient");

  if (config.recipientRolloutMode === "allowlist" && (config.recipientAllowlist === undefined || config.recipientAllowlist.length === 0)) {
    reasons.push("missing-recipient-allowlist");
  } else if (config.recipientRolloutMode === "allowlist" && normalizedRecipient !== undefined && !config.recipientAllowlist!.includes(normalizedRecipient)) {
    reasons.push("recipient-not-allowlisted");
  }

  if (config.rolloutCreatedAfterMilliseconds === undefined) {
    reasons.push("missing-rollout-created-after");
  } else {
    const createdAtMilliseconds = recipientTimestamp(createdAt);
    if (createdAtMilliseconds === undefined) {
      reasons.push("recipient-before-or-at-rollout-cutoff");
    } else if (createdAtMilliseconds <= config.rolloutCreatedAfterMilliseconds) {
      reasons.push("recipient-before-or-at-rollout-cutoff");
    }
  }
  return { authorized: reasons.length === 0, reasons };
}

export function summarizeRuntimeSafetyConfig(config: RuntimeSafetyConfig): RuntimeSafetySummary {
  return {
    evaluationBatchSize: config.evaluationBatchSize,
    globalDryRun: config.globalDryRun,
    globalSendEnabled: config.globalSendEnabled,
    recipientAllowlistConfigured: config.recipientAllowlist !== undefined,
    recipientAllowlistCount: config.recipientAllowlist?.length ?? 0,
    recipientRolloutMode: config.recipientRolloutMode,
    rolloutCreatedAfterConfigured: config.rolloutCreatedAfter !== undefined,
    sendBatchSize: config.sendBatchSize,
    workflowStepAllowlistConfigured: config.workflowStepAllowlist !== undefined,
    workflowStepAllowlistCount: config.workflowStepAllowlist?.length ?? 0,
  };
}
