import type { ScheduledStepQueuePayload } from "./runtime/orchestrator";
import type { CloudflareEmailServiceBinding } from "./email/cloudflare-sender";

/** Bindings exposed to the hosted Worker entrypoint. */
export interface Env {
  DB: D1Database;
  /** Dormant automatic-runtime Queue producer binding. Absent from committed topology. */
  SEND_QUEUE?: Queue<ScheduledStepQueuePayload>;
  /** Activation-only Cloudflare Email Service binding. The committed automatic-runtime-ready config must not include it. */
  EMAIL?: CloudflareEmailServiceBinding;
  DEPLOY_ENV: string;
  GLOBAL_SEND_ENABLED: string;
  GLOBAL_DRY_RUN: string;
  /** Manual backfill remains unavailable unless a separate operator adapter supplies every gate. */
  BACKFILL_MODE?: string;
  BACKFILL_APPLY_ENABLED?: string;
  /** Bounded automatic-runtime batch controls; committed defaults remain send-disabled. */
  EVALUATION_BATCH_SIZE?: string;
  SEND_BATCH_SIZE?: string;
  /** Reviewed broad rollout mode; unset preserves per-recipient allowlist mode. */
  RECIPIENT_ROLLOUT_MODE?: string;
  /** Exact workflow-version-step allowlist for automatic delivery. */
  AUTOMATIC_FOLLOWUP_STEP_ALLOWLIST?: string;
  /** Optional stricter recipient-created cutoff for the first workflow step. */
  FIRST_STEP_ROLLOUT_CREATED_AFTER?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  EMAIL_SENDER_DOMAIN?: string;
  RECIPIENT_ALLOWLIST?: string;
  ROLLOUT_CREATED_AFTER?: string;
  /** Dormant automatic-runtime HubSpot read configuration. */
  HUBSPOT_PRIVATE_APP_TOKEN?: string;
  HUBSPOT_SUBSCRIPTION_ID?: string;
  /** Unsubscribe writes default to one selected subscription; global email is explicit only. */
  HUBSPOT_UNSUBSCRIBE_SCOPE?: string;
  HUBSPOT_UNSUBSCRIBE_SUBSCRIPTION_ID?: string;
  /** Public HTTPS origin used when rendering recipient unsubscribe links. */
  UNSUBSCRIBE_BASE_URL?: string;
  /** Managed high-entropy secret used to encrypt recipient unsubscribe tokens. */
  UNSUBSCRIBE_TOKEN_SECRET?: string;
}
