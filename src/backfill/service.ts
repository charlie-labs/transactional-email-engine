import { sha256 } from "../workflows/hash";
import type { BackfillPlan, BackfillSubject } from "./contracts";
import { BackfillValidationError } from "./contracts";
import { assertBackfillApplyReady, type BackfillReadinessResult } from "./readiness";
import type { BackfillRepository } from "./state";

export type BackfillExecutorOutcome = "accepted" | "ambiguous" | "rejected";

export interface BackfillExecutor {
  execute(subject: BackfillSubject): Promise<BackfillExecutorOutcome>;
}

export interface BackfillFreshCheck {
  check(subject: BackfillSubject): Promise<"eligible" | "ineligible" | "suppressed">;
}

export function backfillConfirmation(digest: string): string {
  return `confirm-backfill-plan:${digest}`;
}

export async function backfillRunId(digest: string): Promise<string> {
  return `backfill:${(await sha256(`run:${digest}`)).slice(0, 32)}`;
}

async function processClaim(input: {
  executor: BackfillExecutor;
  freshCheck: BackfillFreshCheck;
  repository: BackfillRepository;
  runId: string;
  subject: BackfillSubject;
  ordinal: number;
}): Promise<"clean" | "held" | "skipped"> {
  const fresh = await input.freshCheck.check(input.subject);
  await input.repository.markBoundary(input.runId, input.ordinal);
  if (fresh !== "eligible") {
    await input.repository.markItem(input.runId, input.ordinal, "skipped");
    return "skipped";
  }
  const outcome = await input.executor.execute(input.subject);
  if (outcome === "accepted") {
    await input.repository.markItem(input.runId, input.ordinal, "sent");
    return "clean";
  }
  if (outcome === "rejected") {
    await input.repository.markItem(input.runId, input.ordinal, "skipped");
    await input.repository.holdRun(input.runId);
    return "held";
  }
  await input.repository.markItem(input.runId, input.ordinal, "dead_lettered");
  await input.repository.holdRun(input.runId);
  return "held";
}

export async function applyBackfillCanary(input: {
  confirmation: string;
  executor: BackfillExecutor;
  freshCheck: BackfillFreshCheck;
  plan: BackfillPlan;
  readiness: BackfillReadinessResult;
  recomputePlan: () => Promise<BackfillPlan>;
  repository: BackfillRepository;
}): Promise<{ executorCalls: number; outcome: "canary-complete" | "held" | "no-items"; runId: string }> {
  assertBackfillApplyReady(input.readiness);
  if (input.confirmation !== backfillConfirmation(input.plan.public.digest)) {
    throw new BackfillValidationError("operator confirmation is not bound to the exact plan digest");
  }
  const recomputed = await input.recomputePlan();
  if (recomputed.public.digest !== input.plan.public.digest) {
    throw new BackfillValidationError("backfill plan digest drifted before durable staging");
  }
  const runId = await backfillRunId(input.plan.public.digest);
  const existing = await input.repository.getRun(runId);
  if (existing?.state === "completed") return { executorCalls: 0, outcome: "canary-complete", runId };
  if (existing?.state === "held") return { executorCalls: 0, outcome: "held", runId };
  await input.repository.createOrLoadRun({ digest: input.plan.public.digest, id: runId, itemCount: input.plan.selected.length });
  await input.repository.stageItems(runId, input.plan.selected);
  await input.repository.activate(runId);
  const claims = await input.repository.claim(runId, 1);
  if (claims.length === 0) {
    if (input.plan.selected.length === 0) await input.repository.completeRun(runId);
    return { executorCalls: 0, outcome: "no-items", runId };
  }
  const claim = claims[0] as (typeof claims)[number];
  let executorCalls = 0;
  const outcome = await processClaim({
    executor: { execute: async (subject) => { executorCalls += 1; return input.executor.execute(subject); } },
    freshCheck: input.freshCheck,
    ordinal: claim.ordinal,
    repository: input.repository,
    runId,
    subject: claim.subject,
  });
  return { executorCalls, outcome: outcome === "held" ? "held" : "canary-complete", runId };
}

export async function resumeBackfill(input: {
  executor: BackfillExecutor;
  freshCheck: BackfillFreshCheck;
  maxItems: number;
  repository: BackfillRepository;
  runId: string;
}): Promise<{ executorCalls: number; processed: number; stopped: "complete" | "held" | "no-progress" | "limit" }> {
  if (!Number.isSafeInteger(input.maxItems) || input.maxItems <= 0 || input.maxItems > 500) throw new BackfillValidationError("resume maxItems must be between 1 and 500");
  const run = await input.repository.getRun(input.runId);
  if (run === undefined) throw new BackfillValidationError("backfill run not found");
  if (run.state === "held") return { executorCalls: 0, processed: 0, stopped: "held" };
  if (run.state === "completed") return { executorCalls: 0, processed: 0, stopped: "complete" };
  let executorCalls = 0;
  let processed = 0;
  while (processed < input.maxItems) {
    const claims = await input.repository.claim(input.runId, 1);
    if (claims.length === 0) {
      const items = await input.repository.getItems(input.runId);
      if (items.every((item) => item.state !== "pending" && item.state !== "processing")) {
        await input.repository.completeRun(input.runId);
        return { executorCalls, processed, stopped: "complete" };
      }
      return { executorCalls, processed, stopped: "no-progress" };
    }
    const claim = claims[0] as (typeof claims)[number];
    const outcome = await processClaim({
      executor: { execute: async (subject) => { executorCalls += 1; return input.executor.execute(subject); } },
      freshCheck: input.freshCheck,
      ordinal: claim.ordinal,
      repository: input.repository,
      runId: input.runId,
      subject: claim.subject,
    });
    processed += 1;
    if (outcome === "held") return { executorCalls, processed, stopped: "held" };
  }
  return { executorCalls, processed, stopped: "limit" };
}

export async function aggregateBackfillStatus(repository: BackfillRepository, runId: string): Promise<{
  counts: Record<"deadLettered" | "pending" | "processing" | "sent" | "skipped", number>;
  state: string;
}> {
  const run = await repository.getRun(runId);
  if (run === undefined) throw new BackfillValidationError("backfill run not found");
  const counts = { deadLettered: 0, pending: 0, processing: 0, sent: 0, skipped: 0 };
  for (const item of await repository.getItems(runId)) {
    if (item.state === "dead_lettered") counts.deadLettered += 1;
    else counts[item.state] += 1;
  }
  return { counts, state: run.state };
}
