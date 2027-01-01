/**
 * Safe markdown view-model contracts for the renderer. The renderer NEVER
 * receives raw HTML from the engine; it receives a sanitized token list it
 * can render with React elements (no dangerouslySetInnerHTML anywhere).
 */

import { z } from "zod/v3";

export const MarkdownTokenSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().max(20_000) }).strict(),
  z.object({ kind: z.literal("strong"), text: z.string().max(2000) }).strict(),
  z.object({ kind: z.literal("emphasis"), text: z.string().max(2000) }).strict(),
  z.object({ kind: z.literal("code"), text: z.string().max(4000) }).strict(),
  z.object({ kind: z.literal("codeblock"), language: z.string().max(40).nullable(), text: z.string().max(60_000) }).strict(),
  z.object({ kind: z.literal("heading"), level: z.number().int().min(1).max(6), text: z.string().max(500) }).strict(),
  z.object({ kind: z.literal("list-item"), ordered: z.boolean(), index: z.number().int().nonnegative(), text: z.string().max(4000) }).strict(),
  z.object({
    kind: z.literal("link"),
    href: z.string().max(2000).refine((href) => /^https?:\/\//u.test(href), "only http(s) links survive sanitization"),
    text: z.string().max(1000),
  }).strict(),
  z.object({ kind: z.literal("paragraph-break") }).strict(),
  z.object({ kind: z.literal("trust-note"), trustClass: z.string().max(40), text: z.string().max(4000) }).strict(),
]);
export type MarkdownToken = z.infer<typeof MarkdownTokenSchema>;

export interface SanitizeOptions {
  readonly maxTokens: number;
  readonly allowedLinkSchemes: readonly string[];
  readonly preserveLineBreaks: boolean;
}

export const DEFAULT_SANITIZE_OPTIONS: SanitizeOptions = {
  maxTokens: 4000,
  allowedLinkSchemes: ["https:", "http:"],
  preserveLineBreaks: true,
};

export function isSafeUrl(href: string, allowedSchemes: readonly string[] = DEFAULT_SANITIZE_OPTIONS.allowedLinkSchemes): boolean {
  try {
    const url = new URL(href);
    return allowedSchemes.includes(url.protocol) && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}
