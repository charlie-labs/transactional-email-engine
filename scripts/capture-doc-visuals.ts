import { access, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

async function run(command: string, args: string[]): Promise<void> {
  const child = Bun.spawn([command, ...args], { stderr: "inherit", stdout: "inherit" });
  const code = await child.exited;
  if (code !== 0) throw new Error(`${command} exited with ${code}`);
}

const previewDir = resolve(".wrangler", "docs-email-previews");
const source = resolve(previewDir, "example-onboarding__after-24h.html");
const output = resolve("docs", "assets", "example-onboarding-after-24h.png");
const unsubscribeUrl = "https://unsubscribe.example.invalid/confirm?token=synthetic-preview";

await mkdir(resolve("docs", "assets"), { recursive: true });
await run("bun", [
  "run",
  "scripts/preview-emails.ts",
  "example-onboarding",
  "--out",
  previewDir,
  "--var",
  `unsubscribe_url=${unsubscribeUrl}`,
]);
await access(source);
await run("playwright", ["screenshot", "--browser", "chromium", "--color-scheme", "light", "--full-page", "--viewport-size", "1024,900", new URL(`file://${source}`).href, output]);
console.log(JSON.stringify({ event: "documentation_visual_capture_passed", networkUsed: false, output, source }, null, 2));
