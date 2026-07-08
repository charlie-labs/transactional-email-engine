# Local review and synthetic demo

## Prerequisites

- Bun **1.2.22** (the CI version).
- Git.
- Optional for PNG reproduction: a local Playwright CLI with Chromium already installed. CI does not download a browser.

No provider credentials are needed.

```sh
bun install --frozen-lockfile
bun run demo
bun run preview:workflow
bun run preview:emails
```

Expected demo properties include `authorized: false`, `globalDryRun: true`, `globalSendEnabled: false`, `enqueueCount: 0`, and `sendCount: 0`.

![Diagram of checked-in synthetic inputs producing local validation and previews without provider effects](assets/local-demo-flow.svg)

## Preview commands

```sh
bun run preview:workflow
bun run preview:emails
bun run preview:emails -- example-onboarding --var contact.first_name=Alex
```

## Reproduce the checked-in screenshot

```sh
bun run docs:visuals
```

This renders local HTML with a deterministic reserved-domain unsubscribe URL, opens `example-onboarding__after-24h.html` through a `file:` URL, and captures the PNG with locally installed Playwright/Chromium. It performs no network or provider operation. General previews still show visible placeholders for variables not supplied through `--var`.

![Local screenshot of the synthetic example onboarding 24-hour email preview](assets/example-onboarding-after-24h.png)

> **Source note:** `bun run docs:visuals`; synthetic sources are `workflows/example-onboarding.yaml`, `templates/example-onboarding-after-24h.*.mustache`, and `https://unsubscribe.example.invalid/confirm?token=synthetic-preview` supplied through the local preview CLI.

## Other local safety exercises

```sh
bun run scripts/run-local-fixture.ts
bun run scripts/simulate-hubspot-consent.ts
bun run backfill:readiness
bun run backfill:plan
bun run db:migrate:local
```

The simulations use reserved-domain data. Backfill planning prints aggregate counts and a deterministic digest, not recipient identities or rendered messages. Run `bun run check` for the complete repository gate.
