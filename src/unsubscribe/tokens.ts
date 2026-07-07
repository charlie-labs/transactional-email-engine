import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose";
import { assertHubSpotSubscriptionId, type HubSpotUnsubscribePolicy } from "../hubspot/config";
import { RecipientUnsubscribeTokenError, assertManagedUnsubscribeTokenSecret } from "./validation";

export { RecipientUnsubscribeTokenError, assertManagedUnsubscribeTokenSecret } from "./validation";

const ISSUER = "transactional-email-engine";
const AUDIENCE = "hubspot-email-unsubscribe";
const TOKEN_PURPOSE = "hubspot.unsubscribe.email";
const TOKEN_POLICY_VERSION = 1;
const DEFAULT_EXPIRES_IN_SECONDS = 365 * 24 * 60 * 60;
const MAX_TOKEN_LENGTH = 4096;
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface RecipientUnsubscribeTokenPayload {
  policy: HubSpotUnsubscribePolicy;
  subscriberIdString: string;
}

export interface RecipientUnsubscribeTokenOptions {
  expiresInSeconds?: number;
  now?: Date;
}

export function normalizeUnsubscribeBaseUrl(baseUrl: string | undefined): string {
  let parsed: URL;
  try {
    parsed = new URL((baseUrl ?? "").trim());
  } catch {
    throw new RecipientUnsubscribeTokenError("UNSUBSCRIBE_BASE_URL must be an absolute HTTPS URL");
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    throw new RecipientUnsubscribeTokenError("UNSUBSCRIBE_BASE_URL must be an absolute HTTPS URL without credentials");
  }
  parsed.pathname = "/";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

function tokenSecret(secret: string): string {
  return assertManagedUnsubscribeTokenSecret(secret);
}

async function encryptionKey(secret: string): Promise<Uint8Array> {
  const material = new TextEncoder().encode(`${ISSUER}:${AUDIENCE}:${tokenSecret(secret)}`);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", material));
}

function nowSeconds(now: Date): number {
  const milliseconds = now.getTime();
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) {
    throw new RecipientUnsubscribeTokenError("token clock must be a valid timestamp");
  }
  return Math.floor(milliseconds / 1_000);
}

function expiresInSeconds(value: number | undefined): number {
  const normalized = value ?? DEFAULT_EXPIRES_IN_SECONDS;
  if (!Number.isSafeInteger(normalized) || normalized <= 0 || normalized > DEFAULT_EXPIRES_IN_SECONDS) {
    throw new RecipientUnsubscribeTokenError("unsubscribe token expiry must be between one second and one year");
  }
  return normalized;
}

export function normalizeUnsubscribeSubscriberId(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "" ||
    normalized.length > 254 ||
    /[\r\n]/.test(normalized) ||
    !EMAIL_ADDRESS.test(normalized)
  ) {
    throw new RecipientUnsubscribeTokenError("recipient unsubscribe subscriber id must be a normalized email address");
  }
  return normalized;
}

function payloadFromJwt(payload: JWTPayload): RecipientUnsubscribeTokenPayload {
  if (payload.purpose !== TOKEN_PURPOSE) {
    throw new RecipientUnsubscribeTokenError("unsubscribe token purpose is invalid");
  }
  if (typeof payload.sub !== "string") {
    throw new RecipientUnsubscribeTokenError("unsubscribe token subject is invalid");
  }
  if (payload.policy_version !== TOKEN_POLICY_VERSION) {
    throw new RecipientUnsubscribeTokenError("unsubscribe token policy version is invalid");
  }
  if (payload.scope === "selected_subscription") {
    if (typeof payload.subscription_id !== "string") {
      throw new RecipientUnsubscribeTokenError("unsubscribe token selected subscription is invalid");
    }
    let subscriptionId: string;
    try {
      subscriptionId = assertHubSpotSubscriptionId(payload.subscription_id);
    } catch {
      throw new RecipientUnsubscribeTokenError("unsubscribe token selected subscription is invalid");
    }
    return {
      policy: { scope: "selected_subscription", subscriptionId, version: 1 },
      subscriberIdString: normalizeUnsubscribeSubscriberId(payload.sub),
    };
  }
  if (payload.scope === "global_email" && payload.subscription_id === undefined) {
    return {
      policy: { scope: "global_email", version: 1 },
      subscriberIdString: normalizeUnsubscribeSubscriberId(payload.sub),
    };
  }
  throw new RecipientUnsubscribeTokenError("unsubscribe token policy is invalid");
}

function policyClaims(policy: HubSpotUnsubscribePolicy): Record<string, unknown> {
  if (policy.version !== TOKEN_POLICY_VERSION) {
    throw new RecipientUnsubscribeTokenError("unsubscribe token policy version is invalid");
  }
  if (policy.scope === "selected_subscription") {
    let subscriptionId: string;
    try {
      subscriptionId = assertHubSpotSubscriptionId(policy.subscriptionId);
    } catch {
      throw new RecipientUnsubscribeTokenError("unsubscribe token selected subscription is invalid");
    }
    return {
      policy_version: TOKEN_POLICY_VERSION,
      scope: policy.scope,
      subscription_id: subscriptionId,
    };
  }
  if (policy.scope === "global_email" && !("subscriptionId" in policy)) {
    return { policy_version: TOKEN_POLICY_VERSION, scope: policy.scope };
  }
  throw new RecipientUnsubscribeTokenError("unsubscribe token policy is invalid");
}

export async function createRecipientUnsubscribeToken(
  payload: RecipientUnsubscribeTokenPayload,
  secret: string,
  options: RecipientUnsubscribeTokenOptions = {},
): Promise<string> {
  const issuedAt = nowSeconds(options.now ?? new Date());
  const expiresAt = issuedAt + expiresInSeconds(options.expiresInSeconds);
  const subscriberIdString = normalizeUnsubscribeSubscriberId(payload.subscriberIdString);
  return new EncryptJWT({ ...policyClaims(payload.policy), purpose: TOKEN_PURPOSE })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(subscriberIdString)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .encrypt(await encryptionKey(secret));
}

export async function verifyRecipientUnsubscribeToken(
  token: string,
  secret: string,
  options: Pick<RecipientUnsubscribeTokenOptions, "now"> = {},
): Promise<RecipientUnsubscribeTokenPayload> {
  const normalized = token.trim();
  if (normalized === "" || normalized.length > MAX_TOKEN_LENGTH || /[\s]/.test(normalized)) {
    throw new RecipientUnsubscribeTokenError("unsubscribe token is invalid or expired");
  }

  try {
    const result = await jwtDecrypt(normalized, await encryptionKey(secret), {
      audience: AUDIENCE,
      clockTolerance: 5,
      currentDate: options.now,
      issuer: ISSUER,
    });
    return payloadFromJwt(result.payload);
  } catch (error) {
    if (error instanceof RecipientUnsubscribeTokenError) {
      throw error;
    }
    throw new RecipientUnsubscribeTokenError("unsubscribe token is invalid or expired");
  }
}

export async function buildRecipientUnsubscribeUrl(
  baseUrl: string,
  subscriberIdString: string,
  policy: HubSpotUnsubscribePolicy,
  secret: string,
  options: RecipientUnsubscribeTokenOptions = {},
): Promise<string> {
  const parsed = new URL(normalizeUnsubscribeBaseUrl(baseUrl));
  parsed.pathname = "/unsubscribe";
  parsed.search = "";
  parsed.hash = "";
  parsed.searchParams.set("token", await createRecipientUnsubscribeToken({ policy, subscriberIdString }, secret, options));
  return parsed.toString();
}
