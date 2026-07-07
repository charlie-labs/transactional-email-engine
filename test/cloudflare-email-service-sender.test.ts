import { describe, expect, test } from "bun:test";
import {
  APPROVED_CLOUDFLARE_EMAIL_FROM,
  APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
  APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
  APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
  EXPLICIT_RUNTIME_SEND_AUTHORIZATION,
  buildCloudflareEmailServicePayload,
  evaluateCloudflareEmailPreSendGate,
  loadCloudflareEmailServiceConfig,
  sendWithCloudflareEmailService,
  validateNormalizedTransactionalEmail,
  type CloudflareEmailPreSendGate,
  type NormalizedTransactionalEmail,
} from "../src/email/cloudflare-sender";
import { FakeCloudflareEmailServiceBinding } from "./support/fake-cloudflare-email-service-binding";

const config = loadCloudflareEmailServiceConfig({
  EMAIL_FROM: APPROVED_CLOUDFLARE_EMAIL_FROM,
  EMAIL_REPLY_TO: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
  EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
  EMAIL_UNSUBSCRIBE_URL: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
});

const email = {
  from: APPROVED_CLOUDFLARE_EMAIL_FROM,
  html: "<p>Sanitized test body.</p>",
  idempotencyKey: "contact-123:example-onboarding:after-48h",
  metadata: {
    correlationId: "correlation-123",
    scheduledStepId: "scheduled-step-123",
    sendAttemptId: "send-attempt-123",
    stepId: "after-48h",
    workflowId: "example-onboarding",
    workflowVersion: 1,
  },
  replyTo: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
  subject: "Sanitized transactional subject",
  text: "Sanitized test body.",
  to: "recipient@example.test",
  unsubscribeUrl: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
} satisfies NormalizedTransactionalEmail;

const authorizedGate = {
  d1Idempotency: "reserved",
  globalDryRun: false,
  globalSendEnabled: true,
  hubspotConsent: "sendable",
  recipientAllowlist: [email.to],
  recipientCreatedAt: "2026-06-02T00:00:00Z",
  rolloutCreatedAfter: "2026-06-01T00:00:00Z",
  runtimeAuthorization: EXPLICIT_RUNTIME_SEND_AUTHORIZATION,
  workflowDryRun: false,
  workflowEnabled: true,
} satisfies CloudflareEmailPreSendGate;

function defaultFailClosedGate(): CloudflareEmailPreSendGate {
  return {
    d1Idempotency: "ambiguous",
    globalDryRun: true,
    globalSendEnabled: false,
    hubspotConsent: "ambiguous",
    recipientCreatedAt: "2026-06-02T00:00:00Z",
    workflowDryRun: true,
    workflowEnabled: false,
  };
}

