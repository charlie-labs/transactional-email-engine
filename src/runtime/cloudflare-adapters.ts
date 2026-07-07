import type { Env } from "../env";
import {
  loadCloudflareEmailServiceConfig,
  sendWithCloudflareEmailService,
  type CloudflareEmailPreSendGate,
  type CloudflareEmailServiceBinding,
  type NormalizedTransactionalEmail,
} from "../email/cloudflare-sender";
import { HubSpotReadClient } from "../hubspot/client";
import { checkHubSpotConsentBeforeSend } from "../hubspot/consent";
import { loadHubSpotReadConfig } from "../hubspot/config";
import { BUNDLED_RUNTIME_ASSETS } from "./assets";
import { BUNDLED_WORKFLOW_TEMPLATE_CONTEXT } from "./workflow-template-context";
import type {
  CronDependencies,
  DeliveryDependencies,
  RuntimeContactClient,
  RuntimeEnvironment,
  ScheduledStepQueuePayload,
} from "./orchestrator";
import { D1RuntimeRepository, type RuntimeRepository } from "./repository";
import {
  evaluateAutomaticRuntimeSafety,
  parseRuntimeSafetyConfig,
  type RuntimeSafetyBlockedReason,
  type RuntimeSafetyEnvironment,
} from "./safety";

export const DEFAULT_EVALUATION_BATCH_SIZE = "25";
export const DEFAULT_SEND_BATCH_SIZE = "5";
export const ONE_OFF_AUTOMATIC_RUNTIME_CLASSIFICATION = "one-off-test-send-profile";

export type AutomaticRuntimeClassification =
  | RuntimeSafetyBlockedReason
  | typeof ONE_OFF_AUTOMATIC_RUNTIME_CLASSIFICATION
  | "runtime-safety-config-invalid";

export interface AutomaticRuntimeDecision {
  authorized: boolean;
  classifications: readonly AutomaticRuntimeClassification[];
}

function requiredValue(value: string | undefined, label: string): string {
  if (value === undefined || value.trim() === "") throw new Error(`${label} is required for automatic runtime composition`);
  return value;
}

function runtimeSafetyEnvironment(env: Env): RuntimeSafetyEnvironment {
  return {
    AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST: env.AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST,
    EVALUATION_BATCH_SIZE: env.EVALUATION_BATCH_SIZE ?? DEFAULT_EVALUATION_BATCH_SIZE,
    FIRST_STEP_ROLLOUT_CREATED_AFTER: env.FIRST_STEP_ROLLOUT_CREATED_AFTER,
    GLOBAL_DRY_RUN: env.GLOBAL_DRY_RUN,
    GLOBAL_SEND_ENABLED: env.GLOBAL_SEND_ENABLED,
    RECIPIENT_ROLLOUT_MODE: env.RECIPIENT_ROLLOUT_MODE,
    RECIPIENT_ALLOWLIST: env.RECIPIENT_ALLOWLIST,
    ROLLOUT_CREATED_AFTER: env.ROLLOUT_CREATED_AFTER,
    SEND_BATCH_SIZE: env.SEND_BATCH_SIZE ?? DEFAULT_SEND_BATCH_SIZE,
  };
}

function hasOneOffTestSendMarker(env: Env): boolean {
  return "ONE_OFF_TEST_SEND_MODE" in env || "ONE_OFF_TEST_SEND_REVIEW_ID" in env;
}

function assertAutomaticRuntimeProfile(env: Env): void {
  if (hasOneOffTestSendMarker(env)) {
    throw new Error("one-off test-send profiles cannot compose automatic runtime dependencies");
  }
}

export function evaluateCloudflareAutomaticRuntimeSafety(env: Env): AutomaticRuntimeDecision {
  if (hasOneOffTestSendMarker(env)) {
    return { authorized: false, classifications: [ONE_OFF_AUTOMATIC_RUNTIME_CLASSIFICATION] };
  }
  try {
    const decision = evaluateAutomaticRuntimeSafety(parseRuntimeSafetyConfig(runtimeSafetyEnvironment(env)));
    return { authorized: decision.authorized, classifications: decision.reasons };
  } catch {
    return { authorized: false, classifications: ["runtime-safety-config-invalid"] };
  }
}

