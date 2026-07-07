import { validateWorkflowSet, type WorkflowDefinition } from "../workflows/schema";
import { validateTemplateBundle, type TemplateBundle } from "../workflows/templates";
import { GENERATED_RUNTIME_TEMPLATES, GENERATED_RUNTIME_WORKFLOWS } from "./generated-assets";

const SHA256 = /^[a-f0-9]{64}$/;

export interface RuntimeWorkflowAsset {
  definition: WorkflowDefinition;
  definitionHash: string;
  dryRun: boolean;
  enabled: boolean;
}

export interface RuntimeTemplateAsset {
  bundle: TemplateBundle;
  templateHash: string;
}

export interface RuntimeAssetRegistry {
  getTemplate(key: string): RuntimeTemplateAsset | undefined;
  getWorkflow(id: string, version?: number): RuntimeWorkflowAsset | undefined;
  listWorkflows(): readonly RuntimeWorkflowAsset[];
}

function assertHash(value: string, label: string): string {
  if (!SHA256.test(value)) throw new Error(`${label}: expected a lowercase SHA-256 hash`);
  return value;
}

export function createRuntimeAssetRegistry(input: {
  templates: readonly { bundle: TemplateBundle; templateHash: string }[];
  workflows: readonly { definition: unknown; definitionHash: string; dryRun: boolean; enabled: boolean }[];
}): RuntimeAssetRegistry {
  const definitions = validateWorkflowSet(input.workflows.map((asset) => asset.definition));
  const workflows = definitions.map((definition, index): RuntimeWorkflowAsset => {
    const asset = input.workflows[index];
    if (asset === undefined) throw new Error("runtime workflow registry index mismatch");
    if (asset.enabled !== definition.enabled || asset.dryRun !== definition.safety.dry_run) {
      throw new Error(`${definition.id}: runtime flags must match the reviewed workflow definition`);
    }
    return { definition, definitionHash: assertHash(asset.definitionHash, `${definition.id}.definitionHash`), dryRun: asset.dryRun, enabled: asset.enabled };
  });
  const templates = input.templates.map(({ bundle, templateHash }): RuntimeTemplateAsset => ({
    bundle: validateTemplateBundle(bundle),
    templateHash: assertHash(templateHash, `${bundle.key}.templateHash`),
  }));
  const templateByKey = new Map(templates.map((template) => [template.bundle.key, template]));
  const workflowByVersion = new Map<string, RuntimeWorkflowAsset>();
  for (const workflow of workflows) {
    const key = `${workflow.definition.id}:v${workflow.definition.version}`;
    if (workflowByVersion.has(key)) throw new Error(`${key}: duplicate runtime workflow version`);
    workflowByVersion.set(key, workflow);
    for (const step of workflow.definition.steps) {
      if (!templateByKey.has(step.template)) throw new Error(`${workflow.definition.id}.${step.id}: missing runtime template ${step.template}`);
    }
  }

  return {
    getTemplate: (key) => templateByKey.get(key),
    getWorkflow(id, version) {
      if (version !== undefined) return workflowByVersion.get(`${id}:v${version}`);
      return workflows.find((workflow) => workflow.definition.id === id);
    },
    listWorkflows: () => workflows,
  };
}

export const PUBLIC_DEMO_RUNTIME_ASSETS = createRuntimeAssetRegistry({
  templates: GENERATED_RUNTIME_TEMPLATES,
  workflows: GENERATED_RUNTIME_WORKFLOWS,
});
export const BUNDLED_RUNTIME_ASSETS = PUBLIC_DEMO_RUNTIME_ASSETS;
