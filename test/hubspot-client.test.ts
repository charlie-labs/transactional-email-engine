import { describe, expect, test } from "bun:test";
import { HubSpotReadClient, HubSpotReadError, type HubSpotFetch } from "../src/hubspot/client";
import { HubSpotUnsubscribeClient, HubSpotUnsubscribeError } from "../src/hubspot/unsubscribe";

const token = "fake";

function contact(id: string, properties: Record<string, unknown> = {}) {
  return { archived: false, id, properties };
}


describe("HubSpot read client", () => {
  test("uses typed read-only search with bounded pagination and normalized properties", async () => {
    const requests: Array<{ body?: Record<string, unknown>; method: string; url: URL }> = [];
    const fakeFetch: HubSpotFetch = async (input, init) => {
      const url = new URL(input instanceof URL ? input : typeof input === "string" ? input : input.url);
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>;
      requests.push({ body, method: init?.method ?? "GET", url });
      if (body?.after === undefined) {
        return Response.json({
          paging: { next: { after: "cursor-2" } },
          results: [contact("fake-contact-1", { external_contact_key: "  fake-key-1  " })],
        });
      }
      return Response.json({ results: [contact("fake-contact-2", {})] });
    };
    const client = new HubSpotReadClient({ fetch: fakeFetch, privateAppToken: token, subscriptionId: "123456789" });

    const contacts = await client.searchAllContactsByProperty({
      properties: ["email", "external_contact_key"],
      propertyName: "external_contact_key",
      value: "fake-key-1",
    });

    expect(contacts).toEqual([
      { archived: false, id: "fake-contact-1", properties: { email: null, external_contact_key: "fake-key-1" } },
      { archived: false, id: "fake-contact-2", properties: { email: null, external_contact_key: null } },
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url.pathname).toBe("/crm/objects/2026-03/contacts/search");
    expect(requests[0]?.body).toEqual({
      filterGroups: [{ filters: [{ operator: "EQ", propertyName: "external_contact_key", value: "fake-key-1" }] }],
      limit: 100,
      properties: ["email", "external_contact_key"],
    });
    expect(requests[1]?.body?.after).toBe("cursor-2");
  });

  test("fetches a Contact with required property reads and list pagination", async () => {
    const urls: URL[] = [];
    const fakeFetch: HubSpotFetch = async (input) => {
      const url = new URL(input instanceof URL ? input : typeof input === "string" ? input : input.url);
      urls.push(url);
      if (url.pathname.endsWith("/fake-contact-1")) {
        return Response.json(contact("fake-contact-1", { email: " fake@example.test " }));
      }
      return Response.json({ paging: { next: { after: "next-contact" } }, results: [contact("fake-contact-2")] });
    };
    const client = new HubSpotReadClient({ fetch: fakeFetch, privateAppToken: token, subscriptionId: "123456789" });

    expect(await client.getContactById("fake-contact-1", ["email", "external_contact_key"])).toEqual({
      archived: false,
      id: "fake-contact-1",
      properties: { email: "fake@example.test", external_contact_key: null },
    });
    expect(await client.listContactsPage(["email"], undefined, 25)).toEqual({
      after: "next-contact",
      contacts: [{ archived: false, id: "fake-contact-2", properties: { email: null } }],
    });
    expect(urls[0]?.searchParams.get("properties")).toBe("email,external_contact_key");
    expect(urls[1]?.searchParams.get("limit")).toBe("25");
  });

  test("reads and normalizes names-only Contact schema metadata", async () => {
    const fakeFetch: HubSpotFetch = async () => Response.json({
      fieldType: "text",
      formField: false,
      groupName: "contactinformation",
      hasUniqueValue: true,
      hidden: false,
      label: "External contact key",
      name: "external_contact_key",
      type: "string",
    });
    const client = new HubSpotReadClient({ fetch: fakeFetch, privateAppToken: token, subscriptionId: "123456789" });

    expect(await client.getContactPropertyMetadata("external_contact_key")).toEqual({
      fieldType: "text",
      formField: false,
      groupName: "contactinformation",
      hasUniqueValue: true,
      hidden: false,
      label: "External contact key",
      name: "external_contact_key",
      type: "string",
    });
  });

  test("uses bounded retries for rate limits and transient failures", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fakeFetch: HubSpotFetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(null, { headers: { "retry-after": "1" }, status: 429 });
      }
      if (calls === 2) {
        return new Response(null, { status: 503 });
      }
      return Response.json(contact("fake-contact-1"));
    };
    const client = new HubSpotReadClient({
      fetch: fakeFetch,
      maxRetries: 2,
      privateAppToken: token,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
      subscriptionId: "123456789",
    });

    expect((await client.getContactById("fake-contact-1", ["email"])).id).toBe("fake-contact-1");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([1_000, 250]);
  });

  test("rejects repeated cursors, exhausted retries, and non-read search inputs", async () => {
    const repeatedCursorFetch: HubSpotFetch = async () => Response.json({
      paging: { next: { after: "repeat" } },
      results: [],
    });
    const repeatedCursorClient = new HubSpotReadClient({
      fetch: repeatedCursorFetch,
      privateAppToken: token,
      subscriptionId: "123456789",
    });
    await expect(repeatedCursorClient.searchAllContactsByProperty({
      properties: ["email"],
      propertyName: "email",
      value: "fake@example.test",
    })).rejects.toThrow("repeated pagination cursor");

    const transientFetch: HubSpotFetch = async () => new Response(null, { status: 503 });
    const transientClient = new HubSpotReadClient({
      fetch: transientFetch,
      maxRetries: 1,
      privateAppToken: token,
      sleep: async () => undefined,
      subscriptionId: "123456789",
    });
    await expect(transientClient.getContactById("fake-contact-1", ["email"]))
      .rejects.toThrow("returned status 503");
    expect(() => transientClient.searchContactsPage({
      properties: ["email"],
      propertyName: "unsafe-property",
      value: "fake",
    })).toThrow();
  });

  test("omits the optional Brands filter and normalizes missing selected preferences", async () => {
    const requestedUrls: URL[] = [];
    const fakeFetch: HubSpotFetch = async (input) => {
      requestedUrls.push(new URL(input instanceof URL ? input : typeof input === "string" ? input : input.url));
      return Response.json({
        errors: [{ code: "OBJECT_NOT_FOUND" }],
        numErrors: 1,
        results: [],
        status: "COMPLETE",
      });
    };
    const client = new HubSpotReadClient({ fetch: fakeFetch, privateAppToken: token, subscriptionId: "123456789" });

    expect(await client.getEmailSubscriptionStatuses("fake@example.test")).toEqual([]);
    expect(requestedUrls[0]?.searchParams.get("channel")).toBe("EMAIL");
    expect(requestedUrls[0]?.searchParams.has("businessUnitId")).toBeFalse();
  });

  test("fails closed on unrelated selected-preference errors", async () => {
    const fakeFetch: HubSpotFetch = async () => Response.json({
      errors: [{ code: "VALIDATION_ERROR" }],
      numErrors: 1,
      results: [],
      status: "COMPLETE",
    });
    const client = new HubSpotReadClient({ fetch: fakeFetch, privateAppToken: token, subscriptionId: "123456789" });

    await expect(client.getEmailSubscriptionStatuses("fake@example.test")).rejects.toBeInstanceOf(HubSpotReadError);
  });

  test("fails closed on partial communication-preference envelopes", async () => {
    const fakeFetch: HubSpotFetch = async () => Response.json({ results: [], status: "PROCESSING" });
    const client = new HubSpotReadClient({ fetch: fakeFetch, privateAppToken: token, subscriptionId: "123456789" });

    await expect(client.getSubscriptionDefinitions()).rejects.toBeInstanceOf(HubSpotReadError);
  });

  test("keeps read transport errors free of subscriber identifiers and provider payloads", async () => {
    const fakeFetch: HubSpotFetch = async () => new Response("provider body with person@example.test and fake", { status: 403 });
    const client = new HubSpotReadClient({ fetch: fakeFetch, privateAppToken: token, subscriptionId: "123456789" });

    try {
      await client.getGlobalEmailUnsubscribeCount("person@example.test");
      throw new Error("expected HubSpot read failure");
    } catch (error) {
      expect(error).toBeInstanceOf(HubSpotReadError);
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain("status 403");
      expect(message).not.toContain("person@example.test");
      expect(message).not.toContain("fake");
      expect(message).not.toContain("unsubscribe-all");
    }
  });
});


