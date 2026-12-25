/**
 * Secrets vault adapter contracts (blueprint §6.1 "OS secrets"): provider
 * credentials live in the OS credential store behind this interface. The
 * desktop main process implements it with safeStorage; tests use memory.
 * Raw secrets never enter the database, logs, prompts, or capsules.
 */

export interface SecretReference {
  /** Stable key inside the vault, e.g. "provider:anthropic:default". */
  readonly ref: string;
  readonly label: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export interface SecretsVault {
  /** Store a secret; overwrites silently (rotate = set new value). */
  set(ref: string, value: string, label?: string): Promise<void>;
  /** Resolve a secret, or null when absent. Never log the value. */
  get(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
  list(): Promise<readonly SecretReference[]>;
  /** Whether the backend is the OS vault (vs. a dev fallback). */
  readonly backend: "os-vault" | "memory";
}

export class SecretsUnavailableError extends Error {
  constructor(detail: string) {
    super(`secrets vault unavailable: ${detail}`);
    this.name = "SecretsUnavailableError";
  }
}

/** In-memory vault for tests and non-persistent dev mode only. */
export class MemorySecretsVault implements SecretsVault {
  readonly backend = "memory" as const;
  private readonly entries = new Map<string, { value: string; label: string; createdAt: string; lastUsedAt: string | null }>();

  async set(ref: string, value: string, label?: string): Promise<void> {
    if (value.length === 0) {
      throw new SecretsUnavailableError("empty secret value");
    }
    this.entries.set(ref, { value, label: label ?? ref, createdAt: new Date().toISOString(), lastUsedAt: null });
  }

  async get(ref: string): Promise<string | null> {
    const entry = this.entries.get(ref);
    if (entry === undefined) {
      return null;
    }
    entry.lastUsedAt = new Date().toISOString();
    return entry.value;
  }

  async delete(ref: string): Promise<void> {
    this.entries.delete(ref);
  }

  async list(): Promise<readonly SecretReference[]> {
    return [...this.entries.entries()].map(([ref, entry]) => ({
      ref,
      label: entry.label,
      createdAt: entry.createdAt,
      lastUsedAt: entry.lastUsedAt,
    }));
  }
}

/** Well-known vault refs. */
export const SECRET_REFS = {
  anthropic: "provider:anthropic:default",
  openai: "provider:openai:default",
  openaiCompatible: "provider:openai-compatible:default",
} as const;

export function secretRefFor(provider: string): string {
  switch (provider) {
    case "anthropic":
      return SECRET_REFS.anthropic;
    case "openai":
      return SECRET_REFS.openai;
    case "openai-compatible":
      return SECRET_REFS.openaiCompatible;
    default:
      return `provider:${provider}:default`;
  }
}
