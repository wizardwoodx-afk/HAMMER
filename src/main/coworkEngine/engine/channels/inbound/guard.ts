// Inbound message screening — normalization before the agent sees a message.
/**
 * Every message arriving from a channel passes through here first. The work
 * is pure normalization: cap text, apply the attachment policy, screen the
 * composed text through injected hooks, mark suspicious text as untrusted,
 * and parse a command from the original text. Screening and event emission
 * are caller-supplied hooks; this module owns no sockets, network, or dispatch.
 */

import { EngineError } from "../../shared/errors";
import { err, ok, type Result } from "../../shared/result";
import { DEFAULT_COMMAND_PREFIX, parseChannelCommand, type ChannelCommand } from "./commandParser";

// ---------------------------------------------------------------------------
// Inbound message contracts
// ---------------------------------------------------------------------------

export type InboundAttachmentKind = "image" | "audio" | "video" | "file";

/** A provider attachment reduced to a reference plus safe metadata. */
export interface InboundAttachment {
  readonly kind: InboundAttachmentKind;
  readonly url: string;
  readonly filename?: string;
  readonly bytes?: number;
  readonly mime?: string;
}

export interface InboundAuthor {
  readonly externalId: string;
  readonly username: string;
  readonly displayName?: string;
  readonly isBot: boolean;
}

/** One normalized message as delivered by a channel gateway. */
export interface InboundMessage {
  readonly id: string;
  readonly channel: string;
  readonly channelId: string;
  readonly externalId: string;
  readonly conversationRef: string;
  readonly author: InboundAuthor;
  readonly text: string;
  readonly attachments: readonly InboundAttachment[];
  readonly directMention?: boolean;
  readonly receivedAt?: number;
}

/** Screened message; `untrustedText` is present only for a sanitize verdict. */
export interface ScreenedInboundMessage extends InboundMessage {
  readonly untrustedText?: string;
}

// ---------------------------------------------------------------------------
// Injected screening hooks
// ---------------------------------------------------------------------------

export type ContentVerdict = "allow" | "sanitize" | "block";

/** Screening outcome supplied by the caller. */
export interface ContentScan {
  readonly verdict: ContentVerdict;
  readonly score: number;
  readonly findings: readonly string[];
}

export interface InboundPreview {
  readonly channel: string;
  readonly direction: "inbound";
  readonly from: string;
  readonly preview: string;
}

export interface SecurityFlag {
  readonly module: "attachment_policy" | "content_guard";
  readonly action: "withheld" | "blocked" | "sanitized";
  readonly reason: string;
  readonly detail: Record<string, unknown>;
}

/** Caller-supplied screening and observation functions. */
export interface InboundHooks {
  scan(text: string): ContentScan;
  /** Defaults to {@link markUntrusted} when omitted. */
  sanitize?(text: string, findings: readonly string[]): string;
  onInbound?(preview: InboundPreview): void;
  onFlagged?(flag: SecurityFlag): void;
  warn?(message: string, data: Record<string, unknown>): void;
}

/** What survived screening, plus the optional parsed command. */
export interface ProcessedInbound {
  readonly message: ScreenedInboundMessage;
  readonly sanitized: boolean;
  readonly verdict: ContentVerdict;
  readonly command?: ChannelCommand;
}

export interface InboundGuardOptions {
  /** Prefix recognized at the start of message text. */
  readonly commandPrefix?: string;
  /** Hard cap on message text length. */
  readonly maxTextChars?: number;
  /** Preview length emitted through `onInbound`. */
  readonly previewChars?: number;
}

/** Default text cap — 16 KiB keeps prompts sane without clipping chat. */
export const MAX_TEXT_CHARS = 16 * 1024;
/** Default length of inbound previews. */
export const PREVIEW_CHARS = 200;
/** Filenames inside generated notes are capped to keep notes readable. */
const NOTE_FILENAME_MAX = 64;

// ---------------------------------------------------------------------------
// Attachment policy
// ---------------------------------------------------------------------------

const EXECUTABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  "exe", "msi", "msix", "dll", "so", "dylib", "bat", "cmd", "com", "scr",
  "vbs", "vbe", "js", "mjs", "cjs", "ps1", "psm1", "sh", "bash", "zsh",
  "jar", "apk", "app", "deb", "rpm", "bin", "run", "action", "command",
  "workflow", "hta", "cpl", "jse", "wsf", "wsh", "lnk", "scpt",
]);

