import { readFile } from "node:fs/promises";
import { describe, expect, test } from "bun:test";
import {
  simulateLocalHubSpotConsentFixture,
  type LocalHubSpotConsentFixture,
} from "../src/hubspot/simulation";

describe("safe local HubSpot consent simulation", () => {
  test("uses a sanitized fixture and conservatively holds a positive bounce count", async () => {
    const fixture = JSON.parse(
      await readFile("fixtures/local/hubspot-consent-simulation.json", "utf8"),
    ) as LocalHubSpotConsentFixture;

    expect(await simulateLocalHubSpotConsentFixture(fixture)).toEqual({
      decision: { canSend: false, outcome: "blocked", reason: "bounce-hold" },
      fixtureId: "fake-local-hubspot-bounce-hold",
      sideEffects: { enqueue: false, hubspotWrite: false, send: false },
    });
  });
});
