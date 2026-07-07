import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { PUBLIC_DEMO_RUNTIME_ASSETS } from "../src/runtime/assets";
import { buildWorkflowTemplateContext } from "../src/runtime/workflow-template-context";
import { APPROVED_AUTOMATIC_FOLLOWUP_STEPS, workflowStepAllowlistEntries } from "../src/runtime/safety";
import { requiredTemplateVariables } from "../src/workflows/templates";

describe("neutral example onboarding assets", () => {
  test("bundles one synthetic dry-run workflow", () => {
    expect(PUBLIC_DEMO_RUNTIME_ASSETS.listWorkflows()).toHaveLength(1);
    const workflow = PUBLIC_DEMO_RUNTIME_ASSETS.getWorkflow("example-onboarding", 1);
    expect(workflow).toMatchObject({ dryRun: true, enabled: true });
    expect(workflow!.definition).toMatchObject({
      anchor: { field: "createdate" },
      match: {
        conditions: [
          { field: "email", op: "present" },
          { field: "setup_completed_at", op: "absent" },
        ],
        mode: "all",
      },
      steps: [
        { id: "after-24h", template: "example-onboarding-after-24h" },
        { id: "after-72h", template: "example-onboarding-after-72h" },
        { id: "after-5d", template: "example-onboarding-after-5d" },
      ],
    });
  });

  test("derives runtime template and step safety from the bundled registry", () => {
    const workflow = PUBLIC_DEMO_RUNTIME_ASSETS.getWorkflow("example-onboarding", 1)!;
    for (const step of workflow.definition.steps) {
      expect(buildWorkflowTemplateContext({ templateKey: step.template, workflowId: workflow.definition.id })).toEqual({});
      expect(requiredTemplateVariables(PUBLIC_DEMO_RUNTIME_ASSETS.getTemplate(step.template)!.bundle)).toEqual(["unsubscribe_url"]);
    }
    expect(() => buildWorkflowTemplateContext({ templateKey: "unknown-template", workflowId: workflow.definition.id })).toThrow();
    expect(() => buildWorkflowTemplateContext({ templateKey: workflow.definition.steps[0]!.template, workflowId: "unknown-workflow" })).toThrow();
    expect(APPROVED_AUTOMATIC_FOLLOWUP_STEPS).toEqual(workflowStepAllowlistEntries(PUBLIC_DEMO_RUNTIME_ASSETS));
    expect(APPROVED_AUTOMATIC_FOLLOWUP_STEPS).toEqual([
      "example-onboarding@v1:after-24h",
      "example-onboarding@v1:after-72h",
      "example-onboarding@v1:after-5d",
    ]);
  });

  test("runs the credential-free demo with zero enqueue and send effects", () => {
    const result = Bun.spawnSync(["bun", "run", "demo"], { cwd: process.cwd() });
    expect(result.exitCode).toBe(0);
    const output = result.stdout.toString();
    expect(output).toContain('"event": "inert_local_demo_passed"');
    expect(output).toContain('"enqueueCount": 0');
    expect(output).toContain('"sendCount": 0');
    expect(output).not.toContain("Charlie");
  });

  test("keeps the preview fixture synthetic", async () => {
    const fixture = await readFile("fixtures/workflows/example-onboarding-preview.json", "utf8");
    expect(fixture).toContain("example-onboarding");
    expect(fixture).toContain("@example.test");
    expect(fixture).not.toMatch(/charlie|daemon|bearer\s|private[_-]?app[_-]?token|access[_-]?token/i);
  });
});