const EXECUTABLE_MIMES: ReadonlySet<string> = new Set([
  "application/x-msdownload",
  "application/x-executable",
  "application/x-dosexec",
  "application/x-sharedlib",
  "application/x-shellscript",
  "application/x-bat",
  "application/x-apple-diskimage",
  "application/java-archive",
  "application/x-msdos-program",
]);

/** Classify an attachment by MIME type first, filename extension second. */
export function attachmentKind(
  mime: string | undefined,
  filename: string | undefined,
): InboundAttachmentKind {
  if (mime !== undefined && mime !== "") {
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("audio/")) return "audio";
    if (mime.startsWith("video/")) return "video";
  }
  const ext = extensionOf(filename);
  if (ext !== null) {
    if (["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "heic"].includes(ext)) return "image";
    if (["mp3", "ogg", "oga", "wav", "flac", "m4a", "opus", "weba", "aac"].includes(ext)) return "audio";
    if (["mp4", "webm", "mov", "mkv", "avi", "m4v", "ogv"].includes(ext)) return "video";
  }
  return "file";
}

/** True when a file attachment is a program and must be withheld. */
export function isExecutableAttachment(attachment: InboundAttachment): boolean {
  if (attachment.kind !== "file") return false;
  if (attachment.mime !== undefined && EXECUTABLE_MIMES.has(attachment.mime.toLowerCase())) {
    return true;
  }
  const ext = extensionOf(attachment.filename);
  return ext !== null && EXECUTABLE_EXTENSIONS.has(ext);
}

interface WithheldAttachment {
  readonly kind: string;
  readonly filename: string;
}

interface AttachmentPolicyResult {
  readonly kept: readonly InboundAttachment[];
  readonly notes: readonly string[];
  readonly withheld: readonly WithheldAttachment[];
}

/**
 * Keep images and inert files as references; withhold audio, video, and
 * executables behind a one-line note so the agent learns of the attachment
 * without receiving its payload.
 */
export function applyAttachmentPolicy(
  attachments: readonly InboundAttachment[],
): AttachmentPolicyResult {
  const kept: InboundAttachment[] = [];
  const notes: string[] = [];
  const withheld: WithheldAttachment[] = [];
  for (const attachment of attachments) {
    const executable = isExecutableAttachment(attachment);
    const withhold = attachment.kind === "audio" || attachment.kind === "video" || executable;
    if (!withhold) {
      kept.push(attachment);
      continue;
    }
    const name = cleanFilename(attachment.filename ?? "");
    const size = attachment.bytes !== undefined ? ` (${formatNoteBytes(attachment.bytes)})` : "";
    const label = executable ? "executable" : attachment.kind;
    notes.push(
      `[${label} attachment${name !== "" ? ` "${name}"` : ""}${size} withheld — contents were not delivered; ask the sender to describe them]`,
    );
    withheld.push({ kind: label, filename: name });
  }
  return { kept, notes, withheld };
}

function extensionOf(filename: string | undefined): string | null {
  if (filename === undefined) return null;
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) return null;
  return filename.slice(dot + 1).toLowerCase();
}

