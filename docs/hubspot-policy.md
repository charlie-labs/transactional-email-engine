# HubSpot metadata, consent, and unsubscribe policy

Send consent and unsubscribe writes are separate decisions and configuration surfaces.

![Policy flow showing send-consent checks separately from selected-subscription or explicit global unsubscribe writes](assets/consent-unsubscribe-policy.svg)

## Contact metadata and send consent

The example declares `email`, `createdate`, and `setup_completed_at`. Runtime checks add generic bad-address, bounce, hard-bounce, and global-opt-out fields.

Checks fail closed for archived/malformed contacts, invalid email/timestamps, recipients outside rollout, suppression indicators, provider read failures, or non-exact selected-subscription status.

The checked-in workflow uses `suppression_only`. Selected-subscription send consent requires `HUBSPOT_SUBSCRIPTION_ID` to identify an active email subscription in the default business unit.

## Unsubscribe policy

- Scope defaults to `selected_subscription` and requires `HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID`.
- `global_email` is the only explicit account-wide action and forbids that ID.
- Selected-subscription failure never falls back to global unsubscribe.
- The encrypted token binds the normalized subscriber and versioned policy; neither appears in its URL.
- Configured policy must exactly match token policy before confirmation or write.

Confirmed writes use HubSpot communication-preferences endpoints. The candidate supports only the default business unit and sends no `businessUnitId`. Legal-basis/explanation fields are intentionally unsupported.

Calls use bearer authentication and bounded retry for rate limits and selected server errors. Failures become blocked outcomes or generic public failures; raw payloads and secrets must not enter docs, fixtures, or audit metadata.
