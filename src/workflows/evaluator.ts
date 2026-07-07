import type { ComparableValue, RuleCondition, WorkflowDefinition } from "./schema";

export type NormalizedValue = ComparableValue | null;

export interface ConditionEvaluation {
  field: string;
  matched: boolean;
  op: RuleCondition["op"];
  reason?: "invalid-timestamp" | "unsupported-value";
}

export interface MatchEvaluation {
  conditions: ConditionEvaluation[];
  matched: boolean;
  mode: WorkflowDefinition["match"]["mode"];
  outcome: "blocked" | "match" | "no-match";
  reason?: "invalid-now" | "invalid-rule-input";
}

export class WorkflowEvaluationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowEvaluationError";
  }
}

export function normalizeRuleValue(value: unknown): NormalizedValue {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value === "string") {
    return value.trim();
  }

  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return value;
    }
    throw new WorkflowEvaluationError("rule values must not contain non-finite numbers");
  }

  if (typeof value === "boolean") {
    return value;
  }

  throw new WorkflowEvaluationError("rule values must be strings, finite numbers, booleans, null, or undefined");
}

function isPresent(value: NormalizedValue): boolean {
  return value !== null && value !== "";
}

function timestampMilliseconds(value: NormalizedValue): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) {
    return undefined;
  }

  const [, year, month, day, hours, minutes, seconds, milliseconds = "0"] = match;
  const parts = [year, month, day, hours, minutes, seconds, milliseconds.padEnd(3, "0")].map(Number);
  const [numericYear, numericMonth, numericDay, numericHours, numericMinutes, numericSeconds, numericMilliseconds] = parts;
  const timestamp = Date.UTC(
    numericYear,
    numericMonth - 1,
    numericDay,
    numericHours,
    numericMinutes,
    numericSeconds,
    numericMilliseconds,
  );
  const date = new Date(timestamp);

  if (
    date.getUTCFullYear() !== numericYear ||
    date.getUTCMonth() !== numericMonth - 1 ||
    date.getUTCDate() !== numericDay ||
    date.getUTCHours() !== numericHours ||
    date.getUTCMinutes() !== numericMinutes ||
    date.getUTCSeconds() !== numericSeconds ||
    date.getUTCMilliseconds() !== numericMilliseconds
  ) {
    return undefined;
  }

  return timestamp;
}

function invalidCondition(condition: RuleCondition, reason: ConditionEvaluation["reason"]): ConditionEvaluation {
  return { field: condition.field, matched: false, op: condition.op, reason };
}

function evaluateCondition(
  condition: RuleCondition,
  properties: Readonly<Record<string, unknown>>,
  now: number,
): ConditionEvaluation {
  let actual: NormalizedValue;
  try {
    actual = normalizeRuleValue(properties[condition.field]);
  } catch {
    return invalidCondition(condition, "unsupported-value");
  }

  switch (condition.op) {
    case "present":
      return { field: condition.field, matched: isPresent(actual), op: condition.op };
    case "absent":
      return { field: condition.field, matched: !isPresent(actual), op: condition.op };
    case "equals":
      return { field: condition.field, matched: actual === normalizeRuleValue(condition.value), op: condition.op };
    case "not_equals":
      return { field: condition.field, matched: actual !== normalizeRuleValue(condition.value), op: condition.op };
    case "timestamp_older_than": {
      const timestamp = timestampMilliseconds(actual);
      return timestamp === undefined
        ? invalidCondition(condition, "invalid-timestamp")
        : { field: condition.field, matched: timestamp < now - condition.duration.milliseconds, op: condition.op };
    }
    case "timestamp_newer_than": {
      const timestamp = timestampMilliseconds(actual);
      return timestamp === undefined
        ? invalidCondition(condition, "invalid-timestamp")
        : { field: condition.field, matched: timestamp > now - condition.duration.milliseconds, op: condition.op };
    }
  }
}

export function evaluateMatch(
  match: WorkflowDefinition["match"],
  properties: Readonly<Record<string, unknown>>,
  now: Date,
): MatchEvaluation {
  const nowMilliseconds = now.getTime();
  if (!Number.isFinite(nowMilliseconds)) {
    return {
      conditions: [],
      matched: false,
      mode: match.mode,
      outcome: "blocked",
      reason: "invalid-now",
    };
  }

  const conditions = match.conditions.map((condition) =>
    evaluateCondition(condition, properties, nowMilliseconds),
  );
  if (conditions.some((condition) => condition.reason !== undefined)) {
    return {
      conditions,
      matched: false,
      mode: match.mode,
      outcome: "blocked",
      reason: "invalid-rule-input",
    };
  }

  const matched = match.mode === "all"
    ? conditions.every((condition) => condition.matched)
    : conditions.some((condition) => condition.matched);
  return {
    conditions,
    matched,
    mode: match.mode,
    outcome: matched ? "match" : "no-match",
  };
}
