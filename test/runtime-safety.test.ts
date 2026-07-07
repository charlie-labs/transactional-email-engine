import { describe, expect, test } from "bun:test";
import {
  APPROVED_AUTOMATIC_FOLLOWUP_STEPS,
  AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER,
  evaluateAutomaticRuntimeSafety,
  evaluateRecipientRollout,
  evaluateWorkflowStepAllowlist,
  LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS,
  parseRuntimeSafetyConfig,
  rolloutConfigForStep,
  summarizeRuntimeSafetyConfig,
  type RuntimeSafetyEnvironment,
} from "../src/runtime/safety";

const FIRST_STEP_ROLLOUT_CREATED_AFTER = "2026-07-04T12:00:00.000Z";

function environment(overrides: Partial<RuntimeSafetyEnvironment> = {}): RuntimeSafetyEnvironment {
  return {
    EVALUATION_BATCH_SIZE: "25",
    GLOBAL_DRY_RUN: "true",
    GLOBAL_SEND_ENABLED: "false",
    SEND_BATCH_SIZE: "5",
    ...overrides,
  };
}

describe("fail-closed runtime safety config", () => {
  test("preserves safe unset defaults without exposing values", () => {
    const config = parseRuntimeSafetyConfig(environment());
    expect(evaluateAutomaticRuntimeSafety(config)).toEqual({
      authorized: false,
      reasons: ["global-send-disabled", "global-dry-run", "missing-recipient-allowlist", "missing-rollout-created-after", "missing-workflow-step-allowlist"],
    });
    expect(summarizeRuntimeSafetyConfig(config)).toEqual({
      evaluationBatchSize: 25,
      globalDryRun: true,
      globalSendEnabled: false,
      recipientAllowlistConfigured: false,
      recipientAllowlistCount: 0,
      recipientRolloutMode: "allowlist",
      rolloutCreatedAfterConfigured: false,
      sendBatchSize: 5,
      workflowStepAllowlistConfigured: false,
      workflowStepAllowlistCount: 0,
    });
  });

  test("derives the only accepted step entries from the bundled workflow registry", () => {
    expect(APPROVED_AUTOMATIC_FOLLOWUP_STEPS).toEqual([
      "example-onboarding@v1:after-24h",
      "example-onboarding@v1:after-72h",
      "example-onboarding@v1:after-5d",
    ]);
    expect(LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS).toEqual([
      "example-onboarding@v1:after-72h",
      "example-onboarding@v1:after-5d",
    ]);
    expect(() => parseRuntimeSafetyConfig(environment({
      AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: "other-workflow@v1:after-24h",
    }))).toThrow("selected workflow asset registry");
  });

  test.each([
    { GLOBAL_SEND_ENABLED: "TRUE" },
    { GLOBAL_DRY_RUN: " false" },
    { EVALUATION_BATCH_SIZE: "0" },
    { SEND_BATCH_SIZE: "101" },
    { RECIPIENT_ALLOWLIST: "person@example.test, person2@example.test" },
    { RECIPIENT_ALLOWLIST: "Person@example.test" },
    { RECIPIENT_ALLOWLIST: "person@example.test,person@example.test" },
    { RECIPIENT_ROLLOUT_MODE: "all" },
    { ROLLOUT_CREATED_AFTER: "2026-06-01" },
    { AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: "example-onboarding:after-72h" },
  ])("rejects ambiguous or invalid runtime config %#", (overrides) => {
    expect(() => parseRuntimeSafetyConfig(environment(overrides))).toThrow();
  });

  test("authorizes the exact registry-derived legacy profile", () => {
    const config = parseRuntimeSafetyConfig(environment({
      AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: LEGACY_APPROVED_AUTOMATIC_FOLLOWUP_STEPS.join(","),
      GLOBAL_DRY_RUN: "false",
      GLOBAL_SEND_ENABLED: "true",
      RECIPIENT_ALLOWLIST: "person@example.test",
      ROLLOUT_CREATED_AFTER: AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER,
    }));
    expect(evaluateAutomaticRuntimeSafety(config)).toEqual({ authorized: true, reasons: [] });
    expect(evaluateRecipientRollout("person@example.test", "2026-07-02T04:00:01.000Z", config)).toEqual({ authorized: true, reasons: [] });
    expect(evaluateWorkflowStepAllowlist({ workflowId: "example-onboarding", workflowVersion: 1, stepId: "after-72h" }, config)).toEqual({ authorized: true, reasons: [] });
    expect(evaluateWorkflowStepAllowlist({ workflowId: "example-onboarding", workflowVersion: 1, stepId: "after-24h" }, config)).toEqual({ authorized: false, reasons: ["workflow-step-not-allowlisted"] });
  });

  test("authorizes the exact registry-derived prospective profile and applies the first-step cutoff", () => {
    const config = parseRuntimeSafetyConfig(environment({
      AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: APPROVED_AUTOMATIC_FOLLOWUP_STEPS.join(","),
      FIRST_STEP_ROLLOUT_CREATED_AFTER,
      GLOBAL_DRY_RUN: "false",
      GLOBAL_SEND_ENABLED: "true",
      RECIPIENT_ROLLOUT_MODE: "created-after",
      ROLLOUT_CREATED_AFTER: AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER,
    }));
    expect(evaluateAutomaticRuntimeSafety(config)).toEqual({ authorized: true, reasons: [] });
    expect(evaluateRecipientRollout("person@example.test", "2026-07-03T00:00:00.000Z", rolloutConfigForStep("after-24h", "after-24h", config))).toEqual({ authorized: false, reasons: ["recipient-before-or-at-rollout-cutoff"] });
  });

  test("rejects reordered or incomplete profiles", () => {
    for (const allowlist of [[...APPROVED_AUTOMATIC_FOLLOWUP_STEPS].reverse().join(","), APPROVED_AUTOMATIC_FOLLOWUP_STEPS.slice(0, 2).join(",")]) {
      const config = parseRuntimeSafetyConfig(environment({
        AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: allowlist,
        FIRST_STEP_ROLLOUT_CREATED_AFTER,
        GLOBAL_DRY_RUN: "false",
        GLOBAL_SEND_ENABLED: "true",
        RECIPIENT_ROLLOUT_MODE: "created-after",
        ROLLOUT_CREATED_AFTER: AUTOMATIC_FOLLOWUP_ROLLOUT_CREATED_AFTER,
      }));
      expect(evaluateAutomaticRuntimeSafety(config)).toEqual({ authorized: false, reasons: ["invalid-automatic-followup-profile"] });
    }
  });
});
