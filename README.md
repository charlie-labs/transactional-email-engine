# Transactional Email Engine

Transactional Email Engine is a source-only reference implementation for teams building lifecycle email on Cloudflare and HubSpot. It shows how to evaluate versioned workflows, enforce consent and delivery gates, render strict Mustache templates, record state in D1, and deliver through Cloudflare Email Service without hiding the provider-specific decisions that make transactional email safe to operate.

![Overview of the source-only workflow engine, its no-send local review path, and the separate adopter-owned hosted activation boundary](docs/assets/readme-overview.svg)

The project is aimed at advanced adopters who want a concrete starting point rather than a hosted service or provider-neutral framework. It includes:

- a Cloudflare Worker with scheduled, Queue, and HTTP handlers;
- D1 migrations for workflows, enrollments, steps, attempts, events, and scan cursors;
- HubSpot contact scanning, consent checks, and unsubscribe policy boundaries;
- YAML workflow authoring and HTML/plain-text Mustache templates;
- synthetic fixtures, local previews, simulations, and release-safety validation.

### Review the complete sequence locally

![Gallery of three synthetic onboarding emails rendered locally with no provider or network activity](docs/assets/readme-preview-gallery.png)

<table>
  <tr>
    <td width="50%"><img src="docs/assets/readme-after-24h.png" alt="First synthetic onboarding reminder after 24 hours, captured from the local no-send preview" /></td>
    <td width="50%"><img src="docs/assets/readme-after-5d.png" alt="Final synthetic onboarding reminder after five days, captured from the local no-send preview" /></td>
  </tr>
  <tr>
    <td align="center"><strong>First reminder · after 24 hours</strong></td>
    <td align="center"><strong>Final reminder · after 5 days</strong></td>
  </tr>
</table>

## Quickstart

Use Bun **1.2.22**. The local review path requires no Cloudflare or HubSpot credentials.

```sh
bun install --frozen-lockfile
bun run demo
bun run preview:workflow
bun run preview:emails
```

These commands validate and render checked-in synthetic inputs. The demo asserts that Queue enqueue and email send counts remain zero; the preview commands do not instantiate provider clients. Open `.wrangler/email-previews/index.html` to review the generated email previews.

## Public-preview boundary

This repository is a pre-release reference implementation, not a one-command deployment or managed product. Its example configuration is intentionally inert: sending is disabled, dry run is enabled, backfill apply is disabled, and no live route, cron trigger, Queue producer, email binding, or deployable provider identifiers are configured. Adopters must separately design and review hosted resources, credentials, access controls, sender verification, monitoring, consent policy, rollout, and rollback.

The planned first release is a source-only `v0.1.0-beta.1` public preview under the [MIT License](LICENSE), with best-effort support through GitHub Issues and no SLA. The package remains `private: true` because the project is distributed as source rather than through a package registry. Until the release tag and final gates are completed, treat this repository as an unreleased candidate.

See [Support](SUPPORT.md), [Contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), the [Changelog](CHANGELOG.md), and the [Security Policy](SECURITY.md) for project expectations and reporting guidance.

## Documentation

**Understand the system**

- [Architecture and data flow](docs/architecture.md)
- [Configuration reference](docs/configuration.md)
- [HubSpot consent and unsubscribe policy](docs/hubspot-policy.md)
- [HTTP routes](docs/http-routes.md)

**Evaluate and extend it**

- [Local review and synthetic demo](docs/local-review.md)
- [Workflow and template authoring](docs/authoring.md)
- [Template notes](templates/README.md), [workflow notes](workflows/README.md), and [migration notes](migrations/README.md)

**Plan safe operation**

- [Backfill operations](docs/backfill.md)
- [Troubleshooting and security](docs/troubleshooting-security.md)
