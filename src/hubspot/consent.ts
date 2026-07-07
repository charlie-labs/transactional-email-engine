import type { HubSpotContact, HubSpotReadClient, HubSpotSubscriptionDefinition } from "./client";
import {
  HUBSPOT_DEFAULT_BUSINESS_UNIT_ID,
  HUBSPOT_EMAIL_CHANNEL,
  assertHubSpotSubscriptionId,
  requiredSelectedSubscriptionContactProperties,
  requiredSuppressionOnlyContactProperties,
  selectedSubscriptionMirrorProperty,
} from "./config";

export type HubSpotConsentReason =
  | "allowed"
  | "bounce-count-invalid"
  | "bounce-hold"
  | "contact-archived"
  | "contact-id-missing"
  | "contact-read-failed"
  | "created-before-rollout-cutoff"
  | "createdate-invalid"
  | "global-email-opt-out"
  | "global-opt-out-read-failed"
  | "global-unsubscribe-deny-marker"
  | "hard-bounce-deny-marker"
  | "invalid-email-deny-marker"
  | "primary-email-missing"
  | "rollout-cutoff-invalid"
  | "selected-subscription-definition-invalid"
  | "selected-subscription-definition-read-failed"
  | "selected-subscription-not-exactly-subscribed"
  | "selected-subscription-opt-out-deny-marker"
  | "selected-subscription-status-read-failed";

export interface HubSpotConsentDecision {
  canSend: boolean;
  outcome: "allowed" | "blocked";
  reason: HubSpotConsentReason;
}

export type HubSpotConsentCheckOptions = {
  contactId: string;
  rolloutCreatedAfter: string;
  workflowProperties?: readonly string[];
} & (
  | {
    mode?: "selected_subscription";
    subscriptionId: string;
  }
  | {
    mode: "suppression_only";
  }
);

function block(reason: Exclude<HubSpotConsentReason, "allowed">): HubSpotConsentDecision {
  return { canSend: false, outcome: "blocked", reason };
}

function markerIsTrue(value: string | null): boolean | undefined {
  if (value === null || value === "false") {
    return false;
  }
  if (value === "true") {
    return true;
  }
  return undefined;
}

function denyMarkerReason(contact: HubSpotContact, subscriptionId?: string): Exclude<HubSpotConsentReason, "allowed"> | undefined {
  const badAddress = markerIsTrue(contact.properties.hs_email_bad_address ?? null);
  if (badAddress !== false) {
    return "invalid-email-deny-marker";
  }

  const globalOptOut = markerIsTrue(contact.properties.hs_email_optout ?? null);
  if (globalOptOut !== false) {
    return "global-unsubscribe-deny-marker";
  }

  if (subscriptionId !== undefined) {
    const subscriptionOptOut = markerIsTrue(contact.properties[selectedSubscriptionMirrorProperty(subscriptionId)] ?? null);
    if (subscriptionOptOut !== false) {
      return "selected-subscription-opt-out-deny-marker";
    }
  }

  if (
    contact.properties.hs_email_hard_bounce_reason_enum !== null ||
    contact.properties.hs_email_hard_bounce_reason !== null
  ) {
    return "hard-bounce-deny-marker";
  }

  const bounceCount = contact.properties.hs_email_bounce;
  if (bounceCount === null) {
    return undefined;
  }
  if (!/^\d+$/.test(bounceCount)) {
    return "bounce-count-invalid";
  }
  if (Number(bounceCount) > 0) {
    return "bounce-hold";
  }
  return undefined;
}

function dateMilliseconds(value: string | null | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
}

export function validateSelectedSubscriptionDefinition(
  definitions: readonly HubSpotSubscriptionDefinition[],
  subscriptionId: string,
): boolean {
  const matches = definitions.filter((definition) =>
    definition.id === subscriptionId &&
    definition.businessUnitId === HUBSPOT_DEFAULT_BUSINESS_UNIT_ID &&
    definition.communicationMethod === HUBSPOT_EMAIL_CHANNEL &&
    definition.isActive
  );
  return matches.length === 1;
}

export async function checkHubSpotConsentBeforeSend(
  client: HubSpotReadClient,
  options: HubSpotConsentCheckOptions,
): Promise<HubSpotConsentDecision> {
  const subscriptionId = options.mode === "suppression_only"
    ? undefined
    : assertHubSpotSubscriptionId(options.subscriptionId);
  const properties = subscriptionId === undefined
    ? requiredSuppressionOnlyContactProperties(options.workflowProperties)
    : requiredSelectedSubscriptionContactProperties(subscriptionId, options.workflowProperties);
  let contact: HubSpotContact;
  try {
    contact = await client.getContactById(options.contactId, properties);
  } catch {
    return block("contact-read-failed");
  }

  if (contact.id.trim() === "") {
    return block("contact-id-missing");
  }
  if (contact.archived) {
    return block("contact-archived");
  }

  const email = contact.properties.email;
  if (!email) {
    return block("primary-email-missing");
  }

  const createdAt = dateMilliseconds(contact.properties.createdate);
  if (createdAt === undefined) {
    return block("createdate-invalid");
  }
  const rolloutCreatedAfter = dateMilliseconds(options.rolloutCreatedAfter);
  if (rolloutCreatedAfter === undefined) {
    return block("rollout-cutoff-invalid");
  }
  if (createdAt <= rolloutCreatedAfter) {
    return block("created-before-rollout-cutoff");
  }

  const markerReason = denyMarkerReason(contact, subscriptionId);
  if (markerReason !== undefined) {
    return block(markerReason);
  }

  if (subscriptionId !== undefined) {
    let definitions: HubSpotSubscriptionDefinition[];
    try {
      definitions = await client.getSubscriptionDefinitions();
    } catch {
      return block("selected-subscription-definition-read-failed");
    }
    if (!validateSelectedSubscriptionDefinition(definitions, subscriptionId)) {
      return block("selected-subscription-definition-invalid");
    }
  }

  let globalUnsubscribeCount: number;
  try {
    globalUnsubscribeCount = await client.getGlobalEmailUnsubscribeCount(email);
  } catch {
    return block("global-opt-out-read-failed");
  }
  if (globalUnsubscribeCount !== 0) {
    return block("global-email-opt-out");
  }

  if (subscriptionId !== undefined) {
    try {
      const subscriptionStatuses = await client.getEmailSubscriptionStatuses(email);
      const selectedStatuses = subscriptionStatuses.filter((status) =>
        status.subscriptionId === subscriptionId &&
        status.businessUnitId === HUBSPOT_DEFAULT_BUSINESS_UNIT_ID &&
        status.channel === HUBSPOT_EMAIL_CHANNEL
      );
      if (selectedStatuses.length !== 1 || selectedStatuses[0]?.status !== "SUBSCRIBED") {
        return block("selected-subscription-not-exactly-subscribed");
      }
    } catch {
      return block("selected-subscription-status-read-failed");
    }
  }

  return { canSend: true, outcome: "allowed", reason: "allowed" };
}
