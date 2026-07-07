export {};

const args = ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--config", "wrangler.example.jsonc"];
const subprocess = Bun.spawn(["bunx", ...args], { stderr: "inherit", stdout: "inherit" });
const exitCode = await subprocess.exited;
if (exitCode !== 0) throw new Error(`local D1 migration apply failed with exit code ${exitCode}`);
