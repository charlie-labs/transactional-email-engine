import { describe, expect, test } from "bun:test";
import { PUBLIC_DEMO_RUNTIME_ASSETS } from "../src/runtime/assets";
import { syntheticBackfillPlan } from "../scripts/backfill-local";
import { evaluateBackfillReadiness } from "../src/backfill/readiness";
import { aggregateBackfillStatus, applyBackfillCanary, backfillConfirmation, resumeBackfill } from "../src/backfill/service";
import { MemoryBackfillRepository } from "../src/backfill/state";

const ready = () => evaluateBackfillReadiness({
  assets: PUBLIC_DEMO_RUNTIME_ASSETS,
  environment: { BACKFILL_APPLY_ENABLED: "true", BACKFILL_MODE: "manual", GLOBAL_DRY_RUN: "false", GLOBAL_SEND_ENABLED: "true" },
  operational: { durableSnapshotComplete: true, senderReady: true, unsubscribeReady: true },
  workflowId: "example-onboarding",
  workflowVersion: 1,
});

describe("backfill activation and state boundaries", () => {
  test("defaults refuse apply", async () => {
    const plan = await syntheticBackfillPlan();
    await expect(applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, plan, readiness: evaluateBackfillReadiness({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, environment: {} }), recomputePlan: syntheticBackfillPlan, repository: new MemoryBackfillRepository() })).rejects.toThrow("activation gates");
  });

  test("requires every explicit config and operational gate", () => {
    expect(ready().applyAuthorized).toBe(true);
    for (const key of ["BACKFILL_APPLY_ENABLED", "BACKFILL_MODE", "GLOBAL_DRY_RUN", "GLOBAL_SEND_ENABLED"] as const) {
      const environment = { BACKFILL_APPLY_ENABLED: "true", BACKFILL_MODE: "manual", GLOBAL_DRY_RUN: "false", GLOBAL_SEND_ENABLED: "true" };
      delete environment[key];
      expect(evaluateBackfillReadiness({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, environment, operational: { durableSnapshotComplete: true, senderReady: true, unsubscribeReady: true } }).applyAuthorized).toBe(false);
    }
  });

  test("rejects digest drift before any durable write", async () => {
    const plan = await syntheticBackfillPlan();
    const repository = new MemoryBackfillRepository();
    await expect(applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, plan, readiness: ready(), recomputePlan: async () => ({ ...plan, public: { ...plan.public, digest: "0".repeat(64) } }), repository })).rejects.toThrow("digest drifted");
    expect(await repository.getRun("missing")).toBeUndefined();
  });

  test("requires digest-bound confirmation", async () => {
    const plan = await syntheticBackfillPlan();
    await expect(applyBackfillCanary({ confirmation: "confirm", executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, plan, readiness: ready(), recomputePlan: syntheticBackfillPlan, repository: new MemoryBackfillRepository() })).rejects.toThrow("not bound");
  });

  test("stages immutably and claims exactly one initial canary", async () => {
    const plan = await syntheticBackfillPlan();
    const repository = new MemoryBackfillRepository();
    let calls = 0;
    const result = await applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => { calls += 1; return "accepted"; } }, freshCheck: { check: async () => "eligible" }, plan, readiness: ready(), recomputePlan: syntheticBackfillPlan, repository });
    expect(calls).toBe(1);
    expect(result.executorCalls).toBe(1);
    expect((await repository.getItems(result.runId)).filter((item) => item.state === "sent")).toHaveLength(1);
  });

  test("rechecks current eligibility immediately before executor", async () => {
    const plan = await syntheticBackfillPlan();
    let calls = 0;
    const result = await applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => { calls += 1; return "accepted"; } }, freshCheck: { check: async () => "suppressed" }, plan, readiness: ready(), recomputePlan: syntheticBackfillPlan, repository: new MemoryBackfillRepository() });
    expect(calls).toBe(0);
    expect(result.executorCalls).toBe(0);
  });

  test("known rejection is terminal and held without auto-retry", async () => {
    const plan = await syntheticBackfillPlan();
    const repository = new MemoryBackfillRepository();
    const applied = await applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => "rejected" }, freshCheck: { check: async () => "eligible" }, plan, readiness: ready(), recomputePlan: syntheticBackfillPlan, repository });
    const resumed = await resumeBackfill({ executor: { execute: async () => { throw new Error("must not execute"); } }, freshCheck: { check: async () => "eligible" }, maxItems: 10, repository, runId: applied.runId });
    expect(resumed).toMatchObject({ executorCalls: 0, stopped: "held" });
    expect((await aggregateBackfillStatus(repository, applied.runId)).counts.skipped).toBe(1);
  });

  test("ambiguous outcome is dead-lettered and never auto-retried", async () => {
    const plan = await syntheticBackfillPlan();
    const repository = new MemoryBackfillRepository();
    const applied = await applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => "ambiguous" }, freshCheck: { check: async () => "eligible" }, plan, readiness: ready(), recomputePlan: syntheticBackfillPlan, repository });
    const status = await aggregateBackfillStatus(repository, applied.runId);
    expect(status).toMatchObject({ state: "held", counts: { deadLettered: 1 } });
  });

  test("resume is bounded and completes clean work", async () => {
    const plan = await syntheticBackfillPlan();
    const expanded = { ...plan, selected: [...plan.selected, { id: "second", properties: { ...plan.selected[0]?.properties } }] };
    expanded.public = { ...plan.public, counts: { ...plan.public.counts, selected: 2 }, digest: "d".repeat(64) };
    const repository = new MemoryBackfillRepository();
    const applied = await applyBackfillCanary({ confirmation: backfillConfirmation(expanded.public.digest), executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, plan: expanded, readiness: ready(), recomputePlan: async () => expanded, repository });
    const limited = await resumeBackfill({ executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, maxItems: 1, repository, runId: applied.runId });
    expect(limited.processed).toBe(1);
    const complete = await resumeBackfill({ executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, maxItems: 1, repository, runId: applied.runId });
    expect(complete.stopped).toBe("complete");
  });

  test("exact rerun after durable completion performs zero executor calls", async () => {
    const plan = await syntheticBackfillPlan();
    const repository = new MemoryBackfillRepository();
    const first = await applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, plan, readiness: ready(), recomputePlan: syntheticBackfillPlan, repository });
    await resumeBackfill({ executor: { execute: async () => "accepted" }, freshCheck: { check: async () => "eligible" }, maxItems: 1, repository, runId: first.runId });
    const second = await applyBackfillCanary({ confirmation: backfillConfirmation(plan.public.digest), executor: { execute: async () => { throw new Error("must not execute"); } }, freshCheck: { check: async () => "eligible" }, plan, readiness: ready(), recomputePlan: syntheticBackfillPlan, repository });
    expect(second.executorCalls).toBe(0);
  });
});
