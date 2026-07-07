import { printScanResult, scanTrackedTextFiles } from "./release-file-scan";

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

export async function scanInternalReferences(root = process.cwd()) {
  return scanTrackedTextFiles((content, path) => {
    const findings = [];
    if (!detectorSourcePaths.has(path)) {
      for (const [category, pattern] of forbiddenContentClasses) {
        if (pattern.test(content)) findings.push({ category, path });
      }
    }
    return findings;
  }, root, (path) => forbiddenPathClasses
    .filter(([, pattern]) => pattern.test(path))
    .map(([category]) => ({ category, path })));
}

if (import.meta.main) {
  const passed = printScanResult("internal reference scan", await scanInternalReferences());
  if (!passed) process.exitCode = 1;
}