describe("direct Cloudflare Email Service sender", () => {
  test("loads a reviewed sender/from/reply-to contract and rejects mismatched domains", () => {
    expect(config).toEqual({
      from: "notifications@example.test",
      replyTo: "reply@example.test",
      senderDomain: "example.test",
      unsubscribeUrl: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
    });
    expect(loadCloudflareEmailServiceConfig({
      EMAIL_FROM: "notices@activation-mail.dev",
      EMAIL_REPLY_TO: "reply@activation-mail.dev",
      EMAIL_SENDER_DOMAIN: "activation-mail.dev",
      EMAIL_UNSUBSCRIBE_URL: "https://preferences.activation-mail.dev/email",
    })).toEqual({
      from: "notices@activation-mail.dev",
      replyTo: "reply@activation-mail.dev",
      senderDomain: "activation-mail.dev",
      unsubscribeUrl: "https://preferences.activation-mail.dev/email",
    });

    expect(() =>
      loadCloudflareEmailServiceConfig({
        EMAIL_FROM: "alternate@other.example.test",
        EMAIL_REPLY_TO: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
        EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
        EMAIL_UNSUBSCRIBE_URL: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
      }),
    ).toThrow("EMAIL_FROM domain must match EMAIL_SENDER_DOMAIN");
    expect(() =>
      loadCloudflareEmailServiceConfig({
        EMAIL_FROM: APPROVED_CLOUDFLARE_EMAIL_FROM,
        EMAIL_REPLY_TO: "alternate@other.example.test",
        EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
        EMAIL_UNSUBSCRIBE_URL: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
      }),
    ).toThrow("EMAIL_REPLY_TO domain must match EMAIL_SENDER_DOMAIN");
    expect(() =>
      loadCloudflareEmailServiceConfig({
        EMAIL_FROM: "Notifications@example.test",
        EMAIL_REPLY_TO: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
        EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
        EMAIL_UNSUBSCRIBE_URL: APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL,
      }),
    ).toThrow("EMAIL_FROM must be a normalized lowercase email address");

    expect(() =>
      loadCloudflareEmailServiceConfig({
        EMAIL_FROM: APPROVED_CLOUDFLARE_EMAIL_FROM,
        EMAIL_REPLY_TO: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
        EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
        EMAIL_UNSUBSCRIBE_URL: "http://preferences.activation-mail.dev/email",
      }),
    ).toThrow("EMAIL_UNSUBSCRIBE_URL must be an absolute HTTPS URL");
    expect(() =>
      loadCloudflareEmailServiceConfig({
        EMAIL_FROM: APPROVED_CLOUDFLARE_EMAIL_FROM,
        EMAIL_REPLY_TO: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
        EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
        EMAIL_UNSUBSCRIBE_URL: "https://example.com/unsubscribe",
      }),
    ).toThrow("EMAIL_UNSUBSCRIBE_URL must not use placeholder");
    expect(() =>
      loadCloudflareEmailServiceConfig({
        EMAIL_FROM: APPROVED_CLOUDFLARE_EMAIL_FROM,
        EMAIL_REPLY_TO: APPROVED_CLOUDFLARE_EMAIL_REPLY_TO,
        EMAIL_SENDER_DOMAIN: APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN,
        EMAIL_UNSUBSCRIBE_URL: `${APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL}\nX-Injected: bad`,
      }),
    ).toThrow("EMAIL_UNSUBSCRIBE_URL must be a normalized single-line HTTPS URL");
  });

  test("validates normalized input and requires at least one body format", () => {
    expect(validateNormalizedTransactionalEmail(config, email)).toEqual(email);
    expect(() => validateNormalizedTransactionalEmail(config, { ...email, to: "Recipient@example.test" })).toThrow(
      "to must be a normalized lowercase email address",
    );
    expect(() => validateNormalizedTransactionalEmail(config, { ...email, from: "alternate@example.test" })).toThrow(
      "from must match the restricted Cloudflare Email Service sender binding",
    );
    expect(() => validateNormalizedTransactionalEmail(config, { ...email, replyTo: "alternate@example.test" })).toThrow(
      "replyTo must match the approved transactional reply-to address",
    );
    expect(() => validateNormalizedTransactionalEmail(config, { ...email, html: undefined, text: undefined })).toThrow(
      "at least one email body format is required",
    );
    expect(() =>
      validateNormalizedTransactionalEmail(config, {
        ...email,
        metadata: { ...email.metadata, correlationId: "recipient@example.test" },
      }),
    ).toThrow("metadata.correlationId must be a safe opaque identifier");
  });

  test("constructs the Cloudflare-specific builder payload with safe correlation headers", () => {
    expect(buildCloudflareEmailServicePayload(config, email)).toEqual({
      from: "notifications@example.test",
      headers: {
        "List-Unsubscribe": `<${APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL}>`,
        "X-TEE-Correlation-ID": "correlation-123",
        "X-TEE-Idempotency-Key": "contact-123:example-onboarding:after-48h",
        "X-TEE-Scheduled-Step-ID": "scheduled-step-123",
        "X-TEE-Send-Attempt-ID": "send-attempt-123",
        "X-TEE-Step-ID": "after-48h",
        "X-TEE-Workflow-ID": "example-onboarding",
        "X-TEE-Workflow-Version": "1",
      },
      html: `<p>Sanitized test body.</p>
<p><a href="${APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL}">unsubscribe or manage email preferences</a></p>`,
      replyTo: "reply@example.test",
      subject: "Sanitized transactional subject",
      text: `Sanitized test body.

To unsubscribe or manage email preferences, visit: ${APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL}`,
      to: "recipient@example.test",
    });
    expect(buildCloudflareEmailServicePayload(config, email).headers).not.toHaveProperty("List-Unsubscribe-Post");
  });

  test("uses the recipient-specific unsubscribe URL for headers and footers", () => {
    const recipientUrl = "https://preferences.activation-mail.dev/unsubscribe?token=opaque-recipient-token";
    const payload = buildCloudflareEmailServicePayload(config, { ...email, unsubscribeUrl: recipientUrl });
    expect(payload.headers["List-Unsubscribe"]).toBe(`<${recipientUrl}>`);
    expect(payload.html).toContain(recipientUrl);
    expect(payload.text).toContain(recipientUrl);
    expect(payload.html).not.toContain(APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL);
  });

  test("adds unsubscribe footers to both body formats even when one format is missing", () => {
    const textOnlyPayload = buildCloudflareEmailServicePayload(config, { ...email, html: undefined });
    expect(textOnlyPayload.html).toContain("Sanitized test body.");
    expect(textOnlyPayload.html).toContain(`href="${APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL}"`);
    expect(textOnlyPayload.text).toContain(`To unsubscribe or manage email preferences, visit: ${APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL}`);

    const htmlOnlyPayload = buildCloudflareEmailServicePayload(config, { ...email, text: undefined });
    expect(htmlOnlyPayload.html).toContain("unsubscribe or manage email preferences");
    expect(htmlOnlyPayload.text).toContain("Sanitized test body.");
    expect(htmlOnlyPayload.text).toContain(APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL);
  });

  test("keeps the default committed gate blocked without touching the binding", async () => {
    const binding = new FakeCloudflareEmailServiceBinding();
    const result = await sendWithCloudflareEmailService(binding, config, email, defaultFailClosedGate());

    expect(binding.calls).toHaveLength(0);
    expect(result.category).toBe("blocked");
    if (result.category !== "blocked") throw new Error("expected blocked result");
    expect(result.reasons).toEqual([
      "global-send-disabled",
      "global-dry-run",
      "workflow-disabled",
      "workflow-dry-run",
      "missing-runtime-authorization",
      "hubspot-consent-not-sendable",
      "d1-idempotency-not-reserved",
      "missing-recipient-allowlist",
      "missing-rollout-created-after",
    ]);
  });

  test("requires the explicit runtime authorization even when other pre-send checks pass", () => {
    expect(evaluateCloudflareEmailPreSendGate(email.to, { ...authorizedGate, runtimeAuthorization: undefined })).toEqual({
      authorized: false,
      reasons: ["missing-runtime-authorization"],
    });
  });

  test("blocks missing allowlist coverage, old recipients, ambiguous consent, and ambiguous idempotency", () => {
    expect(
      evaluateCloudflareEmailPreSendGate(email.to, {
        ...authorizedGate,
        d1Idempotency: "ambiguous",
        hubspotConsent: "ambiguous",
        recipientAllowlist: ["other@example.test"],
        recipientCreatedAt: "2026-05-31T23:59:59Z",
      }),
    ).toEqual({
      authorized: false,
      reasons: [
        "hubspot-consent-not-sendable",
        "d1-idempotency-not-reserved",
        "recipient-not-allowlisted",
        "recipient-before-rollout-cutoff",
      ],
    });
  });

  test("treats a recipient exactly at the rollout cutoff as blocked", () => {
    expect(evaluateCloudflareEmailPreSendGate(email.to, { ...authorizedGate, recipientCreatedAt: authorizedGate.rolloutCreatedAfter! })).toEqual({
      authorized: false,
      reasons: ["recipient-before-rollout-cutoff"],
    });
  });

  test("uses an in-memory fake binding for the explicitly authorized local path", async () => {
    const binding = new FakeCloudflareEmailServiceBinding({ result: { messageId: "provider-message-123" } });
    const result = await sendWithCloudflareEmailService(binding, config, email, authorizedGate);

    expect(binding.calls).toHaveLength(1);
    expect(result).toEqual({
      category: "sent",
      idempotencyKey: email.idempotencyKey,
      metadata: email.metadata,
      providerMessageId: "provider-message-123",
      recipientMasked: "r***@example.test",
      retryDecision: "do-not-retry",
      sender: "cloudflare_email_service",
    });
    expect(JSON.stringify(result)).not.toContain(email.to);
    expect(JSON.stringify(result)).not.toContain(email.text);
    expect(JSON.stringify(result)).not.toContain(APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL);
  });

  test("normalizes a resolved result without a safe provider message ID as ambiguous", async () => {
    const binding = new FakeCloudflareEmailServiceBinding({ result: {} });
    const result = await sendWithCloudflareEmailService(binding, config, email, authorizedGate);

    expect(result.category).toBe("provider-ambiguous");
    expect(result.retryDecision).toBe("check-d1-idempotency-before-retry");
    expect("providerMessageId" in result).toBe(false);
  });

  test("normalizes transient and unknown provider errors conservatively without retaining raw messages", async () => {
    for (const error of [
      { code: "E_INTERNAL_SERVER_ERROR", message: `provider leaked ${email.to}` },
      { code: "E_FUTURE_PROVIDER_CHANGE", message: `provider leaked ${email.text}` },
      new Error(`network leaked ${email.to}`),
    ]) {
      const binding = new FakeCloudflareEmailServiceBinding({ error });
      const result = await sendWithCloudflareEmailService(binding, config, email, authorizedGate);

      expect(result.category).toBe("provider-ambiguous");
      expect(result.retryDecision).toBe("check-d1-idempotency-before-retry");
      expect(JSON.stringify(result)).not.toContain(email.to);
      expect(JSON.stringify(result)).not.toContain(email.text);
    }
  });

  test("normalizes known permanent provider errors as redacted rejected outcomes", async () => {
    const binding = new FakeCloudflareEmailServiceBinding({
      error: { code: "E_RECIPIENT_SUPPRESSED", message: `provider leaked ${email.to}` },
    });
    const result = await sendWithCloudflareEmailService(binding, config, email, authorizedGate);

    expect(result).toMatchObject({
      category: "provider-rejected",
      providerErrorCode: "E_RECIPIENT_SUPPRESSED",
      retryDecision: "do-not-retry",
    });
    expect(JSON.stringify(result)).not.toContain(email.to);
  });
});
