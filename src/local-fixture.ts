import type { Env } from "./env";

export interface LocalFixture {
  fixtureId: string;
  recipient: string;
}

export type SafetyVars = Pick<
  Env,
  | "DEPLOY_ENV"
  | "GLOBAL_DRY_RUN"
  | "GLOBAL_SEND_ENABLED"
  | "RECIPIENT_ALLOWLIST"
  | "ROLLOUT_CREATED_AFTER"
>;

export interface LocalFixtureResult {
  fixtureId: string;
  outcome: "blocked";
  reasons: string[];
  sideEffects: {
    enqueue: false;
    send: false;
  };
}

export const LOCAL_FAIL_CLOSED_VARS: SafetyVars = {
  DEPLOY_ENV: "local",
  GLOBAL_DRY_RUN: "true",
  GLOBAL_SEND_ENABLED: "false",
};

export function simulateLocalFixture(
  fixture: LocalFixture,
  vars: SafetyVars = LOCAL_FAIL_CLOSED_VARS,
): LocalFixtureResult {
  const reasons = ["runtime-not-implemented"];

  if (vars.DEPLOY_ENV !== "local") {
    reasons.push("local-fixture-requires-local-environment");
  }

  if (vars.GLOBAL_SEND_ENABLED !== "true") {
    reasons.push("global-send-disabled");
  }

  if (vars.GLOBAL_DRY_RUN !== "false") {
    reasons.push("global-dry-run-enabled");
  }

  if (!vars.RECIPIENT_ALLOWLIST) {
    reasons.push("recipient-allowlist-unset");
  }

  if (!vars.ROLLOUT_CREATED_AFTER) {
    reasons.push("rollout-created-after-unset");
  }

  return {
    fixtureId: fixture.fixtureId,
    outcome: "blocked",
    reasons,
    sideEffects: {
      enqueue: false,
      send: false,
    },
  };
}
