import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const temporaryRepositories: string[] = [];
const historyScanner = resolve(import.meta.dir, "../scripts/scan-history.ts");
const internalScanner = resolve(import.meta.dir, "../scripts/scan-internal-references.ts");
const secretScanner = resolve(import.meta.dir, "../scripts/scan-secrets.ts");

afterEach(async () => {
  await Promise.all(temporaryRepositories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

async function repository(files: Record<string, string | Uint8Array>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "release-scanner-"));
  temporaryRepositories.push(root);
  Bun.spawnSync(["git", "init", "--quiet"], { cwd: root });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

function add(root: string): void {
  const result = Bun.spawnSync(["git", "add", "--all"], { cwd: root, stderr: "pipe" });
  expect(result.exitCode).toBe(0);
}

function commit(root: string, message: string): void {
  const result = Bun.spawnSync(["git", "-c", "user.name=Release Scanner Test", "-c", "user.email=release-scanner@example.test", "commit", "--quiet", "-m", message], {
    cwd: root,
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
}

function run(scanner: string, root: string) {
  const result = Bun.spawnSync(["bun", "run", scanner], { cwd: root, stdout: "pipe", stderr: "pipe" });
  return {
    exitCode: result.exitCode,
    output: result.stdout.toString() + result.stderr.toString(),
  };
}

describe("release scanners", () => {
  test("internal-reference failures report only category and escaped path", async () => {
    const sentinel = "G" + "TM-987654-sentinel-do-not-print";
    const root = await repository({ ["nested/name\nline.txt"]: sentinel });
    add(root);

    const result = run(internalScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("internal-ticket-reference");
    expect(result.output).toContain("name\\nline.txt");
    expect(result.output).not.toContain(sentinel);
  });

  test.each([
    ["internal-ticket-reference", "G" + "TM-987654-sentinel"],
    ["internal-ticket-reference", "M" + "AR-987654-sentinel"],
  ])("rejects prohibited internal content class %s without printing its value", async (category, sentinel) => {
    const root = await repository({ "source.txt": sentinel });
    add(root);

    const result = run(internalScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain(category);
    expect(result.output).toContain("source.txt");
    expect(result.output).not.toContain(sentinel);
  });

  test.each([
    ["underscore", "CHARLIE" + "_ID=underscore-sentinel"],
    ["hyphen", "charlie" + "-id=hyphen-sentinel"],
    ["whitespace", "Charlie" + " ID=whitespace-sentinel"],
    ["adversarial separators", "prefix:CHARLIE" + "-_ \t-ID:suffix"],
  ])("rejects tenant identifier %s variants without printing their values", async (_variant, sentinel) => {
    const root = await repository({ "source.txt": sentinel });
    add(root);

    const result = run(internalScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("tenant-specific-identifier");
    expect(result.output).toContain("source.txt");
    expect(result.output).not.toContain(sentinel);
  });

  test("allows neutral phrases and documented placeholders", async () => {
    const root = await repository({
      "README.md": "Use tenant_id=replace-me or your-tenant-id in local examples.",
      "fixtures/local/fail-closed-evaluation.json": JSON.stringify({
        fixtureId: "fake-local-contact-missing-required-property",
        recipient: "fake-recipient@example.test",
      }),
    });
    add(root);

    expect(run(internalScanner, root).exitCode).toBe(0);
  });

  test("allows the public organization identity only in release metadata paths", async () => {
    const publicIdentity = "Charlie" + " Labs";
    const root = await repository({ "LICENSE": `Copyright (c) 2026 ${publicIdentity}` });
    add(root);
    expect(run(internalScanner, root).exitCode).toBe(0);

    await writeFile(join(root, "source.txt"), publicIdentity);
    add(root);
    expect(run(internalScanner, root).exitCode).not.toBe(0);
  });

  test("scans internal-reference scanner source paths", async () => {
    const internalLiteral = "G" + "TM-123456";
    const root = await repository({ "scripts/scan-internal-references.ts": internalLiteral });
    add(root);

    const result = run(internalScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("internal-ticket-reference");
    expect(result.output).toContain("scripts/scan-internal-references.ts");
    expect(result.output).not.toContain(internalLiteral);
  });

  test("ignores only exact historical detector constructor expressions", async () => {
    const historicalExpression = 'new RegExp("charlie-" + "labs|charlie ' + 'labs", "i")';
    const prohibitedReference = "Charlie" + " Labs";
    const root = await repository({ "scripts/scan-internal-references.ts": historicalExpression });
    add(root);
    expect(run(internalScanner, root).exitCode).toBe(0);

    await writeFile(join(root, "scripts/scan-internal-references.ts"), `${historicalExpression}\n${prohibitedReference}`);
    add(root);
    const result = run(internalScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("internal-organization-reference");
  });

  test("scans secret scanner source paths", async () => {
    const secretLiteral = "pat-" + "na1-12345678-1234-1234-1234-123456789abc";
    const root = await repository({ "scripts/scan-secrets.ts": secretLiteral });
    add(root);

    const result = run(secretScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("hubspot-private-app-token");
    expect(result.output).toContain("scripts/scan-secrets.ts");
    expect(result.output).not.toContain(secretLiteral);
  });

  test("internal-reference scan skips binaries and rejects symlinks and oversize files", async () => {
    const sentinel = "G" + "TM-123456-binary-sentinel";
    const binaryRoot = await repository({ "binary.dat": Buffer.concat([Buffer.from(sentinel), Buffer.from([0])]) });
    add(binaryRoot);
    const binary = run(internalScanner, binaryRoot);
    expect(binary.exitCode).toBe(0);
    expect(binary.output).toContain("1 binary file(s) skipped");
    expect(binary.output).not.toContain(sentinel);

    const unsafeRoot = await repository({ "target.txt": "safe", "large.txt": "x".repeat(1024 * 1024 + 1) });
    await symlink("target.txt", join(unsafeRoot, "link.txt"));
    add(unsafeRoot);
    const unsafe = run(internalScanner, unsafeRoot);
    expect(unsafe.exitCode).not.toBe(0);
    expect(unsafe.output).toContain("unsupported-symlink");
    expect(unsafe.output).toContain("oversize-file");
  });

  test("secret failures report only category and path without disclosing the value", async () => {
    const sentinel = "ghp_" + "A".repeat(40);
    const root = await repository({ "config.txt": `credential=${sentinel}` });
    add(root);

    const result = run(secretScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("github-token");
    expect(result.output).toContain("config.txt");
    expect(result.output).not.toContain(sentinel);
  });

  test("detects HubSpot private-app token shapes without disclosing them", async () => {
    const sentinel = "pat-" + "na1-12345678-1234-1234-1234-123456789abc";
    const root = await repository({ "provider.txt": `credential=${sentinel}` });
    add(root);

    const result = run(secretScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("hubspot-private-app-token");
    expect(result.output).not.toContain(sentinel);
  });

  test.each([
    "HUBSPOT_" + "PRIVATE_APP_TOKEN",
    "CLOUDFLARE_" + "API_TOKEN",
    "CF_" + "API_TOKEN",
    "CLOUDFLARE_" + "GLOBAL_API_KEY",
    "CF_" + "API_KEY",
  ])("detects committed non-placeholder assignment for %s", async (variableName) => {
    const sentinel = `${variableName}=definitely-not-a-placeholder-value`;
    const root = await repository({ "provider.env.example": sentinel });
    add(root);

    const result = run(secretScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("committed-provider-credential");
    expect(result.output).not.toContain(sentinel);
  });

  test("allows explicit provider credential placeholders", async () => {
    const hubspot = "HUBSPOT_" + "PRIVATE_APP_TOKEN";
    const cloudflare = "CLOUDFLARE_" + "API_TOKEN";
    const root = await repository({ "provider.env.example": `${hubspot}=replace-me\n${cloudflare}=your-token-here\n` });
    add(root);

    expect(run(secretScanner, root).exitCode).toBe(0);
  });

  test("secret scan skips binaries and rejects symlinks and oversize files", async () => {
    const sentinel = "npm_" + "B".repeat(40);
    const binaryRoot = await repository({ "archive.bin": Buffer.concat([Buffer.from(sentinel), Buffer.from([0])]) });
    add(binaryRoot);
    const binary = run(secretScanner, binaryRoot);
    expect(binary.exitCode).toBe(0);
    expect(binary.output).toContain("1 binary file(s) skipped");
    expect(binary.output).not.toContain(sentinel);

    const unsafeRoot = await repository({ "target.txt": "safe", "large.txt": "x".repeat(1024 * 1024 + 1) });
    await symlink("target.txt", join(unsafeRoot, "link.txt"));
    add(unsafeRoot);
    const unsafe = run(secretScanner, unsafeRoot);
    expect(unsafe.exitCode).not.toBe(0);
    expect(unsafe.output).toContain("unsupported-symlink");
    expect(unsafe.output).toContain("oversize-file");
  });

  test("history scan detects a secret deleted from the current tree without disclosing it", async () => {
    const sentinel = "ghp_" + "C".repeat(40);
    const root = await repository({ "deleted-provider.txt": `credential=${sentinel}` });
    add(root);
    commit(root, "add historical fixture");
    await rm(join(root, "deleted-provider.txt"));
    add(root);
    commit(root, "remove historical fixture");

    expect(run(secretScanner, root).exitCode).toBe(0);
    const result = run(historyScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("github-token");
    expect(result.output).toContain("deleted-provider.txt");
    expect(result.output).not.toContain(sentinel);
  });

  test.each([
    ["internal-ticket-reference", "G" + "TM-123456-nul-history"],
    ["github-token", "ghp_" + "D".repeat(40)],
  ])("history scan detects %s bytes in NUL-containing blobs", async (category, sentinel) => {
    const root = await repository({ "historical-binary.bin": Buffer.concat([Buffer.from([0]), Buffer.from(sentinel), Buffer.from([0])]) });
    add(root);
    commit(root, "add NUL-containing historical fixture");
    await rm(join(root, "historical-binary.bin"));
    add(root);
    commit(root, "remove NUL-containing historical fixture");

    const result = run(historyScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain(category);
    expect(result.output).toContain("historical-binary.bin");
    expect(result.output).not.toContain(sentinel);
  });

  test("history scan detects stale ownership wording", async () => {
    const staleHolder = "Dex" + "a AI";
    const root = await repository({ "docs/draft.md": `Copyright (c) 2026 ${staleHolder}` });
    add(root);
    commit(root, "add stale historical ownership fixture");
    await rm(join(root, "docs/draft.md"));
    add(root);
    commit(root, "remove stale historical ownership fixture");

    const result = run(historyScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("stale-ownership-reference");
    expect(result.output).toContain("docs/draft.md");
  });

  test("history scan detects deleted internal paths", async () => {
    const root = await repository({ "deployment/private-plan.txt": "synthetic" });
    add(root);
    commit(root, "add historical internal path");
    await rm(join(root, "deployment/private-plan.txt"));
    add(root);
    commit(root, "remove historical internal path");

    const result = run(historyScanner, root);
    expect(result.exitCode).not.toBe(0);
    expect(result.output).toContain("hosted-operations-automation");
    expect(result.output).toContain("deployment/private-plan.txt");
  });
});
