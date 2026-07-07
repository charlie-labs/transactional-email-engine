const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DNS_DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SAFE_PROVIDER_MESSAGE_ID = /^[^\r\n]+$/;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const MAX_SAFE_TOKEN_LENGTH = 512;
const UNSUBSCRIBE_LINK_TEXT = "unsubscribe or manage email preferences";
const MAX_PROVIDER_MESSAGE_ID_LENGTH = 512;

export const CLOUDFLARE_EMAIL_SERVICE_SENDER = "cloudflare_email_service";
export const APPROVED_CLOUDFLARE_EMAIL_SENDER_DOMAIN = "example.test";
export const APPROVED_CLOUDFLARE_EMAIL_FROM = "notifications@example.test";
export const APPROVED_CLOUDFLARE_EMAIL_REPLY_TO = "reply@example.test";
export const APPROVED_CLOUDFLARE_EMAIL_UNSUBSCRIBE_URL = "https://preferences.activation-mail.dev/email";
export const EXPLICIT_RUNTIME_SEND_AUTHORIZATION = "explicit-runtime-send-authorized";

const PROVIDER_REJECTED_ERROR_CODES = new Set([
  "E_CONTENT_TOO_LARGE",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_DELIVERY_FAILED",
  "E_FIELD_MISSING",
  "E_HEADERS_TOO_LARGE",
  "E_HEADERS_TOO_MANY",
  "E_HEADER_NAME_INVALID",
  "E_HEADER_NOT_ALLOWED",
  "E_HEADER_USE_API_FIELD",
  "E_HEADER_VALUE_INVALID",
  "E_HEADER_VALUE_TOO_LONG",
  "E_RECIPIENT_NOT_ALLOWED",
  "E_RECIPIENT_SUPPRESSED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_SENDER_NOT_VERIFIED",
  "E_TOO_MANY_RECIPIENTS",
  "E_VALIDATION_ERROR",
]);

const PROVIDER_AMBIGUOUS_ERROR_CODES = new Set(["E_INTERNAL_SERVER_ERROR", "E_RATE_LIMIT_EXCEEDED"]);

export interface CloudflareEmailServiceEnvironment {
  EMAIL_FROM: string;
  EMAIL_REPLY_TO: string;
  EMAIL_SENDER_DOMAIN: string;
  EMAIL_UNSUBSCRIBE_URL?: string;
}

export interface CloudflareEmailServiceConfig {
  from: string;
  replyTo: string;
  senderDomain: string;
  unsubscribeUrl?: string;
}

export interface SafeEmailCorrelationMetadata {
  correlationId: string;
  scheduledStepId: string;
  sendAttemptId: string;
  stepId: string;
  workflowId: string;
  workflowVersion: number;
}

export interface NormalizedTransactionalEmail {
  from: string;
  html?: string;
  idempotencyKey: string;
  metadata: SafeEmailCorrelationMetadata;
  replyTo: string;
  subject: string;
  text?: string;
  to: string;
  unsubscribeUrl?: string;
}

export interface CloudflareEmailServicePayload {
  from: string;
  headers: Record<string, string>;
  html: string;
  replyTo: string;
  subject: string;
  text: string;
  to: string;
}

export interface CloudflareEmailServiceBinding {
  send(message: CloudflareEmailServicePayload): Promise<unknown>;
}

export type HubSpotPreSendConsent = "ambiguous" | "blocked" | "sendable";
export type D1IdempotencyReservation = "already-sent" | "ambiguous" | "reserved";

export interface CloudflareEmailPreSendGate {
  d1Idempotency: D1IdempotencyReservation;
  globalDryRun: boolean;
  globalSendEnabled: boolean;
  hubspotConsent: HubSpotPreSendConsent;
  recipientAllowlist?: readonly string[];
  recipientCreatedAt: string;
  rolloutCreatedAfter?: string;
  runtimeAuthorization?: typeof EXPLICIT_RUNTIME_SEND_AUTHORIZATION;
  workflowDryRun: boolean;
  workflowEnabled: boolean;
}

