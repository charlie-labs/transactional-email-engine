const STABLE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const HUBSPOT_PROPERTY = /^[A-Za-z][A-Za-z0-9_]*$/;
const ENV_VARIABLE = /^[A-Z][A-Z0-9_]*$/;

export const CONDITION_OPERATORS = [
  "present",
  "absent",
  "equals",
  "not_equals",
  "timestamp_older_than",
  "timestamp_newer_than",
] as const;

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];
export type MatchMode = "all" | "any";
export type ComparableValue = string | number | boolean;

export interface ParsedDuration {
  input: string;
  milliseconds: number;
  normalized: string;
  unit: "days" | "hours";
  value: number;
}

interface BaseCondition {
  field: string;
  op: ConditionOperator;
}

export interface PresenceCondition extends BaseCondition {
  op: "absent" | "present";
}

export interface EqualityCondition extends BaseCondition {
  op: "equals" | "not_equals";
  value: ComparableValue;
}

export interface TimestampCondition extends BaseCondition {
  duration: ParsedDuration;
  op: "timestamp_newer_than" | "timestamp_older_than";
}

export type RuleCondition = EqualityCondition | PresenceCondition | TimestampCondition;

export type WorkflowConsent =
  | {
    source: "hubspot";
    mode: "selected_subscription";
    subscription_id_env: string;
  }
  | {
    source: "hubspot";
    mode: "suppression_only";
  };

export interface WorkflowUnsubscribe {
  source: "hubspot";
  scope_env: "HUBSPOT_UNSUBSCRIBE_SCOPE";
  subscription_id_env: "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID";
}

export interface WorkflowDefinition {
  anchor: {
    field: string;
  };
  consent: WorkflowConsent;
  description?: string;
  enabled: boolean;
  exit: {
    when_match_becomes_false: boolean;
    when_sequence_completes: boolean;
  };
  hubspot: {
    audience: "contacts";
    required_properties: string[];
  };
  id: string;
  match: {
    conditions: RuleCondition[];
    mode: MatchMode;
  };
  safety: {
    created_after_env: string;
    dry_run: boolean;
    recipient_allowlist_env: string;
  };
  steps: Array<{
    delay: ParsedDuration;
    id: string;
    template: string;
  }>;
  unsubscribe: WorkflowUnsubscribe;
  version: number;
}

export class WorkflowValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowValidationError";
  }
}

function fail(path: string, message: string): never {
  throw new WorkflowValidationError(`${path}: ${message}`);
}

function objectAt(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail(path, "must be an object");
  }

  return value as Record<string, unknown>;
}

function onlyKeys(object: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const unexpected = Object.keys(object).filter((key) => !allowed.includes(key));
  if (unexpected.length > 0) {
    fail(path, `unsupported key(s): ${unexpected.sort().join(", ")}`);
  }
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    return fail(path, "must be a non-empty string");
  }

  return value.trim();
}

function stableId(value: unknown, path: string): string {
  const id = requiredString(value, path);
  if (!STABLE_ID.test(id)) {
    fail(path, "must be a stable lowercase kebab-case ID");
  }

  return id;
}

function hubspotProperty(value: unknown, path: string): string {
  const property = requiredString(value, path);
  if (!HUBSPOT_PROPERTY.test(property)) {
    fail(path, "must be a stable HubSpot property identifier");
  }

  return property;
}

function envVariable(value: unknown, path: string): string {
  const variable = requiredString(value, path);
  if (!ENV_VARIABLE.test(variable)) {
    fail(path, "must be an uppercase environment variable identifier");
  }

  return variable;
}

function booleanAt(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    return fail(path, "must be a boolean");
  }

  return value;
}

function unique(values: readonly string[], path: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      fail(path, `contains duplicate ID ${value}`);
    }
    seen.add(value);
  }
}

function comparableValue(value: unknown, path: string): ComparableValue {
  if (typeof value === "string") {
    const normalized = value.trim();
    if (normalized === "") {
      return fail(path, "must not be an empty string");
    }
    return normalized;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "boolean") {
    return value;
  }

  return fail(path, "must be a finite number, boolean, or non-empty string");
}

export function parseDuration(value: unknown, path = "duration"): ParsedDuration {
  const input = requiredString(value, path);
  const match = /^(\d+)(h|d)$/.exec(input);
  if (!match) {
    return fail(path, "must use a positive whole number followed by h or d");
  }

  const numericValue = Number(match[1]);
  if (!Number.isSafeInteger(numericValue) || numericValue <= 0) {
    return fail(path, "must be a positive safe integer duration");
  }

  const unit = match[2] === "h" ? "hours" : "days";
  const milliseconds = numericValue * (unit === "hours" ? 60 * 60 * 1_000 : 24 * 60 * 60 * 1_000);
  if (!Number.isSafeInteger(milliseconds)) {
    return fail(path, "is too large to normalize safely");
  }

  return {
    input,
    milliseconds,
    normalized: `${numericValue}${unit === "hours" ? "h" : "d"}`,
    unit,
    value: numericValue,
  };
}

