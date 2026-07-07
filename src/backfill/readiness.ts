import type { RuntimeAssetRegistry } from "../runtime/assets";
import { BackfillValidationError } from "./contracts";

export type BackfillMode = "disabled" | "manual";

export interface BackfillActivationEnvironment {
  BACKFILL_APPLY_ENABLED?: string;
  BACKFILL_MODE?: string;
  GLOBAL_DRY_RUN?: string;
  GLOBAL_SEND_ENABLED?: string;
}

export interface BackfillOperationalReadiness {
  durableSnapshotComplete: boolean;
  senderReady: boolean;
  unsubscribeReady: boolean;
}

export interface BackfillReadinessResult {
  applyAuthorized: boolean;
  checks: Readonly<Record<string, boolean>>;
  mode: BackfillMode;
  planAuthorized: true;
}

function exactBoolean(value: string | undefined, expected: "false" | "true"): boolean {
  return value === expected;
}

export function evaluateBackfillReadiness(input: {
  assets: RuntimeAssetRegistry;
  environment: BackfillActivationEnvironment;
  operational?: BackfillOperationalReadiness;
  workflowId?: string;
  workflowVersion?: number;
}): BackfillReadinessResult {
  const mode: BackfillMode = input.environment.BACKFILL_MODE === "manual" ? "manual" : "disabled";
  const workflow = input.workflowId === undefined
    ? input.assets.listWorkflows()[0]
    : input.assets.getWorkflow(input.workflowId, input.workflowVersion);
  const templatesReady = workflow !== undefined && workflow.definition.steps.every((step) => input.assets.getTemplate(step.template) !== undefined);
  const operational = input.operational ?? {
    durableSnapshotComplete: false,
    senderReady: false,
    unsubscribeReady: false,
  };
  const checks = {
    applyEnabled: exactBoolean(input.environment.BACKFILL_APPLY_ENABLED, "true"),
    durableSnapshotComplete: operational.durableSnapshotComplete,
    globalDryRunDisabled: exactBoolean(input.environment.GLOBAL_DRY_RUN, "false"),
    globalSendEnabled: exactBoolean(input.environment.GLOBAL_SEND_ENABLED, "true"),
    manualMode: mode === "manual",
    senderReady: operational.senderReady,
    templatesReady,
    unsubscribeReady: operational.unsubscribeReady,
    workflowReady: workflow !== undefined && workflow.enabled,
  };
  return { applyAuthorized: Object.values(checks).every(Boolean), checks, mode, planAuthorized: true };
}

export function assertBackfillApplyReady(result: BackfillReadinessResult): void {
  if (!result.applyAuthorized) throw new BackfillValidationError("backfill apply is unavailable because activation gates are not all satisfied");
}
