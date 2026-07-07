import type { ScheduledStepRecord } from "./repository";
import type { TemplateContextProvider } from "./orchestrator";
import { BUNDLED_RUNTIME_ASSETS, type RuntimeAssetRegistry } from "./assets";

export type WorkflowTemplateContext = Readonly<Record<string, never>>;

export function buildWorkflowTemplateContext(
  step: Pick<ScheduledStepRecord, "templateKey" | "workflowId">,
  assets: RuntimeAssetRegistry = BUNDLED_RUNTIME_ASSETS,
): WorkflowTemplateContext {
  const workflow = assets.getWorkflow(step.workflowId);
  if (workflow === undefined) {
    throw new Error("template context provider received an unknown bundled workflow");
  }
  const reviewedStep = workflow.definition.steps.find((candidate) => candidate.template === step.templateKey);
  if (reviewedStep === undefined || assets.getTemplate(step.templateKey) === undefined) {
    throw new Error("template context provider received a template outside the bundled workflow registry");
  }
  return {};
}

export const BUNDLED_WORKFLOW_TEMPLATE_CONTEXT: TemplateContextProvider = {
  build: async (_contact, step) => buildWorkflowTemplateContext(step),
};
