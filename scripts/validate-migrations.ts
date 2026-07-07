import { Database } from "bun:sqlite";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const migrationName = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;
const requiredTables = ["workflow_versions", "workflow_scan_cursors", "enrollments", "scheduled_steps", "send_attempts", "workflow_events", "backfill_runs", "backfill_items"];
const requiredIndexes = ["scheduled_steps_due_idx", "send_attempts_successful_send_unique", "enrollments_workflow_id_hubspot_contact_id_unique", "backfill_runs_plan_digest_unique", "backfill_items_claim_idx"];

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export async function orderedMigrationFiles(directory = "migrations"): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".sql")).map((entry) => entry.name).sort();
  files.forEach((file, index) => {
    const match = migrationName.exec(file);
    assert(match && Number(match[1]) === index + 1, `${directory}: migrations must be contiguous from 0001`);
  });
  return files;
}

export async function applyOrderedMigrations(database: Database, directory = "migrations"): Promise<string[]> {
  database.exec("PRAGMA foreign_keys = ON;");
  const files = await orderedMigrationFiles(directory);
  for (const file of files) {
    const sql = await readFile(join(directory, file), "utf8");
    database.transaction(() => database.exec(sql))();
  }
  return files;
}

export async function validateMigrations(directory = "migrations"): Promise<string[]> {
  const database = new Database(":memory:", { strict: true });
  try {
    const files = await orderedMigrationFiles(directory);
    for (const file of files) database.exec(await readFile(join(directory, file), "utf8"));
    const objects = database.query<{ name: string; type: string }, []>("SELECT type, name FROM sqlite_master").all();
    const names = new Set(objects.map((object) => object.name));
    for (const name of [...requiredTables, ...requiredIndexes]) assert(names.has(name), `missing required D1 object: ${name}`);
    assert(database.query("PRAGMA foreign_key_check").all().length === 0, "migrations must pass foreign key validation");
    return files;
  } finally {
    database.close();
  }
}

if (import.meta.main) console.log(`migrations: validated ${(await validateMigrations()).length} local migration(s)`);
