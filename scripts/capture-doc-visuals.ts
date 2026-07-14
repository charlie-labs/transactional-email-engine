import { access, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

async function run(command: string, args: string[]): Promise<void> {
  const child = Bun.spawn([command, ...args], { stderr: "inherit", stdout: "inherit" });
  const code = await child.exited;
  if (code !== 0) throw new Error(`${command} exited with ${code}`);
}

const previewDir = resolve(".wrangler", "docs-email-previews");
const unsubscribeUrl = "https://unsubscribe.example.invalid/confirm?token=synthetic-preview";
const captures = [
  {
    source: resolve(previewDir, "index.html"),
    output: resolve("docs", "assets", "readme-preview-gallery.png"),
    viewport: "1200,820",
  },
  {
    source: resolve(previewDir, "example-onboarding__after-24h.html"),
    output: resolve("docs", "assets", "readme-after-24h.png"),
    viewport: "840,600",
  },
  {
    source: resolve(previewDir, "example-onboarding__after-5d.html"),
    output: resolve("docs", "assets", "readme-after-5d.png"),
    viewport: "840,600",
  },
] as const;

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

for (const capture of captures) {
  await access(capture.source);
  await run("playwright", [
    "screenshot",
    "--browser",
    "chromium",
    "--color-scheme",
    "light",
    "--viewport-size",
    capture.viewport,
    "--wait-for-timeout",
    "250",
    new URL(`file://${capture.source}`).href,
    capture.output,
  ]);
}

console.log(
  JSON.stringify(
    {
      event: "documentation_visual_capture_passed",
      networkUsed: false,
      providerInvoked: false,
      unsubscribeUrl,
      captures,
    },
    null,
    2,
  ),
);
