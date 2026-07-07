import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateMatch } from "../src/workflows/evaluator";
import { renderTemplatePreview } from "../src/workflows/templates";
import { loadTemplateBundles, loadWorkflowDefinitions, validateTemplateReferences } from "../scripts/workflow-assets";

interface PreviewFixture {
  now: string;
  properties: Record<string, unknown>;
  stepId: string;
  templateContext: Record<string, unknown>;
  workflowId: string;
}

describe("Git-backed workflow assets", () => {
  test("loads the synthetic YAML workflow, resolves templates, evaluates, and renders a fake preview", async () => {
    const workflows = await loadWorkflowDefinitions();
    const bundles = await loadTemplateBundles();
    validateTemplateReferences(workflows, bundles);

    const fixture = JSON.parse(await readFile("fixtures/workflows/example-onboarding-preview.json", "utf8")) as PreviewFixture;
    const workflow = workflows.find((candidate) => candidate.id === fixture.workflowId);
    expect(workflow).toMatchObject({ enabled: true, safety: { dry_run: true } });
    const step = workflow?.steps.find((candidate) => candidate.id === fixture.stepId);
    expect(step?.delay.milliseconds).toBe(86_400_000);
    const evaluation = evaluateMatch(workflow!.match, fixture.properties, new Date(fixture.now));
    expect(evaluation).toMatchObject({ matched: true, outcome: "match" });

    const preview = await renderTemplatePreview(bundles.get(step!.template)!, fixture.templateContext);
    expect(preview.subject).toBe("Finish setting up Example App");
    expect(preview.text).toContain("No provider is contacted");
    expect(preview.templateHash).toMatch(/^[a-f0-9]{64}$/);
  });

  test("loads JSON definitions and rejects duplicate workflow IDs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tee-workflows-"));
    const valid = {
      id: "json-workflow",
      version: 1,
      enabled: true,
      safety: { dry_run: false, created_after_env: "ROLLOUT_CREATED_AFTER", recipient_allowlist_env: "RECIPIENT_ALLOWLIST" },
      hubspot: { audience: "contacts", required_properties: ["createdate", "email"] },
      anchor: { field: "createdate" },
      match: { mode: "all", conditions: [{ field: "email", op: "present" }] },
      steps: [{ id: "after-1d", delay: "1d", template: "json-template" }],
      exit: { when_match_becomes_false: true, when_sequence_completes: true },
      consent: { source: "hubspot", mode: "selected_subscription", subscription_id_env: "HUBSPOT_SUBSCRIPTION_ID" },
      unsubscribe: { source: "hubspot", scope_env: "HUBSPOT_UNSUBSCRIBE_SCOPE", subscription_id_env: "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID" },
    };
    try {
      await writeFile(join(directory, "first.json"), JSON.stringify(valid));
      expect((await loadWorkflowDefinitions(directory))[0]?.id).toBe("json-workflow");
      await writeFile(join(directory, "second.yaml"), [
        "id: json-workflow",
        "version: 1",
        "enabled: true",
        "safety:",
        "  dry_run: false",
        "  created_after_env: ROLLOUT_CREATED_AFTER",
        "  recipient_allowlist_env: RECIPIENT_ALLOWLIST",
        "hubspot:",
        "  audience: contacts",
        "  required_properties: [createdate, email]",
        "anchor: { field: createdate }",
        "match:",
        "  mode: all",
        "  conditions:",
        "    - { field: email, op: present }",
        "steps:",
        "  - { id: after-1d, delay: 1d, template: json-template }",
        "exit: { when_match_becomes_false: true, when_sequence_completes: true }",
        "consent: { source: hubspot, mode: selected_subscription, subscription_id_env: HUBSPOT_SUBSCRIPTION_ID }",
        "unsubscribe: { source: hubspot, scope_env: HUBSPOT_UNSUBSCRIBE_SCOPE, subscription_id_env: HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID }",
      ].join("\n"));
      expect(loadWorkflowDefinitions(directory)).rejects.toThrow("duplicate ID json-workflow");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  test("fails validation for missing template references", () => {
    expect(() => validateTemplateReferences([{
      id: "missing-template-workflow",
      version: 1,
      enabled: true,
      description: "sample",
      safety: { dry_run: false, created_after_env: "ROLLOUT_CREATED_AFTER", recipient_allowlist_env: "RECIPIENT_ALLOWLIST" },
      hubspot: { audience: "contacts", required_properties: ["createdate", "email"] },
      anchor: { field: "createdate" },
      match: { mode: "all", conditions: [{ field: "email", op: "present" }] },
      steps: [{ id: "after-1d", delay: { input: "1d", milliseconds: 86_400_000, normalized: "1d", unit: "days", value: 1 }, template: "missing-template" }],
      exit: { when_match_becomes_false: true, when_sequence_completes: true },
      consent: { source: "hubspot", mode: "selected_subscription", subscription_id_env: "HUBSPOT_SUBSCRIPTION_ID" },
      unsubscribe: { source: "hubspot", scope_env: "HUBSPOT_UNSUBSCRIBE_SCOPE", subscription_id_env: "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID" },
    }], new Map())).toThrow("missing template missing-template");
  });
});
