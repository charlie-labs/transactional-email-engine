import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hashWorkflowDefinition } from "../src/workflows/hash";
import { computeTemplateHash } from "../src/workflows/templates";
import { loadTemplateBundles, loadWorkflowDefinitions, validateTemplateReferences } from "./workflow-assets";
import { orderedMigrationFiles } from "./validate-migrations";
import { checkGeneratedRuntimeAssets } from "./generate-runtime-assets";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function validateWorkflowsAndTemplates(): Promise<string[]> {
  const workflows = await loadWorkflowDefinitions();
  const bundles = await loadTemplateBundles();
  validateTemplateReferences(workflows, bundles);

  const workflowProof = await Promise.all(
    workflows.map(async (workflow) => `${workflow.id}@v${workflow.version}:${await hashWorkflowDefinition(workflow)}`),
  );
  const templateProof = await Promise.all(
    Array.from(bundles.values(), async (bundle) => `${bundle.key}:${await computeTemplateHash(bundle)}`),
  );

  return [
    workflows.length === 0
      ? "workflows: skipped (no definitions added yet)"
      : `workflows: validated ${workflows.length} (${workflowProof.join(", ")})`,
    bundles.size === 0
      ? "templates: skipped (no Mustache templates added yet)"
      : `templates: validated ${bundles.size} (${templateProof.join(", ")})`,
  ];
}

async function validateMigrationAssets(): Promise<string> {
  const files = await orderedMigrationFiles();
  for (const file of files) {
    assert((await readFile(join("migrations", file), "utf8")).trim().length > 0, `migrations/${file}: migration must not be empty`);
  }

  return `migrations: validated ${files.length} ordered SQL asset(s)`;
}

await checkGeneratedRuntimeAssets();
console.log([...(await validateWorkflowsAndTemplates()), "runtime assets: generated Worker-safe registry is current", await validateMigrationAssets()].join("\n"));
