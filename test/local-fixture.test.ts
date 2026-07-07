import { describe, expect, test } from "bun:test";
import { LOCAL_FAIL_CLOSED_VARS, simulateLocalFixture } from "../src/local-fixture";

describe("local fixture simulation", () => {
  test("uses fake values and proves that scaffold execution is blocked", () => {
    const result = simulateLocalFixture({
      fixtureId: "fake-contact",
      recipient: "nobody@example.test",
    });

    expect(result).toEqual({
      fixtureId: "fake-contact",
      outcome: "blocked",
      reasons: [
        "runtime-not-implemented",
        "global-send-disabled",
        "global-dry-run-enabled",
        "recipient-allowlist-unset",
        "rollout-created-after-unset",
      ],
      sideEffects: {
        enqueue: false,
        send: false,
      },
    });
    expect(LOCAL_FAIL_CLOSED_VARS.DEPLOY_ENV).toBe("local");
  });

  test("cannot enqueue or send even if a caller attempts to relax variables", () => {
    const result = simulateLocalFixture(
      { fixtureId: "fake-contact", recipient: "nobody@example.test" },
      {
        DEPLOY_ENV: "local",
        GLOBAL_SEND_ENABLED: "true",
        GLOBAL_DRY_RUN: "false",
        RECIPIENT_ALLOWLIST: "nobody@example.test",
        ROLLOUT_CREATED_AFTER: "2099-01-01T00:00:00Z",
      },
    );

    expect(result.reasons).toEqual(["runtime-not-implemented"]);
    expect(result.sideEffects).toEqual({ enqueue: false, send: false });
  });
});
