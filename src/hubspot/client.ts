import {
  assertHubSpotPropertyName,
  HUBSPOT_API_BASE_URL,
  HUBSPOT_API_VERSION,
  HUBSPOT_CONTACT_OBJECT_TYPE_ID,
  HUBSPOT_EMAIL_CHANNEL,
  type HubSpotReadConfig,
} from "./config";

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MILLISECONDS = 250;
const MAX_RETRY_DELAY_MILLISECONDS = 2_000;
const DEFAULT_MAX_PAGES = 25;
const DEFAULT_PAGE_LIMIT = 100;

export type HubSpotFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface HubSpotReadClientOptions extends HubSpotReadConfig {
  fetch?: HubSpotFetch;
  maxPages?: number;
  maxRetries?: number;
  retryDelayMilliseconds?: number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface HubSpotContact {
  archived: boolean;
  id: string;
  properties: Readonly<Record<string, string | null>>;
}

export interface HubSpotContactPage {
  after?: string;
  contacts: HubSpotContact[];
}

export interface HubSpotContactSearch {
  after?: string;
  limit?: number;
  propertyName: string;
  properties: readonly string[];
  value: string;
}

export interface HubSpotSubscriptionDefinition {
  businessUnitId: number;
  communicationMethod: string;
  id: string;
  isActive: boolean;
  isInternal: boolean;
  name: string;
}

export interface HubSpotSubscriptionStatus {
  businessUnitId: number;
  channel: string;
  status: string;
  subscriptionId: string;
}

export interface HubSpotContactPropertyMetadata {
  fieldType: string;
  formField: boolean;
  groupName: string;
  hasUniqueValue: boolean;
  hidden: boolean;
  label: string;
  name: string;
  type: string;
}

export class HubSpotReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubSpotReadError";
  }
}

function objectAt(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HubSpotReadError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function arrayAt(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new HubSpotReadError(`${label} must be an array`);
  }
  return value;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HubSpotReadError(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function normalizedChannel(value: unknown, label: string): string {
  return requiredString(value, label).toUpperCase();
}

function requiredBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new HubSpotReadError(`${label} must be a boolean`);
  }
  return value;
}

function requiredInteger(value: unknown, label: string): number {
  const normalized = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof normalized !== "number" || !Number.isSafeInteger(normalized) || normalized < 0) {
    throw new HubSpotReadError(`${label} must be a non-negative safe integer`);
  }
  return normalized;
}

function normalizedPropertyValue(value: unknown, label: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    const normalized = value.trim();
    return normalized === "" ? null : normalized;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  throw new HubSpotReadError(`${label} must be a scalar property value`);
}

function normalizeProperties(value: unknown, requiredProperties: readonly string[]): Readonly<Record<string, string | null>> {
  const input = objectAt(value, "HubSpot contact properties");
  const normalized: Record<string, string | null> = {};

  for (const [property, propertyValue] of Object.entries(input)) {
    normalized[assertHubSpotPropertyName(property)] = normalizedPropertyValue(
      propertyValue,
      `HubSpot contact property ${property}`,
    );
  }

  for (const property of requiredProperties) {
    const stableProperty = assertHubSpotPropertyName(property);
    if (!(stableProperty in normalized)) {
      normalized[stableProperty] = null;
    }
  }

  return normalized;
}

function normalizeContact(value: unknown, requiredProperties: readonly string[]): HubSpotContact {
  const contact = objectAt(value, "HubSpot contact");
  return {
    archived: requiredBoolean(contact.archived, "HubSpot contact archived"),
    id: requiredString(contact.id, "HubSpot contact id"),
    properties: normalizeProperties(contact.properties, requiredProperties),
  };
}

function normalizePage(value: unknown, requiredProperties: readonly string[]): HubSpotContactPage {
  const page = objectAt(value, "HubSpot contact page");
  const paging = page.paging === undefined ? undefined : objectAt(page.paging, "HubSpot contact paging");
  const next = paging?.next === undefined ? undefined : objectAt(paging.next, "HubSpot contact paging.next");
  return {
    after: next?.after === undefined ? undefined : requiredString(next.after, "HubSpot contact paging.next.after"),
    contacts: arrayAt(page.results, "HubSpot contact page results").map((contact) =>
      normalizeContact(contact, requiredProperties),
    ),
  };
}

