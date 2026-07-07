import { describe, expect, test } from "bun:test";
import { evaluateMatch, normalizeRuleValue } from "../src/workflows/evaluator";
import { validateWorkflowDefinition } from "../src/workflows/schema";

function match(conditions: unknown[], mode: "all" | "any" = "all") {
  return validateWorkflowDefinition({
    id: "evaluation-sample",
    version: 1,
    enabled: false,
    safety: {
      dry_run: true,
      created_after_env: "ROLLOUT_CREATED_AFTER",
      recipient_allowlist_env: "RECIPIENT_ALLOWLIST",
    },
    hubspot: {
      audience: "contacts",
      required_properties: ["createdate", "email", "empty", "status", "stage", "activity_at"],
    },
    anchor: { field: "createdate" },
    match: { mode, conditions },
    steps: [{ id: "step-one", delay: "1d", template: "sample-template" }],
    exit: { when_match_becomes_false: true, when_sequence_completes: true },
    consent: { source: "hubspot", mode: "selected_subscription", subscription_id_env: "HUBSPOT_SUBSCRIPTION_ID" },
    unsubscribe: { source: "hubspot", scope_env: "HUBSPOT_UNSUBSCRIBE_SCOPE", subscription_id_env: "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID" },
  }).match;
}

const now = new Date("2026-06-02T12:00:00.000Z");

describe("deterministic flat evaluator", () => {
  test("covers every supported operator with explicit trimming", () => {
    const result = evaluateMatch(match([
      { field: "email", op: "present" },
      { field: "empty", op: "absent" },
      { field: "status", op: "equals", value: "ready" },
      { field: "stage", op: "not_equals", value: "complete" },
      { field: "createdate", op: "timestamp_older_than", duration: "1d" },
      { field: "activity_at", op: "timestamp_newer_than", duration: "1d" },
    ]), {
      activity_at: "2026-06-02T06:00:00.000Z",
      createdate: "2026-05-31T12:00:00.000Z",
      email: "  recipient@example.test  ",
      empty: "   ",
      stage: "new",
      status: " ready ",
    }, now);

    expect(result.outcome).toBe("match");
    expect(result.matched).toBeTrue();
    expect(result.conditions.every((condition) => condition.matched)).toBeTrue();
  });

  test("supports a flat any group", () => {
    const result = evaluateMatch(match([
      { field: "email", op: "absent" },
      { field: "status", op: "equals", value: "ready" },
    ], "any"), { email: "recipient@example.test", status: "ready" }, now);

    expect(result).toMatchObject({ matched: true, mode: "any", outcome: "match" });
  });

  test("fails closed for invalid timestamp input even when another any predicate matches", () => {
    const result = evaluateMatch(match([
      { field: "status", op: "equals", value: "ready" },
      { field: "createdate", op: "timestamp_older_than", duration: "1d" },
    ], "any"), { createdate: "2026-02-31T00:00:00Z", status: "ready" }, now);

    expect(result).toMatchObject({ matched: false, outcome: "blocked", reason: "invalid-rule-input" });
    expect(result.conditions[1]).toMatchObject({ reason: "invalid-timestamp" });
  });

  test("fails closed for unsupported values and invalid clocks", () => {
    expect(evaluateMatch(match([{ field: "status", op: "equals", value: "ready" }]), {
      status: { unsafe: true },
    }, now)).toMatchObject({ matched: false, outcome: "blocked", reason: "invalid-rule-input" });
    expect(evaluateMatch(match([{ field: "status", op: "equals", value: "ready" }]), {
      status: "ready",
    }, new Date("invalid"))).toMatchObject({ matched: false, outcome: "blocked", reason: "invalid-now" });
  });

  test("normalizes rule values without changing exact comparison case", () => {
    expect(normalizeRuleValue("  Ready  ")).toBe("Ready");
    expect(normalizeRuleValue("   ")).toBe("");
    expect(normalizeRuleValue(undefined)).toBeNull();
    expect(() => normalizeRuleValue(Number.NaN)).toThrow();
  });
});
