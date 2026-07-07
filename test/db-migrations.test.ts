import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyOrderedMigrations, validateMigrations } from "../scripts/validate-migrations";

describe("generic D1 runtime migrations", () => {
  test("apply cleanly in order", async () => {
    expect(await validateMigrations()).toEqual([
      "0001_runtime_state.sql",
      "0002_runtime_scan_cursors.sql",
      "0003_read_only_operations_indexes.sql",
      "0004_backfill_state.sql",
    ]);
  });

  test("preserve successful-send idempotency", async () => {
    const database = new Database(":memory:", { strict: true });
    await applyOrderedMigrations(database);
    const index = database.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'send_attempts_successful_send_unique'").get();
    expect(index?.sql).toContain("WHERE status = 'sent'");
    database.close();
  });

  test("enforces immutable backfill staging and executor boundaries", async () => {
    const database = new Database(":memory:", { strict: true });
    await applyOrderedMigrations(database);
    database.run("INSERT INTO backfill_runs (id, plan_digest, workflow_id, workflow_version, workflow_hash, source_snapshot_hash, as_of, upper_bound_exclusive, item_count, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", ["run", "a".repeat(64), "workflow", 1, "b".repeat(64), "c".repeat(64), 2, 1, 1, "staging", 1]);
    database.run("INSERT INTO backfill_items (run_id, ordinal, subject_id, action, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", ["run", 0, "opaque", "enroll", "pending", 1, 1]);
    expect(() => database.run("UPDATE backfill_items SET subject_id = ? WHERE run_id = ?", ["changed", "run"])).toThrow();
    expect(() => database.run("UPDATE backfill_items SET state = ? WHERE run_id = ?", ["sent", "run"])).toThrow();
    database.close();
  });
});
