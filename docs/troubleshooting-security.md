# Troubleshooting, security, and privacy

## Common local failures

- **Frozen install fails:** use Bun 1.2.22 and confirm `bun.lock` was not edited.
- **Runtime assets are stale:** run `bun run generate:runtime-assets`, then `bun run validate:runtime-assets`.
- **Preview variable is missing:** use a synthetic `--var name=value`; never paste customer data.
- **Visual capture cannot find a browser:** install Playwright/Chromium locally and confirm `playwright screenshot --help` works. CI does not install a browser.
- **Automatic runtime remains blocked:** expected committed behavior. Do not weaken gates for local review.
- **Unsubscribe returns generic `400`:** diagnose with synthetic tests; never log token, subscriber, secret, or raw provider payload.

## Security and privacy boundaries

- Use reserved `example.test` and `example.invalid` domains.
- Never commit credentials, private keys, contacts, tenant IDs, hosted dashboard exports, raw provider responses, or production screenshots.
- Treat unsubscribe tokens and URLs as sensitive even though payloads are encrypted.
- Keep `package.json` private; this is source review material, not a published package.
- Preserve safe global and backfill defaults.
- Run `bun run scan:internal-references` and `bun run scan:secrets` before publishing.

An adopter must review licensing and separately own provisioning, secrets, least privilege, sender verification, operator authentication, abuse controls, observability, retention, incident response, reconciliation, recovery, compliance review, and rollback.

See [Architecture](architecture.md), [Configuration](configuration.md), and [HTTP routes](http-routes.md).