function normalizeEnvelope(value: unknown, label: string): unknown[] {
  const envelope = objectAt(value, label);
  if (envelope.status !== "COMPLETE") {
    throw new HubSpotReadError(`${label} status must be COMPLETE`);
  }
  if (envelope.errors !== undefined && arrayAt(envelope.errors, `${label} errors`).length > 0) {
    throw new HubSpotReadError(`${label} must not contain errors`);
  }
  if (envelope.numErrors !== undefined && requiredInteger(envelope.numErrors, `${label} numErrors`) !== 0) {
    throw new HubSpotReadError(`${label} numErrors must be zero`);
  }
  return arrayAt(envelope.results, `${label} results`);
}

function normalizeSelectedSubscriptionStatusesEnvelope(value: unknown): unknown[] {
  const label = "HubSpot selected subscription statuses";
  const envelope = objectAt(value, label);
  const results = arrayAt(envelope.results, `${label} results`);
  const errors = envelope.errors === undefined ? undefined : arrayAt(envelope.errors, `${label} errors`);
  const numErrors = envelope.numErrors === undefined
    ? undefined
    : requiredInteger(envelope.numErrors, `${label} numErrors`);

  if (
    envelope.status === "COMPLETE" &&
    results.length === 0 &&
    errors !== undefined &&
    errors.length > 0 &&
    errors.every((error, index) => objectAt(error, `${label} errors[${index}]`).code === "OBJECT_NOT_FOUND") &&
    (numErrors === undefined || numErrors === errors.length)
  ) {
    return [];
  }

  return normalizeEnvelope(value, label);
}

function normalizeSubscriptionDefinition(value: unknown): HubSpotSubscriptionDefinition {
  const definition = objectAt(value, "HubSpot subscription definition");
  return {
    businessUnitId: requiredInteger(definition.businessUnitId, "HubSpot subscription definition businessUnitId"),
    communicationMethod: normalizedChannel(
      definition.communicationMethod,
      "HubSpot subscription definition communicationMethod",
    ),
    id: requiredString(definition.id, "HubSpot subscription definition id"),
    isActive: requiredBoolean(definition.isActive, "HubSpot subscription definition isActive"),
    isInternal: requiredBoolean(definition.isInternal, "HubSpot subscription definition isInternal"),
    name: requiredString(definition.name, "HubSpot subscription definition name"),
  };
}

function normalizeSubscriptionStatus(value: unknown): HubSpotSubscriptionStatus {
  const status = objectAt(value, "HubSpot subscription status");
  return {
    businessUnitId: requiredInteger(status.businessUnitId, "HubSpot subscription status businessUnitId"),
    channel: normalizedChannel(status.channel, "HubSpot subscription status channel"),
    status: requiredString(status.status, "HubSpot subscription status status"),
    subscriptionId: String(requiredInteger(status.subscriptionId, "HubSpot subscription status subscriptionId")),
  };
}

function normalizeContactPropertyMetadata(value: unknown): HubSpotContactPropertyMetadata {
  const property = objectAt(value, "HubSpot contact property metadata");
  return {
    fieldType: requiredString(property.fieldType, "HubSpot contact property fieldType"),
    formField: requiredBoolean(property.formField, "HubSpot contact property formField"),
    groupName: requiredString(property.groupName, "HubSpot contact property groupName"),
    hasUniqueValue: requiredBoolean(property.hasUniqueValue, "HubSpot contact property hasUniqueValue"),
    hidden: requiredBoolean(property.hidden, "HubSpot contact property hidden"),
    label: requiredString(property.label, "HubSpot contact property label"),
    name: requiredString(property.name, "HubSpot contact property name"),
    type: requiredString(property.type, "HubSpot contact property type"),
  };
}

function normalizedPositiveInteger(value: number | undefined, fallback: number, label: string): number {
  const normalized = value ?? fallback;
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw new HubSpotReadError(`${label} must be a positive safe integer`);
  }
  return normalized;
}

