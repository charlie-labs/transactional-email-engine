import { readFile } from "node:fs/promises";
import {
  simulateLocalHubSpotConsentFixture,
  type LocalHubSpotConsentFixture,
} from "../src/hubspot/simulation";

const fixture = JSON.parse(
  await readFile("fixtures/local/hubspot-consent-simulation.json", "utf8"),
) as LocalHubSpotConsentFixture;
const result = await simulateLocalHubSpotConsentFixture(fixture);

if (
  result.decision.outcome !== "blocked" ||
  result.sideEffects.enqueue ||
  result.sideEffects.hubspotWrite ||
  result.sideEffects.send
) {
  throw new Error("Local HubSpot consent fixture must stay blocked without external side effects.");
}

console.log(JSON.stringify(result, null, 2));
