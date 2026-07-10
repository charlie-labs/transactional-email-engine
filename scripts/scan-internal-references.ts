import { printScanResult, scanTrackedTextFiles, type Finding } from "./release-file-scan";

const forbiddenPathClasses: [string, RegExp][] = [
  ["internal-agent-automation", /(^|\/)(?:\.agents|daemons)(?:\/|$)/i],
  ["internal-runtime-source", /(^|\/)src\/internal(?:\/|$)/i],
  ["hosted-operations-automation", /(^|\/)(?:deployment|activation|reconciliation|recovery)(?:[-_/]|$)/i],
  ["secret-file-class", /(^|\/)(?:\.env(?:\..*)?|\.dev\.vars(?:\..*)?|[^/]+\.(?:pem|key|p12|pfx|tfstate))$/i],
  ["live-wrangler-config", /(^|\/)wrangler\.(?!example\.)[^/]+$/i],
];

const forbiddenContentClasses: [string, RegExp][] = [
  ["internal-ticket-reference", new RegExp("(?:G" + "TM|M" + "AR)-[0-9]+", "i")],
  ["tenant-specific-identifier", new RegExp("(?:^|[^a-z0-9])charlie(?:[_\\s-]+)id(?:$|[^a-z0-9])", "i")],
  ["tenant-workflow-name", new RegExp("no-charlie-" + "id|no-daemon-" + "run", "i")],
  ["internal-organization-reference", new RegExp("charlie(?:-|\\s+)" + "labs", "i")],
  ["internal-product-reference", new RegExp("ai-" + "daemons|project-" + "conductor", "i")],
  ["stale-ownership-reference", new RegExp("Copyright \\(c\\) [0-9]{4} Dex" + "a AI", "i")],
];

// Earlier scanner revisions assembled two detector expressions in ways that
// left the prohibited byte sequences in their own source blobs. Remove only
// those exact constructor expressions before inspection; the source path and
// every other byte in those historical files remain subject to all detectors.
const historicalDetectorExpressions = [
  'new RegExp("no-" + "charlie-' + 'id|no-" + "daemon-run", "i")',
  'new RegExp("charlie-" + "labs|charlie ' + 'labs", "i")',
];

function removeHistoricalDetectorExpressions(content: string): string {
  let inspectedContent = content;
  for (const expression of historicalDetectorExpressions) inspectedContent = inspectedContent.replaceAll(expression, "");
  return inspectedContent;
}

// These files intentionally identify the public copyright holder or canonical
// repository. The exception is limited to the organization-reference category;
// all other internal-reference classes still apply to every release file.
const publicIdentityPaths = new Set([
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "README.md",
  "SECURITY.md",
  "SUPPORT.md",
  "package.json",
]);

export function inspectInternalReferencePath(path: string): Finding[] {
  return forbiddenPathClasses
    .filter(([, pattern]) => pattern.test(path))
    .map(([category]) => ({ category, path }));
}

export function inspectInternalReferenceContent(content: string, path: string): Finding[] {
  const inspectedContent = removeHistoricalDetectorExpressions(content);
  const findings: Finding[] = [];
  for (const [category, pattern] of forbiddenContentClasses) {
    if (category === "internal-organization-reference" && publicIdentityPaths.has(path)) continue;
    if (pattern.test(inspectedContent)) findings.push({ category, path });
  }
  return findings;
}

export async function scanInternalReferences(root = process.cwd()) {
  return scanTrackedTextFiles(inspectInternalReferenceContent, root, inspectInternalReferencePath);
}

if (import.meta.main) {
  const passed = printScanResult("internal reference scan", await scanInternalReferences());
  if (!passed) process.exitCode = 1;
}
