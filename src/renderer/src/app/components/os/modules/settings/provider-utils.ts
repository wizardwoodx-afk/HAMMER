"use client";

/* ============================================================================
   SETTINGS · PROVIDER HELPERS
   ----------------------------------------------------------------------------
   Small pure predicates shared by the Providers, Models and Secrets sections.
   The settings manifest stores only what a provider declares (kind, base URL,
   model ids, whether a key is sealed); these helpers turn that into honest
   status instead of guessing.
   ========================================================================= */

import type { ProviderPublic } from "@shared/types";

const LOCAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
  "host.docker.internal",
  "gateway.docker.internal",
]);

/** True when the endpoint points at this machine or a private LAN address. */
export function isLocalEndpoint(baseUrl?: string): boolean {
  const raw = baseUrl?.trim();
  if (!raw) return false;
  let host: string;
  try {
    host = new URL(raw.includes("://") ? raw : `http://${raw}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (LOCAL_HOSTS.has(host)) return true;
  if (host.endsWith(".local") || host.endsWith(".localhost")) return true;
  if (host.startsWith("10.")) return true;
  if (host.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

/**
 * Hosted providers authenticate with a key. A `compatible` provider pointed at
 * a local server (Ollama, LM Studio, vLLM) does not.
 */
export function providerNeedsKey(
  provider: Pick<ProviderPublic, "kind" | "baseUrl">,
): boolean {
  return !(provider.kind === "compatible" && isLocalEndpoint(provider.baseUrl));
}

/** Enabled and either keyed or keyless-local: the provider can serve turns. */
export function providerUsable(
  provider: Pick<ProviderPublic, "kind" | "baseUrl" | "enabled" | "hasKey">,
): boolean {
  return provider.enabled && (provider.hasKey || !providerNeedsKey(provider));
}

/** The honest connection word for a provider record. */
export function providerStatus(
  provider: Pick<ProviderPublic, "kind" | "baseUrl" | "enabled" | "hasKey">,
): "connected" | "disconnected" {
  return providerUsable(provider) ? "connected" : "disconnected";
}

/** The provider the app ships with: its access is built in, so a fresh
    profile can serve turns before any key is sealed. */
export function isBuiltInProvider(
  provider: Pick<ProviderPublic, "id">,
  builtInProviderId?: string,
): boolean {
  return Boolean(builtInProviderId) && provider.id === builtInProviderId;
}

/**
 * providerUsable, plus the shipped built-in path that needs no key.
 * Everything else keeps the honest key rule.
 */
export function providerUsableWithBuiltIn(
  provider: Pick<ProviderPublic, "id" | "kind" | "baseUrl" | "enabled" | "hasKey">,
  builtInProviderId?: string,
): boolean {
  if (!provider.enabled) return false;
  if (isBuiltInProvider(provider, builtInProviderId)) return true;
  return providerUsable(provider);
}

/** The connection word a surface shows: built-in access reads as connected. */
export function providerStatusWithBuiltIn(
  provider: Pick<ProviderPublic, "id" | "kind" | "baseUrl" | "enabled" | "hasKey">,
  builtInProviderId?: string,
): "connected" | "disconnected" {
  return providerUsableWithBuiltIn(provider, builtInProviderId)
    ? "connected"
    : "disconnected";
}

/** keyStateLabel, with the shipped provider's access named for what it is. */
export function keyStateLabelFor(
  provider: Pick<ProviderPublic, "id" | "kind" | "baseUrl" | "hasKey">,
  builtInProviderId?: string,
): "Built-in" | "Sealed" | "Missing" | "Not required" {
  if (!provider.hasKey && isBuiltInProvider(provider, builtInProviderId)) return "Built-in";
  return keyStateLabel(provider);
}

/** Parse the comma/newline list the provider dialog edits. */
export function parseModelIds(text: string): string[] {
  return [...new Set(text.split(/[\n,]+/).map((id) => id.trim()).filter(Boolean))];
}

/** Render model ids back into the dialog's textarea. */
export function formatModelIds(models: string[]): string {
  return models.join("\n");
}

/** A short, honest label for the key cell. */
export function keyStateLabel(
  provider: Pick<ProviderPublic, "kind" | "baseUrl" | "hasKey">,
): "Sealed" | "Missing" | "Not required" {
  if (provider.hasKey) return "Sealed";
  return providerNeedsKey(provider) ? "Missing" : "Not required";
}
