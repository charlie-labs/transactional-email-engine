import { describe, expect, test } from "bun:test";
import { computeTemplateHash, renderTemplatePreview, requiredTemplateVariables, validateTemplateBundle } from "../src/workflows/templates";

const bundle = {
  key: "sample-template",
  subject: "Welcome, {{contact.first_name}}",
  html: "<p>Continue at {{setup_url}}</p>",
  text: "Continue at {{setup_url}}",
};

describe("strict Mustache renderer", () => {
  test("renders normalized preview subject and bodies with a stable SHA-256 hash", async () => {
    const preview = await renderTemplatePreview(bundle, {
      contact: { first_name: "Sample" },
      setup_url: "https://example.test/setup?a=1&b=2",
    });

    expect(preview.subject).toBe("Welcome, Sample");
    expect(preview.html).toBe("<p>Continue at https:&#x2F;&#x2F;example.test&#x2F;setup?a&#x3D;1&amp;b&#x3D;2</p>");
    expect(preview.text).toBe("Continue at https://example.test/setup?a=1&b=2");
    expect(preview.requiredVariables).toEqual(["contact.first_name", "setup_url"]);
    expect(preview.templateHash).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.templateHash).toBe(await computeTemplateHash(bundle));
  });

  test("fails closed when a required variable is missing", async () => {
    expect(renderTemplatePreview(bundle, { contact: { first_name: "Sample" } })).rejects.toThrow("missing required variable(s): setup_url");
  });

  test("rejects sections, partials, and unescaped variables", () => {
    expect(() => validateTemplateBundle({ key: "sample", subject: "{{#name}}{{name}}{{/name}}", text: "body" })).toThrow("unsupported Mustache token #");
    expect(() => validateTemplateBundle({ key: "sample", subject: "{{> subject}}", text: "body" })).toThrow("unsupported Mustache token >");
    expect(() => validateTemplateBundle({ key: "sample", subject: "{{{subject}}}", text: "body" })).toThrow("unsupported Mustache token &");
  });

  test("collects variables deterministically", () => {
    expect(requiredTemplateVariables(bundle)).toEqual(["contact.first_name", "setup_url"]);
  });
});
