export const HUBSPOT_API_BASE_URL = "https://api.hubapi.com";
export const HUBSPOT_API_VERSION = "2026-03";
export const HUBSPOT_CONTACT_OBJECT_TYPE_ID = "0-1";
export const HUBSPOT_DEFAULT_BUSINESS_UNIT_ID = 0;
export const HUBSPOT_EMAIL_CHANNEL = "EMAIL";
export const HUBSPOT_V0_SUBSCRIPTION_ID = "123456789";

const HUBSPOT_PROPERTY = /^[A-Za-z][A-Za-z0-9_]*$/;
const POSITIVE_INTEGER = /^\d+$/;

export const HUBSPOT_BASE_REQUIRED_CONTACT_PROPERTIES = [
  "createdate",
  "email",
  "hs_email_bad_address",
  "hs_email_bounce",
  "hs_email_hard_bounce_reason",
  "hs_email_hard_bounce_reason_enum",
  "hs_email_optout",
] as const;

export interface HubSpotReadConfig {
  privateAppToken: string;
  subscriptionId?: string;
}

export type HubSpotWriteConfig = Pick<HubSpotReadConfig, "privateAppToken">;

export type HubSpotUnsubscribePolicy =
  | { version: 1; scope: "selected_subscription"; subscriptionId: string }
  | { version: 1; scope: "global_email" };

export interface HubSpotUnsubscribePolicyEnvironment {
  HUBSPOT_UNSUBSCRIBE_SCOPE?: string;
  HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID?: string;
}

export interface HubSpotReadConfigOptions {
  requireSubscriptionId?: boolean;
}

export class HubSpotConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubSpotConfigError";
  }
}

export function assertHubSpotPropertyName(property: string): string {
  if (!HUBSPOT_PROPERTY.test(property)) {
    throw new HubSpotConfigError("HubSpot property names must use stable alphanumeric or underscore identifiers");
  }
  return property;
}

export function assertHubSpotSubscriptionId(subscriptionId: string): string {
  const normalized = subscriptionId.trim();
  const numeric = Number(normalized);
  if (!POSITIVE_INTEGER.test(normalized) || !Number.isSafeInteger(numeric) || numeric <= 0) {
    throw new HubSpotConfigError("HUBSPOT_SUBSCRIPTION_ID must be a positive integer string");
  }
  return normalized;
}

export function loadHubSpotUnsubscribePolicy(
  env: HubSpotUnsubscribePolicyEnvironment,
): HubSpotUnsubscribePolicy {
  const rawScope = env.HUBSPOT_UNSUBSCRIBE_SCOPE;
  const scope = rawScope === undefined || rawScope.trim() === ""
    ? "selected_subscription"
    : rawScope.trim();
  const rawSubscriptionId = env.HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID;

  if (scope === "selected_subscription") {
    if (rawSubscriptionId === undefined || rawSubscriptionId.trim() === "") {
      throw new HubSpotConfigError(
        "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID must be provided for selected_subscription unsubscribe scope",
      );
    }
    try {
      return {
        scope,
        subscriptionId: assertHubSpotSubscriptionId(rawSubscriptionId),
        version: 1,
      };
    } catch {
      throw new HubSpotConfigError("HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID must be a positive integer string");
    }
  }

  if (scope === "global_email") {
    if (rawSubscriptionId !== undefined) {
      throw new HubSpotConfigError(
        "HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID must not be set for global_email unsubscribe scope",
      );
    }
    return { scope, version: 1 };
  }

  throw new HubSpotConfigError(
    "HUBSPOT_UNSUBSCRIBE_SCOPE must be selected_subscription or global_email",
  );
}

export function selectedSubscriptionMirrorProperty(subscriptionId: string): string {
  return `hs_email_optout_${assertHubSpotSubscriptionId(subscriptionId)}`;
}

export function requiredSuppressionOnlyContactProperties(
  workflowProperties: readonly string[] = [],
): string[] {
  const properties = new Set<string>(HUBSPOT_BASE_REQUIRED_CONTACT_PROPERTIES);

  for (const property of workflowProperties) {
    properties.add(assertHubSpotPropertyName(property));
  }

  return [...properties].sort();
}

export function requiredSelectedSubscriptionContactProperties(
  subscriptionId: string,
  workflowProperties: readonly string[] = [],
): string[] {
  const properties = new Set<string>([
    ...requiredSuppressionOnlyContactProperties(workflowProperties),
    selectedSubscriptionMirrorProperty(subscriptionId),
  ]);

  return [...properties].sort();
}

export function requiredContactProperties(
  subscriptionId: string,
  workflowProperties: readonly string[] = [],
): string[] {
  return requiredSelectedSubscriptionContactProperties(subscriptionId, workflowProperties);
}

export function loadHubSpotReadConfig(
  env: { HUBSPOT_PRIVATE_APP_TOKEN?: string; HUBSPOT_SUBSCRIPTION_ID?: string },
  options: HubSpotReadConfigOptions = {},
): HubSpotReadConfig {
  const privateAppToken = env.HUBSPOT_PRIVATE_APP_TOKEN?.trim();
  if (!privateAppToken) {
    throw new HubSpotConfigError("HUBSPOT_PRIVATE_APP_TOKEN must be provided through the managed secret store");
  }

  const subscriptionId = env.HUBSPOT_SUBSCRIPTION_ID?.trim();
  if (!subscriptionId) {
    if (options.requireSubscriptionId) {
      throw new HubSpotConfigError("HUBSPOT_SUBSCRIPTION_ID must be provided for selected_subscription consent mode");
    }
    return { privateAppToken };
  }

  return {
    privateAppToken,
    subscriptionId: assertHubSpotSubscriptionId(subscriptionId),
  };
}

export function loadHubSpotWriteConfig(
  env: { HUBSPOT_PRIVATE_APP_TOKEN?: string },
): HubSpotWriteConfig {
  const privateAppToken = env.HUBSPOT_PRIVATE_APP_TOKEN?.trim();
  if (!privateAppToken) {
    throw new HubSpotConfigError("HUBSPOT_PRIVATE_APP_TOKEN must be provided through the managed secret store");
  }
  return { privateAppToken };
}
