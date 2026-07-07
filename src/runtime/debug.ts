import type { HubSpotContact } from "../hubspot/client";
import type { EnrollmentStatus } from "../db/schema";
import { evaluateMatch } from "../workflows/evaluator";
import type { RuntimeWorkflowAsset } from "./assets";
import {
  evaluateAutomaticRuntimeSafety,
  evaluateRecipientRollout,
  evaluateWorkflowStepAllowlist,
  parseRuntimeSafetyConfig,
  rolloutConfigForStep,
  summarizeRuntimeSafetyConfig,
  type RuntimeSafetyEnvironment,
  type RuntimeSafetySummary,
} from "./safety";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/;
const STRICT_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export type NoSendEvaluationOutcome = "would-enroll" | "would-exit" | "would-send" | "would-skip";

export interface NoSendEvaluationInput {
  contact: HubSpotContact;
  environment: RuntimeSafetyEnvironment;
  existingEnrollmentStatus?: EnrollmentStatus;
  now?: Date;
  stepId?: string;
  workflow: RuntimeWorkflowAsset;
}

export interface NoSendEvaluationReport {
  contactId: string;
  dryRun: true;
  mode: "cli-only-no-send";
  outcome: NoSendEvaluationOutcome;
  reasonCodes: string[];
  safety?: RuntimeSafetySummary;
  stepId?: string;
  workflowId: string;
  workflowVersion: number;
}

function safeId(value: string, label: string): string {
  if (!SAFE_ID.test(value)) throw new Error(`${label} must be a safe opaque identifier`);
  return value;
}

function timestamp(value: string | null | undefined): number | undefined {
  if (typeof value !== "string" || !STRICT_UTC_TIMESTAMP.test(value)) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds)) return undefined;
  const canonical = new Date(milliseconds).toISOString();
  return canonical === value || canonical.replace(".000Z", "Z") === value ? milliseconds : undefined;
}

function report(
  input: NoSendEvaluationInput,
  outcome: NoSendEvaluationOutcome,
  reasonCodes: string[],
  safety?: RuntimeSafetySummary,
): NoSendEvaluationReport {
  return {
    contactId: safeId(input.contact.id, "contactId"),
    dryRun: true,
    mode: "cli-only-no-send",
    outcome,
    reasonCodes,
    safety,
    ...(input.stepId === undefined ? {} : { stepId: safeId(input.stepId, "stepId") }),
    workflowId: input.workflow.definition.id,
    workflowVersion: input.workflow.definition.version,
  };
}

export function evaluateSingleContactNoSend(input: NoSendEvaluationInput): NoSendEvaluationReport {
  const contact = input.contact;
  safeId(contact.id, "contactId");
  const workflow = input.workflow;
  let config;
  try { config = parseRuntimeSafetyConfig(input.environment); }
  catch { return report(input, "would-skip", ["runtime-safety-config-invalid"]); }
  const safety = summarizeRuntimeSafetyConfig(config);
  const match = !contact.archived && evaluateMatch(workflow.definition.match, contact.properties, input.now ?? new Date()).outcome === "match";
  if (!match) {
    return report(input, input.existingEnrollmentStatus === "active" ? "would-exit" : "would-skip", [contact.archived ? "contact-archived" : "contact-no-longer-matches"], safety);
  }
  if (timestamp(contact.properties[workflow.definition.anchor.field]) === undefined) {
    return report(input, "would-skip", ["invalid-anchor"], safety);
  }
  const step = input.stepId === undefined
    ? undefined
    : workflow.definition.steps.find((candidate) => candidate.id === input.stepId);
  if (input.stepId !== undefined && step === undefined) return report(input, "would-skip", ["step-not-found"], safety);
  const rollout = evaluateRecipientRollout(
    contact.properties.email,
    contact.properties.createdate,
    step === undefined ? config : rolloutConfigForStep(step.id, workflow.definition.steps[0]?.id, config),
  );
  const automatic = evaluateAutomaticRuntimeSafety(config);
  const hardBlockers = [
    ...rollout.reasons,
    ...automatic.reasons.filter((reason) => reason !== "global-dry-run"),
    ...(workflow.enabled ? [] : ["workflow-disabled"]),
  ];
  if (hardBlockers.length > 0) return report(input, "would-skip", [...new Set([...hardBlockers, ...automatic.reasons])], safety);

  if (input.stepId === undefined) {
    return report(input, "would-enroll", automatic.reasons, safety);
  }
  if (step === undefined) return report(input, "would-skip", ["step-not-found"], safety);
  const stepAllowlist = evaluateWorkflowStepAllowlist({
    stepId: step.id,
    workflowId: workflow.definition.id,
    workflowVersion: workflow.definition.version,
  }, config);
  if (!stepAllowlist.authorized) return report(input, "would-skip", stepAllowlist.reasons, safety);
  const anchor = timestamp(contact.properties[workflow.definition.anchor.field]);
  const now = (input.now ?? new Date()).getTime();
  if (anchor === undefined || !Number.isSafeInteger(now) || anchor + step.delay.milliseconds > now) {
    return report(input, "would-skip", ["step-not-due"], safety);
  }
  const reasonCodes: string[] = [...automatic.reasons];
  if (workflow.dryRun) reasonCodes.push("workflow-dry-run");
  return report(input, "would-send", reasonCodes, safety);
}
