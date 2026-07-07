import type {
  CloudflareEmailServiceBinding,
  CloudflareEmailServicePayload,
} from "../../src/email/cloudflare-sender";

export class FakeCloudflareEmailServiceBinding implements CloudflareEmailServiceBinding {
  readonly calls: CloudflareEmailServicePayload[] = [];

  constructor(
    private readonly behavior: { error?: unknown; result?: unknown } = {
      result: { messageId: "local-fake-message-id" },
    },
  ) {}

  async send(message: CloudflareEmailServicePayload): Promise<unknown> {
    this.calls.push(message);
    if (this.behavior.error !== undefined) throw this.behavior.error;
    return this.behavior.result;
  }
}
