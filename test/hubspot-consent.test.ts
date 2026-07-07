import { describe, expect, test } from "bun:test";
import { HubSpotReadClient, type HubSpotFetch } from "../src/hubspot/client";
import { checkHubSpotConsentBeforeSend } from "../src/hubspot/consent";

const subscriptionId = "123456789";
const contactId = "fake-contact-001";

function envelope(results: unknown[]) {
  return { errors: [], numErrors: 0, results, status: "COMPLETE" };
}

function allowedContact(properties: Record<string, unknown> = {}) {
  return {
    archived: false,
    id: contactId,
    properties: {
      createdate: "2026-06-01T00:00:00.000Z",
      email: "fake-recipient@example.test",
      hs_email_bad_address: "false",
      hs_email_bounce: "0",
      hs_email_hard_bounce_reason: null,
      hs_email_hard_bounce_reason_enum: null,
      hs_email_optout: "false",
      hs_email_optout_123456789: "false",
      ...properties,
    },
  };
}

function allowedDefinition() {
  return {
    businessUnitId: 0,
    communicationMethod: "Email",
    id: subscriptionId,
    isActive: true,
    isInternal: true,
    name: "One to One",
  };
}

function selectedStatus(status = "SUBSCRIBED") {
  return { businessUnitId: 0, channel: "Email", status, subscriptionId };
}

interface ClientFixture {
  contact?: unknown;
  definitions?: unknown;
  globalUnsubscribe?: unknown;
  statuses?: unknown;
}

function consentClient(fixture: ClientFixture = {}, requestedUrls: URL[] = []): HubSpotReadClient {
  const fakeFetch: HubSpotFetch = async (input) => {
    const url = new URL(input instanceof URL ? input : typeof input === "string" ? input : input.url);
    requestedUrls.push(url);
    if (url.pathname === `/crm/objects/2026-03/contacts/${contactId}`) {
      return Response.json(fixture.contact ?? allowedContact());
    }
    if (url.pathname === "/communication-preferences/2026-03/definitions") {
      return Response.json(fixture.definitions ?? envelope([allowedDefinition()]));
    }
    if (url.pathname.endsWith("/unsubscribe-all")) {
      return Response.json(fixture.globalUnsubscribe ?? envelope([]));
    }
    if (url.pathname.startsWith("/communication-preferences/2026-03/statuses/")) {
      return Response.json(fixture.statuses ?? envelope([selectedStatus()]));
    }
    return new Response(null, { status: 404 });
  };
  return new HubSpotReadClient({ fetch: fakeFetch, maxRetries: 0, privateAppToken: "fake", subscriptionId });
}

async function decision(fixture: ClientFixture = {}, overrides: Partial<{
  rolloutCreatedAfter: string;
  workflowProperties: readonly string[];
}> = {}) {
  return checkHubSpotConsentBeforeSend(consentClient(fixture), {
    contactId,
    rolloutCreatedAfter: overrides.rolloutCreatedAfter ?? "2026-01-01T00:00:00.000Z",
    subscriptionId,
    workflowProperties: overrides.workflowProperties,
  });
}

