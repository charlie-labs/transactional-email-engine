import { printScanResult, scanTrackedTextFiles, type Finding } from "./release-file-scan";

const secretPathClasses: [string, RegExp][] = [
  ["secret-environment-file", /(^|\/)(?:\.env(?:\..*)?|\.dev\.vars(?:\..*)?)$/i],
  ["private-key-file", /\.(?:key|p12|pfx)$/i],
];

const secretContentClasses: [string, RegExp][] = [
  ["private-key-material", new RegExp("-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")],
  ["pgp-private-key-material", new RegExp("-----BEGIN PGP PRIVATE KEY " + "BLOCK-----")],
  ["github-token", new RegExp("(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})")],
  ["aws-access-key-id", new RegExp("AK" + "IA[0-9A-Z]{16}")],
  ["slack-token", new RegExp("xox[baprs]-[A-Za-z0-9-]{20,255}")],
  ["npm-token", new RegExp("npm_[A-Za-z0-9]{36,255}")],
  ["stripe-live-secret-key", new RegExp("sk_live_[A-Za-z0-9]{20,255}")],
  ["hubspot-private-app-token", new RegExp("pat-(?:na1|eu1|ap1)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", "i")],
];

const credentialVariableNames = new Set([
  "HUBSPOT_PRIVATE_APP_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "CF_API_TOKEN",
  "CLOUDFLARE_GLOBAL_API_KEY",
  "CF_API_KEY",
]);
const safeAssignmentValues = /^(?:|changeme|example|fake|placeholder|replace-me|synthetic|test|unset|your[-_a-z0-9]*here)$/i;
const detectorSourcePaths = new Set(["scripts/scan-secrets.ts"]);

function hasCommittedCredentialAssignment(content: string): boolean {
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (match === null || !credentialVariableNames.has(match[1]!)) continue;
    const rawValue = match[2]!;
    const quoted = rawValue.length >= 2 && (
      (rawValue.startsWith('"') && rawValue.endsWith('"'))
      || (rawValue.startsWith("'") && rawValue.endsWith("'"))
    );
    const value = (quoted ? rawValue.slice(1, -1) : rawValue).trim();
    if (!safeAssignmentValues.test(value)) return true;
  }
  return false;
}

export function inspectSecretPath(path: string): Finding[] {
  return secretPathClasses
    .filter(([, pattern]) => pattern.test(path))
    .map(([category]) => ({ category, path }));
}

export function inspectSecretContent(content: string, path: string): Finding[] {
  if (detectorSourcePaths.has(path)) return [];

  const findings: Finding[] = [];
  for (const [category, pattern] of secretContentClasses) {
    if (pattern.test(content)) findings.push({ category, path });
  }
  if (hasCommittedCredentialAssignment(content)) findings.push({ category: "committed-provider-credential", path });
  return findings;
}

export async function scanSecrets(root = process.cwd()) {
  return scanTrackedTextFiles(inspectSecretContent, root, inspectSecretPath);
}

if (import.meta.main) {
  const passed = printScanResult("secret scan", await scanSecrets());
  if (!passed) process.exitCode = 1;
}
