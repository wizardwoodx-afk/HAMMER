/**
 * Guarded web fetch tool (blueprint §5.2 "Network").
 *
 * Deny-by-default: this tool is registered disabled unless the user's data
 * policy explicitly enables fetches. Even when enabled: URL validation,
 * SSRF-resolved-address checks on every redirect hop, content-type
 * allowlist, byte caps, redirect caps, and timeout.
 */

import { z } from "zod/v3";
import * as dns from "node:dns";
import { Agent } from "undici";
import {
  CoWorkError,
  contentHashOfUtf8,
  type AgentTool,
  type ToolDescription,
  type ToolExecutionContext,
  type ToolResult,
} from "@co-think/contracts";
import {
  DEFAULT_FETCH_LIMITS,
  isFetchableContentType,
  validateUrl,
  checkResolvedAddress,
  type FetchPolicyLimits,
} from "@co-think/policy";

const FetchInputSchema = z
  .object({
    url: z.string().min(1).max(2048),
    maxBytes: z.number().int().min(256).max(4_194_304).default(1_048_576),
  })
  .strict();

const FetchOutputSchema = z
  .object({
    requestedUrl: z.string().max(2048),
    finalUrl: z.string().max(2048),
    httpStatus: z.number().int().nonnegative(),
    contentType: z.string().max(200),
    text: z.string().max(4_194_304),
    bytes: z.number().int().nonnegative(),
    truncated: z.boolean(),
    contentHash: z.string().min(1),
    redirects: z.number().int().nonnegative(),
  })
  .strict();

export type NetFetchInput = z.infer<typeof FetchInputSchema>;
export type NetFetchOutput = z.infer<typeof FetchOutputSchema>;

/** One address that passed the SSRF check; the connection may use only these. */
export interface PinnedAddress {
  readonly address: string;
  readonly family: number;
}

/** The addresses validated for the hop currently being fetched. */
export interface AddressPin {
  hostname: string;
  addresses: readonly PinnedAddress[];
}

type LookupOptions = { all?: boolean; family?: number | string };

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

function normalizePinHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/gu, "");
}

function notFound(hostname: string): NodeJS.ErrnoException {
  const error = new Error(`no validated address for ${hostname}`) as NodeJS.ErrnoException;
  error.code = "ENOTFOUND";
  return error;
}

/**
 * A `lookup` for undici's Agent that can only answer with addresses that
 * were validated before the connection started. `current` is read at connect
 * time, so a redirect can move the pin to its own validated hop, but a
 * resolver that changes its answer in between cannot swap it: this function
 * never consults DNS.
 */
export function pinnedLookup(
  current: () => AddressPin,
): (hostname: string, options: LookupOptions, callback: LookupCallback) => void {
  return (hostname, options, callback) => {
    const pin = current();
    if (normalizePinHost(hostname) !== normalizePinHost(pin.hostname)) {
      callback(notFound(hostname), "", 0);
      return;
    }
    const family = options.family === 4 || options.family === 6 ? options.family : 0;
    const addresses =
      family === 0 ? [...pin.addresses] : pin.addresses.filter((entry) => entry.family === family);
    if (addresses.length === 0) {
      callback(notFound(hostname), "", 0);
      return;
    }
    if (options.all === true) {
      callback(
        null,
        addresses.map((entry) => ({ address: entry.address, family: entry.family })),
      );
      return;
    }
    const first = addresses[0]!;
    callback(null, first.address, first.family);
  };
}

export class NetFetchTool implements AgentTool<NetFetchInput, NetFetchOutput> {
  readonly id = "net.fetch";
  readonly risk = "read" as const;
  readonly operations = ["network.fetch"] as const;
  readonly inputSchema = FetchInputSchema;
  readonly outputSchema = FetchOutputSchema;
  private readonly limits: FetchPolicyLimits;
  private readonly allowedHosts?: readonly string[];

