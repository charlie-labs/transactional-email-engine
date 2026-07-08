# Architecture and data flow

## Committed state: implementation present, activation topology absent

The Worker exports HTTP, scheduled, and Queue handlers. The source includes D1 repositories, HubSpot reads/writes, workflow evaluation, consent checks, template rendering, and a Cloudflare Email Service sender. `wrangler.example.jsonc` deliberately omits the resources that would activate those paths.

![Architecture diagram separating the inert committed repository from adopter-owned hosted resources](assets/inert-runtime-architecture.svg)

The example has no `routes`, `triggers`, `queues`, or `send_email` section; it disables `workers_dev` and preview URLs. D1 identifiers are adopter-owned placeholders. Copying the file is not a deployment procedure.

## Automatic runtime flow

1. A scheduled invocation parses global safety and rollout configuration.
2. If authorized, it reads bounded HubSpot contact pages and evaluates the checked-in workflow.
3. D1 records workflow versions, enrollments, steps, attempts, events, and scan cursors.
4. Due steps are placed on an adopter-configured Queue.
5. The Queue consumer re-checks workflow/hash, rollout, freshness, consent, idempotency, unsubscribe configuration, and sender gates.
6. Only an authorized item reaches the Cloudflare Email Service binding.

Provider outcomes are classified as sent, permanently rejected, ambiguous, or locally blocked. Ambiguous outcomes require D1 idempotency reconciliation before retry.

## Local no-side-effect flow

![Local demo flow from synthetic files through validation and rendering to zero queue and send effects](assets/local-demo-flow.svg)

`bun run demo` sets sending off and dry run on, renders with a reserved `example.invalid` unsubscribe URL, and asserts zero Queue and sender calls. `bun run preview:emails` writes HTML under `.wrangler/`; it does not instantiate D1 or provider clients.

## D1 state

Migrations define workflow versions, enrollments, scheduled steps, append-only send attempts, events, contact-scan cursors, and default-disabled backfill runs/items. A partial unique index permits at most one successful attempt for a workflow/contact/step tuple.

See [migrations/README.md](../migrations/README.md) and [Backfill operations](backfill.md).

## Intentionally omitted hosted resources

The repository does not define or mutate a deployed Worker, public route, cron trigger, Queue binding, sender binding, hosted D1 database, Access layer, provider credentials, sender verification, or production monitoring. These are adopter-owned concerns requiring a separate review.
