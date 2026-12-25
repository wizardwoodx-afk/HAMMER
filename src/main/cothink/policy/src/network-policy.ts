/**
 * Network policy: URL validation and SSRF defense for the guarded fetch
 * path. Network access is deny-by-default (ADR: "Network: deny by default
 * for local tools"). When the user explicitly enables a fetch, requests still
 * pass through these checks: scheme allowlist, hostname rules, and resolved
 * address checks against private ranges.
 */

import { CoWorkError } from "@co-think/contracts";

export class NetworkPolicyError extends CoWorkError {
  constructor(code: "policy/network-denied" | "policy/ssrf-blocked" | "common/invalid-input", message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "NetworkPolicyError";
  }
}

export const MAX_URL_LENGTH = 2048;

export interface UrlGuardOptions {
  readonly allowedHosts?: readonly string[];
  readonly allowedPorts?: readonly number[];
  readonly allowPrivateAddresses: boolean;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "metadata.google.internal",
]);

export function validateUrl(raw: string, options: UrlGuardOptions): URL {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new NetworkPolicyError("common/invalid-input", "empty url", "A web address was expected.");
  }
  if (raw.length > MAX_URL_LENGTH) {
    throw new NetworkPolicyError("common/invalid-input", "url too long", "That web address is too long.");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NetworkPolicyError("common/invalid-input", "unparseable url", "That web address is not valid.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new NetworkPolicyError(
      "policy/network-denied",
      `scheme not allowed: ${url.protocol}`,
      "Only http and https addresses can be fetched.",
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new NetworkPolicyError("policy/network-denied", "credentials in url", "Addresses with embedded credentials are not allowed.");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/u, "");
  if (hostname.length === 0) {
    throw new NetworkPolicyError("common/invalid-input", "empty hostname", "That web address is not valid.");
  }
  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost") || hostname.endsWith(".internal") || hostname.endsWith(".local")) {
    throw new NetworkPolicyError("policy/ssrf-blocked", "blocked hostname", "That address is not reachable from Co-THINK.");
  }
  if (options.allowedHosts !== undefined && options.allowedHosts.length > 0) {
    const hostOk = options.allowedHosts.some((allowed) => hostMatches(hostname, allowed));
    if (!hostOk) {
      throw new NetworkPolicyError("policy/network-denied", "host not in allowlist", "That address is not in the list of allowed hosts.");
    }
  }
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new NetworkPolicyError("common/invalid-input", "invalid port", "That web address is not valid.");
  }
  if (options.allowedPorts !== undefined && options.allowedPorts.length > 0 && !options.allowedPorts.includes(port)) {
    throw new NetworkPolicyError("policy/network-denied", "port not allowed", "That port is not allowed.");
  }
  return url;
}

function hostMatches(hostname: string, pattern: string): boolean {
  const normalized = pattern.toLowerCase().replace(/\.$/u, "");
  if (normalized.startsWith("*.")) {
    const suffix = normalized.slice(1);
    return hostname.endsWith(suffix) && hostname.length > suffix.length;
  }
  return hostname === normalized;
}

/** Parse an IPv4 string; returns null when not IPv4. */
export function parseIpv4(address: string): [number, number, number, number] | null {
  const parts = address.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value > 255) {
      return null;
    }
    octets.push(value);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

export interface Ipv6Parts {
  readonly firstWord: number;
  readonly words: readonly number[];
}

/** Parse an IPv6 address (including ::-compressed form); null when invalid. */
export function parseIpv6(address: string): Ipv6Parts | null {
  const cleaned = address.replace(/^\[|\]$/gu, "").toLowerCase();
  if (!/^[0-9a-f:]+$/u.test(cleaned) || cleaned.includes(":::")) {
    return null;
  }
  const doubleColon = cleaned.split("::");
  if (doubleColon.length > 2) {
    return null;
  }
  let headWords: string[];
  let tailWords: string[];
  if (doubleColon.length === 2) {
    headWords = doubleColon[0] === "" ? [] : doubleColon[0]!.split(":");
    tailWords = doubleColon[1] === "" ? [] : doubleColon[1]!.split(":");
  } else {
    headWords = cleaned.split(":");
    tailWords = [];
  }
  if (headWords.length + tailWords.length > 8) {
    return null;
  }
  const words: number[] = [];
  for (const word of headWords) {
    const value = parseHexWord(word);
    if (value === null) {
      return null;
    }
    words.push(value);
  }
  if (doubleColon.length === 2) {
    while (words.length + tailWords.length < 8) {
      words.push(0);
    }
  }
  for (const word of tailWords) {
    const value = parseHexWord(word);
    if (value === null) {
      return null;
    }
    words.push(value);
  }
  if (words.length !== 8) {
    return null;
  }
  return { firstWord: words[0]!, words };
}

function parseHexWord(word: string): number | null {
  if (word.length === 0 || word.length > 4 || !/^[0-9a-f]+$/u.test(word)) {
    return null;
  }
  return parseInt(word, 16);
}

/**
 * IPv4-mapped IPv6 (::ffff:a.b.c.d) folds back to IPv4 for range checks.
 */
