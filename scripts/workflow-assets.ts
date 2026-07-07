import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { parse as parseYaml } from "yaml";
import { validateWorkflowSet, type WorkflowDefinition } from "../src/workflows/schema";
import { validateTemplateBundle, type TemplateBundle } from "../src/workflows/templates";

export async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? filesUnder(path) : [path];
    }),
  );

  return nested.flat().filter((path) => !path.endsWith("README.md")).sort();
}

function parseWorkflowFile(path: string, content: string): unknown {
  try {
    return extname(path) === ".json" ? JSON.parse(content) : parseYaml(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown parse error";
    throw new Error(`${path}: invalid workflow syntax (${message})`, { cause: error });
  }
}

export async function loadWorkflowDefinitions(directory = "workflows"): Promise<WorkflowDefinition[]> {
  const files = await filesUnder(directory);
  const parsed = await Promise.all(
    files.map(async (path) => {
      if (![".json", ".yaml", ".yml"].includes(extname(path))) {
        throw new Error(`${path}: unsupported workflow file`);
      }
      return parseWorkflowFile(path, await readFile(path, "utf8"));
    }),
  );
  return validateWorkflowSet(parsed);
}

export async function loadTemplateBundles(directory = "templates"): Promise<Map<string, TemplateBundle>> {
  const files = await filesUnder(directory);
  const partialBundles = new Map<string, Partial<TemplateBundle>>();
  for (const path of files) {
    const name = relative(directory, path);
    const match = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.(subject|html|text)\.mustache$/.exec(name);
    if (!match) {
      throw new Error(`${path}: templates must use <template-key>.(subject|html|text).mustache`);
    }
    const [, key, format] = match;
    const bundle = partialBundles.get(key) ?? { key };
    if (bundle[format as "html" | "subject" | "text"] !== undefined) {
      throw new Error(`${path}: duplicate template format`);
    }
    bundle[format as "html" | "subject" | "text"] = await readFile(path, "utf8");
    partialBundles.set(key, bundle);
  }

  const bundles = new Map<string, TemplateBundle>();
  for (const [key, bundle] of partialBundles) {
    if (bundle.subject === undefined) {
      throw new Error(`${key}: template bundle requires a subject`);
    }
    bundles.set(key, validateTemplateBundle(bundle as TemplateBundle));
  }
  return bundles;
}

export function validateTemplateReferences(
  workflows: readonly WorkflowDefinition[],
  bundles: ReadonlyMap<string, TemplateBundle>,
): void {
  for (const workflow of workflows) {
    for (const step of workflow.steps) {
      if (!bundles.has(step.template)) {
        throw new Error(`${workflow.id}.${step.id}: missing template ${step.template}`);
      }
    }
  }
}
