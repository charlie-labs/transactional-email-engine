import {
  APPROVED_CLOUDFLARE_EMAIL_FROM,
  APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
  APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
  APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
  EXPLICIT_RUNTIME_SEND_AUTHORIZATION,
  loadCloudflareEmailServiceConfig,
  sendWithCloudflareEmailService,
  type CloudflareEmailServicePayload,
} from "../src/email/cloudflare-sender";

const calls: CloudflareEmailServicePayload[] = [];
const config = loadCloudflareEmailServiceConfig({
  EMAIL_FROM: APPROVED_CLOUDFLARE_EMAIL_FROM,
  EMAIL_REPLY_TO: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
  EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
  EMAIL_UNSUBSCRIBE_URL: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
});
const result = await sendWithCloudflareEmailService(
  {
    async send(message): Promise<unknown> {
      calls.push(message);
      return { messageId: "local-fake-message-id" };
    },
  },
  config,
  {
    from: APPROVED_CLOUDFLARE_EMAIL_FROM,
    idempotencyKey: "contact-example:workflow-example:step-example",
    metadata: {
      correlationId: "correlation-example",
      scheduledStepId: "scheduled-step-example",
      sendAttemptId: "send-attempt-example",
      stepId: "step-example",
      workflowId: "workflow-example",
      workflowVersion: 1,
    },
    replyTo: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
    subject: "Local fake Cloudflare Email Service simulation",
    text: "Sanitized local fake binding body.",
    to: "recipient@example.test",
    unsubscribeUrl: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
  },
  {
    d1Idempotency: "reserved",
    globalDryRun: false,
    globalSendEnabled: true,
    hubspotConsent: "sendable",
    recipientAllowlist: ["recipient@example.test"],
    recipientCreatedAt: "2026-06-02T00:00:00Z",
    rolloutCreatedAfter: "2026-06-01T00:00:00Z",
    runtimeAuthorization: EXPLICIT_RUNTIME_SEND_AUTHORIZATION,
    workflowDryRun: false,
    workflowEnabled: true,
  },
);

if (calls.length !== 1 || result.category !== "sent") {
  throw new Error("Local fake Cloudflare Email Service simulation did not exercise the authorized fake binding path");
}

console.log(
  JSON.stringify({
    category: result.category,
    delivery: "local-fake-binding-only",
    event: "cloudflare_email_service_sender_simulation_passed",
    providerInvoked: false,
    recipientMasked: result.recipientMasked,
  }),
);
