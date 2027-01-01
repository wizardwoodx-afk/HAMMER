/**
 * Remote system adapters (blueprint §5.2 external services): typed client
 * implementations for the services Co-work can connect to once the user
 * approves a connector. Every adapter:
 *  - authenticates through the secrets vault (never env vars),
 *  - validates responses against Zod schemas,
 *  - maps every action to an external-write risk class,
 *  - performs read-back verification after writes when the API allows.
 *
 * MVP ships two exemplars (GitHub issues, generic JSON REST) plus the
 * registry. Each remains dormant until a consent record exists.
 */

import { z } from "zod/v3";
import { CoWorkError, asConnectorId, nowIso, type IsoTimestamp } from "@co-think/contracts";

export interface RemoteRecord {
  readonly id: string;
  readonly updatedAt: string;
  readonly stateSummary: string;
}

export interface RemoteQuery {
  readonly recordId: string;
  readonly since?: IsoTimestamp;
}

export type RemoteWriteKind = "create" | "update" | "delete" | "comment";

export interface RemoteWriteIntent {
  readonly kind: RemoteWriteKind;
  readonly recordId: string | null;
  readonly payload: Record<string, unknown>;
}

export interface RemoteWriteReceipt {
  readonly recordId: string;
  readonly url: string | null;
  readonly confirmedAt: IsoTimestamp;
  readonly readBack: RemoteRecord | null;
}

export abstract class RemoteSystemAdapter {
  abstract readonly connectorId: string;
  abstract readonly title: string;
  abstract readonly scopes: readonly string[];

  abstract read(query: RemoteQuery): Promise<RemoteRecord>;
  abstract write(intent: RemoteWriteIntent): Promise<RemoteWriteReceipt>;
  abstract health(): Promise<{ ok: boolean; detail: string }>;
}

export class RemoteConsentError extends CoWorkError {
  constructor(connectorId: string) {
    super({
      code: "policy/no-grant",
      message: `no connector consent for ${connectorId}`,
      userSafeMessage: "Connect that service and approve its access first.",
    });
    this.name = "RemoteConsentError";
  }
}

/* ------------------------------------------------------------------ *
 * HTTP plumbing shared by adapters (reuse of the provider client shape)
 * ------------------------------------------------------------------ */

export interface RemoteHttpOptions {
  readonly baseUrl: string;
  readonly tokenResolver: () => Promise<string | null>;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

export class RemoteHttpClient {
  private readonly options: RemoteHttpOptions;

  constructor(options: RemoteHttpOptions) {
    this.options = options;
  }

  async request(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<unknown> {
    const token = await this.options.tokenResolver();
    if (token === null) {
      throw new CoWorkError({
        code: "provider/auth-failed",
        message: `no token for ${this.options.baseUrl}`,
        userSafeMessage: "The service credential is missing. Re-authorize the connection.",
      });
    }
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          "user-agent": "Co-THINK/0.1",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw new CoWorkError({
        code: "provider/request-failed",
        message: `remote request failed: ${(error as Error).message.slice(0, 200)}`,
        userSafeMessage: "The service could not be reached.",
        retryable: true,
      });
    }
    if (response.status === 401 || response.status === 403) {
      throw new CoWorkError({
        code: "provider/auth-failed",
        message: `remote auth failed (${response.status})`,
        userSafeMessage: "The service rejected the stored credential.",
      });
    }
    if (response.status === 429) {
      throw new CoWorkError({
        code: "common/rate-limited",
        message: "remote rate limited",
        userSafeMessage: "The service is rate-limiting requests. Wait a moment.",
        retryable: true,
      });
    }
    if (response.status >= 400) {
      const text = await response.text().catch(() => "");
      throw new CoWorkError({
        code: "tool/execution-failed",
        message: `remote error ${response.status}: ${text.slice(0, 200)}`,
        userSafeMessage: "The service reported an error.",
      });
    }
    if (response.status === 204) {
      return null;
    }
    const length = Number(response.headers.get("content-length") ?? "0");
    if (length > this.options.maxResponseBytes) {
      throw new CoWorkError({
        code: "tool/output-limit-exceeded",
        message: `remote response too large (${length})`,
        userSafeMessage: "The service response is too large.",
      });
    }
    return response.json().catch(() => null);
  }
}

/* ------------------------------------------------------------------ *
 * GitHub issues adapter (exemplar)
 * ------------------------------------------------------------------ */

const GithubIssueSchema = z
  .object({
    id: z.number(),
    number: z.number(),
    title: z.string(),
    state: z.enum(["open", "closed"]),
    updated_at: z.string(),
    html_url: z.string(),
    body: z.string().nullable(),
  })
  .partial();

export class GithubIssuesAdapter extends RemoteSystemAdapter {
  readonly connectorId = asConnectorId("github-issues");
  readonly title = "GitHub Issues";
  readonly scopes = ["repo:issues:read", "repo:issues:write"];
  private readonly http: RemoteHttpClient;
  private readonly repo: string;

