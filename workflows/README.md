# Workflow definitions

Git-backed workflow definitions use YAML or JSON and are validated by `bun run validate:assets`.

The checked-in `example-onboarding` definition is a synthetic local example. It is enabled so local evaluation can inspect it, but `safety.dry_run` remains `true`. Runtime-specific rollout values stay configurable through environment-variable references rather than committed recipients or timestamps. `bun run demo` validates the generated registry and proves the committed global and workflow gates prevent enqueue and send behavior. Hosted/internal operations remain documented separately and are not exercised by the demo.

Each workflow declares fixed unsubscribe configuration references beside its consent policy:

```yaml
unsubscribe:
  source: hubspot
  scope_env: HUBSPOT_UNSUBSCRIBE_SCOPE
  subscription_id_env: HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID
```

The schema allowlists these names instead of allowing arbitrary environment access. The runtime resolves the policy before rendering and fails closed on invalid selected-subscription configuration. Send consent remains separate in the `consent` block.

Use `bun run preview:workflow` for the synthetic evaluation fixture and `bun run preview:emails` for browser-readable renders. After an intentional workflow/template edit, run `bun run generate:runtime-assets` and commit the generated registry. See [workflow and template authoring](../docs/authoring.md).
