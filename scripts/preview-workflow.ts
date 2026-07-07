import { readFile } from "node:fs/promises";
import { evaluateMatch } from "../src/workflows/evaluator";
import { renderTemplatePreview } from "../src/workflows/templates";
import { loadTemplateBundles, loadWorkflowDefinitions, validateTemplateReferences } from "./workflow-assets";

interface PreviewFixture {
  fixtureId: string;
  now: string;
  properties: Record<string, unknown>;
  stepId: string;
  templateContext: Record<string, unknown>;
  workflowId: string;
}

const fixture = JSON.parse(
  await readFile("fixtures/workflows/example-onboarding-preview.json", "utf8"),
) as PreviewFixture;
const workflows = await loadWorkflowDefinitions();
const bundles = await loadTemplateBundles();
validateTemplateReferences(workflows, bundles);

const workflow = workflows.find((candidate) => candidate.id === fixture.workflowId);
if (!workflow) {
  throw new Error(`Preview fixture references missing workflow ${fixture.workflowId}`);
}
const step = workflow.steps.find((candidate) => candidate.id === fixture.stepId);
if (!step) {
  throw new Error(`Preview fixture references missing step ${fixture.stepId}`);
}
const bundle = bundles.get(step.template);
if (!bundle) {
  throw new Error(`Preview fixture references missing template ${step.template}`);
}
const evaluation = evaluateMatch(workflow.match, fixture.properties, new Date(fixture.now));
if (!evaluation.matched || evaluation.outcome !== "match") {
  throw new Error(`Preview fixture must match safely: ${JSON.stringify(evaluation)}`);
}

console.log(JSON.stringify({
  evaluation,
  fixtureId: fixture.fixtureId,
  preview: await renderTemplatePreview(bundle, fixture.templateContext),
  stepId: step.id,
  workflowId: workflow.id,
}, null, 2));
