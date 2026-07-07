import Mustache from "mustache";
import { sha256 } from "./hash";

const TEMPLATE_KEY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VARIABLE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/;

export interface TemplateBundle {
  html?: string;
  key: string;
  subject: string;
  text?: string;
}

export interface RenderedTemplatePreview {
  html?: string;
  key: string;
  requiredVariables: string[];
  subject: string;
  templateHash: string;
  text?: string;
}

export class TemplateValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateValidationError";
  }
}

function fail(message: string): never {
  throw new TemplateValidationError(message);
}

function requiredText(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    return fail(`${path}: must be non-empty`);
  }
  return value;
}

function validateTemplateKey(value: unknown): string {
  if (typeof value !== "string" || !TEMPLATE_KEY.test(value)) {
    return fail("template key: must be a stable lowercase kebab-case ID");
  }
  return value;
}

function parsedTokens(template: string, path: string): unknown[] {
  try {
    const parsed: unknown = Mustache.parse(template);
    if (!Array.isArray(parsed)) {
      return fail(`${path}: Mustache parser returned an invalid token list`);
    }
    return parsed;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown parse error";
    return fail(`${path}: invalid Mustache syntax (${message})`);
  }
}

function variablesFromTemplate(template: string, path: string): string[] {
  const variables: string[] = [];
  for (const token of parsedTokens(template, path)) {
    if (!Array.isArray(token) || typeof token[0] !== "string") {
      return fail(`${path}: Mustache parser returned an invalid token`);
    }

    const [type, rawName] = token;
    if (type === "text" || type === "!") {
      continue;
    }
    if (type !== "name") {
      return fail(`${path}: unsupported Mustache token ${type}; only escaped variables and comments are allowed`);
    }
    if (typeof rawName !== "string" || !VARIABLE.test(rawName)) {
      return fail(`${path}: invalid normalized template variable ${String(rawName)}`);
    }
    variables.push(rawName);
  }
  return variables;
}

function resolveVariable(context: Readonly<Record<string, unknown>>, variable: string): unknown {
  let current: unknown = context;
  for (const segment of variable.split(".")) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function assertRequiredVariables(context: Readonly<Record<string, unknown>>, variables: readonly string[]): void {
  const missing = variables.filter((variable) => {
    const value = resolveVariable(context, variable);
    return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
  });
  if (missing.length > 0) {
    fail(`template context: missing required variable(s): ${missing.join(", ")}`);
  }
}

export function requiredTemplateVariables(bundle: TemplateBundle): string[] {
  const validated = validateTemplateBundle(bundle);
  return Array.from(
    new Set([
      ...variablesFromTemplate(validated.subject, `${validated.key}.subject`),
      ...(validated.html === undefined ? [] : variablesFromTemplate(validated.html, `${validated.key}.html`)),
      ...(validated.text === undefined ? [] : variablesFromTemplate(validated.text, `${validated.key}.text`)),
    ]),
  ).sort();
}

export function validateTemplateBundle(bundle: TemplateBundle): TemplateBundle {
  const key = validateTemplateKey(bundle.key);
  const subject = requiredText(bundle.subject, `${key}.subject`);
  const html = bundle.html === undefined ? undefined : requiredText(bundle.html, `${key}.html`);
  const text = bundle.text === undefined ? undefined : requiredText(bundle.text, `${key}.text`);
  if (html === undefined && text === undefined) {
    fail(`${key}: requires an HTML or text body`);
  }

  variablesFromTemplate(subject, `${key}.subject`);
  if (html !== undefined) {
    variablesFromTemplate(html, `${key}.html`);
  }
  if (text !== undefined) {
    variablesFromTemplate(text, `${key}.text`);
  }

  return { ...(html === undefined ? {} : { html }), key, subject, ...(text === undefined ? {} : { text }) };
}

export function computeTemplateHash(bundle: TemplateBundle): Promise<string> {
  const validated = validateTemplateBundle(bundle);
  return sha256([
    `key:${validated.key}`,
    `subject:${validated.subject}`,
    `html:${validated.html ?? ""}`,
    `text:${validated.text ?? ""}`,
  ].join("\n---\n"));
}

export async function renderTemplatePreview(
  bundle: TemplateBundle,
  context: Readonly<Record<string, unknown>>,
): Promise<RenderedTemplatePreview> {
  const validated = validateTemplateBundle(bundle);
  const requiredVariables = requiredTemplateVariables(validated);
  assertRequiredVariables(context, requiredVariables);

  const renderText = (template: string): string =>
    Mustache.render(template, context, undefined, { escape: (value: unknown) => String(value) });
  const subject = renderText(validated.subject).trim();
  if (subject === "" || /[\r\n]/.test(subject)) {
    fail(`${validated.key}.subject: rendered subject must be a non-empty single line`);
  }

  return {
    ...(validated.html === undefined ? {} : { html: Mustache.render(validated.html, context) }),
    key: validated.key,
    requiredVariables,
    subject,
    templateHash: await computeTemplateHash(validated),
    ...(validated.text === undefined ? {} : { text: renderText(validated.text) }),
  };
}
