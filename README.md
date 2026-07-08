# Transactional email workflow reference

This repository is a **pre-release, source-only reference implementation** for evaluating a small transactional email workflow on Cloudflare Workers, D1, Queues, Cloudflare Email Service, and HubSpot. It is ready for local review, not for a one-command hosted deployment.

The committed configuration is intentionally inert: `GLOBAL_SEND_ENABLED=false`, `GLOBAL_DRY_RUN=true`, backfill apply is disabled, and no live route, cron trigger, Queue producer, or email binding is configured.

![Inert runtime architecture showing omitted hosted resources and fail-closed delivery gates](docs/assets/inert-runtime-architecture.svg)

## Project status and non-goals

- Provider choices are explicit; this is not a provider-neutral framework.
- All examples and screenshots use checked-in synthetic fixtures and reserved domains.
- Hosted resource creation, DNS, Access, sender verification, secrets, deployment, and production operations are intentionally omitted.
- The repository does not ship a production backfill source/executor, apply CLI, resume CLI, or hosted operator route.
- No license has been selected yet. Until one is added, normal copyright restrictions apply.

## Five-minute local review

Requires [Bun 1.2.22](https://bun.sh/) and no provider credentials.

```sh
bun install --frozen-lockfile
bun run demo
bun run preview:workflow
bun run preview:emails
bun run validate:docs
```

`bun run demo` renders the checked-in workflow while proving enqueue and send counts remain zero. Email previews are written to `.wrangler/email-previews/index.html` using only local templates.

![Local browser capture of the synthetic example onboarding email after 24 hours](docs/assets/example-onboarding-after-24h.png)

> **Screenshot source:** generated from `workflows/example-onboarding.yaml`, `templates/example-onboarding-after-24h.*.mustache`, and a deterministic reserved-domain unsubscribe URL supplied to the local preview CLI. Reproduce with `bun run docs:visuals`. The command writes local files only; it requires a locally installed Playwright CLI with Chromium and contacts no provider.

## Documentation map

| Guide | Covers |
| --- | --- |
| [Architecture](docs/architecture.md) | Runtime components, data flow, D1 state, and omitted hosted topology |
| [Local review](docs/local-review.md) | Prerequisites, install, demo, previews, simulations, and visual reproduction |
| [Workflow and template authoring](docs/authoring.md) | YAML workflow shape, strict Mustache rules, and preview workflow |
| [Configuration reference](docs/configuration.md) | Complete categorized Worker binding and environment reference |
| [HubSpot policy](docs/hubspot-policy.md) | Metadata, send consent, unsubscribe scope, and provider boundaries |
| [HTTP routes](docs/http-routes.md) | `/unsubscribe`, methods, confirmation flow, generic failures, and headers |
| [Backfill operations](docs/backfill.md) | Local planning, activation gates, held states, monitoring, and containment |
| [Troubleshooting and security](docs/troubleshooting-security.md) | Common local failures, privacy boundaries, and deployment responsibilities |

Component-specific notes also live beside [templates](templates/README.md), [workflows](workflows/README.md), and [migrations](migrations/README.md).

## Safety boundary

Local commands do not need Cloudflare or HubSpot credentials. Never place real contacts, tokens, provider payloads, account identifiers, or hosted dashboard captures in fixtures or documentation. A future deployment must separately review provider resources, secrets, authentication, authorization, monitoring, consent policy, sender configuration, and rollback procedures.

See [Security Policy](SECURITY.md) for vulnerability reporting. This pre-release checkpoint has **no license yet** and makes no support or production-readiness promise.