function parseCondition(value: unknown, path: string): RuleCondition {
  const condition = objectAt(value, path);
  const op = requiredString(condition.op, `${path}.op`);
  if (!CONDITION_OPERATORS.some((candidate) => candidate === op)) {
    return fail(`${path}.op`, `must be one of ${CONDITION_OPERATORS.join(", ")}`);
  }

  const field = hubspotProperty(condition.field, `${path}.field`);
  switch (op) {
    case "absent":
    case "present":
      onlyKeys(condition, ["field", "op"], path);
      return { field, op };
    case "equals":
    case "not_equals":
      onlyKeys(condition, ["field", "op", "value"], path);
      return { field, op, value: comparableValue(condition.value, `${path}.value`) };
    case "timestamp_newer_than":
    case "timestamp_older_than":
      onlyKeys(condition, ["duration", "field", "op"], path);
      return { duration: parseDuration(condition.duration, `${path}.duration`), field, op };
    default:
      return fail(`${path}.op`, "is unsupported");
  }
}

function parseMatch(value: unknown): WorkflowDefinition["match"] {
  const match = objectAt(value, "workflow.match");
  onlyKeys(match, ["conditions", "mode"], "workflow.match");
  if (match.mode !== "all" && match.mode !== "any") {
    fail("workflow.match.mode", "must be all or any");
  }
  if (!Array.isArray(match.conditions) || match.conditions.length === 0) {
    fail("workflow.match.conditions", "must be a non-empty flat condition list");
  }

  return {
    conditions: match.conditions.map((condition, index) =>
      parseCondition(condition, `workflow.match.conditions[${index}]`),
    ),
    mode: match.mode,
  };
}

function parseSteps(value: unknown): WorkflowDefinition["steps"] {
  if (!Array.isArray(value) || value.length === 0) {
    return fail("workflow.steps", "must be a non-empty list");
  }

  const steps = value.map((input, index) => {
    const path = `workflow.steps[${index}]`;
    const step = objectAt(input, path);
    onlyKeys(step, ["delay", "id", "template"], path);
    return {
      delay: parseDuration(step.delay, `${path}.delay`),
      id: stableId(step.id, `${path}.id`),
      template: stableId(step.template, `${path}.template`),
    };
  });
  unique(
    steps.map((step) => step.id),
    "workflow.steps",
  );
  return steps;
}

