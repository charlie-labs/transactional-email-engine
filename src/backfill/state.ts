import type { BackfillSubject } from "./contracts";

export const BACKFILL_RUN_STATES = ["staging", "active", "completed", "held"] as const;
export const BACKFILL_ITEM_STATES = ["pending", "processing", "sent", "skipped", "dead_lettered"] as const;
export type BackfillRunState = (typeof BACKFILL_RUN_STATES)[number];
export type BackfillItemState = (typeof BACKFILL_ITEM_STATES)[number];

export interface BackfillRunRecord {
  digest: string;
  id: string;
  itemCount: number;
  snapshotComplete: boolean;
  state: BackfillRunState;
}

export interface BackfillItemRecord {
  boundaryMarked: boolean;
  ordinal: number;
  state: BackfillItemState;
  subject: BackfillSubject;
}

export interface BackfillRepository {
  activate(runId: string): Promise<void>;
  claim(runId: string, limit: number): Promise<readonly BackfillItemRecord[]>;
  completeRun(runId: string): Promise<void>;
  createOrLoadRun(input: { digest: string; id: string; itemCount: number }): Promise<BackfillRunRecord>;
  getItems(runId: string): Promise<readonly BackfillItemRecord[]>;
  getRun(runId: string): Promise<BackfillRunRecord | undefined>;
  holdRun(runId: string): Promise<void>;
  markBoundary(runId: string, ordinal: number): Promise<void>;
  markItem(runId: string, ordinal: number, state: Extract<BackfillItemState, "dead_lettered" | "sent" | "skipped">): Promise<void>;
  stageItems(runId: string, subjects: readonly BackfillSubject[]): Promise<void>;
}

function cloneItem(item: BackfillItemRecord): BackfillItemRecord {
  return { ...item, subject: { id: item.subject.id, properties: { ...item.subject.properties } } };
}

export class MemoryBackfillRepository implements BackfillRepository {
  private readonly runs = new Map<string, BackfillRunRecord>();
  private readonly items = new Map<string, BackfillItemRecord[]>();

  async createOrLoadRun(input: { digest: string; id: string; itemCount: number }): Promise<BackfillRunRecord> {
    const existing = this.runs.get(input.id);
    if (existing !== undefined) {
      if (existing.digest !== input.digest || existing.itemCount !== input.itemCount) throw new Error("backfill run identity is immutable");
      return { ...existing };
    }
    const run: BackfillRunRecord = { ...input, snapshotComplete: false, state: "staging" };
    this.runs.set(input.id, run);
    return { ...run };
  }

  async stageItems(runId: string, subjects: readonly BackfillSubject[]): Promise<void> {
    const run = this.requiredRun(runId);
    if (run.state !== "staging") throw new Error("items may only be staged before activation");
    const existing = this.items.get(runId);
    const proposed = subjects.map((subject, ordinal) => ({ boundaryMarked: false, ordinal, state: "pending" as const, subject: { id: subject.id, properties: { ...subject.properties } } }));
    if (proposed.length !== run.itemCount) throw new Error("complete immutable item set is required");
    if (existing !== undefined) {
      if (existing.length !== proposed.length || existing.some((item, index) => item.subject.id !== proposed[index]?.subject.id)) {
        throw new Error("staged backfill item set is immutable");
      }
      return;
    }
    this.items.set(runId, proposed);
    this.runs.set(runId, { ...run, snapshotComplete: true });
  }

  async activate(runId: string): Promise<void> {
    const run = this.requiredRun(runId);
    if (!run.snapshotComplete || this.items.get(runId)?.length !== run.itemCount) throw new Error("complete durable snapshot required before activation");
    if (run.state === "active" || run.state === "completed") return;
    if (run.state !== "staging") throw new Error("held run cannot be activated");
    this.runs.set(runId, { ...run, state: "active" });
  }

  async claim(runId: string, limit: number): Promise<readonly BackfillItemRecord[]> {
    const run = this.requiredRun(runId);
    if (run.state !== "active") return [];
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("claim limit must be positive");
    const items = this.requiredItems(runId);
    const claimed: BackfillItemRecord[] = [];
    for (const item of items) {
      if (item.state === "pending" && claimed.length < limit) {
        item.state = "processing";
        claimed.push(cloneItem(item));
      }
    }
    return claimed;
  }

  async markBoundary(runId: string, ordinal: number): Promise<void> {
    const item = this.requiredItem(runId, ordinal);
    if (item.state !== "processing") throw new Error("executor boundary requires a processing item");
    item.boundaryMarked = true;
  }

  async markItem(runId: string, ordinal: number, state: Extract<BackfillItemState, "dead_lettered" | "sent" | "skipped">): Promise<void> {
    const item = this.requiredItem(runId, ordinal);
    if (item.state === state) return;
    if (item.state !== "processing" || !item.boundaryMarked) throw new Error("terminal item transition requires an immutable executor boundary");
    item.state = state;
  }

  async holdRun(runId: string): Promise<void> {
    const run = this.requiredRun(runId);
    this.runs.set(runId, { ...run, state: "held" });
  }

  async completeRun(runId: string): Promise<void> {
    const run = this.requiredRun(runId);
    const items = this.requiredItems(runId);
    if (items.some((item) => item.state === "pending" || item.state === "processing")) throw new Error("run cannot complete with open items");
    this.runs.set(runId, { ...run, state: "completed" });
  }

  async getRun(runId: string): Promise<BackfillRunRecord | undefined> {
    const run = this.runs.get(runId);
    return run === undefined ? undefined : { ...run };
  }

  async getItems(runId: string): Promise<readonly BackfillItemRecord[]> {
    return (this.items.get(runId) ?? []).map(cloneItem);
  }

  private requiredRun(runId: string): BackfillRunRecord {
    const run = this.runs.get(runId);
    if (run === undefined) throw new Error("backfill run not found");
    return run;
  }

  private requiredItems(runId: string): BackfillItemRecord[] {
    const items = this.items.get(runId);
    if (items === undefined) throw new Error("backfill item snapshot not found");
    return items;
  }

  private requiredItem(runId: string, ordinal: number): BackfillItemRecord {
    const item = this.requiredItems(runId)[ordinal];
    if (item === undefined) throw new Error("backfill item not found");
    return item;
  }
}