export function ipv6MappedIpv4(words: readonly number[]): string | null {
  const zeros = words.slice(0, 5).every((word) => word === 0);
  const ffff = words[5] === 0xffff;
  if (zeros && ffff) {
    const high = words[6]!;
    const low = words[7]!;
    return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
  }
  return null;
}

export type AddressClass = "public" | "private" | "loopback" | "link-local" | "reserved" | "shared" | "carrier" | "documentation" | "benchmark";

/** Classify an IPv4 address per IANA special-purpose ranges. */
export function classifyIpv4(octets: readonly [number, number, number, number]): AddressClass {
  const [a, b] = octets;
  if (a === 0) {
    return "reserved";
  }
  if (a === 10) {
    return "private";
  }
  if (a === 127) {
    return "loopback";
  }
  if (a === 169 && b === 254) {
    return "link-local";
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return "private";
  }
  if (a === 192 && b === 168) {
    return "private";
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return "carrier";
  }
  if (a === 192 && b === 0 && octets[2] === 0 && octets[3]! <= 255) {
    return "reserved";
  }
  if (a === 192 && b === 0 && octets[2] === 2) {
    return "documentation";
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return "benchmark";
  }
  if (a === 198 && b === 51 && octets[2] === 100) {
    return "documentation";
  }
  if (a === 203 && b === 0 && octets[2] === 113) {
    return "documentation";
  }
  if (a >= 224) {
    return "reserved";
  }
  return "public";
}

export function classifyIpv6(parts: Ipv6Parts): AddressClass {
  const { words } = parts;
  const embedded = (high: number, low: number): AddressClass | null => {
    const octets = parseIpv4(`${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`);
    return octets === null ? null : classifyIpv4(octets);
  };
  if (words.every((word) => word === 0)) {
    return "reserved";
  }
  // ::1 is loopback; without this it fell through to "public".
  if (words.slice(0, 7).every((word) => word === 0) && words[7] === 1) {
    return "loopback";
  }
  // Every form that embeds an IPv4 address folds back to the IPv4 classifier:
  // ::a.b.c.d (compatible), ::ffff:a.b.c.d (mapped), ::ffff:0:a.b.c.d
  // (translated), 64:ff9b::/96 (NAT64) and 2002::/16 (6to4).
  if (words.slice(0, 5).every((word) => word === 0) && (words[5] === 0 || words[5] === 0xffff)) {
    const klass = embedded(words[6]!, words[7]!);
    if (klass !== null) return klass;
  }
  if (words.slice(0, 4).every((word) => word === 0) && words[4] === 0xffff && words[5] === 0) {
    const klass = embedded(words[6]!, words[7]!);
    if (klass !== null) return klass;
  }
  if (words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((word) => word === 0)) {
    const klass = embedded(words[6]!, words[7]!);
    if (klass !== null) return klass;
  }
  if (words[0] === 0x2002) {
    const klass = embedded(words[1]!, words[2]!);
    if (klass !== null) return klass;
  }
  if ((words[0]! & 0xfe00) === 0xfc00) {
    return "private";
  }
  if ((words[0]! & 0xffc0) === 0xfe80) {
    return "link-local";
  }
  if ((words[0]! & 0xffc0) === 0xfec0) {
    return "reserved"; // deprecated site-local, still not public
  }
  if (words[0] === 0x2001 && words[1] === 0xdb8) {
    return "documentation";
  }
  if (words[0]! >= 0xff00) {
    return "reserved";
  }
  return "public";
}

/**
 * Decision for a resolved address. `deny` includes the reason class so logs
 * explain which special-purpose range tripped the guard.
 */
export type AddressDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: AddressClass; readonly code: "policy/ssrf-blocked" };

export function checkResolvedAddress(address: string): AddressDecision {
  const ipv4 = parseIpv4(address);
  if (ipv4 !== null) {
    const klass = classifyIpv4(ipv4);
    return klass === "public" ? { allowed: true } : { allowed: false, reason: klass, code: "policy/ssrf-blocked" };
  }
  const ipv6 = parseIpv6(address);
  if (ipv6 !== null) {
    const klass = classifyIpv6(ipv6);
    return klass === "public" ? { allowed: true } : { allowed: false, reason: klass, code: "policy/ssrf-blocked" };
  }
  return { allowed: false, reason: "reserved", code: "policy/ssrf-blocked" };
}

export interface FetchPolicyLimits {
  readonly maxBytes: number;
  readonly maxRedirects: number;
  readonly timeoutMs: number;
}

export const DEFAULT_FETCH_LIMITS: FetchPolicyLimits = {
  maxBytes: 2_097_152,
  maxRedirects: 4,
  timeoutMs: 20_000,
};

/** MIME types the text extractor accepts. Everything else is rejected. */
export const FETCHABLE_CONTENT_TYPES: readonly string[] = [
  "text/plain",
  "text/html",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/xml",
  "application/xhtml+xml",
];

export function isFetchableContentType(contentType: string): boolean {
  const base = contentType.split(";")[0]!.trim().toLowerCase();
  return FETCHABLE_CONTENT_TYPES.some((allowed) => base === allowed);
}
