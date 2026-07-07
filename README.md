# Cloudflare + HubSpot email workflow candidate

This orphan branch is a **pre-release open-source candidate**. It contains a small, synthetic Cloudflare Worker + D1 + HubSpot workflow runtime for review. Hosted deployment and live sending are not supported from this checkpoint.

## Safety invariants

- Cloudflare and HubSpot are explicit provider choices, not provider-neutral abstractions.
- `GLOBAL_SEND_ENABLED` defaults to `false`.
- `GLOBAL_DRY_RUN` defaults to `true`.
- No Queue producer, cron trigger, sender binding, custom domain, or live route is configured.
- Consent, successful-send idempotency, unsubscribe-token validation, and ambiguous provider outcomes fail closed.
- Automatic delivery requires an exact `workflow@version:step` allowlist entry before enqueue and again after a delivery claim.
- `ROLLOUT_CREATED_AFTER` is the broad recipient-created cutoff. `FIRST_STEP_ROLLOUT_CREATED_AFTER` is a stricter cutoff for the first workflow step and is re-evaluated immediately before enqueue and send.
- Unsubscribe links bind the normalized subscriber to a versioned HubSpot write policy inside an encrypted token; the URL exposes neither the subscriber nor the selected subscription ID.
- Backfill planning is a local, deterministic operator workflow over checked-in synthetic fixtures. Apply and resume are unavailable by default and no hosted admin route exists.

## Local review

Requires Bun 1.2.22.

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun test
bun run validate:runtime-assets
bun run validate:assets
bun run validate:migrations
bun run validate:wrangler
bun run scan:internal-references
bun run scan:secrets
bun run backfill:readiness
bun run backfill:plan
bun run demo
bun run db:migrate:local
bun run build
```

`bun run demo` uses only committed synthetic fixtures. It performs no credential lookup or network request and reports zero enqueue and send operations.

## Manual backfill boundary

`bun run backfill:plan` fully paginates a checked-in synthetic population, evaluates the normal workflow match rules, applies injected prior-success and suppression checks, and prints only aggregate counts, reason counts, normalized bounds, asset hashes, and a deterministic plan digest. It never prints subject identities, addresses, cursors, rendered content, or provider data. Planning performs no database write, enqueue, send, or provider access.

`bun run backfill:readiness` shows the fail-closed activation gates. Committed defaults are `BACKFILL_MODE=disabled`, `BACKFILL_APPLY_ENABLED=false`, `GLOBAL_SEND_ENABLED=false`, and `GLOBAL_DRY_RUN=true`. The repository intentionally ships no apply/resume CLI and no production source or executor adapter.

The library contract requires all of the following before a separately implemented operator adapter can call the executor boundary: manual mode, apply enabled, global sending enabled, global dry-run disabled, valid checked workflow/templates, sender and selected-subscription unsubscribe readiness, an exact recomputed digest, digest-bound operator confirmation, a complete immutable durable snapshot, a one-item initial canary, and a fresh eligibility/consent check. Confirmation records operator intent; it is not authentication. Production operator authentication and authorization are deployment responsibilities outside v0.1.

Durable `backfill_runs` and `backfill_items` states model immutable staging, bounded resume, terminal rejection, and held ambiguous outcomes. They do not form a second campaign engine: selected items enter the same checked-in workflow action through an injected executor. Production provider/source adapters, hosted routes, authentication, and release activation remain deliberately deferred.

`wrangler.example.jsonc` is inert and uses adopter-owned placeholders. Copying it is not an activation step; a separate reviewed release must define hosted resources and live-send controls.

## HubSpot unsubscribe policy

Send consent and unsubscribe writes are separate controls:

The neutral example workflow requires only `email`, `createdate`, and `setup_completed_at`; runtime consent checks add HubSpot's generic suppression properties automatically. No tenant-specific external identifier property is required.

- `HUBSPOT_SUBSCRIPTION_ID` is the selected-subscription **send-consent** input.
- `HUBSPOT_UNSUBSCRIBE_SCOPE` controls the **unsubscribe write** and defaults to `selected_subscription` when unset or blank.
- `HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID` is required for selected-subscription links. It must be a positive safe integer and is forbidden for `global_email`.
- `HUBSPOT_UNSUBSCRIBE_SCOPE=global_email` is the only account-wide opt-in. Confirmation copy identifies that action as account-wide.
- `HUBSPOT_PRIVATE_APP_TOKEN` is required only when a confirmed POST performs a HubSpot write, not for rendering or the local demo.

Missing, malformed, mismatched, legacy, or unscoped policy data fails closed. Selected-subscription failures never fall back to global unsubscribe. v0.1 supports only the default HubSpot account brand and sends no `businessUnitId`. Legal-basis and explanation fields are intentionally unsupported because this candidate does not model a reviewed paired configuration for them.

The committed example includes only the non-activating default scope. It includes no token, unsubscribe subscription ID, public unsubscribe origin, token secret, sender binding, or Queue binding, so it cannot perform a provider write or live delivery.

No license is included in this checkpoint.
