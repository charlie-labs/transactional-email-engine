import fixture from "../fixtures/backfill/synthetic-population.json";
import { PUBLIC_DEMO_RUNTIME_ASSETS } from "../src/runtime/assets";
import type { BackfillSource, BackfillSubject } from "../src/backfill/contracts";
import { generateBackfillPlan } from "../src/backfill/plan";
import { evaluateBackfillReadiness } from "../src/backfill/readiness";

export function syntheticBackfillSource(pageSize = 2): BackfillSource {
  const subjects = fixture.subjects as readonly BackfillSubject[];
  return {
    snapshot: fixture.snapshot,
    async listPage({ cursor, limit }) {
      const offset = cursor === undefined ? 0 : Number(cursor.slice("page:".length));
      const size = Math.min(pageSize, limit);
      const items = subjects.slice(offset, offset + size);
      const next = offset + items.length;
      return next >= subjects.length ? { complete: true, items } : { complete: false, items, nextCursor: `page:${next}` };
    },
  };
}

export async function syntheticBackfillPlan() {
  return generateBackfillPlan({
    assets: PUBLIC_DEMO_RUNTIME_ASSETS,
    checks: {
      hasPriorSuccess: async (subject) => subject.properties.synthetic_prior_success === true,
      isSuppressed: async (subject) => subject.properties.synthetic_suppressed === true,
    },
    request: {
      asOf: "2026-06-02T12:00:00.000Z",
      lowerBoundInclusive: "2026-05-01T00:00:00.000Z",
      maxItems: 100,
      maxPageSize: 2,
      maxPages: 10,
      maxScanned: 100,
      upperBoundExclusive: "2026-06-01T00:00:00.000Z",
      workflowId: "example-onboarding",
      workflowVersion: 1,
    },
    source: syntheticBackfillSource(),
  });
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "readiness") {
    console.log(JSON.stringify(evaluateBackfillReadiness({
      assets: PUBLIC_DEMO_RUNTIME_ASSETS,
      environment: {
        BACKFILL_APPLY_ENABLED: process.env.BACKFILL_APPLY_ENABLED,
        BACKFILL_MODE: process.env.BACKFILL_MODE,
        GLOBAL_DRY_RUN: process.env.GLOBAL_DRY_RUN,
        GLOBAL_SEND_ENABLED: process.env.GLOBAL_SEND_ENABLED,
      },
      workflowId: "example-onboarding",
      workflowVersion: 1,
    }), null, 2));
  } else if (command === "plan") {
    console.log(JSON.stringify((await syntheticBackfillPlan()).public, null, 2));
  } else throw new Error("expected readiness or plan");
}