/** Filenames are untrusted: strip control characters and cap length. */
function cleanFilename(name: string): string {
   
  const cleaned = name.replace(/[\u0000-\u001f\u007f"<>|]/g, "").trim();
  return cleaned.length > NOTE_FILENAME_MAX ? cleaned.slice(0, NOTE_FILENAME_MAX) : cleaned;
}

function formatNoteBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

// ---------------------------------------------------------------------------
// Text normalization
// ---------------------------------------------------------------------------

/** Clip text to `maxChars`; report whether the cap fired. */
export function clampText(text: string, maxChars: number): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

/** Keep a preview short and single-line. */
export function clampPreview(text: string, maxChars: number): string {
  return text.replace(/\s+/g, " ").trim().slice(0, maxChars);
}

/** Wrap text in explicit untrusted-content markers. */
export function markUntrusted(text: string): string {
  return `[BEGIN UNTRUSTED]\n${text}\n[END UNTRUSTED]`;
}

/** Author label for previews: display name when present, else username. */
function displayFrom(message: InboundMessage): string {
  const name = (message.author.displayName ?? "").trim();
  return name !== "" ? name : message.author.username;
}

// ---------------------------------------------------------------------------
// Screening pipeline
// ---------------------------------------------------------------------------

/** Stateless screening pipeline shared by every channel gateway. */
export class InboundGuard {
  private readonly hooks: InboundHooks;
  private readonly commandPrefix: string;
  private readonly maxTextChars: number;
  private readonly previewChars: number;

  constructor(hooks: InboundHooks, options: InboundGuardOptions = {}) {
    this.hooks = hooks;
    this.commandPrefix = options.commandPrefix ?? DEFAULT_COMMAND_PREFIX;
    this.maxTextChars = options.maxTextChars ?? MAX_TEXT_CHARS;
    this.previewChars = options.previewChars ?? PREVIEW_CHARS;
  }

  /**
   * Screen one message. Blocked content returns an error and never reaches an
   * agent or a command; allow/sanitize verdicts return a processed message.
   */
  process(message: InboundMessage): Result<ProcessedInbound, EngineError> {
    const capped = clampText(message.text, this.maxTextChars);
    const policy = applyAttachmentPolicy(message.attachments);

    let effectiveText = capped.text;
    if (capped.truncated) {
      effectiveText += `\n…[message truncated at ${this.maxTextChars} characters]`;
    }
    if (policy.notes.length > 0) {
      effectiveText += `\n${policy.notes.join("\n")}`;
    }
    for (const withheld of policy.withheld) {
      this.hooks.onFlagged?.({
        module: "attachment_policy",
        action: "withheld",
        reason: `${withheld.kind} attachment withheld from channel message`,
        detail: {
          channel: message.channel,
          conversationRef: message.conversationRef,
          kind: withheld.kind,
          filename: withheld.filename,
        },
      });
    }

    const scan = this.hooks.scan(effectiveText);
    const screened: ScreenedInboundMessage = {
      ...message,
      text: effectiveText,
      attachments: policy.kept,
    };

    if (scan.verdict === "block") {
      this.hooks.onFlagged?.({
        module: "content_guard",
        action: "blocked",
        reason: `channel content blocked: suspicion score ${scan.score}`,
        detail: {
          channel: message.channel,
          conversationRef: message.conversationRef,
          score: scan.score,
          findingCount: scan.findings.length,
        },
      });
      this.hooks.onInbound?.({
        channel: message.channel,
        direction: "inbound",
        from: displayFrom(message),
        preview: "[blocked by content screening: suspected instruction injection]",
      });
      this.hooks.warn?.("inbound message blocked by content screening", {
        channel: message.channel,
        score: scan.score,
      });
      return err(
        new EngineError(
          "inbound.injection_suspected",
          "Message blocked by content screening: suspected instruction injection",
          {
            channel: message.channel,
            score: scan.score,
            findingCount: scan.findings.length,
          },
        ),
      );
    }

    let sanitized = false;
    let finalMessage = screened;
    if (scan.verdict === "sanitize") {
      sanitized = true;
      const sanitize = this.hooks.sanitize ?? markUntrusted;
      finalMessage = { ...screened, untrustedText: sanitize(effectiveText, scan.findings) };
      this.hooks.onFlagged?.({
        module: "content_guard",
        action: "sanitized",
        reason: `channel content sanitized: suspicion score ${scan.score}`,
        detail: {
          channel: message.channel,
          conversationRef: message.conversationRef,
          score: scan.score,
          findingCount: scan.findings.length,
        },
      });
    }

    const parsed = parseChannelCommand(capped.text, this.commandPrefix);
    const previewSource = finalMessage.untrustedText ?? finalMessage.text;
    this.hooks.onInbound?.({
      channel: message.channel,
      direction: "inbound",
      from: displayFrom(message),
      preview: clampPreview(previewSource, this.previewChars),
    });

    return ok({
      message: finalMessage,
      sanitized,
      verdict: scan.verdict,
      ...(parsed.matched && parsed.command !== undefined ? { command: parsed.command } : {}),
    });
  }
}
