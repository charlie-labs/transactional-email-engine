import { describe, expect, test } from "bun:test";
import { EncryptJWT } from "jose";
import {
  buildRecipientUnsubscribeUrl,
  createRecipientUnsubscribeToken,
  RecipientUnsubscribeTokenError,
  verifyRecipientUnsubscribeToken,
} from "../src/unsubscribe/tokens";

const SECRET = "synthetic-managed-unsubscribe-token-secret-for-tests";
const NOW = new Date("2026-06-02T12:00:00.000Z");
const SELECTED_POLICY = { scope: "selected_subscription", subscriptionId: "123456789", version: 1 } as const;

async function rawToken(claims: Record<string, unknown>): Promise<string> {
  const material = new TextEncoder().encode(`transactional-email-engine:hubspot-email-unsubscribe:${SECRET}`);
  const key = new Uint8Array(await crypto.subtle.digest("SHA-256", material));
  const issuedAt = Math.floor(NOW.getTime() / 1_000);
  return new EncryptJWT(claims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuer("transactional-email-engine")
    .setAudience("hubspot-email-unsubscribe")
    .setSubject("person@example.test")
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 60)
    .encrypt(key);
}

describe("recipient unsubscribe tokens", () => {
  test("encrypts recipient identity into an opaque expiring token", async () => {
    const token = await createRecipientUnsubscribeToken(
      { policy: SELECTED_POLICY, subscriberIdString: "Person@Example.Test" },
      SECRET,
      { now: NOW },
    );

    expect(token).not.toContain("person@example.test");
    expect(token).not.toContain("Person");
    await expect(verifyRecipientUnsubscribeToken(token, SECRET, { now: NOW })).resolves.toEqual({
      policy: SELECTED_POLICY,
      subscriberIdString: "person@example.test",
    });
  });

  test("rejects expired, tampered, and weak-secret tokens without exposing contents", async () => {
    const token = await createRecipientUnsubscribeToken(
      { policy: SELECTED_POLICY, subscriberIdString: "person@example.test" },
      SECRET,
      { expiresInSeconds: 1, now: NOW },
    );

    await expect(verifyRecipientUnsubscribeToken(token, SECRET, { now: new Date(NOW.getTime() + 10_000) }))
      .rejects.toBeInstanceOf(RecipientUnsubscribeTokenError);
    await expect(verifyRecipientUnsubscribeToken(`${token}x`, SECRET, { now: NOW }))
      .rejects.toThrow("invalid or expired");
    await expect(createRecipientUnsubscribeToken({ policy: SELECTED_POLICY, subscriberIdString: "person@example.test" }, "too-short", { now: NOW }))
      .rejects.toThrow("managed high-entropy secret");
  });

  test("builds only HTTPS unsubscribe URLs with encrypted token parameters", async () => {
    const url = new URL(await buildRecipientUnsubscribeUrl(
      "https://mail.example.test/base/path?ignored=true",
      "person@example.test",
      SELECTED_POLICY,
      SECRET,
      { now: NOW },
    ));

    expect(url.origin).toBe("https://mail.example.test");
    expect(url.pathname).toBe("/unsubscribe");
    expect(url.searchParams.get("token")).toBeTruthy();
    expect(url.toString()).not.toContain("person@example.test");
    expect(url.toString()).not.toContain("123456789");
    expect(url.toString()).not.toContain("selected_subscription");
    await expect(buildRecipientUnsubscribeUrl("http://mail.example.test", "person@example.test", SELECTED_POLICY, SECRET, { now: NOW }))
      .rejects.toThrow("HTTPS URL");
  });

  test("binds explicit global scope without a selected subscription", async () => {
    const policy = { scope: "global_email", version: 1 } as const;
    const token = await createRecipientUnsubscribeToken(
      { policy, subscriberIdString: "person@example.test" },
      SECRET,
      { now: NOW },
    );

    await expect(verifyRecipientUnsubscribeToken(token, SECRET, { now: NOW })).resolves.toEqual({
      policy,
      subscriberIdString: "person@example.test",
    });
    expect(token).not.toContain("global_email");
  });

  test("rejects legacy, unknown-version, and malformed scoped payloads", async () => {
    const legacy = await rawToken({ purpose: "hubspot.unsubscribe_all.email" });
    const unscoped = await rawToken({ purpose: "hubspot.unsubscribe.email" });
    const unknownVersion = await rawToken({ policy_version: 2, purpose: "hubspot.unsubscribe.email", scope: "global_email" });
    const missingSubscription = await rawToken({ policy_version: 1, purpose: "hubspot.unsubscribe.email", scope: "selected_subscription" });

    await expect(verifyRecipientUnsubscribeToken(legacy, SECRET, { now: NOW })).rejects.toBeInstanceOf(RecipientUnsubscribeTokenError);
    await expect(verifyRecipientUnsubscribeToken(unscoped, SECRET, { now: NOW })).rejects.toBeInstanceOf(RecipientUnsubscribeTokenError);
    await expect(verifyRecipientUnsubscribeToken(unknownVersion, SECRET, { now: NOW })).rejects.toBeInstanceOf(RecipientUnsubscribeTokenError);
    await expect(verifyRecipientUnsubscribeToken(missingSubscription, SECRET, { now: NOW })).rejects.toBeInstanceOf(RecipientUnsubscribeTokenError);
    await expect(createRecipientUnsubscribeToken({
      policy: { scope: "unexpected", version: 1 } as never,
      subscriberIdString: "person@example.test",
    }, SECRET, { now: NOW })).rejects.toBeInstanceOf(RecipientUnsubscribeTokenError);
  });
});
