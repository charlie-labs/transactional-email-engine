import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  renderTemplatePreview,
  requiredTemplateVariables,
  type RenderedTemplatePreview,
} from "../src/workflows/templates";
import { loadTemplateBundles, loadWorkflowDefinitions, validateTemplateReferences } from "./workflow-assets";

// Local-only, no-send template preview. Renders every step of every Git-backed
// workflow into browsable HTML so a human can see what each email looks like.
// No provider, queue, HubSpot, or D1 access is involved.

const SENDER = "notifications@example.test";
const REPLY_TO = "reply@example.test";

// Sample values for known template variables; unknown variables render as a
// clearly-marked placeholder so missing context is obvious in the preview.
const SAMPLE_DEFAULTS: Record<string, string> = { first_name: "Sample" };

interface Args {
  outDir: string;
  workflowFilter?: string;
  overrides: Record<string, string>;
}

function parseArgs(argv: readonly string[]): Args {
  const overrides: Record<string, string> = {};
  let outDir = join(".wrangler", "email-previews");
  let workflowFilter: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--out expects a directory");
      }
      outDir = value;
      i += 1;
    } else if (arg === "--var") {
      const pair = argv[i + 1] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) {
        throw new Error(`--var expects key=value, received "${pair}"`);
      }
      overrides[pair.slice(0, eq)] = pair.slice(eq + 1);
      i += 1;
    } else if (!arg.startsWith("--") && workflowFilter === undefined) {
      workflowFilter = arg;
    } else {
      throw new Error(`Unrecognized argument: ${arg}`);
    }
  }
  return { outDir, workflowFilter, overrides };
}

function assignContextValue(context: Record<string, unknown>, variable: string, value: string): void {
  const segments = variable.split(".");
  let current = context;
  for (const segment of segments.slice(0, -1)) {
    const existing = current[segment];
    if (existing === undefined) {
      current[segment] = {};
    } else if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
      throw new Error(`Cannot build preview context: ${variable} conflicts with ${segment}`);
    }
    current = current[segment] as Record<string, unknown>;
  }

  const leaf = segments.at(-1)!;
  if (typeof current[leaf] === "object" && current[leaf] !== null) {
    throw new Error(`Cannot build preview context: ${variable} conflicts with nested variables`);
  }
  current[leaf] = value;
}