describe("immediate pre-send HubSpot consent recheck", () => {
  test("allows only exact default-brand SUBSCRIBED consent after every read succeeds", async () => {
    const requestedUrls: URL[] = [];
    const result = await checkHubSpotConsentBeforeSend(consentClient({}, requestedUrls), {
      contactId,
      rolloutCreatedAfter: "2026-01-01T00:00:00.000Z",
      subscriptionId,
      workflowProperties: ["lifecyclestage"],
    });

    expect(result).toEqual({ canSend: true, outcome: "allowed", reason: "allowed" });
    const contactRead = requestedUrls.find((url) => url.pathname.startsWith("/crm/objects/"));
    expect(contactRead?.searchParams.get("properties")?.split(",")).toContain("lifecyclestage");
    const globalRead = requestedUrls.find((url) => url.pathname.endsWith("/unsubscribe-all"));
    expect(globalRead?.searchParams.get("channel")).toBe("EMAIL");
    expect(globalRead?.searchParams.has("businessUnitId")).toBeFalse();
    const selectedRead = requestedUrls.find((url) =>
      url.pathname.startsWith("/communication-preferences/2026-03/statuses/") &&
      !url.pathname.endsWith("/unsubscribe-all"),
    );
    expect(selectedRead?.searchParams.has("businessUnitId")).toBeFalse();
  });

  test("suppression-only mode reads only suppression properties and account-level unsubscribe status", async () => {
    const requestedUrls: URL[] = [];
    const result = await checkHubSpotConsentBeforeSend(consentClient({
      contact: allowedContact({ hs_email_optout_123456789: "true" }),
    }, requestedUrls), {
      contactId,
      mode: "suppression_only",
      rolloutCreatedAfter: "2026-01-01T00:00:00.000Z",
      workflowProperties: ["lifecyclestage"],
    });

    expect(result).toEqual({ canSend: true, outcome: "allowed", reason: "allowed" });
    const contactRead = requestedUrls.find((url) => url.pathname.startsWith("/crm/objects/"));
    const properties = contactRead?.searchParams.get("properties")?.split(",") ?? [];
    expect(properties).toContain("lifecyclestage");
    expect(properties).toContain("hs_email_optout");
    expect(properties).not.toContain("hs_email_optout_123456789");
    expect(requestedUrls.some((url) => url.pathname === "/communication-preferences/2026-03/definitions")).toBeFalse();
    expect(requestedUrls.some((url) =>
      url.pathname.startsWith("/communication-preferences/2026-03/statuses/") &&
      !url.pathname.endsWith("/unsubscribe-all"),
    )).toBeFalse();
    expect(requestedUrls.some((url) => url.pathname.endsWith("/unsubscribe-all"))).toBeTrue();
  });

  test.each([
    ["invalid-email-deny-marker", { hs_email_bad_address: "true" }],
    ["global-unsubscribe-deny-marker", { hs_email_optout: "true" }],
    ["selected-subscription-opt-out-deny-marker", { hs_email_optout_123456789: "true" }],
    ["hard-bounce-deny-marker", { hs_email_hard_bounce_reason_enum: "PERMANENT" }],
    ["hard-bounce-deny-marker", { hs_email_hard_bounce_reason: "hard bounce" }],
    ["bounce-hold", { hs_email_bounce: "1" }],
    ["bounce-count-invalid", { hs_email_bounce: "ambiguous" }],
  ])("blocks deny-only Contact mirror category %s", async (reason, properties) => {
    expect(await decision({ contact: allowedContact(properties) })).toMatchObject({
      canSend: false,
      outcome: "blocked",
      reason,
    });
  });

  test.each([
    ["primary-email-missing", { email: "   " }],
    ["createdate-invalid", { createdate: "not-a-date" }],
  ])("blocks invalid required Contact property category %s", async (reason, properties) => {
    expect(await decision({ contact: allowedContact(properties) })).toMatchObject({ outcome: "blocked", reason });
  });

  test("blocks archived Contacts and Contacts older than the rollout cutoff", async () => {
    expect(await decision({ contact: { ...allowedContact(), archived: true } })).toMatchObject({
      outcome: "blocked",
      reason: "contact-archived",
    });
    expect(await decision({}, { rolloutCreatedAfter: "2026-06-01T00:00:00.000Z" })).toMatchObject({
      outcome: "blocked",
      reason: "created-before-rollout-cutoff",
    });
    expect(await decision({}, { rolloutCreatedAfter: "invalid" })).toMatchObject({
      outcome: "blocked",
      reason: "rollout-cutoff-invalid",
    });
  });

  test("blocks invalid, missing, and ambiguous selected default-brand definitions", async () => {
    expect(await decision({ definitions: envelope([]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-definition-invalid",
    });
    expect(await decision({ definitions: envelope([{ ...allowedDefinition(), businessUnitId: 1 }]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-definition-invalid",
    });
    expect(await decision({ definitions: envelope([{ ...allowedDefinition(), communicationMethod: "Sms" }]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-definition-invalid",
    });
    expect(await decision({ definitions: envelope([allowedDefinition(), allowedDefinition()]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-definition-invalid",
    });
  });

  test("blocks account-wide unsubscribe results", async () => {
    expect(await decision({ globalUnsubscribe: envelope([{ businessUnitId: 0 }]) })).toMatchObject({
      outcome: "blocked",
      reason: "global-email-opt-out",
    });
  });

  test.each(["UNSUBSCRIBED", "NOT_SPECIFIED"])("blocks selected subscription category %s", async (status) => {
    expect(await decision({ statuses: envelope([selectedStatus(status)]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-not-exactly-subscribed",
    });
  });

  test("blocks missing, wrong-brand, and ambiguous selected subscription statuses", async () => {
    expect(await decision({ statuses: envelope([]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-not-exactly-subscribed",
    });
    expect(await decision({ statuses: envelope([{ ...selectedStatus(), businessUnitId: 1 }]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-not-exactly-subscribed",
    });
    expect(await decision({ statuses: envelope([{ ...selectedStatus(), channel: "Sms" }]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-not-exactly-subscribed",
    });
    expect(await decision({ statuses: envelope([selectedStatus(), selectedStatus()]) })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-not-exactly-subscribed",
    });
  });

  test("normalizes missing selected preference errors to an exact blocked decision", async () => {
    expect(await decision({
      statuses: { errors: [{ code: "OBJECT_NOT_FOUND" }], numErrors: 1, results: [], status: "COMPLETE" },
    })).toEqual({
      canSend: false,
      outcome: "blocked",
      reason: "selected-subscription-not-exactly-subscribed",
    });
  });

  test("does not silently enable Brands routing for returned non-default status rows", async () => {
    expect(await decision({ statuses: envelope([{ ...selectedStatus(), businessUnitId: 1 }]) })).toEqual({
      canSend: false,
      outcome: "blocked",
      reason: "selected-subscription-not-exactly-subscribed",
    });
  });

  test("keeps unrelated selected preference errors as read failures", async () => {
    expect(await decision({
      statuses: { errors: [{ code: "VALIDATION_ERROR" }], numErrors: 1, results: [], status: "COMPLETE" },
    })).toEqual({
      canSend: false,
      outcome: "blocked",
      reason: "selected-subscription-status-read-failed",
    });
  });

  test("maps malformed or partial reads to blocked decisions without surfacing payloads", async () => {
    expect(await decision({ contact: { archived: false, properties: {} } })).toMatchObject({
      outcome: "blocked",
      reason: "contact-read-failed",
    });
    expect(await decision({ definitions: { results: [], status: "PROCESSING" } })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-definition-read-failed",
    });
    expect(await decision({ globalUnsubscribe: { results: [], status: "CANCELED" } })).toMatchObject({
      outcome: "blocked",
      reason: "global-opt-out-read-failed",
    });
    expect(await decision({ statuses: { results: [], status: "PROCESSING" } })).toMatchObject({
      outcome: "blocked",
      reason: "selected-subscription-status-read-failed",
    });
  });
});
