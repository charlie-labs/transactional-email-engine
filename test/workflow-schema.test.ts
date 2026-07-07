import { describe, expect, test } from "bun:test";
import { parseDuration, validateWorkflowDefinition, validateWorkflowSet } from "../src/workflows/schema";

function workflow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "sample-workflow",
    version: 1,
    enabled: false,
    description: "A disabled sample.",
    safety: {
      dry_run: true,
      created_after_env: "ROLLOUT_CREATED_AFTER",
      recipient_allowlist_env: "RECIPIENT_ALLOWLIST",
    },
    hubspot: {
      audience: "contacts",
      required_properties: ["email", "createdate", "setup_completed_at"],
    },
    anchor: { field: "createdate" },
    match: {
      mode: "all",
      conditions: [
        { field: "email", op: "present" },
        { field: "setup_completed_at", op: "absent" },
      ],
    },
    steps: [{ id: "after-48h", delay: "48h", template: "sample-after-48h" }],
    exit: {
      when_match_becomes_false: true,
      when_sequence_completes: true,
    },
    consent: {
      source: "hubspot",
      mode: "selected_subscription",
      subscription_id_env: "HUBSPOT_SUBSCRIPTION_ID",
    },
    unsubscribe: {
      source: "hubspot",
      scope_env: "HUBSPOT_UNSUBSCRIBE_SCOPE",
      subscription_id_env: "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID",
    },
    ...overrides,
  };
}

describe("workflow schema", () => {
  test("normalizes hour and day durations explicitly", () => {
    expect(parseDuration("48h")).toEqual({
      input: "48h",
      milliseconds: 172_800_000,
      normalized: "48h",
      unit: "hours",
      value: 48,
    });
    expect(parseDuration("3d")).toEqual({
      input: "3d",
      milliseconds: 259_200_000,
      normalized: "3d",
      unit: "days",
      value: 3,
    });
  });

  test.each(["0h", "1.5h", "30m", "-1d", "hour"])("rejects invalid delay %s", (delay) => {
    expect(() => parseDuration(delay)).toThrow();
  });

  test("validates the intentionally narrow workflow shape", () => {
    const parsed = validateWorkflowDefinition(workflow());
    expect(parsed.id).toBe("sample-workflow");
    expect(parsed.enabled).toBeFalse();
    expect(parsed.steps[0]?.delay.milliseconds).toBe(172_800_000);
  });

  test("parses explicit workflow kill-switch and dry-run controls independently of runtime gates", () => {
    expect(validateWorkflowDefinition(workflow({ enabled: true, safety: { dry_run: false, created_after_env: "ROLLOUT_CREATED_AFTER", recipient_allowlist_env: "RECIPIENT_ALLOWLIST" } }))).toMatchObject({ enabled: true, safety: { dry_run: false } });
    expect(() => validateWorkflowDefinition(workflow({ enabled: "true" }))).toThrow("workflow.enabled: must be a boolean");
    expect(() => validateWorkflowDefinition(workflow({ safety: { dry_run: "false", created_after_env: "ROLLOUT_CREATED_AFTER", recipient_allowlist_env: "RECIPIENT_ALLOWLIST" } }))).toThrow("workflow.safety.dry_run: must be a boolean");
  });

  test("rejects unstable and duplicate IDs", () => {
    expect(() => validateWorkflowDefinition(workflow({ id: "Sample Workflow" }))).toThrow("stable lowercase kebab-case ID");
    expect(() => validateWorkflowDefinition(workflow({
      steps: [
        { id: "same-step", delay: "1d", template: "sample-after-48h" },
        { id: "same-step", delay: "2d", template: "sample-after-72h" },
      ],
    }))).toThrow("duplicate ID same-step");
    expect(() => validateWorkflowSet([workflow(), workflow()])).toThrow("duplicate ID sample-workflow");
  });

  test("rejects nested rules instead of growing orchestration features", () => {
    expect(() => validateWorkflowDefinition(workflow({
      match: {
        mode: "all",
        conditions: [
          {
            mode: "any",
            conditions: [{ field: "email", op: "present" }],
          },
        ],
      },
    }))).toThrow();
  });

  test("rejects missing referenced HubSpot properties", () => {
    expect(() => validateWorkflowDefinition(workflow({
      hubspot: {
        audience: "contacts",
        required_properties: ["email", "setup_completed_at"],
      },
    }))).toThrow("must include referenced property createdate");
  });

  test("requires reviewed rollout and selected-subscription consent control names", () => {
    expect(() => validateWorkflowDefinition(workflow({ safety: { dry_run: true, created_after_env: "OTHER_CUTOFF", recipient_allowlist_env: "RECIPIENT_ALLOWLIST" } }))).toThrow("ROLLOUT_CREATED_AFTER");
    expect(() => validateWorkflowDefinition(workflow({ safety: { dry_run: true, created_after_env: "ROLLOUT_CREATED_AFTER", recipient_allowlist_env: "OTHER_ALLOWLIST" } }))).toThrow("RECIPIENT_ALLOWLIST");
    expect(() => validateWorkflowDefinition(workflow({ consent: { source: "hubspot", mode: "selected_subscription", subscription_id_env: "OTHER_SUBSCRIPTION" } }))).toThrow("HUBSPOT_SUBSCRIPTION_ID");
    expect(() => validateWorkflowDefinition(workflow({ unsubscribe: { source: "hubspot", scope_env: "OTHER_SCOPE", subscription_id_env: "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID" } }))).toThrow("HUBSPOT_UNSUBSCRIBE_SCOPE");
    expect(() => validateWorkflowDefinition(workflow({ unsubscribe: { source: "hubspot", scope_env: "HUBSPOT_UNSUBSCRIBE_SCOPE", subscription_id_env: "OTHER_SUBSCRIPTION" } }))).toThrow("HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID");
  });

  test("allows suppression-only consent without a subscription env", () => {
    expect(validateWorkflowDefinition(workflow({ consent: { source: "hubspot", mode: "suppression_only" } })).consent).toEqual({
      source: "hubspot",
      mode: "suppression_only",
    });
    expect(() => validateWorkflowDefinition(workflow({ consent: { source: "hubspot", mode: "suppression_only", subscription_id_env: "HUBSPOT_SUBSCRIPTION_ID" } }))).toThrow("must not be set");
    expect(() => validateWorkflowDefinition(workflow({ consent: { source: "hubspot", mode: "one_to_one" } }))).toThrow("selected_subscription or suppression_only");
  });
});
