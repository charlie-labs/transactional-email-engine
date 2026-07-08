# Configuration reference

Committed values are examples, not production recommendations. Runtime parsing fails closed on malformed or incomplete activation profiles.

## Cloudflare bindings

| Name | Requirement | Purpose / committed state |
| --- | --- | --- |
| `DB` | Worker type requires it | D1 runtime state; example has adopter-owned placeholders. |
| `SEND_QUEUE` | Required to compose scheduled runtime | Queue producer; intentionally absent. |
| `EMAIL` | Required to compose delivery runtime | Email Service binding; intentionally absent. |

## Global controls and batching

| Name | Default | Rules |
| --- | --- | --- |
| `GLOBAL_SEND_ENABLED` | Example: `false` | Exact boolean string; `false` blocks runtime and delivery. |
| `GLOBAL_DRY_RUN` | Example: `true` | Exact boolean string; `true` blocks runtime and delivery. |
| `EVALUATION_BATCH_SIZE` | `25` | Integer 1–100. |
| `SEND_BATCH_SIZE` | `5` | Integer 1–100. |
| `DEPLOY_ENV` | Example: `local` | Local fixture label; not an activation switch. |

## Recipient rollout and step authorization

| Name | Default | Rules |
| --- | --- | --- |
| `RECIPIENT_ROLLOUT_MODE` | `allowlist` | `allowlist` or `created-after`. |
| `RECIPIENT_ALLOWLIST` | unset | Normalized comma-separated emails, no blanks/duplicates, maximum 100. Final sender gate requires a non-empty allowlist. |
| `ROLLOUT_CREATED_AFTER` | unset | Canonical UTC timestamp; recipients at or before it are blocked. Automatic activation recognizes only reviewed source profiles. |
| `FIRST_STEP_ROLLOUT_CREATED_AFTER` | unset | Optional stricter canonical UTC timestamp for the first step. |
| `AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST` | unset | Exact `workflow-id@vN:step-id` entries, no duplicates, maximum 20, all bundled. |

Bundled keys are `example-onboarding@v1:after-24h`, `example-onboarding@v1:after-72h`, and `example-onboarding@v1:after-5d`. Only exact reviewed combinations pass.

## Sender and unsubscribe links

| Name | Default | Rules |
| --- | --- | --- |
| `EMAIL_FROM` | unset | Required; normalized address matching `EMAIL_SENDER_DOMAIN` and binding configuration. |
| `EMAIL_REPLY_TO` | unset | Required; same consistency rules. |
| `EMAIL_SENDER_DOMAIN` | unset | Lowercase DNS domain for sender addresses. |
| `UNSUBSCRIBE_BASE_URL` | unset | Absolute HTTPS URL without credentials; links use `/unsubscribe`. |
| `UNSUBSCRIBE_TOKEN_SECRET` | unset | At least 32 trimmed characters, no line breaks. |

`EMAIL_UNSUBSCRIBE_URL` is only a standalone sender simulation input. The Worker supplies recipient-specific URLs.

## HubSpot

| Name | Default | Rules |
| --- | --- | --- |
| `HUBSPOT_PRIVATE_APP_TOKEN` | unset | Required for reads and confirmed writes; not local previews. |
| `HUBSPOT_SUBSCRIPTION_ID` | unset | Required only for selected-subscription **send consent**; positive safe integer. |
| `HUBSPOT_UNSUBSCRIBE_SCOPE` | `selected_subscription` | `selected_subscription` or explicit `global_email`. |
| `HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID` | unset | Required for selected-subscription unsubscribe; forbidden for global scope. |

## Manual backfill

| Name | Default | Rules |
| --- | --- | --- |
| `BACKFILL_MODE` | Example: `disabled` | Only exact `manual` satisfies the mode gate. |
| `BACKFILL_APPLY_ENABLED` | Example: `false` | Only exact `true` satisfies the apply gate. |

Backfill also requires sending on, dry run off, valid assets, sender/unsubscribe readiness, and a complete snapshot. No apply/resume CLI is shipped.

`ONE_OFF_TEST_SEND_MODE` and `ONE_OFF_TEST_SEND_REVIEW_ID` are unsupported markers whose presence blocks automatic runtime composition. `bun run validate:wrangler` enforces inert topology and safe defaults.
