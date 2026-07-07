import { PUBLIC_DEMO_RUNTIME_ASSETS } from "../src/runtime/assets";
import { buildWorkflowTemplateContext } from "../src/runtime/workflow-template-context";
import { evaluateAutomaticRuntimeSafety, parseRuntimeSafetyConfig } from "../src/runtime/safety";
import { renderTemplatePreview } from "../src/workflows/templates";

const workflow = PUBLIC_DEMO_RUNTIME_ASSETS.getWorkflow("example-onboarding", 1);
if (workflow === undefined) throw new Error("demo requires the bundled example-onboarding workflow");
if (!workflow.enabled || !workflow.dryRun || !workflow.definition.safety.dry_run) {
  throw new Error("demo workflow must be enabled for evaluation and committed as dry-run-only");
}

const safety = parseRuntimeSafetyConfig({
  EVALUATION_BATCH_SIZE: "25",
  GLOBAL_DRY_RUN: "true",
  GLOBAL_SEND_ENABLED: "false",
  SEND_BATCH_SIZE: "5",
});
const decision = evaluateAutomaticRuntimeSafety(safety);
if (decision.authorized) throw new Error("committed demo safety controls must fail closed");

let enqueueCount = 0;
let sendCount = 0;
const queue = { send: async () => { enqueueCount += 1; } };
const sender = { send: async () => { sendCount += 1; } };

const rendered = [];
for (const step of workflow.definition.steps) {
  const template = PUBLIC_DEMO_RUNTIME_ASSETS.getTemplate(step.template);
  if (template === undefined) throw new Error(`demo template is missing: ${step.template}`);
  const context = buildWorkflowTemplateContext(
    { templateKey: step.template, workflowId: workflow.definition.id },
    PUBLIC_DEMO_RUNTIME_ASSETS,
  );
  const preview = await renderTemplatePreview(template.bundle, {
    ...context,
    unsubscribe_url: "https://example.invalid/unsubscribe?token=synthetic-demo",
  });
  rendered.push({ stepId: step.id, subject: preview.subject, templateKey: step.template });
}

if (decision.authorized) {
  await queue.send();
  await sender.send();
}
if (enqueueCount !== 0 || sendCount !== 0) {
  throw new Error("demo must complete without enqueue or send effects");
}

console.log(JSON.stringify({
  event: "inert_local_demo_passed",
  workflow: { dryRun: workflow.dryRun, enabled: workflow.enabled, id: workflow.definition.id, version: workflow.definition.version },
  rendered,
  safety: {
    authorized: decision.authorized,
    reasons: decision.reasons,
    globalDryRun: safety.globalDryRun,
    globalSendEnabled: safety.globalSendEnabled,
  },
  sideEffects: { enqueueCount, sendCount },
}, null, 2));