export function validateWorkflowDefinition(input: unknown): WorkflowDefinition {
  const workflow = objectAt(input, "workflow");
  onlyKeys(
    workflow,
    ["anchor", "consent", "description", "enabled", "exit", "hubspot", "id", "match", "safety", "steps", "unsubscribe", "version"],
    "workflow",
  );

  const id = stableId(workflow.id, "workflow.id");
  if (!Number.isSafeInteger(workflow.version) || (workflow.version as number) <= 0) {
    fail("workflow.version", "must be a positive safe integer");
  }
  const enabled = booleanAt(workflow.enabled, "workflow.enabled");

  const hubspot = objectAt(workflow.hubspot, "workflow.hubspot");
  onlyKeys(hubspot, ["audience", "required_properties"], "workflow.hubspot");
  if (hubspot.audience !== "contacts") {
    fail("workflow.hubspot.audience", "must be contacts");
  }
  if (!Array.isArray(hubspot.required_properties) || hubspot.required_properties.length === 0) {
    fail("workflow.hubspot.required_properties", "must be a non-empty list");
  }
  const requiredProperties = hubspot.required_properties.map((property, index) =>
    hubspotProperty(property, `workflow.hubspot.required_properties[${index}]`),
  );
  unique(requiredProperties, "workflow.hubspot.required_properties");

  const anchor = objectAt(workflow.anchor, "workflow.anchor");
  onlyKeys(anchor, ["field"], "workflow.anchor");
  const anchorField = hubspotProperty(anchor.field, "workflow.anchor.field");

  const match = parseMatch(workflow.match);
  const referencedProperties = [anchorField, ...match.conditions.map((condition) => condition.field)];
  for (const property of referencedProperties) {
    if (!requiredProperties.includes(property)) {
      fail("workflow.hubspot.required_properties", `must include referenced property ${property}`);
    }
  }

  const safety = objectAt(workflow.safety, "workflow.safety");
  onlyKeys(safety, ["created_after_env", "dry_run", "recipient_allowlist_env"], "workflow.safety");
  const dryRun = booleanAt(safety.dry_run, "workflow.safety.dry_run");
  const createdAfterEnv = envVariable(safety.created_after_env, "workflow.safety.created_after_env");
  if (createdAfterEnv !== "ROLLOUT_CREATED_AFTER") {
    fail("workflow.safety.created_after_env", "must reference the reviewed ROLLOUT_CREATED_AFTER guardrail");
  }
  const recipientAllowlistEnv = envVariable(safety.recipient_allowlist_env, "workflow.safety.recipient_allowlist_env");
  if (recipientAllowlistEnv !== "RECIPIENT_ALLOWLIST") {
    fail("workflow.safety.recipient_allowlist_env", "must reference the reviewed RECIPIENT_ALLOWLIST guardrail");
  }

  const exit = objectAt(workflow.exit, "workflow.exit");
  onlyKeys(exit, ["when_match_becomes_false", "when_sequence_completes"], "workflow.exit");

  const consent = objectAt(workflow.consent, "workflow.consent");
  onlyKeys(consent, ["mode", "source", "subscription_id_env"], "workflow.consent");
  if (consent.source !== "hubspot") {
    fail("workflow.consent.source", "must be hubspot");
  }
  const consentMode = requiredString(consent.mode, "workflow.consent.mode");
  let parsedConsent: WorkflowConsent;
  if (consentMode === "selected_subscription") {
    const subscriptionIdEnv = envVariable(consent.subscription_id_env, "workflow.consent.subscription_id_env");
    if (subscriptionIdEnv !== "HUBSPOT_SUBSCRIPTION_ID") {
      fail("workflow.consent.subscription_id_env", "must reference the reviewed HUBSPOT_SUBSCRIPTION_ID setting");
    }
    parsedConsent = { source: "hubspot", mode: "selected_subscription", subscription_id_env: subscriptionIdEnv };
  } else if (consentMode === "suppression_only") {
    if (consent.subscription_id_env !== undefined) {
      fail("workflow.consent.subscription_id_env", "must not be set for suppression_only mode");
    }
    parsedConsent = { source: "hubspot", mode: "suppression_only" };
  } else {
    fail("workflow.consent.mode", "must be selected_subscription or suppression_only");
  }

  const unsubscribe = objectAt(workflow.unsubscribe, "workflow.unsubscribe");
  onlyKeys(unsubscribe, ["scope_env", "source", "subscription_id_env"], "workflow.unsubscribe");
  if (unsubscribe.source !== "hubspot") {
    fail("workflow.unsubscribe.source", "must be hubspot");
  }
  const unsubscribeScopeEnv = envVariable(unsubscribe.scope_env, "workflow.unsubscribe.scope_env");
  if (unsubscribeScopeEnv !== "HUBSPOT_UNSUBSCRIBE_SCOPE") {
    fail("workflow.unsubscribe.scope_env", "must reference the reviewed HUBSPOT_UNSUBSCRIBE_SCOPE setting");
  }
  const unsubscribeSubscriptionIdEnv = envVariable(
    unsubscribe.subscription_id_env,
    "workflow.unsubscribe.subscription_id_env",
  );
  if (unsubscribeSubscriptionIdEnv !== "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID") {
    fail(
      "workflow.unsubscribe.subscription_id_env",
      "must reference the reviewed HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID setting",
    );
  }

  const description = workflow.description === undefined
    ? undefined
    : requiredString(workflow.description, "workflow.description");

  return {
    anchor: { field: anchorField },
    consent: parsedConsent,
    ...(description === undefined ? {} : { description }),
    enabled,
    exit: {
      when_match_becomes_false: booleanAt(exit.when_match_becomes_false, "workflow.exit.when_match_becomes_false"),
      when_sequence_completes: booleanAt(exit.when_sequence_completes, "workflow.exit.when_sequence_completes"),
    },
    hubspot: {
      audience: "contacts",
      required_properties: requiredProperties,
    },
    id,
    match,
    safety: {
      created_after_env: createdAfterEnv,
      dry_run: dryRun,
      recipient_allowlist_env: recipientAllowlistEnv,
    },
    steps: parseSteps(workflow.steps),
    unsubscribe: {
      scope_env: "HUBSPOT_UNSUBSCRIBE_SCOPE",
      source: "hubspot",
      subscription_id_env: "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID",
    },
    version: workflow.version as number,
  };
}

export function validateWorkflowSet(inputs: readonly unknown[]): WorkflowDefinition[] {
  const workflows = inputs.map((input) => validateWorkflowDefinition(input));
  unique(
    workflows.map((workflow) => workflow.id),
    "workflows",
  );
  return workflows;
}
