import { readFile } from "node:fs/promises";
import { parse } from "jsonc-parser";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const config = parse(await readFile("wrangler.example.jsonc", "utf8")) as Record<string, unknown>;
assert(config.main === "src/index.ts", "example config must point at the Worker entrypoint");
assert(config.workers_dev === false && config.preview_urls === false, "public preview endpoints must stay disabled");
assert(!("queues" in config) && !("triggers" in config) && !("routes" in config) && !("send_email" in config), "example config must not enable queues, cron, routes, or sender bindings");
const vars = config.vars as Record<string, unknown> | undefined;
assert(vars?.GLOBAL_SEND_ENABLED === "false", "global sending must stay disabled");
assert(vars?.GLOBAL_DRY_RUN === "true", "global dry-run must stay enabled");
assert(vars?.BACKFILL_MODE === "disabled", "backfill mode must stay disabled");
assert(vars?.BACKFILL_APPLY_ENABLED === "false", "backfill apply must stay disabled");
console.log("wrangler example: inert local-only defaults validated");
