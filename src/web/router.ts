import type { Env } from "../env";
import {
  loadHubSpotUnsubscribePolicy,
  loadHubSpotWriteConfig,
  type HubSpotUnsubscribePolicy,
} from "../hubspot/config";
import { HubSpotUnsubscribeClient, type HubSpotUnsubscribeWriter } from "../hubspot/unsubscribe";
import { verifyRecipientUnsubscribeToken } from "../unsubscribe/tokens";

export interface WebRequestOptions {
  hubSpotUnsubscribeClient?: HubSpotUnsubscribeWriter;
  now?: Date;
}

function page(title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><body><main><h1>${title}</h1>${body}</main></body></html>`, {
    headers: {
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
    status,
  });
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function tokenPayload(request: Request, env: Env, now: Date) {
  if (!env.UNSUBSCRIBE_TOKEN_SECRET) throw new Error("unsubscribe token secret is not configured");
  const url = new URL(request.url);
  const form = request.method === "POST" ? await request.clone().formData() : undefined;
  const token = request.method === "POST" ? form?.get("token") : url.searchParams.get("token");
  if (typeof token !== "string" || token === "") throw new Error("invalid unsubscribe token");
  return verifyRecipientUnsubscribeToken(token, env.UNSUBSCRIBE_TOKEN_SECRET, { now });
}

function samePolicy(left: HubSpotUnsubscribePolicy, right: HubSpotUnsubscribePolicy): boolean {
  return left.version === right.version && left.scope === right.scope &&
    (left.scope !== "selected_subscription" ||
      (right.scope === "selected_subscription" && left.subscriptionId === right.subscriptionId));
}

function confirmationCopy(policy: HubSpotUnsubscribePolicy): { button: string; detail: string; success: string } {
  return policy.scope === "selected_subscription"
    ? {
        button: "Unsubscribe from this subscription",
        detail: "This will unsubscribe you only from this email subscription.",
        success: "You were unsubscribed from this email subscription.",
      }
    : {
        button: "Unsubscribe from all account email",
        detail: "This account-wide action will unsubscribe you from all email subscriptions for this HubSpot account.",
        success: "You were unsubscribed from all email subscriptions for this HubSpot account.",
      };
}

export async function handleWebRequest(request: Request, env: Env, options: WebRequestOptions = {}): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/unsubscribe") return page("Not found", "<p>The requested page is unavailable.</p>", 404);
  if (!["GET", "HEAD", "POST"].includes(request.method)) {
    return new Response("Method not allowed", {
      headers: {
        allow: "GET, HEAD, POST",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
      status: 405,
    });
  }
  try {
    const payload = await tokenPayload(request, env, options.now ?? new Date());
    const configuredPolicy = loadHubSpotUnsubscribePolicy(env);
    if (!samePolicy(payload.policy, configuredPolicy)) throw new Error("unsubscribe policy mismatch");
    const copy = confirmationCopy(payload.policy);
    if (request.method === "POST") {
      const form = await request.clone().formData();
      if (form.get("confirm") !== "unsubscribe") return page("Invalid request", "<p>Confirmation is required.</p>", 400);
      const client = options.hubSpotUnsubscribeClient ?? new HubSpotUnsubscribeClient(loadHubSpotWriteConfig(env));
      await client.unsubscribe(payload.subscriberIdString, payload.policy);
      return page("You’re unsubscribed", `<p>${copy.success}</p>`);
    }
    const token = url.searchParams.get("token") ?? "";
    const response = page("Confirm unsubscribe", `<p>${copy.detail}</p><form method="post"><input type="hidden" name="token" value="${escapeAttribute(token)}"><button name="confirm" value="unsubscribe">${copy.button}</button></form>`);
    return request.method === "HEAD" ? new Response(null, response) : response;
  } catch {
    return page("Unable to unsubscribe", "<p>The request could not be completed.</p>", 400);
  }
}
