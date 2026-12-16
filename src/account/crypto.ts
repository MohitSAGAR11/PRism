import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Encrypts stored API keys with AES-256-GCM under ENCRYPTION_KEY, so a leaked
 * database (a backup, a stolen connection string) does not leak anyone's key.
 *
 * Each value is bound to a context (installation and URL). Copying one
 * account's ciphertext into another's record, or changing the URL a key is sent
 * to, makes it fail to decrypt.
 */
const ALGORITHM = "aes-256-gcm";
const VERSION = "v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const MIN_SECRET_LENGTH = 32;

export class SecretBox {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (secret.length < MIN_SECRET_LENGTH) {
      throw new Error(`The encryption key must be at least ${MIN_SECRET_LENGTH} characters.`);
    }
    this.key = Buffer.from(hkdfSync("sha256", secret, "", "prism:model-keys", KEY_BYTES));
  }

  seal(plain: string, context: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return [VERSION, ...[iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url"))].join(".");
  }

  /** Null when it was sealed with another key or context, or was altered. */
  open(sealed: string, context: string): string | null {
    const [version, iv, tag, body] = sealed.split(".");
    if (version !== VERSION || !iv || !tag || body === undefined) return null;
    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, Buffer.from(iv, "base64url"), {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }
}