describe("HubSpot unsubscribe client", () => {
  test("writes one selected email subscription with a scoped JSON body", async () => {
    const requests: Array<{ body: unknown; method: string; url: URL }> = [];
    const fakeFetch: HubSpotFetch = async (input, init) => {
      requests.push({
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        method: init?.method ?? "GET",
        url: new URL(input instanceof URL ? input : typeof input === "string" ? input : input.url),
      });
      return new Response(null, { status: 204 });
    };
    const client = new HubSpotUnsubscribeClient({ fetch: fakeFetch, privateAppToken: token, sleep: async () => undefined });

    await expect(client.unsubscribe("Person@Example.Test", {
      scope: "selected_subscription",
      subscriptionId: "123456789",
      version: 1,
    })).resolves.toBeUndefined();

    expect(requests).toEqual([{
      body: { channel: "EMAIL", statusState: "UNSUBSCRIBED", subscriptionId: 123456789 },
      method: "POST",
      url: new URL("https://api.hubapi.com/communication-preferences/2026-03/statuses/person%40example.test"),
    }]);
  });

  test("writes global email unsubscribe with channel only and accepts empty success bodies", async () => {
    const requests: Array<{ body: BodyInit | null | undefined; method: string; url: URL }> = [];
    const fakeFetch: HubSpotFetch = async (input, init) => {
      requests.push({
        body: init?.body,
        method: init?.method ?? "GET",
        url: new URL(input instanceof URL ? input : typeof input === "string" ? input : input.url),
      });
      return new Response(null, { status: 204 });
    };
    const client = new HubSpotUnsubscribeClient({ fetch: fakeFetch, privateAppToken: token, sleep: async () => undefined });

    await expect(client.unsubscribe("Person@Example.Test", { scope: "global_email", version: 1 })).resolves.toBeUndefined();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url.pathname).toBe("/communication-preferences/2026-03/statuses/person%40example.test/unsubscribe-all");
    expect(requests[0]?.url.searchParams.get("channel")).toBe("EMAIL");
    expect(requests[0]?.url.searchParams.has("businessUnitId")).toBeFalse();
    expect(requests[0]?.body).toBeUndefined();
  });

  test("never widens malformed policy input to global unsubscribe", async () => {
    let calls = 0;
    const client = new HubSpotUnsubscribeClient({
      fetch: async () => { calls += 1; return new Response(null, { status: 204 }); },
      privateAppToken: token,
    });
    await expect(client.unsubscribe("person@example.test", {
      scope: "unexpected",
      version: 1,
    } as never)).rejects.toThrow("policy is invalid");
    expect(calls).toBe(0);
  });

  test("retries bounded transient failures and keeps write errors free of recipient, token, and provider payloads", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fakeFetch: HubSpotFetch = async () => {
      calls += 1;
      if (calls === 1) return new Response(null, { headers: { "retry-after": "1" }, status: 429 });
      return new Response("provider body with person@example.test and fake", { status: 403 });
    };
    const client = new HubSpotUnsubscribeClient({
      fetch: fakeFetch,
      maxRetries: 1,
      privateAppToken: token,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    });

    await expect(client.unsubscribe("person@example.test", { scope: "global_email", version: 1 })).rejects.toBeInstanceOf(HubSpotUnsubscribeError);
    await expect(client.unsubscribe("person@example.test", { scope: "global_email", version: 1 })).rejects.not.toThrow("person@example.test");
    await expect(client.unsubscribe("person@example.test", { scope: "global_email", version: 1 })).rejects.not.toThrow("fake");
    expect(sleeps[0]).toBe(1_000);
  });
});