export type CloudflareEmailBlockedReason =
  | "d1-idempotency-not-reserved"
  | "global-dry-run"
  | "global-send-disabled"
  | "hubspot-consent-not-sendable"
  | "invalid-recipient-allowlist"
  | "invalid-recipient-created-at"
  | "invalid-rollout-created-after"
  | "missing-recipient-allowlist"
  | "missing-rollout-created-after"
  | "missing-runtime-authorization"
  | "recipient-before-rollout-cutoff"
  | "recipient-not-allowlisted"
  | "workflow-disabled"
  | "workflow-dry-run";

export interface CloudflareEmailPreSendDecision {
  authorized: boolean;
  reasons: CloudflareEmailBlockedReason[];
}

export interface SafeCloudflareEmailResultBase {
  idempotencyKey: string;
  metadata: SafeEmailCorrelationMetadata;
  recipientMasked: string;
  sender: typeof CLOUDFLARE_EMAIL_SERVICE_SENDER;
}

export type SafeCloudflareEmailResult =
  | (SafeCloudflareEmailResultBase & {
      category: "blocked";
      reasons: CloudflareEmailBlockedReason[];
      retryDecision: "do-not-retry";
    })
  | (SafeCloudflareEmailResultBase & {
      category: "provider-ambiguous";
      providerErrorCode?: string;
      providerMessageId?: undefined;
      retryDecision: "check-d1-idempotency-before-retry";
    })
  | (SafeCloudflareEmailResultBase & {
      category: "provider-rejected";
      providerErrorCode: string;
      retryDecision: "do-not-retry";
    })
  | (SafeCloudflareEmailResultBase & {
      category: "sent";
      providerMessageId: string;
      retryDecision: "do-not-retry";
    });

export class CloudflareEmailValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudflareEmailValidationError";
  }
}

function requiredNormalizedEmailAddress(value: string, label: string): string {
  if (value !== value.trim() || value !== value.toLowerCase() || !EMAIL_ADDRESS.test(value)) {
    throw new CloudflareEmailValidationError(`${label} must be a normalized lowercase email address`);
  }
  return value;
}

function requiredNonEmptyString(value: string, label: string): string {
  if (value !== value.trim() || value === "" || /[\r\n]/.test(value)) {
    throw new CloudflareEmailValidationError(`${label} must be a normalized non-empty single-line string`);
  }
  return value;
}

function requiredNormalizedDomain(value: string, label: string): string {
  if (value !== value.trim() || value !== value.toLowerCase() || !DNS_DOMAIN.test(value)) {
    throw new CloudflareEmailValidationError(`${label} must be a normalized lowercase DNS domain`);
  }
  return value;
}

function isReservedDocumentationOrTestHost(hostname: string): boolean {
  return hostname === "example.com" ||
    hostname === "example.net" ||
    hostname === "example.org" ||
    hostname === "example.test" ||
    hostname === "localhost" ||
    hostname === "test.com" ||
    hostname === "test.net" ||
    hostname === "test.org" ||
    hostname.endsWith(".example.com") ||
    hostname.endsWith(".example.net") ||
    hostname.endsWith(".example.org") ||
    hostname.endsWith(".example.test") ||
    hostname.endsWith(".example") ||
    hostname.endsWith(".invalid") ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".test");
}

