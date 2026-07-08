# D1 migrations

These migrations create only the generic workflow runtime and default-disabled backfill state used by this candidate. Apply them locally with `bun run db:migrate:local`.

`0004_backfill_state.sql` adds immutable run/item staging with explicit held states and executor-boundary enforcement. It contains no provider schema, campaign-specific predicates, approval identities, or hosted activation resources. Production adapters and operator authentication remain separate deployment work.

Run `bun run validate:migrations` to apply migrations to in-memory SQLite and verify required tables, indexes, and foreign keys. See [architecture and D1 state](../docs/architecture.md) and [default-disabled backfill operations](../docs/backfill.md).
