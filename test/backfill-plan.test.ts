import { describe, expect, test } from "bun:test";
import { PUBLIC_DEMO_RUNTIME_ASSETS } from "../src/runtime/assets";
import type { BackfillSource, BackfillSourcePage, BackfillSubject } from "../src/backfill/contracts";
import { generateBackfillPlan } from "../src/backfill/plan";
import { syntheticBackfillPlan } from "../scripts/backfill-local";

const subject = (id: string, createdate = "2026-05-20T00:00:00.000Z", extra: Record<string, unknown> = {}): BackfillSubject => ({
  id,
  properties: { createdate, email: `${id}@example.test`, setup_completed_at: "", ...extra },
});

function source(pages: readonly BackfillSourcePage[], snapshot = "snapshot-v1"): BackfillSource {
  let index = 0;
  return { snapshot, listPage: async () => pages[index++] as BackfillSourcePage };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    asOf: "2026-06-02T12:00:00.000Z",
    lowerBoundInclusive: "2026-05-01T00:00:00.000Z",
    maxItems: 10,
    maxPageSize: 2,
    maxPages: 3,
    maxScanned: 10,
    upperBoundExclusive: "2026-06-01T00:00:00.000Z",
    workflowId: "example-onboarding",
    workflowVersion: 1,
    ...overrides,
  };
}

const checks = { hasPriorSuccess: async () => false, isSuppressed: async () => false };

describe("backfill deterministic planning", () => {
  test("is deterministic, aggregate-only, and side-effect free", async () => {
    const first = await syntheticBackfillPlan();
    const second = await syntheticBackfillPlan();
    expect(first.public).toEqual(second.public);
    expect(first.public.sideEffects).toEqual({ databaseWrites: false, enqueue: false, providerAccess: false, send: false });
    const output = JSON.stringify(first.public);
    for (const selected of first.selected) expect(output).not.toContain(selected.id);
    expect(first.public.counts).toEqual({ excluded: 3, scanned: 4, selected: 1 });
  });

  test("sorts opaque identities before hashing", async () => {
    const left = await generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: source([{ complete: true, items: [subject("z"), subject("a")] }]) });
    const right = await generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: source([{ complete: true, items: [subject("a"), subject("z")] }]) });
    expect(left.public.digest).toBe(right.public.digest);
  });

  test("binds source snapshot and workflow scheduling inputs", async () => {
    const first = await generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: source([{ complete: true, items: [subject("a")] }], "snapshot-one") });
    const second = await generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: source([{ complete: true, items: [subject("a")] }], "snapshot-two") });
    expect(first.public.digest).not.toBe(second.public.digest);
    expect(first.public.workflow.definitionHash).toHaveLength(64);
    expect(Object.values(first.public.templateHashes)).toHaveLength(3);
  });

  test("fully paginates and applies inclusive/exclusive bounds", async () => {
    const plan = await generateBackfillPlan({
      assets: PUBLIC_DEMO_RUNTIME_ASSETS,
      checks,
      request: request(),
      source: source([
        { complete: false, items: [subject("lower", "2026-05-01T00:00:00.000Z")], nextCursor: "next" },
        { complete: true, items: [subject("upper", "2026-06-01T00:00:00.000Z")] },
      ]),
    });
    expect(plan.public.counts).toEqual({ excluded: 1, scanned: 2, selected: 1 });
    expect(plan.public.reasonCounts["upper-bound-reached"]).toBe(1);
  });

  test("fails on duplicate opaque IDs", async () => {
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: source([{ complete: true, items: [subject("same"), subject("same")] }]) })).rejects.toThrow("duplicate opaque subject ID");
  });

  test("fails on repeated cursors", async () => {
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: source([
      { complete: false, items: [], nextCursor: "again" },
      { complete: false, items: [], nextCursor: "again" },
    ]) })).rejects.toThrow("repeated a pagination cursor");
  });

  test("fails on incomplete or malformed pages", async () => {
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: source([{ complete: false, items: [] }]) })).rejects.toThrow("next cursor");
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request(), source: { snapshot: "x", listPage: async () => ({ items: [] }) as never } })).rejects.toThrow("malformed page");
  });

  test("fails on page-size, scan, page, and item ceilings", async () => {
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request({ maxPageSize: 1 }), source: source([{ complete: true, items: [subject("a"), subject("b")] }]) })).rejects.toThrow("page-size ceiling");
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request({ maxScanned: 1 }), source: source([{ complete: true, items: [subject("a"), subject("b")] }]) })).rejects.toThrow("maxScanned");
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request({ maxPages: 1 }), source: source([{ complete: false, items: [], nextCursor: "next" }]) })).rejects.toThrow("maxPages");
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request({ maxItems: 1 }), source: source([{ complete: true, items: [subject("a"), subject("b")] }]) })).rejects.toThrow("maxItems");
  });

  test("uses workflow evaluation and injected delivery exclusions", async () => {
    const plan = await generateBackfillPlan({
      assets: PUBLIC_DEMO_RUNTIME_ASSETS,
      checks: { hasPriorSuccess: async (entry) => entry.id === "prior", isSuppressed: async (entry) => entry.id === "suppressed" },
      request: request({ maxPageSize: 4 }),
      source: source([{ complete: true, items: [subject("prior"), subject("suppressed"), subject("nomatch", undefined, { setup_completed_at: "done" }), subject("invalid", "invalid")] }]),
    });
    expect(plan.public.reasonCounts).toMatchObject({ "anchor-invalid": 1, "eligibility-no-match": 1, "prior-success": 1, suppressed: 1 });
  });

  test("requires canonical UTC and coherent bounds", async () => {
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request({ asOf: "2026-06-02T12:00:00Z" }), source: source([]) })).rejects.toThrow("canonical UTC");
    await expect(generateBackfillPlan({ assets: PUBLIC_DEMO_RUNTIME_ASSETS, checks, request: request({ lowerBoundInclusive: "2026-06-01T00:00:00.000Z" }), source: source([]) })).rejects.toThrow("earlier than");
  });
});
