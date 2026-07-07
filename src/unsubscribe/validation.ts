const MIN_SECRET_LENGTH = 32;

export class RecipientUnsubscribeTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipientUnsubscribeTokenError";
  }
}

export function assertManagedUnsubscribeTokenSecret(secret: string | undefined): string {
  const normalized = secret?.trim() ?? "";
  if (normalized.length < MIN_SECRET_LENGTH || /[\r\n]/.test(normalized)) {
    throw new RecipientUnsubscribeTokenError("UNSUBSCRIBE_TOKEN_SECRET must be a managed high-entropy secret");
  }
  return normalized;
}
