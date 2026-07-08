import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve("scripts/preview-emails.ts");
const temporaryDirectories: string[] = [];
const decode = (value: Uint8Array): string => new TextDecoder().decode(value);

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

describe("email preview builder", () => {
  test("renders bundles with dotted template variables", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tee-email-previews-"));
    temporaryDirectories.push(directory);
    await cp("workflows", join(directory, "workflows"), { recursive: true });
    await cp("templates", join(directory, "templates"), { recursive: true });
    await writeFile(join(directory, "templates", "example-onboarding-after-24h.subject.mustache"), "Hello {{contact.first_name}}\n");
    const outDir = join(directory, "output");

    const result = Bun.spawnSync(["bun", "run", script, "--out", outDir], { cwd: directory });

    expect(decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
    expect(await readFile(join(outDir, "example-onboarding__after-24h.html"), "utf8")).toContain("Hello «contact.first_name»");
  });

  test("uses explicit variable overrides while preserving placeholders for unspecified variables", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tee-email-previews-"));
    temporaryDirectories.push(directory);
    await cp("workflows", join(directory, "workflows"), { recursive: true });
    await cp("templates", join(directory, "templates"), { recursive: true });
    await writeFile(
      join(directory, "templates", "example-onboarding-after-24h.subject.mustache"),
      "Hello {{contact.first_name}}\n",
    );
    const outDir = join(directory, "output");
    const unsubscribeUrl = "https://unsubscribe.example.invalid/confirm?token=synthetic-preview";

    const result = Bun.spawnSync(
      ["bun", "run", script, "--out", outDir, "--var", `unsubscribe_url=${unsubscribeUrl}`],
      { cwd: directory },
    );

    expect(decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
    const preview = await readFile(join(outDir, "example-onboarding__after-24h.html"), "utf8");
    expect(preview).toContain("Hello «contact.first_name»");
    expect(preview).toContain(unsubscribeUrl.replace("&", "&amp;"));
    expect(preview).not.toContain("«unsubscribe_url»");
  });

  test("rejects --out without a directory", () => {
    const result = Bun.spawnSync(["bun", "run", script, "--out"], { cwd: process.cwd() });

    expect(result.exitCode).not.toBe(0);
    expect(decode(result.stderr)).toContain("--out expects a directory");
  });
});