function requiredUnsubscribeUrl(value: string, label: string): string {
  if (value !== value.trim() || value === "" || /[\r\n]/.test(value)) {
    throw new CloudflareEmailValidationError(`${label} must be a normalized single-line HTTPS URL`);
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new CloudflareEmailValidationError(`${label} must be an absolute HTTPS URL`);
  }

  if (parsed.protocol !== "https:" || parsed.hostname === "" || parsed.username !== "" || parsed.password !== "") {
    throw new CloudflareEmailValidationError(`${label} must be an absolute HTTPS URL without embedded credentials`);
  }

  const normalized = parsed.toString();
  if (/[\r\n]/.test(normalized)) {
    throw new CloudflareEmailValidationError(`${label} must be a normalized single-line HTTPS URL`);
  }

  if (isReservedDocumentationOrTestHost(parsed.hostname.toLowerCase())) {
    throw new CloudflareEmailValidationError(`${label} must not use placeholder, localhost, or reserved test hosts`);
  }

  return normalized;
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeHtmlAttribute(value: string): string {
  return escapeHtmlText(value);
}

function textBodyAsHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtmlText(paragraph).replaceAll("\n", "<br>")}</p>`)
    .join("\n");
}

function htmlBodyAsText(html: string): string {
  const text = html
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\/\s*(p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
  return text === "" ? "This email contains an HTML body." : text;
}

function htmlUnsubscribeFooter(unsubscribeUrl: string): string {
  return `<p><a href="${escapeHtmlAttribute(unsubscribeUrl)}">${UNSUBSCRIBE_LINK_TEXT}</a></p>`;
}

function textUnsubscribeFooter(unsubscribeUrl: string): string {
  return `To ${UNSUBSCRIBE_LINK_TEXT}, visit: ${unsubscribeUrl}`;
}

export function appendUnsubscribeFooters(
  body: Pick<NormalizedTransactionalEmail, "html" | "text">,
  unsubscribeUrl: string,
): Pick<CloudflareEmailServicePayload, "html" | "text"> {
  const normalizedUnsubscribeUrl = requiredUnsubscribeUrl(unsubscribeUrl, "unsubscribeUrl");
  const htmlBase = body.html ?? textBodyAsHtml(body.text ?? "");
  const textBase = body.text ?? htmlBodyAsText(body.html ?? "");
  const htmlSeparator = htmlBase.endsWith("\n") ? "" : "\n";
  const textSeparator = textBase.endsWith("\n") ? "\n" : "\n\n";

  return {
    html: `${htmlBase}${htmlSeparator}${htmlUnsubscribeFooter(normalizedUnsubscribeUrl)}`,
    text: `${textBase}${textSeparator}${textUnsubscribeFooter(normalizedUnsubscribeUrl)}`,
  };
}

function emailDomain(address: string): string {
  return address.split("@")[1] ?? "";
}

function optionalNonEmptyBody(value: string | undefined, label: string): string | undefined {
  if (value !== undefined && value.trim() === "") {
    throw new CloudflareEmailValidationError(`${label} must not be empty when provided`);
  }
  return value;
}

function requiredSafeToken(value: string, label: string): string {
  if (value.length > MAX_SAFE_TOKEN_LENGTH || !SAFE_TOKEN.test(value)) {
    throw new CloudflareEmailValidationError(`${label} must be a safe opaque identifier`);
  }
  return value;
}

function requiredPositiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new CloudflareEmailValidationError(`${label} must be a positive safe integer`);
  }
  return value;
}

function normalizedTimestamp(value: string | undefined): number | undefined {
  if (value === undefined || value === "" || value !== value.trim()) {
    return undefined;
  }

  if (!UTC_TIMESTAMP.test(value)) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isSafeInteger(milliseconds)) return undefined;
  const canonical = new Date(milliseconds).toISOString();
  return canonical === value || canonical.replace(".000Z", "Z") === value ? milliseconds : undefined;
}

function safeMetadata(metadata: SafeEmailCorrelationMetadata): SafeEmailCorrelationMetadata {
  return {
    correlationId: requiredSafeToken(metadata.correlationId, "metadata.correlationId"),
    scheduledStepId: requiredSafeToken(metadata.scheduledStepId, "metadata.scheduledStepId"),
    sendAttemptId: requiredSafeToken(metadata.sendAttemptId, "metadata.sendAttemptId"),
    stepId: requiredSafeToken(metadata.stepId, "metadata.stepId"),
    workflowId: requiredSafeToken(metadata.workflowId, "metadata.workflowId"),
    workflowVersion: requiredPositiveInteger(metadata.workflowVersion, "metadata.workflowVersion"),
  };
}

function assertApprovedConfig(config: CloudflareEmailServiceEnvironment): CloudflareEmailServiceConfig {
  const senderDomain = requiredNormalizedDomain(config.EMAIL_SENDER_DOMAIN, "EMAIL_SENDER_DOMAIN");
  const from = requiredNormalizedEmailAddress(config.EMAIL_FROM, "EMAIL_FROM");
  const replyTo = requiredNormalizedEmailAddress(config.EMAIL_REPLY_TO, "EMAIL_REPLY_TO");
  const unsubscribeUrl = config.EMAIL_UNSUBSCRIBE_URL === undefined
    ? undefined
    : requiredUnsubscribeUrl(config.EMAIL_UNSUBSCRIBE_URL, "EMAIL_UNSUBSCRIBE_URL");

  if (emailDomain(from) !== senderDomain) {
    throw new CloudflareEmailValidationError("EMAIL_FROM domain must match EMAIL_SENDER_DOMAIN");
  }
  if (emailDomain(replyTo) !== senderDomain) {
    throw new CloudflareEmailValidationError("EMAIL_REPLY_TO domain must match EMAIL_SENDER_DOMAIN");
  }

  return { from, replyTo, senderDomain, ...(unsubscribeUrl === undefined ? {} : { unsubscribeUrl }) };
}

export function loadCloudflareEmailServiceConfig(
  environment: CloudflareEmailServiceEnvironment,
): CloudflareEmailServiceConfig {
  return assertApprovedConfig(environment);
}

export function validateNormalizedTransactionalEmail(
  config: CloudflareEmailServiceConfig,
  input: NormalizedTransactionalEmail,
): NormalizedTransactionalEmail & { unsubscribeUrl: string } {
  const from = requiredNormalizedEmailAddress(input.from, "from");
  const replyTo = requiredNormalizedEmailAddress(input.replyTo, "replyTo");
  const to = requiredNormalizedEmailAddress(input.to, "to");
  const subject = requiredNonEmptyString(input.subject, "subject");
  const html = optionalNonEmptyBody(input.html, "html");
  const text = optionalNonEmptyBody(input.text, "text");
  const unsubscribeUrl = requiredUnsubscribeUrl(input.unsubscribeUrl ?? config.unsubscribeUrl ?? "", "unsubscribeUrl");
  const idempotencyKey = requiredSafeToken(input.idempotencyKey, "idempotencyKey");
  const metadata = safeMetadata(input.metadata);

  if (from !== config.from) {
    throw new CloudflareEmailValidationError("from must match the restricted Cloudflare Email Service sender binding");
  }
  if (replyTo !== config.replyTo) {
    throw new CloudflareEmailValidationError("replyTo must match the approved transactional reply-to address");
  }
  if (html === undefined && text === undefined) {
    throw new CloudflareEmailValidationError("at least one email body format is required");
  }

  return { from, html, idempotencyKey, metadata, replyTo, subject, text, to, unsubscribeUrl };
}

export function buildCloudflareEmailServicePayload(
  config: CloudflareEmailServiceConfig,
  input: NormalizedTransactionalEmail,
): CloudflareEmailServicePayload {
  const email = validateNormalizedTransactionalEmail(config, input);
  const body = appendUnsubscribeFooters({ html: email.html, text: email.text }, email.unsubscribeUrl);
  return {
    from: email.from,
    headers: {
      "List-Unsubscribe": `<${email.unsubscribeUrl}>`,
      "X-TEE-Correlation-ID": email.metadata.correlationId,
      "X-TEE-Idempotency-Key": email.idempotencyKey,
      "X-TEE-Scheduled-Step-ID": email.metadata.scheduledStepId,
      "X-TEE-Send-Attempt-ID": email.metadata.sendAttemptId,
      "X-TEE-Step-ID": email.metadata.stepId,
      "X-TEE-Workflow-ID": email.metadata.workflowId,
      "X-TEE-Workflow-Version": String(email.metadata.workflowVersion),
    },
    html: body.html,
    replyTo: email.replyTo,
    subject: email.subject,
    text: body.text,
    to: email.to,
  };
}

export function evaluateCloudflareEmailPreSendGate(
  recipient: string,
  gate: CloudflareEmailPreSendGate,
): CloudflareEmailPreSendDecision {
  const normalizedRecipient = requiredNormalizedEmailAddress(recipient, "to");
  const reasons: CloudflareEmailBlockedReason[] = [];

  if (!gate.globalSendEnabled) reasons.push("global-send-disabled");
  if (gate.globalDryRun) reasons.push("global-dry-run");
  if (!gate.workflowEnabled) reasons.push("workflow-disabled");
  if (gate.workflowDryRun) reasons.push("workflow-dry-run");
  if (gate.runtimeAuthorization !== EXPLICIT_RUNTIME_SEND_AUTHORIZATION) reasons.push("missing-runtime-authorization");
  if (gate.hubspotConsent !== "sendable") reasons.push("hubspot-consent-not-sendable");
  if (gate.d1Idempotency !== "reserved") reasons.push("d1-idempotency-not-reserved");

  if (gate.recipientAllowlist === undefined || gate.recipientAllowlist.length === 0) {
    reasons.push("missing-recipient-allowlist");
  } else {
    try {
      const normalizedAllowlist = gate.recipientAllowlist.map((address) =>
        requiredNormalizedEmailAddress(address, "recipientAllowlist"),
      );
      if (!normalizedAllowlist.includes(normalizedRecipient)) reasons.push("recipient-not-allowlisted");
    } catch {
      reasons.push("invalid-recipient-allowlist");
    }
  }

  if (gate.rolloutCreatedAfter === undefined || gate.rolloutCreatedAfter === "") {
    reasons.push("missing-rollout-created-after");
  } else {
    const cutoff = normalizedTimestamp(gate.rolloutCreatedAfter);
    if (cutoff === undefined) {
      reasons.push("invalid-rollout-created-after");
    } else {
      const recipientCreatedAt = normalizedTimestamp(gate.recipientCreatedAt);
      if (recipientCreatedAt === undefined) {
        reasons.push("invalid-recipient-created-at");
      } else if (recipientCreatedAt <= cutoff) {
        reasons.push("recipient-before-rollout-cutoff");
      }
    }
  }

  return { authorized: reasons.length === 0, reasons };
}

export function maskEmailAddress(address: string): string {
  const normalized = requiredNormalizedEmailAddress(address, "to");
  const [local, domain] = normalized.split("@");
  return `${local?.slice(0, 1) ?? "*"}***@${domain}`;
}

function safeResultBase(email: NormalizedTransactionalEmail): SafeCloudflareEmailResultBase {
  return {
    idempotencyKey: email.idempotencyKey,
    metadata: email.metadata,
    recipientMasked: maskEmailAddress(email.to),
    sender: CLOUDFLARE_EMAIL_SERVICE_SENDER,
  };
}

function safeProviderMessageId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  if (
    normalized === "" ||
    normalized.length > MAX_PROVIDER_MESSAGE_ID_LENGTH ||
    !SAFE_PROVIDER_MESSAGE_ID.test(normalized)
  ) {
    return undefined;
  }
  return normalized;
}

function providerMessageId(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  return safeProviderMessageId((result as Record<string, unknown>).messageId);
}

function safeProviderErrorCode(error: unknown): string {
  if (typeof error !== "object" || error === null || Array.isArray(error)) return "E_UNKNOWN";
  const code = (error as Record<string, unknown>).code;
  if (typeof code !== "string" || !/^E_[A-Z0-9_]+$/.test(code)) return "E_UNKNOWN";
  if (PROVIDER_REJECTED_ERROR_CODES.has(code) || PROVIDER_AMBIGUOUS_ERROR_CODES.has(code)) return code;
  return "E_UNKNOWN";
}

export async function sendWithCloudflareEmailService(
  binding: CloudflareEmailServiceBinding,
  config: CloudflareEmailServiceConfig,
  input: NormalizedTransactionalEmail,
  gate: CloudflareEmailPreSendGate,
): Promise<SafeCloudflareEmailResult> {
  const email = validateNormalizedTransactionalEmail(config, input);
  const base = safeResultBase(email);
  const decision = evaluateCloudflareEmailPreSendGate(email.to, gate);

  if (!decision.authorized) {
    return { ...base, category: "blocked", reasons: decision.reasons, retryDecision: "do-not-retry" };
  }

  try {
    const result = await binding.send(buildCloudflareEmailServicePayload(config, email));
    const messageId = providerMessageId(result);
    if (messageId === undefined) {
      return { ...base, category: "provider-ambiguous", retryDecision: "check-d1-idempotency-before-retry" };
    }
    return { ...base, category: "sent", providerMessageId: messageId, retryDecision: "do-not-retry" };
  } catch (error) {
    const providerErrorCode = safeProviderErrorCode(error);
    if (PROVIDER_REJECTED_ERROR_CODES.has(providerErrorCode)) {
      return { ...base, category: "provider-rejected", providerErrorCode, retryDecision: "do-not-retry" };
    }
    return {
      ...base,
      category: "provider-ambiguous",
      providerErrorCode,
      retryDecision: "check-d1-idempotency-before-retry",
    };
  }
}
