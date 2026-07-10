# Contributing

Thanks for helping improve Transactional Email Engine. This project is a source-only public-preview reference implementation for the Cloudflare and HubSpot path. Contributions should preserve that focused scope and its fail-closed safety posture.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before opening a change

- Use GitHub Issues for reproducible bugs, focused enhancements, and documentation gaps. Review [SUPPORT.md](SUPPORT.md) before filing operational questions.
- For suspected vulnerabilities, follow [SECURITY.md](SECURITY.md). Do not disclose security reports in public issues or pull requests.
- Keep proposals specific to the supported Cloudflare Worker, D1, Queues, Cloudflare Email Service, and HubSpot integration. Provider-neutral abstractions and managed-service features are outside the current preview scope.

## Development setup

Use Bun 1.2.22 and the checked-in lockfile:

```sh
bun install --frozen-lockfile
bun run check
```

The default examples and validation paths must remain synthetic and inert. Do not add real credentials, customer data, live provider identifiers, enabled sends, active backfills, deployable routes, or production resources.

## Pull requests

Keep each pull request focused and explain:

- the problem and intended behavior;
- safety implications for consent, unsubscribe handling, idempotency, sending, and backfill behavior;
- tests and documentation changed;
- the exact validation commands run.

Add or update tests for behavior changes. Changes to workflow or template assets must keep generated runtime assets current. Changes affecting release contents must pass the current-tree and full-history release scans.

Maintainers may close changes that broaden scope, weaken fail-closed controls, include sensitive data, or cannot be maintained within this public-preview project.

## License

By submitting a contribution, you agree that it may be distributed under the repository's [MIT License](LICENSE).
