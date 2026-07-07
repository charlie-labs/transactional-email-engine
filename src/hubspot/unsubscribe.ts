import {
  HUBSPOT_API_BASE_URL,
  HUBSPOT_API_VERSION,
  HUBSPOT_EMAIL_CHANNEL,
  assertHubSpotSubscriptionId,
  type HubSpotReadConfig,
  type HubSpotUnsubscribePolicy,
} from "./config";
import { normalizeUnsubscribeSubscriberId } from "../unsubscribe/tokens";

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MILLISECONDS = 250;
const MAX_RETRY_DELAY_MILLISECONDS = 2_000;

export type HubSpotFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface HubSpotUnsubscribeClientOptions extends HubSpotReadConfig {
  fetch?: HubSpotFetch;
  maxRetries?: number;
  retryDelayMilliseconds?: number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface HubSpotUnsubscribeWriter {
  unsubscribe(subscriberIdString: string, policy: HubSpotUnsubscribePolicy): Promise<void>;
}

export class HubSpotUnsubscribeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubSpotUnsubscribeError";
  }
}

function retryAfterMilliseconds(response: Response, fallback: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
    return Math.min(Number(retryAfter) * 1_000, MAX_RETRY_DELAY_MILLISECONDS);
  }
  return Math.min(fallback, MAX_RETRY_DELAY_MILLISECONDS);
}

function retryDelayMilliseconds(value: number | undefined): number {
  const normalized = value ?? DEFAULT_RETRY_DELAY_MILLISECONDS;
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw new HubSpotUnsubscribeError("HubSpot retryDelayMilliseconds must be a positive safe integer");
  }
  return normalized;
}

function maxRetries(value: number | undefined): number {
  const normalized = value ?? DEFAULT_MAX_RETRIES;
  if (!Number.isSafeInteger(normalized) || normalized < 0 || normalized > 5) {
    throw new HubSpotUnsubscribeError("HubSpot maxRetries must be a safe integer between zero and five");
  }
  return normalized;
}

export class HubSpotUnsubscribeClient implements HubSpotUnsubscribeWriter {
  private readonly fetch: HubSpotFetch;
  private readonly maxRetries: number;
  private readonly privateAppToken: string;
  private readonly retryDelayMilliseconds: number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(options: HubSpotUnsubscribeClientOptions) {
    if (options.privateAppToken.trim() === "") {
      throw new HubSpotUnsubscribeError("HubSpot private app token must be provided");
    }
    this.privateAppToken = options.privateAppToken;
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.maxRetries = maxRetries(options.maxRetries);
    this.retryDelayMilliseconds = retryDelayMilliseconds(options.retryDelayMilliseconds);
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  async unsubscribe(subscriberIdString: string, policy: HubSpotUnsubscribePolicy): Promise<void> {
    const subscriberId = normalizeUnsubscribeSubscriberId(subscriberIdString);
    if (policy.version !== 1) {
      throw new HubSpotUnsubscribeError("HubSpot unsubscribe policy version is unsupported");
    }
    if (policy.scope === "selected_subscription") {
      const url = new URL(
        `/communication-preferences/${HUBSPOT_API_VERSION}/statuses/${encodeURIComponent(subscriberId)}`,
        HUBSPOT_API_BASE_URL,
      );
      await this.request("POST", url, {
        channel: HUBSPOT_EMAIL_CHANNEL,
        statusState: "UNSUBSCRIBED",
        subscriptionId: Number(assertHubSpotSubscriptionId(policy.subscriptionId)),
      });
      return;
    }
    if (policy.scope === "global_email" && !("subscriptionId" in policy)) {
      const url = new URL(
        `/communication-preferences/${HUBSPOT_API_VERSION}/statuses/${encodeURIComponent(subscriberId)}/unsubscribe-all`,
        HUBSPOT_API_BASE_URL,
      );
      url.searchParams.set("channel", HUBSPOT_EMAIL_CHANNEL);
      await this.request("POST", url);
      return;
    }
    throw new HubSpotUnsubscribeError("HubSpot unsubscribe policy is invalid");
  }

  private async request(method: "POST", url: URL, body?: Record<string, unknown>): Promise<void> {
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetch(url, {
          headers: {
            accept: "application/json",
            authorization: `Bearer ${this.privateAppToken}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          method,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        if (attempt === this.maxRetries) {
          throw new HubSpotUnsubscribeError(`HubSpot ${method} unsubscribe failed after bounded retries`);
        }
        await this.sleep(this.retryDelayMilliseconds);
        continue;
      }

      if (response.ok) {
        return;
      }

      if (!RETRYABLE_STATUS_CODES.has(response.status) || attempt === this.maxRetries) {
        throw new HubSpotUnsubscribeError(`HubSpot ${method} unsubscribe returned status ${response.status}`);
      }
      await this.sleep(retryAfterMilliseconds(response, this.retryDelayMilliseconds));
    }

    throw new HubSpotUnsubscribeError(`HubSpot ${method} unsubscribe exhausted bounded retries`);
  }
}
