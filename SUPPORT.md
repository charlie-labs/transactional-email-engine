# Support

Transactional Email Engine is a source-only public-preview reference implementation. It is not a hosted service, deployment product, or supported provider-neutral framework.

## Supported project scope

The documented path uses Cloudflare Workers, D1, Queues, Cloudflare Email Service, and HubSpot. Maintainers may consider reproducible defects and focused documentation improvements within that path.

Use [GitHub Issues](https://github.com/charlie-labs/transactional-email-engine/issues) for best-effort community support. Before opening an issue:

1. Remove credentials, customer data, account identifiers, and other sensitive information.
2. Reproduce the problem with synthetic inputs where possible.
3. Include the relevant version or commit, expected and actual behavior, and the smallest safe reproduction.
4. State whether you changed the fail-closed defaults for sending or backfills.

There is no response-time or resolution SLA. Issues may be closed when they are outside project scope, cannot be reproduced safely, depend on private provider/account configuration, or require operational support for a deployment.

## Not a support channel for vulnerabilities

Do not report suspected vulnerabilities in public issues. Follow [SECURITY.md](SECURITY.md) instead.

## Operational responsibility

Adopters are responsible for their own Cloudflare and HubSpot configuration, credentials, sender verification, access control, consent policy, monitoring, deployment, rollout, rollback, and incident response. The repository defaults are intentionally inert and are not production configuration.
