import { describe, expect, test } from "bun:test";
import {
  loadHubSpotReadConfig,
  loadHubSpotUnsubscribePolicy,
  requiredContactProperties,
  requiredSuppressionOnlyContactProperties,
  selectedSubscriptionMirrorProperty,
} from "../src/hubspot/config";

describe("HubSpot read config", () => {
  test("defaults unsubscribe policy to selected subscription and never widens on invalid config", () => {
    expect(loadHubSpotUnsubscribePolicy({
      HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: "123456789",
    })).toEqual({ scope: "selected_subscription", subscriptionId: "123456789", version: 1 });
    expect(loadHubSpotUnsubscribePolicy({
      HUBSPOT_UNSUBSCRIBE_SCOPE: "global_email",
    })).toEqual({ scope: "global_email", version: 1 });
    expect(() => loadHubSpotUnsubscribePolicy({})).toThrow("must be provided");
    expect(() => loadHubSpotUnsubscribePolicy({
      HUBSPOT_UNSUBSCRIBE_SCOPE: "selected_subscription",
      HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: "not-a-number",
    })).toThrow("positive integer");
    expect(() => loadHubSpotUnsubscribePolicy({
      HUBSPOT_UNSUBSCRIBE_SCOPE: "global_email",
      HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: "123456789",
    })).toThrow("must not be set");
    expect(() => loadHubSpotUnsubscribePolicy({
      HUBSPOT_UNSUBSCRIBE_SCOPE: "account_wide_if_missing",
    })).toThrow("selected_subscription or global_email");
  });

  test("loads the managed secret without exposing it and validates subscription IDs", () => {
    expect(loadHubSpotReadConfig({
      HUBSPOT_PRIVATE_APP_TOKEN: " fake ",
      HUBSPOT_SUBSCRIPTION_ID: "123456789",
    })).toEqual({
      privateAppToken: "fake",
      subscriptionId: "123456789",
    });
    expect(loadHubSpotReadConfig({
      HUBSPOT_PRIVATE_APP_TOKEN: " fake ",
    })).toEqual({ privateAppToken: "fake" });
    expect(() => loadHubSpotReadConfig({
      HUBSPOT_SUBSCRIPTION_ID: "123456789",
    })).toThrow("managed secret store");
    expect(() => loadHubSpotReadConfig({
      HUBSPOT_PRIVATE_APP_TOKEN: "secret",
    }, { requireSubscriptionId: true })).toThrow("selected_subscription");
    expect(() => loadHubSpotReadConfig({
      HUBSPOT_PRIVATE_APP_TOKEN: "secret",
      HUBSPOT_SUBSCRIPTION_ID: "not-a-number",
    })).toThrow("positive integer string");
  });

  test("builds suppression-only properties without selected subscription mirrors", () => {
    const properties = requiredSuppressionOnlyContactProperties(["lifecyclestage"]);

    expect(properties).toContain("email");
    expect(properties).toContain("createdate");
    expect(properties).toContain("hs_email_bounce");
    expect(properties).toContain("lifecyclestage");
    expect(properties).not.toContain("hs_email_optout_123456789");
    expect(properties).not.toContain("hs_enriched_email_bounce_detected");
    expect(new Set(properties).size).toBe(properties.length);
    expect(() => requiredSuppressionOnlyContactProperties(["unsafe-property"])).toThrow();
  });

  test("adds selected subscription mirrors only for selected-subscription mode", () => {
    const properties = requiredContactProperties("123456789", ["lifecyclestage"]);

    expect(properties).toContain("hs_email_optout_123456789");
    expect(properties).toContain("hs_email_bounce");
    expect(selectedSubscriptionMirrorProperty("123456789")).toBe("hs_email_optout_123456789");
    expect(() => requiredContactProperties("123456789", ["unsafe-property"])).toThrow();
  });
});
