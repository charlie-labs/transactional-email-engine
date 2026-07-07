import { describe, expect, test } from "bun:test";
import type { Env } from "../src/env";
import type { HubSpotUnsubscribeWriter } from "../src/hubspot/unsubscribe";
import { createRecipientUnsubscribeToken } from "../src/unsubscribe/tokens";
import { handleWebRequest } from "../src/web/router";

const now = new Date("2026-06-02T12:00:00.000Z");
const secret = "synthetic-managed-unsubscribe-token-secret-for-route-tests";

function environment(): Env {
  return { DB: {} as D1Database, DEPLOY_ENV: "local", GLOBAL_DRY_RUN: "true", GLOBAL_SEND_ENABLED: "false", HUBSPOT_PRIVATE_APP_TOKEN: "synthetic", HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: "123456789", UNSUBSCRIBE_TOKEN_SECRET: secret };
}

describe("public unsubscribe route", () => {
  test("GET is non-mutating and POST requires explicit confirmation", async () => {
    const writes: Array<{ id: string; scope: string }> = [];
    const client: HubSpotUnsubscribeWriter = { unsubscribe: async (id, policy) => { writes.push({ id, scope: policy.scope }); } };
    const token = await createRecipientUnsubscribeToken({ policy: { scope: "selected_subscription", subscriptionId: "123456789", version: 1 }, subscriberIdString: "person@example.test" }, secret, { now });
    const get = await handleWebRequest(new Request(`https://worker.example.test/unsubscribe?token=${encodeURIComponent(token)}`), environment(), { hubSpotUnsubscribeClient: client, now });
    expect(get.status).toBe(200);
    const getBody = await get.text();
    expect(getBody).not.toContain("person@example.test");
    expect(getBody).toContain("only from this email subscription");
    expect(get.headers.get("cache-control")).toBe("no-store");
    expect(get.headers.get("referrer-policy")).toBe("no-referrer");
    expect(writes).toEqual([]);
    const post = await handleWebRequest(new Request("https://worker.example.test/unsubscribe", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ confirm: "unsubscribe", token }) }), environment(), { hubSpotUnsubscribeClient: client, now });
    expect(post.status).toBe(200);
    expect(writes).toEqual([{ id: "person@example.test", scope: "selected_subscription" }]);
  });

  test("uses explicit account-wide copy only for global tokens and matching configuration", async () => {
    const env = environment();
    env.HUBSPOT_UNSUBSCRIBE_SCOPE = "global_email";
    delete env.HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID;
    const token = await createRecipientUnsubscribeToken({ policy: { scope: "global_email", version: 1 }, subscriberIdString: "person@example.test" }, secret, { now });
    const response = await handleWebRequest(new Request(`https://worker.example.test/unsubscribe?token=${encodeURIComponent(token)}`), env, { now });
    expect(await response.text()).toContain("account-wide action");
  });

  test("performs no write when configured policy is missing or mismatched", async () => {
    let writes = 0;
    const client: HubSpotUnsubscribeWriter = { unsubscribe: async () => { writes += 1; } };
    const token = await createRecipientUnsubscribeToken({ policy: { scope: "selected_subscription", subscriptionId: "123456789", version: 1 }, subscriberIdString: "person@example.test" }, secret, { now });
    const env = environment();
    env.HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID = "987654321";
    const response = await handleWebRequest(new Request("https://worker.example.test/unsubscribe", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ confirm: "unsubscribe", token }) }), env, { hubSpotUnsubscribeClient: client, now });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Unable to unsubscribe");
    expect(writes).toBe(0);
  });

  test("fails closed for invalid tokens, missing configuration, and unsupported methods", async () => {
    expect((await handleWebRequest(new Request("https://worker.example.test/unsubscribe?token=invalid"), environment(), { now })).status).toBe(400);
    const missing = environment();
    delete missing.UNSUBSCRIBE_TOKEN_SECRET;
    expect((await handleWebRequest(new Request("https://worker.example.test/unsubscribe?token=invalid"), missing, { now })).status).toBe(400);
    const method = await handleWebRequest(new Request("https://worker.example.test/unsubscribe", { method: "PUT" }), environment(), { now });
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("GET, HEAD, POST");
  });
});
