import { canonicalJson } from "../workflows/hash";

const STRICT_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SHA256 = /^[a-f0-9]{64}$/;

export const BACKFILL_LIMITS = {
  maxItems: 10_000,
  maxPageSize: 500,
  maxPages: 1_000,
  maxScanned: 100_000,
} as const;

export interface BackfillPlanRequestInput {
  asOf: string;
  lowerBoundInclusive?: string;
  maxItems: number;
  maxPageSize: number;
  maxPages: number;
  maxScanned: number;
  upperBoundExclusive: string;
  workflowId: string;
  workflowVersion: number;
}

export interface NormalizedBackfillPlanRequest extends BackfillPlanRequestInput {
  asOfMilliseconds: number;
  lowerBoundInclusiveMilliseconds?: number;
  upperBoundExclusiveMilliseconds: number;
}

export interface BackfillSubject {
  id: string;
  properties: Readonly<Record<string, unknown>>;
}

export interface BackfillSourcePage {
  complete: boolean;
  items: readonly BackfillSubject[];
  nextCursor?: string;
}

export interface BackfillSource {
  readonly snapshot: string;
  listPage(input: { cursor?: string; limit: number }): Promise<BackfillSourcePage>;
}

export type BackfillExclusionReason =
  | "anchor-invalid"
  | "before-lower-bound"
  | "eligibility-blocked"
  | "eligibility-no-match"
  | "prior-success"
  | "suppressed"
  | "upper-bound-reached";

export interface BackfillEligibilityChecks {
  hasPriorSuccess(subject: BackfillSubject): Promise<boolean>;
  isSuppressed(subject: BackfillSubject): Promise<boolean>;
}

export interface BackfillPublicPlan {
  asOf: string;
  counts: { excluded: number; scanned: number; selected: number };
  digest: string;
  lowerBoundInclusive?: string;
  reasonCounts: Readonly<Record<BackfillExclusionReason, number>>;
  schedulePolicy: { id: string; version: number };
  sideEffects: { databaseWrites: false; enqueue: false; providerAccess: false; send: false };
  templateHashes: Readonly<Record<string, string>>;
  upperBoundExclusive: string;
  workflow: { definitionHash: string; id: string; version: number };
}

export interface BackfillPlan {
  public: BackfillPublicPlan;
  /** Kept inside the library boundary; callers must expose only `public`. */
  selected: readonly BackfillSubject[];
}

export class BackfillValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackfillValidationError";
  }
}

function strictUtc(value: unknown, field: string): { canonical: string; milliseconds: number } {
  if (typeof value !== "string" || !STRICT_UTC.test(value)) {
    throw new BackfillValidationError(`${field} must be canonical UTC with millisecond precision`);
  }
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds) || new Date(milliseconds).toISOString() !== value) {
    throw new BackfillValidationError(`${field} must be a valid canonical UTC timestamp`);
  }
  return { canonical: value, milliseconds };
}

function boundedPositive(value: unknown, field: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0 || Number(value) > maximum) {
    throw new BackfillValidationError(`${field} must be a positive integer no greater than ${maximum}`);
  }
  return Number(value);
}

export function normalizeBackfillPlanRequest(input: BackfillPlanRequestInput): NormalizedBackfillPlanRequest {
  const asOf = strictUtc(input.asOf, "asOf");
  const upper = strictUtc(input.upperBoundExclusive, "upperBoundExclusive");
  const lower = input.lowerBoundInclusive === undefined
    ? undefined
    : strictUtc(input.lowerBoundInclusive, "lowerBoundInclusive");
  if (upper.milliseconds > asOf.milliseconds) {
    throw new BackfillValidationError("upperBoundExclusive must not be later than asOf");
  }
  if (lower !== undefined && lower.milliseconds >= upper.milliseconds) {
    throw new BackfillValidationError("lowerBoundInclusive must be earlier than upperBoundExclusive");
  }
  if (!/^[a-z][a-z0-9-]*$/.test(input.workflowId)) {
    throw new BackfillValidationError("workflowId must be a stable lowercase identifier");
  }
  const workflowVersion = boundedPositive(input.workflowVersion, "workflowVersion", 1_000_000);
  return {
    asOf: asOf.canonical,
    asOfMilliseconds: asOf.milliseconds,
    ...(lower === undefined ? {} : {
      lowerBoundInclusive: lower.canonical,
      lowerBoundInclusiveMilliseconds: lower.milliseconds,
    }),
    maxItems: boundedPositive(input.maxItems, "maxItems", BACKFILL_LIMITS.maxItems),
    maxPageSize: boundedPositive(input.maxPageSize, "maxPageSize", BACKFILL_LIMITS.maxPageSize),
    maxPages: boundedPositive(input.maxPages, "maxPages", BACKFILL_LIMITS.maxPages),
    maxScanned: boundedPositive(input.maxScanned, "maxScanned", BACKFILL_LIMITS.maxScanned),
    upperBoundExclusive: upper.canonical,
    upperBoundExclusiveMilliseconds: upper.milliseconds,
    workflowId: input.workflowId,
    workflowVersion,
  };
}

export function assertSha256(value: string, field: string): string {
  if (!SHA256.test(value)) throw new BackfillValidationError(`${field} must be a lowercase SHA-256 digest`);
  return value;
}

export function normalizedRequestForDigest(request: NormalizedBackfillPlanRequest): unknown {
  return JSON.parse(canonicalJson({
    asOf: request.asOf,
    lowerBoundInclusive: request.lowerBoundInclusive ?? null,
    maxItems: request.maxItems,
    maxPageSize: request.maxPageSize,
    maxPages: request.maxPages,
    maxScanned: request.maxScanned,
    upperBoundExclusive: request.upperBoundExclusive,
    workflowId: request.workflowId,
    workflowVersion: request.workflowVersion,
  }));
}
