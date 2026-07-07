import { describe, expect, test } from "bun:test";
import { BUNDLED_RUNTIME_ASSETS } from "../src/runtime/assets";
import { resolveWorkflowUnsubscribePolicy, type RuntimeEnvironment } from "../src/runtime/orchestrator";

const workflow = BUNDLED_RUNTIME_ASSETS.getWorkflow("example-onboarding", 1)!.definition;

function environment(overrides: Partial<RuntimeEnvironment> = {}): RuntimeEnvironment {
  return {
    EMAIL_FROM: "notifications@example.test",
    EMAIL_REPLY_TO: "reply@example.test",
    EVALUATION_BATCH_SIZE: "25",
    GLOBAL_DRY_RUN: "true",
    GLOBAL_SEND_ENABLED: "false",
    SEND_BATCH_SIZE: "5",
    ...overrides,
  };
}

describe("unsubscribe policy orchestration", () => {
  test("resolves selected subscription by default and fails closed when it is invalid", () => {
    expect(resolveWorkflowUnsubscribePolicy(workflow, environment({
      HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: "123456789",
    }))).toEqual({ scope: "selected_subscription", subscriptionId: "123456789", version: 1 });
    expect(resolveWorkflowUnsubscribePolicy(workflow, environment())).toBeUndefined();
    expect(resolveWorkflowUnsubscribePolicy(workflow, environment({
      HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: "invalid",
    }))).toBeUndefined();
  });

  test("permits global email only when explicit and rejects mixed scope configuration", () => {
    expect(resolveWorkflowUnsubscribePolicy(workflow, environment({
      HUBSPOT_UNSUBSCRIBE_SCOPE: "global_email",
    }))).toEqual({ scope: "global_email", version: 1 });
    expect(resolveWorkflowUnsubscribePolicy(workflow, environment({
      HUBSPOT_UNSUBSCRIBE_SCOPE: "global_email",
      HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: "123456789",
    }))).toBeUndefined();
  });
});