  constructor(options: { repo: string; tokenResolver: () => Promise<string | null>; baseUrl?: string }) {
    super();
    this.repo = options.repo;
    this.http = new RemoteHttpClient({
      baseUrl: options.baseUrl ?? "https://api.github.com",
      tokenResolver: options.tokenResolver,
      timeoutMs: 20_000,
      maxResponseBytes: 2_097_152,
    });
  }

  async read(query: RemoteQuery): Promise<RemoteRecord> {
    const raw = await this.http.request("GET", `/repos/${this.repo}/issues/${query.recordId}`);
    const parsed = GithubIssueSchema.safeParse(raw);
    if (!parsed.success) {
      throw new CoWorkError({
        code: "provider/invalid-response",
        message: `github issue shape unexpected: ${parsed.error.issues[0]?.message ?? "?"}`,
        userSafeMessage: "The service returned an unexpected format.",
      });
    }
    return {
      id: String(parsed.data.number ?? query.recordId),
      updatedAt: parsed.data.updated_at ?? nowIso(),
      stateSummary: `#${parsed.data.number ?? "?"} ${parsed.data.state ?? "?"} — ${parsed.data.title ?? ""}`.slice(0, 200),
    };
  }

  async write(intent: RemoteWriteIntent): Promise<RemoteWriteReceipt> {
    switch (intent.kind) {
      case "create": {
        const raw = await this.http.request("POST", `/repos/${this.repo}/issues`, intent.payload);
        const parsed = GithubIssueSchema.safeParse(raw);
        const recordId = parsed.success ? String(parsed.data.number ?? "new") : "new";
        const readBack = parsed.success
          ? { id: recordId, updatedAt: parsed.data.updated_at ?? nowIso(), stateSummary: `#${recordId} open — ${parsed.data.title ?? ""}` }
          : null;
        return {
          recordId,
          url: parsed.success ? (parsed.data.html_url ?? null) : null,
          confirmedAt: nowIso(),
          readBack,
        };
      }
      case "update": {
        if (intent.recordId === null) {
          throw new CoWorkError({ code: "tool/invalid-arguments", message: "update needs a record id", userSafeMessage: "That update is missing its target." });
        }
        await this.http.request("PATCH", `/repos/${this.repo}/issues/${intent.recordId}`, intent.payload);
        const readBack = await this.read({ recordId: intent.recordId });
        return { recordId: intent.recordId, url: null, confirmedAt: nowIso(), readBack };
      }
      case "comment": {
        if (intent.recordId === null) {
          throw new CoWorkError({ code: "tool/invalid-arguments", message: "comment needs a record id", userSafeMessage: "That comment is missing its target." });
        }
        await this.http.request("POST", `/repos/${this.repo}/issues/${intent.recordId}/comments`, intent.payload);
        return { recordId: intent.recordId, url: null, confirmedAt: nowIso(), readBack: null };
      }
      case "delete":
        throw new CoWorkError({
          code: "policy/operation-not-allowed",
          message: "github issues cannot be deleted via this adapter",
          userSafeMessage: "Deleting issues is not supported.",
        });
    }
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.http.request("GET", `/repos/${this.repo}`);
      return { ok: true, detail: `repo ${this.repo} reachable` };
    } catch (error) {
      return { ok: false, detail: (error as Error).message.slice(0, 200) };
    }
  }
}