  constructor(options: { limits?: FetchPolicyLimits; allowedHosts?: readonly string[] } = {}) {
    this.limits = options.limits ?? DEFAULT_FETCH_LIMITS;
    this.allowedHosts = options.allowedHosts;
  }

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Fetch a web page",
      purpose: "Fetch text content from an allowed http(s) address. Private/loopback addresses are blocked.",
      inputShape: "{ url; maxBytes }",
      outputShape: "{ requestedUrl, finalUrl, httpStatus, contentType, text, bytes, truncated, contentHash, redirects }",
      risk: "read",
      sideEffects: ["performs an outbound HTTP GET to the requested address"],
      errorModes: ["scheme-not-allowed", "ssrf-blocked", "content-type-not-fetchable", "too-large", "timeout"],
      examples: ['{"url": "https://example.com/guide", "maxBytes": 100000}'],
      supportsDryRun: false,
      supportsPagination: false,
      version: "net-fetch-1.0.0",
    };
  }

  async execute(input: NetFetchInput, ctx: ToolExecutionContext): Promise<ToolResult<NetFetchOutput>> {
    const url = validateUrl(input.url, { allowedHosts: this.allowedHosts, allowPrivateAddresses: false });
    let pin: AddressPin = {
      hostname: url.hostname,
      addresses: await this.resolvePublicAddresses(url.hostname),
    };
    /* The dispatcher's lookup answers from `pin` only: the address that was
       validated is the address connected to, and a second DNS answer cannot
       redirect the socket. TLS SNI and the Host header still come from the
       URL hostname, because only the lookup is pinned. */
    const dispatcher = new Agent({ connect: { lookup: pinnedLookup(() => pin) } });

    try {
      let currentUrl = url;
      let redirects = 0;
      const deadline = Date.now() + this.limits.timeoutMs;

      while (true) {
        if (ctx.signal.aborted) {
          return { status: "error", errorCode: "tool/cancelled", userSafeMessage: "The fetch was cancelled.", detail: "aborted before request" };
        }
        if (Date.now() > deadline) {
          return { status: "error", errorCode: "tool/timeout", userSafeMessage: "The fetch timed out.", detail: `deadline ${this.limits.timeoutMs}ms` };
        }
        let response: Response;
        try {
          const requestInit: RequestInit & { dispatcher: Agent } = {
            method: "GET",
            redirect: "manual",
            signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(Math.max(1000, deadline - Date.now()))]),
            headers: { "user-agent": "Co-THINK/0.1 (+local desktop agent)", accept: "text/*, application/json, application/xhtml+xml" },
            dispatcher,
          };
          response = await fetch(currentUrl, requestInit);
        } catch (error) {
          const message = (error as Error).message;
          if (ctx.signal.aborted) {
            return { status: "error", errorCode: "tool/cancelled", userSafeMessage: "The fetch was cancelled.", detail: message };
          }
          return { status: "error", errorCode: "policy/network-denied", userSafeMessage: "The request failed or the address is not allowed.", detail: message };
        }

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (location === null) {
            return { status: "error", errorCode: "policy/network-denied", userSafeMessage: "The server returned a redirect without a destination.", detail: `status ${response.status}` };
          }
          redirects += 1;
          if (redirects > this.limits.maxRedirects) {
            return { status: "error", errorCode: "policy/network-denied", userSafeMessage: "Too many redirects.", detail: `exceeded ${this.limits.maxRedirects}` };
          }
          let nextUrl: URL;
          try {
            nextUrl = new URL(location, currentUrl);
          } catch {
            return { status: "error", errorCode: "policy/network-denied", userSafeMessage: "The redirect destination is not a valid address.", detail: location.slice(0, 200) };
          }
          const validatedNext = validateUrl(nextUrl.toString(), { allowedHosts: this.allowedHosts, allowPrivateAddresses: false });
          pin = {
            hostname: validatedNext.hostname,
            addresses: await this.resolvePublicAddresses(validatedNext.hostname),
          };
          currentUrl = validatedNext;
          continue;
        }

        if (response.status !== 200) {
          return {
            status: "error",
            errorCode: "policy/network-denied",
            userSafeMessage: `The server responded with status ${response.status}.`,
            detail: `status ${response.status} for ${currentUrl.hostname}`,
          };
        }
        const contentType = response.headers.get("content-type") ?? "application/octet-stream";
        if (!isFetchableContentType(contentType)) {
          return {
            status: "error",
            errorCode: "policy/network-denied",
            userSafeMessage: "That content type cannot be fetched (only text and JSON are supported).",
            detail: contentType.slice(0, 100),
          };
        }
        const declaredLength = Number(response.headers.get("content-length") ?? "0");
        if (declaredLength > this.limits.maxBytes) {
          return { status: "error", errorCode: "tool/output-limit-exceeded", userSafeMessage: "The response is too large.", detail: `${declaredLength} bytes` };
        }
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > Math.min(this.limits.maxBytes, input.maxBytes)) {
          return { status: "error", errorCode: "tool/output-limit-exceeded", userSafeMessage: "The response is too large.", detail: `${buffer.byteLength} bytes` };
        }
        const text = new TextDecoder().decode(buffer);
        const hash = contentHashOfUtf8(text);
        return {
          status: "ok",
          output: {
            requestedUrl: input.url,
            finalUrl: currentUrl.toString(),
            httpStatus: response.status,
            contentType,
            text,
            bytes: buffer.byteLength,
            truncated: false,
            contentHash: hash,
            redirects,
          },
          provenance: {
            resource: currentUrl.toString(),
            operation: "network.fetch",
            observedAt: ctx.now(),
            toolVersion: "net-fetch-1.0.0",
            contentDigests: [hash],
            extra: { redirects, contentType },
          },
          truncated: false,
          bytes: buffer.byteLength,
        };
      }
    } finally {
      await dispatcher.destroy().catch(() => undefined);
    }
  }

  /**
   * Resolve every DNS address once and require all of them public. The
   * returned addresses are the only ones the pinned dispatcher may connect
   * to: nothing re-resolves between this check and the connect.
   */
  private async resolvePublicAddresses(hostname: string): Promise<PinnedAddress[]> {
    const host = normalizePinHost(hostname);
    let addresses: { address: string; family: number }[];
    try {
      addresses = await dns.promises.lookup(host, { all: true });
    } catch (error) {
      throw new CoWorkError({
        code: "policy/network-denied",
        message: `dns resolution failed for ${host.length}char host`,
        userSafeMessage: "That address could not be resolved.",
        cause: error,
      });
    }
    if (addresses.length === 0) {
      throw new CoWorkError({
        code: "policy/ssrf-blocked",
        message: "resolved to no addresses",
        userSafeMessage: "That address points to a private network location and is blocked.",
      });
    }
    for (const entry of addresses) {
      const decision = checkResolvedAddress(entry.address);
      if (!decision.allowed) {
        throw new CoWorkError({
          code: "policy/ssrf-blocked",
          message: `resolved address is ${decision.reason}`,
          userSafeMessage: "That address points to a private network location and is blocked.",
        });
      }
    }
    return addresses.map((entry) => ({ address: entry.address, family: entry.family }));
  }
}

export function isSsrfErrorDetail(detail: string): boolean {
  return detail.startsWith("ssrf:");
}
