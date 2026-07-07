import { HubSpotReadClient, type HubSpotFetch } from "./client";
import { checkHubSpotConsentBeforeSend, type HubSpotConsentDecision } from "./consent";

export interface LocalHubSpotConsentFixture {
  contactId: string;
  fixtureId: string;
  responses: {
    contact: unknown;
    globalUnsubscribe: unknown;
  };
  rolloutCreatedAfter: string;
}

export interface LocalHubSpotConsentSimulationResult {
  decision: HubSpotConsentDecision;
  fixtureId: string;
  sideEffects: {
    enqueue: false;
    hubspotWrite: false;
    send: false;
  };
}

function assertSafeFixture(fixture: LocalHubSpotConsentFixture): void {
  const serialized = JSON.stringify(fixture);
  const emails = serialized.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+/gi) ?? [];
  if (emails.length === 0 || emails.some((email) => !email.toLowerCase().endsWith("@example.test"))) {
    throw new Error("Local HubSpot fixtures must use sanitized example.test recipients");
  }
  if (/bearer\s|private[_-]?app[_-]?token|access[_-]?token/i.test(serialized)) {
    throw new Error("Local HubSpot fixtures must not contain credential-shaped data");
  }
}

export async function simulateLocalHubSpotConsentFixture(
  fixture: LocalHubSpotConsentFixture,
): Promise<LocalHubSpotConsentSimulationResult> {
  assertSafeFixture(fixture);

  const fakeFetch: HubSpotFetch = async (input) => {
    const url = new URL(input instanceof URL ? input : typeof input === "string" ? input : input.url);
    if (url.pathname === `/crm/objects/2026-03/contacts/${fixture.contactId}`) {
      return Response.json(fixture.responses.contact);
    }
    if (url.pathname.endsWith("/unsubscribe-all")) {
      return Response.json(fixture.responses.globalUnsubscribe);
    }
    return new Response(null, { status: 404 });
  };

  const client = new HubSpotReadClient({
    fetch: fakeFetch,
    maxRetries: 0,
    privateAppToken: "fake",
  });
  const decision = await checkHubSpotConsentBeforeSend(client, {
    contactId: fixture.contactId,
    mode: "suppression_only",
    rolloutCreatedAfter: fixture.rolloutCreatedAfter,
  });

  return {
    decision,
    fixtureId: fixture.fixtureId,
    sideEffects: { enqueue: false, hubspotWrite: false, send: false },
  };
}
