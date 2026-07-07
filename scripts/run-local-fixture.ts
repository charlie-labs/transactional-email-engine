import { readFile } from "node:fs/promises";
import { simulateLocalFixture, type LocalFixture } from "../src/local-fixture";

const fixture = JSON.parse(
  await readFile("fixtures/local/fail-closed-evaluation.json", "utf8"),
) as LocalFixture;
const result = simulateLocalFixture(fixture);

if (
  result.outcome !== "blocked" ||
  result.sideEffects.enqueue ||
  result.sideEffects.send
) {
  throw new Error("Local fixture must stay blocked without enqueue or send effects.");
}

console.log(JSON.stringify(result, null, 2));
