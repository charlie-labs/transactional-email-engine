<!--
Editorial note — complete these checks before publication:
- Replace PUBLIC_REPOSITORY_URL with the final public repository URL.
- Replace RELEASE_TAG_URL and RELEASE_DATE with the published tag URL and date.
- Replace MAINTAINER_PROFILE_URL after the maintainer has been confirmed publicly.
- Replace SECURITY_REPORTING_MECHANISM with the approved private reporting channel.
- Confirm the final copyright and ownership wording.
- Confirm the repository rename/publication, committed MIT LICENSE, tag, and support settings.
-->

# Open sourcing Transactional Email Engine

*A safety-first reference implementation for building lifecycle email with Cloudflare Workers, D1, Queues, Cloudflare Email Service, and HubSpot.*

Transactional email often begins as a small request: send a welcome note after signup, follow up when onboarding stalls, or notify a customer when something important changes. The first template is easy. The difficult part arrives immediately after it: deciding who is eligible, scheduling work reliably, preventing duplicate sends, respecting consent, handling ambiguous provider outcomes, and giving operators enough evidence to understand what happened.

Those concerns are usually spread across application code, automation tools, provider settings, and undocumented operational knowledge. We built Transactional Email Engine to make the decisions visible in one codebase. Today we are preparing to open source it as a practical reference for teams using Cloudflare and HubSpot.

## What we are releasing

Transactional Email Engine is a source-only implementation of a small lifecycle email system. It is intentionally opinionated about its providers and explicit about its boundaries. It is not a hosted service, a universal marketing automation platform, or a deploy button.

The repository includes a Cloudflare Worker with scheduled, Queue, and HTTP handlers; D1 migrations for durable workflow state; HubSpot contact reads and policy checks; YAML workflow definitions; strict Mustache email templates; unsubscribe handling; local previews; synthetic fixtures; and validation scripts designed to catch unsafe release artifacts.

At runtime, a scheduled invocation can scan bounded pages of contacts and evaluate them against a versioned workflow. Eligible steps are recorded in D1 and placed on a Queue. The consumer then re-checks workflow identity, rollout authorization, freshness, consent, idempotency, unsubscribe configuration, and global delivery gates before reaching the email binding. Attempts and outcomes remain available for reconciliation, including the uncomfortable but important case where a provider result is ambiguous.

That architecture is deliberately concrete. Cloudflare Workers, D1, Queues, and Cloudflare Email Service supply the execution and persistence layer; HubSpot supplies contact data and associated policy inputs. Adopters can see where each provider begins and ends instead of relying on a generic abstraction that conceals operational choices.

## Safety starts before deployment

Email systems can cause real harm with perfectly valid code. A duplicated job can flood inboxes. A stale eligibility decision can contact the wrong person. A missing unsubscribe value can turn a routine template change into a policy failure. A test fixture copied from production can leak customer data before anything is deployed.

The reference implementation therefore fails closed. Its committed example configuration has global sending disabled and dry run enabled. Backfill application is disabled. No live route, cron trigger, Queue producer, email binding, provider credential, or production resource identifier is included. The local demo uses synthetic contacts and reserved domains, renders the workflow, and asserts that both enqueue and send counts remain zero.

The delivery path also repeats important checks at the last responsible moment. Queue consumption does not assume that an earlier workflow decision is still valid: it checks authorization, workflow version and hash, freshness, consent, idempotency, unsubscribe configuration, and sender gates again. That does not make a deployment safe automatically, but it gives adopters a reviewable foundation for their own controls.

## Try the local path

The repository is designed to be useful before any provider account is connected. With Bun 1.2.22 installed, the complete introductory path is:

```sh
bun install --frozen-lockfile
bun run demo
bun run preview:workflow
bun run preview:emails
```

No Cloudflare or HubSpot credentials are required. The demo validates and renders checked-in synthetic inputs while proving that no Queue item or email is sent. The workflow preview shows the parsed sequence, and the email preview writes a local index to `.wrangler/email-previews/index.html`. More detailed guides cover architecture, configuration, authoring, HubSpot policy, HTTP routes, backfill planning, and troubleshooting.

## A reference implementation, not a production promise

The intended first release is `v0.1.0-beta.1`: a public preview for advanced Cloudflare and HubSpot adopters who are comfortable reviewing infrastructure and application code. We expect it to be most valuable as a working example, a design vocabulary, and a starting point for an adopter-owned implementation.

It does not provision hosted resources, configure DNS or sender verification, install secrets, define an Access policy, or provide production monitoring and incident response. It does not include a production backfill source or executor, an apply or resume CLI, or a hosted operator route. Teams adopting it remain responsible for their data handling, provider configuration, consent interpretation, security review, rollout plan, observability, and rollback procedures.

Support for the preview is planned to be best effort through repository Issues, without an SLA. Security reports must use the private channel identified by `SECURITY_REPORTING_MECHANISM`, not a public issue.

## Release details and what comes next

The planned public repository will be available at `PUBLIC_REPOSITORY_URL`, with the first release at `RELEASE_TAG_URL` on `RELEASE_DATE`. The release is planned under the MIT License; final copyright and ownership wording remains pending approval. The public maintainer profile will be listed at `MAINTAINER_PROFILE_URL` once confirmed.

Those details are pre-publication markers, not claims that the staging repository is already public, licensed, or tagged. Before launch, we will confirm the final repository location, commit the approved license text, publish the release, enable the support and security paths, and verify every link in this post.

We are open sourcing Transactional Email Engine because reliable email deserves examples that include the awkward operational edges, not just the happy-path API call. If you work with Cloudflare and HubSpot, we would value feedback on the architecture, safety gates, documentation, and the missing pieces that would make the reference more useful. Once the public repository is live, try the credential-free demo, inspect the decisions, and tell us where the design can be clearer or safer.