function runtimeContactClient(env: Env): RuntimeContactClient {
  const hubSpot = new HubSpotReadClient(loadHubSpotReadConfig(env));
  return {
    checkConsent: (options) => checkHubSpotConsentBeforeSend(hubSpot, options),
    getContactById: (contactId, properties) => hubSpot.getContactById(contactId, properties),
    listContactsPage: (properties, after, limit) => hubSpot.listContactsPage(properties, after, limit),
  };
}

function cronEnvironment(env: Env): CronDependencies["environment"] {
  return {
    ...runtimeSafetyEnvironment(env),
    EMAIL_FROM: env.EMAIL_FROM ?? "",
    EMAIL_REPLY_TO: env.EMAIL_REPLY_TO ?? "",
    HUBSPOT_SUBSCRIPTION_ID: env.HUBSPOT_SUBSCRIPTION_ID,
    HUBSPOT_UNSUBSCRIBE_SCOPE: env.HUBSPOT_UNSUBSCRIBE_SCOPE,
    HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: env.HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID,
  };
}

function deliveryEnvironment(env: Env): RuntimeEnvironment {
  return {
    ...cronEnvironment(env),
    EMAIL_FROM: requiredValue(env.EMAIL_FROM, "EMAIL_FROM"),
    EMAIL_REPLY_TO: requiredValue(env.EMAIL_REPLY_TO, "EMAIL_REPLY_TO"),
    HUBSPOT_UNSUBSCRIBE_SCOPE: env.HUBSPOT_UNSUBSCRIBE_SCOPE,
    HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID: env.HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID,
    UNSUBSCRIBE_BASE_URL: env.UNSUBSCRIBE_BASE_URL,
    UNSUBSCRIBE_TOKEN_SECRET: env.UNSUBSCRIBE_TOKEN_SECRET,
  };
}

function requiredQueue(env: Env): Queue<ScheduledStepQueuePayload> {
  const queue = env.SEND_QUEUE;
  if (queue === undefined || typeof queue.send !== "function") throw new Error("SEND_QUEUE binding is required for automatic runtime composition");
  return queue;
}

function requiredEmailBinding(env: Env): CloudflareEmailServiceBinding {
  const binding = env.EMAIL;
  if (binding === undefined || typeof binding.send !== "function") throw new Error("EMAIL binding is required for automatic runtime composition");
  return binding;
}

export function createCloudflareRuntimeRepository(env: Env): RuntimeRepository {
  return new D1RuntimeRepository(env.DB);
}

export function createCloudflareCronDependencies(env: Env): CronDependencies {
  assertAutomaticRuntimeProfile(env);
  const queue = requiredQueue(env);
  return {
    assets: BUNDLED_RUNTIME_ASSETS,
    contacts: runtimeContactClient(env),
    environment: cronEnvironment(env),
    queue: {
      send: async (payload): Promise<void> => {
        await queue.send(payload);
      },
    },
    repository: createCloudflareRuntimeRepository(env),
  };
}

export function createCloudflareDeliveryDependencies(env: Env): DeliveryDependencies {
  assertAutomaticRuntimeProfile(env);
  const binding = requiredEmailBinding(env);
  const senderConfig = loadCloudflareEmailServiceConfig({
    EMAIL_FROM: requiredValue(env.EMAIL_FROM, "EMAIL_FROM"),
    EMAIL_REPLY_TO: requiredValue(env.EMAIL_REPLY_TO, "EMAIL_REPLY_TO"),
    EMAIL_SENDER_DOMAIN: requiredValue(env.EMAIL_SENDER_DOMAIN, "EMAIL_SENDER_DOMAIN"),
  });
  return {
    assets: BUNDLED_RUNTIME_ASSETS,
    contacts: runtimeContactClient(env),
    environment: deliveryEnvironment(env),
    repository: createCloudflareRuntimeRepository(env),
    sender: {
      send: (email: NormalizedTransactionalEmail, gate: CloudflareEmailPreSendGate) =>
        sendWithCloudflareEmailService(binding, senderConfig, email, gate),
    },
    templateContext: BUNDLED_WORKFLOW_TEMPLATE_CONTEXT,
  };
}
