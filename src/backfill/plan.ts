import { compareCanonicalStrings, canonicalJson, sha256 } from "../workflows/hash";
import { evaluateMatch } from "../workflows/evaluator";
import type { RuntimeAssetRegistry } from "../runtime/assets";
import {
  assertSha256,
  BackfillValidationError,
  normalizeBackfillPlanRequest,
  normalizedRequestForDigest,
  type BackfillEligibilityChecks,
  type BackfillExclusionReason,
  type BackfillPlan,
  type BackfillPlanRequestInput,
  type BackfillSource,
  type BackfillSubject,
} from "./contracts";

const OPAQUE_ID = /^[^\r\n]{1,512}$/;
const CURSOR = /^[^\r\n]{1,1024}$/;
const STRICT_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
export const BACKFILL_SCHEDULE_POLICY = { id: "workflow-anchor-delays", version: 1 } as const;

function anchorMilliseconds(value: unknown): number | undefined {
  if (typeof value !== "string" || !STRICT_UTC.test(value)) return undefined;
  const milliseconds = Date.parse(value);
  return Number.isSafeInteger(milliseconds) && new Date(milliseconds).toISOString() ===
    (value.includes(".") ? value : value.replace("Z", ".000Z")) ? milliseconds : undefined;
}

function increment(counts: Record<BackfillExclusionReason, number>, reason: BackfillExclusionReason): void {
  counts[reason] += 1;
}

function validatePage(page: unknown, pageSize: number): asserts page is {
  complete: boolean; items: readonly BackfillSubject[]; nextCursor?: string;
} {
  if (typeof page !== "object" || page === null || Array.isArray(page)) {
    throw new BackfillValidationError("source returned a malformed page");
  }
  const candidate = page as Record<string, unknown>;
  const unsupported = Object.keys(candidate).filter((key) => !["complete", "items", "nextCursor"].includes(key));
  if (unsupported.length > 0) throw new BackfillValidationError("source returned a page with unsupported fields");
  if (typeof candidate.complete !== "boolean" || !Array.isArray(candidate.items)) {
    throw new BackfillValidationError("source returned an incomplete or malformed page");
  }
  if (candidate.items.length > pageSize) throw new BackfillValidationError("source page exceeded the requested page-size ceiling");
  if (candidate.complete) {
    if (candidate.nextCursor !== undefined) throw new BackfillValidationError("complete source page must not include a next cursor");
  } else if (typeof candidate.nextCursor !== "string" || !CURSOR.test(candidate.nextCursor)) {
    throw new BackfillValidationError("incomplete source page must include a valid next cursor");
  }
}

