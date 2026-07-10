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
  ["tenant-workflow-name", new RegExp("no-" + "charlie-id|no-" + "daemon-run", "i")],
  ["internal-organization-reference", new RegExp("charlie-" + "labs|charlie labs", "i")],
  ["internal-product-reference", new RegExp("ai-" + "daemons|project-" + "conductor", "i")],
];

// The detector source must describe its own patterns. No fixtures, tests, or
// other release files are excluded from content scanning.
const detectorSourcePaths = new Set(["scripts/scan-internal-references.ts"]);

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
  if (detectorSourcePaths.has(path)) return [];

  const findings: Finding[] = [];
  for (const [category, pattern] of forbiddenContentClasses) {
    if (category === "internal-organization-reference" && publicIdentityPaths.has(path)) continue;
    if (pattern.test(content)) findings.push({ category, path });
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
