import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";

export type RuntimeDatabase = DrizzleD1Database<typeof schema>;

export function createRuntimeDatabase(database: D1Database): RuntimeDatabase {
  return drizzle(database, { schema });
}