function boundedPageLimit(value: number | undefined, fallback: number, maximum: number, label: string): number {
  const normalized = normalizedPositiveInteger(value, fallback, label);
  if (normalized > maximum) {
    throw new HubSpotReadError(`${label} must not exceed ${maximum}`);
  }
  return normalized;
}

function retryAfterMilliseconds(response: Response, fallback: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
    return Math.min(Number(retryAfter) * 1_000, MAX_RETRY_DELAY_MILLISECONDS);
  }
  return Math.min(fallback, MAX_RETRY_DELAY_MILLISECONDS);
}

export class HubSpotReadClient {
  private readonly fetch: HubSpotFetch;
  private readonly maxPages: number;
  private readonly maxRetries: number;
  private readonly privateAppToken: string;
  private readonly retryDelayMilliseconds: number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(options: HubSpotReadClientOptions) {
    if (options.privateAppToken.trim() === "") {
      throw new HubSpotReadError("HubSpot private app token must be provided");
    }
    this.privateAppToken = options.privateAppToken;
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.maxPages = normalizedPositiveInteger(options.maxPages, DEFAULT_MAX_PAGES, "HubSpot maxPages");
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    if (!Number.isSafeInteger(this.maxRetries) || this.maxRetries < 0 || this.maxRetries > 5) {
      throw new HubSpotReadError("HubSpot maxRetries must be a safe integer between zero and five");
    }
    this.retryDelayMilliseconds = normalizedPositiveInteger(
      options.retryDelayMilliseconds,
      DEFAULT_RETRY_DELAY_MILLISECONDS,
      "HubSpot retryDelayMilliseconds",
    );
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  async listContactsPage(properties: readonly string[], after?: string, limit = DEFAULT_PAGE_LIMIT): Promise<HubSpotContactPage> {
    const url = new URL(`/crm/objects/${HUBSPOT_API_VERSION}/contacts`, HUBSPOT_API_BASE_URL);
    url.searchParams.set("limit", String(boundedPageLimit(limit, DEFAULT_PAGE_LIMIT, 100, "HubSpot contact page limit")));
    url.searchParams.set("properties", this.properties(properties).join(","));
    if (after !== undefined) {
      url.searchParams.set("after", requiredString(after, "HubSpot contact page after"));
    }
    return normalizePage(await this.requestJson("GET", url), properties);
  }

  async searchContactsPage(search: HubSpotContactSearch): Promise<HubSpotContactPage> {
    const properties = this.properties(search.properties);
    const propertyName = assertHubSpotPropertyName(search.propertyName);
    const value = requiredString(search.value, "HubSpot contact search value");
    const body: Record<string, unknown> = {
      filterGroups: [{ filters: [{ operator: "EQ", propertyName, value }] }],
      limit: boundedPageLimit(search.limit, DEFAULT_PAGE_LIMIT, 200, "HubSpot contact search limit"),
      properties,
    };
    if (search.after !== undefined) {
      body.after = requiredString(search.after, "HubSpot contact search after");
    }
    const url = new URL(`/crm/objects/${HUBSPOT_API_VERSION}/contacts/search`, HUBSPOT_API_BASE_URL);
    return normalizePage(await this.requestJson("POST", url, body), properties);
  }

  async searchAllContactsByProperty(search: Omit<HubSpotContactSearch, "after">): Promise<HubSpotContact[]> {
    const contacts: HubSpotContact[] = [];
    const seenCursors = new Set<string>();
    let after: string | undefined;

    for (let pageNumber = 0; pageNumber < this.maxPages; pageNumber += 1) {
      const page = await this.searchContactsPage({ ...search, after });
      contacts.push(...page.contacts);
      if (page.after === undefined) {
        return contacts;
      }
      if (seenCursors.has(page.after)) {
        throw new HubSpotReadError("HubSpot contact search returned a repeated pagination cursor");
      }
      seenCursors.add(page.after);
      after = page.after;
    }

    throw new HubSpotReadError("HubSpot contact search exceeded the bounded pagination limit");
  }

  async getContactById(contactId: string, properties: readonly string[]): Promise<HubSpotContact> {
    const url = new URL(
      `/crm/objects/${HUBSPOT_API_VERSION}/contacts/${encodeURIComponent(requiredString(contactId, "HubSpot contact id"))}`,
      HUBSPOT_API_BASE_URL,
    );
    url.searchParams.set("properties", this.properties(properties).join(","));
    return normalizeContact(await this.requestJson("GET", url), properties);
  }

  async getContactPropertyMetadata(propertyName: string): Promise<HubSpotContactPropertyMetadata> {
    const url = new URL(
      `/crm/properties/${HUBSPOT_API_VERSION}/${HUBSPOT_CONTACT_OBJECT_TYPE_ID}/${encodeURIComponent(assertHubSpotPropertyName(propertyName))}`,
      HUBSPOT_API_BASE_URL,
    );
    return normalizeContactPropertyMetadata(await this.requestJson("GET", url));
  }

  async listContactPropertyMetadata(): Promise<HubSpotContactPropertyMetadata[]> {
    const url = new URL(
      `/crm/properties/${HUBSPOT_API_VERSION}/${HUBSPOT_CONTACT_OBJECT_TYPE_ID}`,
      HUBSPOT_API_BASE_URL,
    );
    const result = objectAt(await this.requestJson("GET", url), "HubSpot contact property list");
    return arrayAt(result.results, "HubSpot contact property list results").map(normalizeContactPropertyMetadata);
  }

  async getSubscriptionDefinitions(): Promise<HubSpotSubscriptionDefinition[]> {
    const url = new URL(`/communication-preferences/${HUBSPOT_API_VERSION}/definitions`, HUBSPOT_API_BASE_URL);
    return normalizeEnvelope(
      await this.requestJson("GET", url),
      "HubSpot subscription definitions",
    ).map(normalizeSubscriptionDefinition);
  }

  async getEmailSubscriptionStatuses(subscriberIdString: string): Promise<HubSpotSubscriptionStatus[]> {
    const url = new URL(
      `/communication-preferences/${HUBSPOT_API_VERSION}/statuses/${encodeURIComponent(requiredString(subscriberIdString, "HubSpot subscriber id"))}`,
      HUBSPOT_API_BASE_URL,
    );
    url.searchParams.set("channel", HUBSPOT_EMAIL_CHANNEL);
    return normalizeSelectedSubscriptionStatusesEnvelope(
      await this.requestJson("GET", url),
    ).map(normalizeSubscriptionStatus);
  }

  async getGlobalEmailUnsubscribeCount(subscriberIdString: string): Promise<number> {
    const url = new URL(
      `/communication-preferences/${HUBSPOT_API_VERSION}/statuses/${encodeURIComponent(requiredString(subscriberIdString, "HubSpot subscriber id"))}/unsubscribe-all`,
      HUBSPOT_API_BASE_URL,
    );
    url.searchParams.set("channel", HUBSPOT_EMAIL_CHANNEL);
    return normalizeEnvelope(
      await this.requestJson("GET", url),
      "HubSpot global unsubscribe statuses",
    ).length;
  }

  private properties(properties: readonly string[]): string[] {
    if (properties.length === 0) {
      throw new HubSpotReadError("At least one HubSpot contact property must be requested");
    }
    return [...new Set(properties.map(assertHubSpotPropertyName))].sort();
  }

  private async requestJson(method: "GET" | "POST", url: URL, body?: unknown): Promise<unknown> {
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetch(url, {
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: {
            accept: "application/json",
            authorization: `Bearer ${this.privateAppToken}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          method,
        });
      } catch {
        if (attempt === this.maxRetries) {
          throw new HubSpotReadError(`HubSpot ${method} request failed after bounded retries`);
        }
        await this.sleep(this.retryDelayMilliseconds);
        continue;
      }

      if (response.ok) {
        try {
          return await response.json() as unknown;
        } catch {
          throw new HubSpotReadError(`HubSpot ${method} request returned invalid JSON`);
        }
      }

      if (!RETRYABLE_STATUS_CODES.has(response.status) || attempt === this.maxRetries) {
        throw new HubSpotReadError(`HubSpot ${method} request returned status ${response.status}`);
      }
      await this.sleep(retryAfterMilliseconds(response, this.retryDelayMilliseconds));
    }

    throw new HubSpotReadError(`HubSpot ${method} request exhausted bounded retries`);
  }
}
