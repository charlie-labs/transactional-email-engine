# Mustache templates

Templates use `<template-key>.(subject|html|text).mustache`. Each step requires a subject and at least one body format. The strict renderer supports escaped variables and comments only, fails closed for missing variables, and records a SHA-256 bundle hash. Partials, sections, and unescaped values stay out of the v0 rules layer.


The synthetic `example-onboarding` bundles require only the generic `unsubscribe_url` variable. The local demo injects an invalid example URL and never contacts a provider. A separately activated runtime injects a recipient-specific encrypted link that binds the reviewed unsubscribe policy. Templates must not construct provider URLs. v0.1 does not expose HubSpot Brands/business-unit or legal-basis/explanation inputs.

Preview all bundles locally with `bun run preview:emails`, then open `.wrangler/email-previews/index.html`. See [workflow and template authoring](../docs/authoring.md) for strict syntax, asset generation, and screenshot reproduction.