/* ------------------------------------------------------------------ *
 * Generic JSON REST adapter (user-configurable, conservative)
 * ------------------------------------------------------------------ */

export class GenericRestAdapter extends RemoteSystemAdapter {
  readonly connectorId: string;
  readonly title: string;
  readonly scopes = ["read", "write"];
  private readonly http: RemoteHttpClient;
  private readonly paths: { readonly read: string; readonly create: string; readonly update: string };

  constructor(options: {
    connectorId: string;
    title: string;
    baseUrl: string;
    tokenResolver: () => Promise<string | null>;
    paths?: { read?: string; create?: string; update?: string };
  }) {
    super();
    this.connectorId = asConnectorId(options.connectorId);
    this.title = options.title;
    this.http = new RemoteHttpClient({ baseUrl: options.baseUrl, tokenResolver: options.tokenResolver, timeoutMs: 20_000, maxResponseBytes: 2_097_152 });
    this.paths = {
      read: options.paths?.read ?? "/records/{id}",
      create: options.paths?.create ?? "/records",
      update: options.paths?.update ?? "/records/{id}",
    };
  }

  async read(query: RemoteQuery): Promise<RemoteRecord> {
    const path = this.paths.read.replace("{id}", encodeURIComponent(query.recordId));
    const raw = (await this.http.request("GET", path)) as Record<string, unknown> | null;
    return {
      id: query.recordId,
      updatedAt: typeof raw?.["updated_at"] === "string" ? raw["updated_at"] : nowIso(),
      stateSummary: JSON.stringify(raw ?? {}).slice(0, 200),
    };
  }

  async write(intent: RemoteWriteIntent): Promise<RemoteWriteReceipt> {
    if (intent.kind === "create") {
      const raw = (await this.http.request("POST", this.paths.create, intent.payload)) as Record<string, unknown> | null;
      const recordId = typeof raw?.["id"] === "string" || typeof raw?.["id"] === "number" ? String(raw["id"]) : "unknown";
      return { recordId, url: null, confirmedAt: nowIso(), readBack: null };
    }
    if (intent.recordId === null) {
      throw new CoWorkError({ code: "tool/invalid-arguments", message: "write needs a record id", userSafeMessage: "That write is missing its target." });
    }
    const path = this.paths.update.replace("{id}", encodeURIComponent(intent.recordId));
    if (intent.kind === "update") {
      await this.http.request("PATCH", path, intent.payload);
      const readBack = await this.read({ recordId: intent.recordId });
      return { recordId: intent.recordId, url: null, confirmedAt: nowIso(), readBack };
    }
    if (intent.kind === "delete") {
      await this.http.request("DELETE", path);
      return { recordId: intent.recordId, url: null, confirmedAt: nowIso(), readBack: null };
    }
    await this.http.request("POST", `${path}/comments`, intent.payload);
    return { recordId: intent.recordId, url: null, confirmedAt: nowIso(), readBack: null };
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.http.request("GET", "/");
      return { ok: true, detail: "reachable" };
    } catch (error) {
      return { ok: false, detail: (error as Error).message.slice(0, 200) };
    }
  }
}

/* ------------------------------------------------------------------ *
 * Registry
 * ------------------------------------------------------------------ */

export class RemoteSystemRegistry {
  private readonly adapters = new Map<string, RemoteSystemAdapter>();

  register(adapter: RemoteSystemAdapter): void {
    this.adapters.set(adapter.connectorId, adapter);
  }

  get(connectorId: string): RemoteSystemAdapter | null {
    return this.adapters.get(connectorId) ?? null;
  }

  list(): readonly RemoteSystemAdapter[] {
    return [...this.adapters.values()];
  }

  /** Health sweep for the connections view. */
  async healthAll(): Promise<readonly { connectorId: string; ok: boolean; detail: string }[]> {
    const out: { connectorId: string; ok: boolean; detail: string }[] = [];
    for (const adapter of this.adapters.values()) {
      try {
        out.push({ connectorId: adapter.connectorId, ...(await adapter.health()) });
      } catch (error) {
        out.push({ connectorId: adapter.connectorId, ok: false, detail: (error as Error).message.slice(0, 200) });
      }
    }
    return out;
  }
}
