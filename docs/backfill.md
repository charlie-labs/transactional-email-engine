# Default-disabled backfill operations

The shipped interface supports local readiness inspection and deterministic planning over a checked-in synthetic population. It does **not** expose apply or resume commands.

```sh
bun run backfill:readiness
bun run backfill:plan
```

Planning paginates the fixture, evaluates workflow matching, checks injected prior success and suppression, and prints aggregates plus a digest. It performs no database write, enqueue, send, or provider access.

![Backfill gates from synthetic plan through exact confirmation and one-item canary to held manual-review states](assets/backfill-activation-gates.svg)

## Activation gates

All gates must pass: manual mode, apply enabled, global sending enabled, global dry run disabled, complete assets, sender/unsubscribe readiness, complete snapshot, exact recomputed digest, digest-bound confirmation, immutable staging, one-item canary, and fresh eligibility/suppression.

Confirmation binds intent to a digest; it is not authentication. Production operator identity and authorization are outside this repository.

Run states are `staging`, `active`, `completed`, and `held`. Item states are `pending`, `processing`, `sent`, `skipped`, and `dead_lettered`.

- Freshly ineligible or suppressed items become `skipped`.
- Rejection becomes `skipped` and holds the run.
- Ambiguity becomes `dead_lettered` and holds the run.
- Terminal outcomes are not automatically retried.

Production monitoring must cover aggregate state, stale claims, held runs, ambiguity, D1 consistency, Queue health, and normal reconciliation without logging recipient/provider payload data.

For containment, stop new work: disable sending, restore dry run, disable backfill apply/manual mode, and pause adopter-owned triggers. Preserve state for reconciliation and investigate held/dead-lettered items before bounded resume. Configuration rollback cannot undo provider-accepted messages.
