import type { ModelProvider } from "../llm/provider.js";
import type { SecretBox } from "./crypto.js";
import type { AccountRecord, AccountStore } from "./store.js";

/** What a review or a learning run needs from an installation's settings. */
export interface AccountModels {
  provider: ModelProvider;
  model: string;
  verifyModel: string;
}

export interface AccountInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  verifyModel: string;
  contextLength?: number;
}

const HINT_LENGTH = 4;
/** Below this, showing the last four characters would give too much away. */
const MIN_KEY_LENGTH_FOR_HINT = 16;

/** Each installation's provider, key and models. The only code that sees plain keys. */
export class AccountService {
  constructor(
    private readonly store: AccountStore,
    private readonly box: SecretBox,
    /** Used for every model call: the URLs were typed in by strangers. */
    private readonly fetchImpl: typeof fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The stored settings, with the key still encrypted. */
  describe(installationId: number): Promise<AccountRecord | null> {
    return this.store.get(installationId);
  }

  /** Null when there is no key, or it can no longer be decrypted. */
  async models(installationId: number): Promise<AccountModels | null> {
    const record = await this.store.get(installationId);
    if (!record) return null;
    const apiKey = this.box.open(record.sealedKey, contextOf(installationId, record.baseUrl));
    if (apiKey === null) return null;
    return {
      provider: this.provider({ ...record, apiKey }),
      model: record.model,
      verifyModel: record.verifyModel,
    };
  }

  /**
   * The saved key, but only for the URL it was saved with. Otherwise anyone
   * able to edit the settings could have it sent to a server of their own.
   */
  async savedKeyFor(installationId: number, baseUrl: string): Promise<string | null> {
    const current = await this.models(installationId);
    return current && current.provider.baseUrl === baseUrl ? current.provider.apiKey : null;
  }

  provider(input: Pick<AccountInput, "baseUrl" | "apiKey" | "contextLength">): ModelProvider {
    return {
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      fetch: this.fetchImpl,
      ...(input.contextLength ? { contextLength: input.contextLength } : {}),
    };
  }

  async save(installationId: number, input: AccountInput, login: string): Promise<void> {
    await this.store.save({
      installationId,
      baseUrl: input.baseUrl,
      sealedKey: this.box.seal(input.apiKey, contextOf(installationId, input.baseUrl)),
      keyHint: input.apiKey.length >= MIN_KEY_LENGTH_FOR_HINT ? input.apiKey.slice(-HINT_LENGTH) : "",
      model: input.model,
      verifyModel: input.verifyModel,
      ...(input.contextLength ? { contextLength: input.contextLength } : {}),
      updatedBy: login,
      updatedAt: this.now(),
    });
  }

  delete(installationId: number): Promise<void> {
    return this.store.delete(installationId);
  }
}

function contextOf(installationId: number, baseUrl: string): string {
  return `${installationId}\n${baseUrl}`;
}
