# Workflow and template authoring

## Workflow definitions

Definitions are YAML or JSON under `workflows/`. The narrow schema supports stable IDs/versions, enabled and dry-run flags, HubSpot properties, an anchor, flat match conditions, fixed-delay template steps, exit rules, send consent, and unsubscribe environment references.

The checked-in `example-onboarding@v1` is enabled for local evaluation but remains `dry_run: true`. Nested orchestration expressions are unsupported.

```sh
bun run validate:assets
bun run generate:runtime-assets
bun run validate:runtime-assets
bun run preview:workflow
```

Commit `src/runtime/generated-assets.ts` when generation changes it.

## Mustache template bundles

Each key uses `<template-key>.subject.mustache`, `<template-key>.html.mustache`, and `<template-key>.text.mustache`. A subject and at least one body are required.

The renderer permits escaped variables and comments. It rejects missing variables, sections, partials, and unescaped/triple-brace variables. Templates receive `unsubscribe_url` from policy resolution and must not build provider URLs or embed subscription IDs.

Preview with `bun run preview:emails`, then open `.wrangler/email-previews/index.html`. Generated HTML remains ignored; only intentionally documented screenshots belong under `docs/assets/`.

See [templates/README.md](../templates/README.md) and [workflows/README.md](../workflows/README.md).