function buildContext(
  requiredVariables: readonly string[],
  overrides: Record<string, string>,
): Record<string, unknown> {
  const context: Record<string, unknown> = {};
  for (const variable of requiredVariables) {
    assignContextValue(context, variable, overrides[variable] ?? SAMPLE_DEFAULTS[variable] ?? `«${variable}»`);
  }
  return context;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function emailPage(
  workflowId: string,
  stepId: string,
  preview: RenderedTemplatePreview,
): string {
  // The template HTML is the complete, self-contained email body (its own
  // 600px container, background, and styles). Render it full-bleed below a thin
  // client-chrome bar so the preview matches what a real client would show.
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(preview.subject)}</title>
<style>
  body { margin: 0; padding: 0; background: #FAFAF8; }
  .chrome { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; max-width: 600px; margin: 0 auto; padding: 16px 24px 0; color: #5C6462; font-size: 12px; line-height: 1.5; }
  .chrome .subject { font-size: 15px; color: #141716; font-weight: 600; margin-top: 6px; }
  .text-alt { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; max-width: 600px; margin: 24px auto; padding: 16px; border: 1px dashed #D8DADA; background: #fff; white-space: pre-wrap; font-size: 12px; color: #5C6462; }
  .text-alt b { color: #141716; }
</style></head><body>
<div class="chrome">
  <div>${escapeHtml(workflowId)} &middot; step ${escapeHtml(stepId)} &middot; ${escapeHtml(preview.key)} &middot; hash ${preview.templateHash.slice(0, 12)}…</div>
  <div>From: ${SENDER} &middot; Reply-To: ${REPLY_TO}</div>
  <div class="subject">${escapeHtml(preview.subject)}</div>
</div>
${preview.html ?? "<p>(no HTML body)</p>"}
${preview.text === undefined ? "" : `<div class="text-alt"><b>Plain-text alternative</b>\n\n${escapeHtml(preview.text)}</div>`}
</body></html>`;
}

function indexPage(rows: ReadonlyArray<{ workflowId: string; stepId: string; subject: string; file: string }>): string {
  const cards = rows
    .map(
      (row) =>
        `<article class="card">
  <div class="card-copy">
    <span class="eyebrow">${escapeHtml(row.workflowId)} · ${escapeHtml(row.stepId)}</span>
    <h2>${escapeHtml(row.subject)}</h2>
    <a href="./${row.file}">Open full preview <span aria-hidden="true">→</span></a>
  </div>
  <iframe src="./${row.file}" title="${escapeHtml(row.subject)}" tabindex="-1"></iframe>
</article>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Email previews</title>
<style>
  :root { color-scheme: light; font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #17201d; background: #edf1ed; }
  * { box-sizing: border-box; }
  body { margin: 0; min-width: 960px; }
  header { padding: 44px 52px 34px; background: #142a24; color: #f7fbf8; }
  .kicker { margin: 0 0 10px; color: #93d5b5; font: 700 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; text-transform: uppercase; }
  h1 { margin: 0; font-size: 38px; letter-spacing: -.035em; }
  header p { max-width: 720px; margin: 12px 0 0; color: #cbd8d2; font-size: 17px; line-height: 1.55; }
  .safety { display: inline-flex; gap: 10px; align-items: center; margin-top: 20px; padding: 8px 12px; border: 1px solid #406458; border-radius: 999px; color: #dff5e9; font: 650 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .safety::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: #72d59d; box-shadow: 0 0 0 4px #234b3d; }
  main { display: grid; grid-template-columns: repeat(3, 1fr); gap: 22px; padding: 28px 36px 42px; }
  .card { overflow: hidden; min-width: 0; border: 1px solid #cbd4cf; border-radius: 16px; background: #fff; box-shadow: 0 12px 28px rgba(35, 54, 47, .10); }
  .card-copy { min-height: 132px; padding: 20px 22px 18px; border-bottom: 1px solid #dfe5e1; }
  .eyebrow { color: #61716b; font: 700 10px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .04em; text-transform: uppercase; }
  h2 { min-height: 50px; margin: 8px 0 10px; font-size: 19px; line-height: 1.3; letter-spacing: -.02em; }
  a { color: #146c4a; font-size: 13px; font-weight: 700; text-decoration: none; }
  iframe { display: block; width: 200%; height: 650px; border: 0; pointer-events: none; transform: scale(.5); transform-origin: top left; margin-bottom: -325px; background: #fafaf8; }
</style></head><body>
<header>
  <p class="kicker">Synthetic sequence · local review</p>
  <h1>Email preview gallery</h1>
  <p>Every step is rendered from checked-in workflow and template sources. This preview uses reserved-domain data and never creates provider, Queue, D1, or sender effects.</p>
  <div class="safety">LOCAL FILES · NETWORK 0 · SEND 0</div>
</header>
<main>${cards}</main>
</body></html>`;
}

const { outDir, workflowFilter, overrides } = parseArgs(process.argv.slice(2));

const workflows = await loadWorkflowDefinitions();
const bundles = await loadTemplateBundles();
validateTemplateReferences(workflows, bundles);

const selected = workflowFilter === undefined ? workflows : workflows.filter((w) => w.id === workflowFilter);
if (selected.length === 0) {
  throw new Error(`No workflow matched "${workflowFilter}". Available: ${workflows.map((w) => w.id).join(", ")}`);
}

await mkdir(outDir, { recursive: true });

const rendered: Array<{ workflowId: string; stepId: string; subject: string; file: string }> = [];
for (const workflow of selected) {
  for (const step of workflow.steps) {
    const bundle = bundles.get(step.template);
    if (!bundle) {
      throw new Error(`${workflow.id}.${step.id}: missing template ${step.template}`);
    }
    const context = buildContext(requiredTemplateVariables(bundle), overrides);
    const preview = await renderTemplatePreview(bundle, context);
    const file = `${workflow.id}__${step.id}.html`;
    await writeFile(join(outDir, file), emailPage(workflow.id, step.id, preview));
    rendered.push({ workflowId: workflow.id, stepId: step.id, subject: preview.subject, file });
  }
}

await writeFile(join(outDir, "index.html"), indexPage(rendered));

console.log(
  JSON.stringify(
    {
      event: "email_preview_render_passed",
      providerInvoked: false,
      outDir,
      index: join(outDir, "index.html"),
      emails: rendered,
    },
    null,
    2,
  ),
);
console.log(`\nOpen the index in a browser:\n  open ${join(outDir, "index.html")}`);