export async function generateBackfillPlan(input: {
  assets: RuntimeAssetRegistry;
  checks: BackfillEligibilityChecks;
  request: BackfillPlanRequestInput;
  source: BackfillSource;
}): Promise<BackfillPlan> {
  const request = normalizeBackfillPlanRequest(input.request);
  const workflow = input.assets.getWorkflow(request.workflowId, request.workflowVersion);
  if (workflow === undefined) throw new BackfillValidationError("requested workflow asset is unavailable");
  assertSha256(workflow.definitionHash, "workflow definition hash");
  const templateHashes: Record<string, string> = {};
  for (const step of workflow.definition.steps) {
    const template = input.assets.getTemplate(step.template);
    if (template === undefined) throw new BackfillValidationError("requested workflow template asset is unavailable");
    templateHashes[step.template] = assertSha256(template.templateHash, "template hash");
  }
  if (typeof input.source.snapshot !== "string" || input.source.snapshot.trim() === "") {
    throw new BackfillValidationError("source snapshot must be a non-empty immutable reference");
  }

  const reasonCounts: Record<BackfillExclusionReason, number> = {
    "anchor-invalid": 0,
    "before-lower-bound": 0,
    "eligibility-blocked": 0,
    "eligibility-no-match": 0,
    "prior-success": 0,
    "suppressed": 0,
    "upper-bound-reached": 0,
  };
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  const selected: BackfillSubject[] = [];
  let scanned = 0;
  let cursor: string | undefined;
  let complete = false;

  for (let pageNumber = 1; pageNumber <= request.maxPages; pageNumber += 1) {
    const page = await input.source.listPage({ ...(cursor === undefined ? {} : { cursor }), limit: request.maxPageSize });
    validatePage(page, request.maxPageSize);
    scanned += page.items.length;
    if (scanned > request.maxScanned) throw new BackfillValidationError("source scan exceeded maxScanned");
    for (const subject of page.items) {
      if (typeof subject !== "object" || subject === null || typeof subject.id !== "string" ||
        !OPAQUE_ID.test(subject.id) || typeof subject.properties !== "object" || subject.properties === null ||
        Array.isArray(subject.properties)) {
        throw new BackfillValidationError("source returned a malformed subject");
      }
      if (Object.keys(subject).some((key) => key !== "id" && key !== "properties")) {
        throw new BackfillValidationError("source returned a subject with unsupported fields");
      }
      if (seenIds.has(subject.id)) throw new BackfillValidationError("source returned a duplicate opaque subject ID");
      seenIds.add(subject.id);
      const anchor = anchorMilliseconds(subject.properties[workflow.definition.anchor.field]);
      if (anchor === undefined) increment(reasonCounts, "anchor-invalid");
      else if (request.lowerBoundInclusiveMilliseconds !== undefined && anchor < request.lowerBoundInclusiveMilliseconds) increment(reasonCounts, "before-lower-bound");
      else if (anchor >= request.upperBoundExclusiveMilliseconds) increment(reasonCounts, "upper-bound-reached");
      else {
        const evaluation = evaluateMatch(workflow.definition.match, subject.properties, new Date(request.asOfMilliseconds));
        if (evaluation.outcome === "blocked") increment(reasonCounts, "eligibility-blocked");
        else if (!evaluation.matched) increment(reasonCounts, "eligibility-no-match");
        else if (await input.checks.hasPriorSuccess(subject)) increment(reasonCounts, "prior-success");
        else if (await input.checks.isSuppressed(subject)) increment(reasonCounts, "suppressed");
        else {
          selected.push(subject);
          if (selected.length > request.maxItems) throw new BackfillValidationError("eligible population exceeded maxItems");
        }
      }
    }
    if (page.complete) {
      complete = true;
      break;
    }
    const nextCursor = page.nextCursor as string;
    if (seenCursors.has(nextCursor)) throw new BackfillValidationError("source repeated a pagination cursor");
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  if (!complete) throw new BackfillValidationError("source pagination exceeded maxPages before a complete snapshot was read");

  selected.sort((left, right) => compareCanonicalStrings(left.id, right.id));
  const orderedTemplateHashes = Object.fromEntries(Object.entries(templateHashes).sort(([left], [right]) => compareCanonicalStrings(left, right)));
  const digest = await sha256(canonicalJson({
    action: "enroll-existing-eligible-population",
    limits: { maxItems: request.maxItems, maxPageSize: request.maxPageSize, maxPages: request.maxPages, maxScanned: request.maxScanned },
    reasonCounts,
    request: normalizedRequestForDigest(request),
    schedulePolicy: BACKFILL_SCHEDULE_POLICY,
    selectedOpaqueSubjectIds: selected.map((subject) => subject.id),
    source: { asOf: request.asOf, snapshot: input.source.snapshot },
    templateHashes: orderedTemplateHashes,
    workflow: { definitionHash: workflow.definitionHash, id: workflow.definition.id, version: workflow.definition.version },
  }));
  const excluded = Object.values(reasonCounts).reduce((total, count) => total + count, 0);
  return {
    public: {
      asOf: request.asOf,
      counts: { excluded, scanned, selected: selected.length },
      digest,
      ...(request.lowerBoundInclusive === undefined ? {} : { lowerBoundInclusive: request.lowerBoundInclusive }),
      reasonCounts,
      schedulePolicy: BACKFILL_SCHEDULE_POLICY,
      sideEffects: { databaseWrites: false, enqueue: false, providerAccess: false, send: false },
      templateHashes: orderedTemplateHashes,
      upperBoundExclusive: request.upperBoundExclusive,
      workflow: { definitionHash: workflow.definitionHash, id: workflow.definition.id, version: workflow.definition.version },
    },
    selected,
  };
}
