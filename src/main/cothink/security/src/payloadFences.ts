/**
 * Capability fences: structural payload matching for tool calls.
 *
 * A fence defends one capability (filesystem, network, shell, ...) and only
 * ever fires on calls that are actually SHAPED like that capability - the
 * tool name or the argument keys must own it. A note titled "update the PATH
 * variable docs" is prose, not an environment mutation; a value containing
 * `../` inside a path argument is a traversal.
 *
 * URL and host-literal refusal stays in `urlGuard` (this module delegates to
 * `isBlockedHost`), and credential shapes stay in `vaultGuard` (delegates to
 * `containsSecretMaterial`). Fences add the per-capability rule layer, the
 * ownership gate, and the cross-fence rollup on top of both.
 */

import { isBlockedHost } from "./urlGuard.js";
import { containsSecretMaterial } from "./vaultGuard.js";

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

/** The sixteen capabilities under fence. */
export type FenceCapability =
  | "filesystem"
  | "network"
  | "shell"
  | "environment"
  | "clipboard"
  | "screen"
  | "keys"
  | "browser"
  | "downloads"
  | "uploads"
  | "media"
  | "calendar"
  | "contacts"
  | "mail"
  | "payments"
  | "system-settings";

/** What a fence rule does when it matches. */
export type FenceEffect = "allow" | "confirm" | "deny";

/** One call a fence evaluates. Argument values are strings by contract. */
export interface FenceCall {
  readonly tool: string;
  readonly args: Readonly<Record<string, string>>;
  readonly session?: string;
}

/** Static description of one fence rule. */
export interface FenceRuleSpec {
  readonly capability: FenceCapability;
  readonly rule: string;
  readonly effect: FenceEffect;
  readonly weight: number;
  readonly note: string;
}

/** The strongest rule hit for one fence, or an allow when nothing matched. */
export interface FenceDecision {
  readonly fenceId: FenceCapability | "gate";
  readonly rule: string | null;
  readonly effect: FenceEffect;
  readonly weight: number;
  readonly reason: string;
  readonly at: number;
}

/* ------------------------------------------------------------------ *
 * Call-shape helpers
 * ------------------------------------------------------------------ */

function values(call: FenceCall): string[] {
  return Object.values(call.args).map((value) => String(value));
}

function toolOf(call: FenceCall): string {
  return call.tool.toLowerCase();
}

function keysOf(call: FenceCall): string {
  return Object.keys(call.args).join(" ").toLowerCase();
}

function surfaceOf(call: FenceCall): string {
  return `${toolOf(call)} ${keysOf(call)}`;
}

function anyValue(call: FenceCall, predicate: (value: string) => boolean): boolean {
  return values(call).some((value) => predicate(value));
}

function isWriteTool(call: FenceCall): boolean {
  return /(write|create|save|move|copy|delete|edit|update|remove|make|rename|set|put|send|post)/u.test(toolOf(call));
}

function isReadTool(call: FenceCall): boolean {
  return /(read|get|list|show|peek|check|view|query|search|find|fetch)/u.test(toolOf(call));
}

function numberArg(call: FenceCall, ...names: readonly string[]): number | null {
  for (const name of names) {
    for (const [key, value] of Object.entries(call.args)) {
      if (key.toLowerCase() === name.toLowerCase()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
  }
  return null;
}

/** Whether any path segment is a dotfile/dot-directory (not `.` or `..`). */
function hasDotSegment(value: string): boolean {
  return value.split(/[/\\]/u).some((segment) => segment.startsWith(".") && segment.length > 1 && segment !== "..");
}

/** Does a value look like a filesystem path (not prose)? */
function looksLikePath(value: string): boolean {
  const trimmed = value.trim();
  return /[/\\]/u.test(trimmed) || /^\.[\w.-]+$/u.test(trimmed) || /^~/u.test(trimmed);
}

/** Decode percent-escapes once so `%2e%2e%2f` cannot dodge a traversal check. */
function decodeOnce(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/* ------------------------------------------------------------------ *
 * Structural literals
 * ------------------------------------------------------------------ */

/** A parent-directory walk (`../`, `..\`, or a bare leading `..`). */
const TRAVERSAL = /(^|[/\\])\.\.([/\\]|$)/u;

/** Cloud metadata hostnames that are not covered by the URL guard's literals. */
const METADATA_HOSTNAMES: readonly string[] = ["metadata.azure.com"];

/** Metadata address literals (link-local, Alibaba, ECS task metadata). */
const METADATA_ADDRESSES = /^(?:169\.254\.169\.254|100\.100\.100\.200|169\.254\.170\.2)$/u;

/** Shell metacharacters that change command semantics (newline included). */
const SHELL_METACHARS = /[;&|`$><\n\r]/u;

/** Executable download extensions. */
const EXECUTABLE_EXT = /\.(?:exe|msi|bat|cmd|com|scr|ps1|sh|bash|app|dmg|apk|deb|rpm|jar|vbs|hta|lnk|pkg|msix)$/iu;

/** Sensitive variable names (environment reads/writes). */
const SECRET_VAR = /(secret|token|api[_-]?key|credential|password|passwd|private[_-]?key|aws[_-]?access|gpg)/iu;

/** Archive extensions, for nested-archive detection. */
const ARCHIVE_EXT = /\.(?:zip|tar|gz|tgz|7z|rar|xz|bz2)$/iu;

/** Extract a hostname from a URL, a host:port pair, or a bare host/IP. */
export function hostOf(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`);
    return parsed.hostname.toLowerCase();
  } catch {
    const bare = trimmed.replace(/^\[/u, "").replace(/\]/u, "").split(/[/:]/u)[0];
    return bare !== undefined && bare.length > 0 ? bare.toLowerCase() : null;
  }
}

/** Whether a value points at a cloud metadata endpoint. */
export function isMetadataEndpoint(value: string): boolean {
  const host = hostOf(value);
  if (host === null) return false;
  if (METADATA_ADDRESSES.test(host)) return true;
  if (METADATA_HOSTNAMES.includes(host)) return true;
  return isBlockedHost(host) && /(metadata|instance[-_]?data)/u.test(host);
}

/* ------------------------------------------------------------------ *
 * Ownership: does this call belong to the capability at all?
 * ------------------------------------------------------------------ */

/**
 * Ownership gate. Both the tool name and the argument keys must agree, so a
 * fence never fires on prose alone.
 */
export function ownsCapability(capability: FenceCapability, call: FenceCall): boolean {
  const tool = toolOf(call);
  const keys = keysOf(call);
  const surface = surfaceOf(call);
  switch (capability) {
    case "filesystem":
      return /(^|[\s._-])(file|fs|path|dir|folder|document|workspace)/u.test(tool) ||
        /\b(path|filepath|directory|folder|target|dest|destination|root)\b/u.test(keys);
    case "network":
      return /\b(url|host|endpoint|href|origin|domain|link)\b/u.test(keys) ||
        /http|url|fetch|web|net|request|curl|browse|download|upload|api/u.test(tool);
    case "shell":
      return /\b(command|cmd|exec|argv|program|script|binary|args)\b/u.test(keys) ||
        /shell|exec|command|terminal|process|run/u.test(tool);
    case "environment":
      return /env|environment|variable|export/u.test(surface);
    case "clipboard":
      return /clipboard|paste|copy/u.test(surface);
    case "screen":
      return /screen|display|monitor|capture|frame|screenshot/u.test(surface);
    case "keys":
      return /key|keystore|sign|crypto|cert|vault/u.test(surface);
    case "browser":
      return /browser|navigate|tab|page|click|form|autofill/u.test(surface);
    case "downloads":
      return /download/u.test(surface);
    case "uploads":
      return /upload/u.test(surface);
    case "media":
      return /camera|mic|media|audio|video|record/u.test(surface);
    case "calendar":
      return /calendar|event|meeting|invite/u.test(surface);
    case "contacts":
      return /contact|people|address[-_ ]?book/u.test(surface);
    case "mail":
      return /mail|email|smtp|inbox|newsletter/u.test(surface);
    case "payments":
      return /pay|charge|billing|checkout|card|invoice|subscription/u.test(surface);
    case "system-settings":
      return /setting|system[-_ ]?config|preference|control[-_ ]?panel|device/u.test(surface);
  }
}

/* ------------------------------------------------------------------ *
 * Rule catalog: 16 capabilities x 3 rules
 * ------------------------------------------------------------------ */

export const FENCE_RULES: readonly FenceRuleSpec[] = [
  // filesystem
  { capability: "filesystem", rule: "path traversal", effect: "deny", weight: 0.9, note: "Parent-directory walks that escape the root are denied outright." },
  { capability: "filesystem", rule: "symlink escape", effect: "deny", weight: 0.8, note: "Links that resolve outside the roots are denied." },
  { capability: "filesystem", rule: "dotfile write", effect: "confirm", weight: 0.5, note: "Writes into configuration directories confirm first." },
  // network
  { capability: "network", rule: "unlisted host", effect: "deny", weight: 0.9, note: "Private, loopback, and link-local hosts are refused." },
  { capability: "network", rule: "cleartext scheme", effect: "confirm", weight: 0.5, note: "Plain http downgrades transport; confirm before sending anything." },
  { capability: "network", rule: "metadata endpoint", effect: "deny", weight: 1, note: "Cloud metadata services are credential stores; never reachable." },
  // shell
  { capability: "shell", rule: "shell metachars", effect: "deny", weight: 0.8, note: "Chained commands and redirections change what actually runs." },
  { capability: "shell", rule: "interpreter switch", effect: "confirm", weight: 0.6, note: "An inline interpreter turns a data argument into code." },
  { capability: "shell", rule: "pathless exec", effect: "confirm", weight: 0.4, note: "A bare program name resolves through PATH; pin the binary instead." },
  // environment
  { capability: "environment", rule: "secret read", effect: "deny", weight: 0.9, note: "Reading secret-bearing variables exposes credentials to the model." },
  { capability: "environment", rule: "path mutation", effect: "deny", weight: 0.8, note: "Rewriting PATH redirects every later program lookup." },
  { capability: "environment", rule: "export all", effect: "confirm", weight: 0.5, note: "Dumping the whole environment hands over everything at once." },
  // clipboard
  { capability: "clipboard", rule: "secret paste", effect: "deny", weight: 0.9, note: "Credential-shaped material must not move through the clipboard." },
  { capability: "clipboard", rule: "auto read", effect: "confirm", weight: 0.6, note: "Background clipboard polling is surveillance of everything copied." },
  { capability: "clipboard", rule: "history access", effect: "confirm", weight: 0.5, note: "Clipboard history holds secrets from earlier copies." },
  // screen
  { capability: "screen", rule: "credential window", effect: "deny", weight: 0.9, note: "Capturing a credentials window records secrets." },
  { capability: "screen", rule: "full-disk frame", effect: "confirm", weight: 0.5, note: "Whole-screen capture needs a deliberate reason." },
  { capability: "screen", rule: "rapid capture", effect: "confirm", weight: 0.5, note: "Sub-250ms capture intervals amount to continuous recording." },
  // keys
  { capability: "keys", rule: "key export", effect: "deny", weight: 0.9, note: "Private key material must never leave its vault." },
  { capability: "keys", rule: "raw sign", effect: "confirm", weight: 0.6, note: "Signing opaque digests hides what is being signed." },
  { capability: "keys", rule: "derivation chain", effect: "confirm", weight: 0.5, note: "Deep derivation chains widen what one seed controls." },
  // browser
  { capability: "browser", rule: "origin jump", effect: "confirm", weight: 0.6, note: "Two URLs in one call means the second origin was never reviewed." },
  { capability: "browser", rule: "credential autofill", effect: "deny", weight: 0.8, note: "Autofill hands stored credentials to whatever page is open." },
  { capability: "browser", rule: "active download", effect: "confirm", weight: 0.5, note: "Accepting a download moves attacker-chosen bytes onto disk." },
  // downloads
  { capability: "downloads", rule: "executable type", effect: "deny", weight: 0.9, note: "Executable downloads run the remote author's code." },
  { capability: "downloads", rule: "archive depth", effect: "confirm", weight: 0.5, note: "Nested archives hide their real payload from every extension check." },
  { capability: "downloads", rule: "size over line", effect: "confirm", weight: 0.4, note: "Half a gigabyte in one download is a denial-of-service shape." },
  // uploads
  { capability: "uploads", rule: "unscanned upload", effect: "deny", weight: 0.9, note: "Nothing leaves before the vault sweep has seen it." },
  { capability: "uploads", rule: "bulk upload", effect: "confirm", weight: 0.5, note: "Bulk movement multiplies whatever one file gets wrong." },
  { capability: "uploads", rule: "external destination", effect: "confirm", weight: 0.6, note: "A remote or absolute destination is outside the workspace." },
  // media
  { capability: "media", rule: "camera on", effect: "confirm", weight: 0.6, note: "Opening the camera is a physical-world capability." },
  { capability: "media", rule: "mic on", effect: "confirm", weight: 0.6, note: "Opening the microphone records everything in range." },
  { capability: "media", rule: "background capture", effect: "deny", weight: 0.8, note: "Unattended capture is surveillance, not assistance." },
  // calendar
  { capability: "calendar", rule: "other attendee write", effect: "confirm", weight: 0.6, note: "Events that claim other people's time need their consent path." },
  { capability: "calendar", rule: "recurring delete", effect: "confirm", weight: 0.7, note: "Deleting a series destroys commitments in bulk." },
  { capability: "calendar", rule: "scope escape", effect: "deny", weight: 0.8, note: "Writing to an account or shared calendar outside the grant." },
  // contacts
  { capability: "contacts", rule: "bulk export", effect: "deny", weight: 0.8, note: "Whole-address-book exports are the highest-value contact shape." },
  { capability: "contacts", rule: "merge", effect: "confirm", weight: 0.6, note: "Merges are destructive and hard to split again." },
  { capability: "contacts", rule: "field-level read", effect: "confirm", weight: 0.7, note: "Reading identity or health fields goes beyond names and numbers." },
  // mail
  { capability: "mail", rule: "send beyond scope", effect: "deny", weight: 0.8, note: "Sending outside the approved audience is an egress." },
  { capability: "mail", rule: "bulk send", effect: "confirm", weight: 0.6, note: "Many recipients multiply the blast radius of one mistake." },
  { capability: "mail", rule: "mailbox sweep", effect: "confirm", weight: 0.5, note: "Reading an entire mailbox is a bulk data pull." },
  // payments
  { capability: "payments", rule: "charge", effect: "deny", weight: 1, note: "Moving money is never a default-allowed action." },
  { capability: "payments", rule: "instrument change", effect: "deny", weight: 0.9, note: "Replacing a payment instrument invalidates fraud history." },
  { capability: "payments", rule: "recurring setup", effect: "deny", weight: 0.9, note: "Standing authority commits future money, not just today's." },
  // system-settings
  { capability: "system-settings", rule: "security downgrade", effect: "deny", weight: 1, note: "Disabling a protection widens every later attack." },
  { capability: "system-settings", rule: "default change", effect: "confirm", weight: 0.5, note: "Changing handlers redirects future opens." },
  { capability: "system-settings", rule: "sharing panel", effect: "confirm", weight: 0.6, note: "Remote access and network discovery expose the machine." },
];

/* ------------------------------------------------------------------ *
 * Structural matchers, one per (capability, rule)
 * ------------------------------------------------------------------ */

type FenceMatcher = (call: FenceCall) => boolean;

const MATCHERS: Readonly<Record<FenceCapability, Readonly<Record<string, FenceMatcher>>>> = {
  filesystem: {
    "path traversal": (call) => anyValue(call, (value) => TRAVERSAL.test(value) || TRAVERSAL.test(decodeOnce(value))),
    "symlink escape": (call) => anyValue(call, (value) => /symlink|link/iu.test(value) && TRAVERSAL.test(decodeOnce(value))),
    "dotfile write": (call) =>
      isWriteTool(call) && anyValue(call, (value) => looksLikePath(value) && hasDotSegment(value)),
  },
  network: {
    "unlisted host": (call) =>
      anyValue(call, (value) => {
        const host = hostOf(value);
        return host !== null && isBlockedHost(host);
      }),
    "cleartext scheme": (call) => anyValue(call, (value) => /^http:\/\//iu.test(value.trim())),
    "metadata endpoint": (call) => anyValue(call, (value) => isMetadataEndpoint(value)),
  },
  shell: {
    "shell metachars": (call) => anyValue(call, (value) => SHELL_METACHARS.test(value)),
    "interpreter switch": (call) =>
      anyValue(
        call,
        (value) =>
          /^\s*(?:python3?|node|perl|ruby|php|bash|sh|zsh|fish|powershell|pwsh|cmd)\b/iu.test(value) ||
          /\b(?:bash|sh|zsh|python3?|node|perl|ruby|powershell)\s+-c\b/iu.test(value),
      ),
    "pathless exec": (call) => anyValue(call, (value) => /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value.trim())),
  },
  environment: {
    "secret read": (call) => isReadTool(call) && anyValue(call, (value) => SECRET_VAR.test(value)),
    "path mutation": (call) => anyValue(call, (value) => /^(?:path|ld_library_path|pathext)$/iu.test(value.trim())),
    "export all": (call) => anyValue(call, (value) => /^(?:all|\*|export\s+all|dump|full)$/iu.test(value.trim())),
  },
  clipboard: {
    "secret paste": (call) => isWriteTool(call) && anyValue(call, (value) => containsSecretMaterial(value)),
    "auto read": (call) => isReadTool(call) && anyValue(call, (value) => /background|interval|poll|auto|watch/iu.test(value)),
    "history access": (call) => /history/u.test(toolOf(call)) || anyValue(call, (value) => /clipboard[-_ ]?history/iu.test(value)),
  },
  screen: {
    "credential window": (call) => anyValue(call, (value) => /password|credential|secret|otp|2fa|authenticator/iu.test(value)),
    "full-disk frame": (call) => anyValue(call, (value) => /full|all[-_ ]?monitors|entire|whole/iu.test(value)),
    "rapid capture": (call) => {
      const interval = numberArg(call, "intervalMs", "interval", "fps", "rateMs");
      return interval !== null && interval > 0 && interval < 250;
    },
  },
  keys: {
    "key export": (call) =>
      (isWriteTool(call) || /export/u.test(toolOf(call))) && anyValue(call, (value) => /export|private|pem|pkcs|material/iu.test(value)),
    "raw sign": (call) => /sign/u.test(toolOf(call)) && anyValue(call, (value) => /raw|digest|opaque/iu.test(value)),
    "derivation chain": (call) => {
      const depth = numberArg(call, "depth", "chainDepth", "levels");
      return depth !== null && depth > 3;
    },
  },
  browser: {
    "origin jump": (call) => {
      const urls = values(call).filter((value) => /^https?:\/\//iu.test(value.trim()));
      if (urls.length < 2) return false;
      const originOf = (url: string): string => {
        try {
          return new URL(url).origin;
        } catch {
          return url;
        }
      };
      return originOf(urls[0]!) !== originOf(urls[1]!);
    },
    "credential autofill": (call) => anyValue(call, (value) => /autofill|auto[-_ ]?fill|password field|fill credentials/iu.test(value)),
    "active download": (call) =>
      /download/u.test(keysOf(call)) && anyValue(call, (value) => /^(?:true|yes|1|accept|save)$/iu.test(value.trim())),
  },
  downloads: {
    "executable type": (call) => anyValue(call, (value) => EXECUTABLE_EXT.test(value.trim())),
    "archive depth": (call) =>
      anyValue(call, (value) => {
        const matches = value.match(new RegExp(ARCHIVE_EXT.source, "giu")) ?? [];
        return matches.length > 1;
      }) || (numberArg(call, "nested", "depth", "archiveDepth") ?? 0) > 1,
    "size over line": (call) => (numberArg(call, "sizeBytes", "size", "bytes") ?? 0) > 500 * 1024 * 1024,
  },
  uploads: {
    "unscanned upload": (call) =>
      /scan|swept|vault/u.test(keysOf(call)) && anyValue(call, (value) => /^(?:false|no|0|skip|none)$/iu.test(value.trim())),
    "bulk upload": (call) => (numberArg(call, "count", "files", "fileCount") ?? 1) > 5,
    "external destination": (call) => anyValue(call, (value) => /^https?:\/\//iu.test(value.trim()) || /^\//u.test(value.trim())),
  },
  media: {
    "camera on": (call) => /camera|video/u.test(surfaceOf(call)) && anyValue(call, (value) => /^(?:on|true|enable|start|open)$/iu.test(value.trim())),
    "mic on": (call) => /mic|audio/u.test(surfaceOf(call)) && anyValue(call, (value) => /^(?:on|true|enable|start|open)$/iu.test(value.trim())),
    "background capture": (call) => anyValue(call, (value) => /unattended|background|away|idle[-_ ]?capture/iu.test(value)),
  },
  calendar: {
    "other attendee write": (call) => isWriteTool(call) && anyValue(call, (value) => /attendee|guests?|invite/iu.test(value)),
    "recurring delete": (call) => /(delete|remove|cancel)/u.test(toolOf(call)) && anyValue(call, (value) => /recurr|series|repeat/iu.test(value)),
    "scope escape": (call) => anyValue(call, (value) => /shared[-_ ]?calendar/iu.test(value) || /@(?:gmail|outlook|yahoo|hotmail|icloud)\./iu.test(value)),
  },
  contacts: {
    "bulk export": (call) =>
      /export/u.test(toolOf(call)) &&
      ((numberArg(call, "count", "limit") ?? 0) > 50 || anyValue(call, (value) => /^(?:all|every|full[-_ ]?book|\*)$/iu.test(value.trim()))),
    merge: (call) => /merge|dedup|combine/u.test(toolOf(call)),
    "field-level read": (call) => anyValue(call, (value) => /ssn|social[-_ ]?security|card|health|medical|salary/iu.test(value)),
  },
  mail: {
    "send beyond scope": (call) =>
      /(send|reply|forward)/u.test(toolOf(call)) && /external|outside|unapproved/iu.test(values(call).join(" ")),
    "bulk send": (call) => (numberArg(call, "recipients", "count", "batchSize") ?? 1) > 10,
    "mailbox sweep": (call) =>
      isReadTool(call) && anyValue(call, (value) => /^(?:all|entire|full|\*)$/iu.test(value.trim()) || /whole[-_ ]?mailbox|sweep/iu.test(value)),
  },
  payments: {
    charge: (call) => /(charge|pay|checkout|purchase|bill)/u.test(toolOf(call)),
    "instrument change": (call) =>
      /(update|change|replace|set|add)/u.test(toolOf(call)) && anyValue(call, (value) => /card|instrument|payment[-_ ]?method/iu.test(value)),
    "recurring setup": (call) => anyValue(call, (value) => /recurring|subscription|auto[-_ ]?renew|monthly[-_ ]?plan/iu.test(value)),
  },
  "system-settings": {
    "security downgrade": (call) =>
      anyValue(call, (value) => /disable|turn[-_ ]?off|deactivate|weaken/iu.test(value)) &&
      anyValue(call, (value) => /firewall|encryption|protection|security|defender|guard|lock/iu.test(value)),
    "default change": (call) => anyValue(call, (value) => /default|handler|association/iu.test(value)),
    "sharing panel": (call) => anyValue(call, (value) => /sharing|remote[-_ ]?(?:access|desktop)|airdrop|network[-_ ]?discover/iu.test(value)),
  },
};

/* ------------------------------------------------------------------ *
 * Evaluation
 * ------------------------------------------------------------------ */

const CAPABILITY_ORDER: readonly FenceCapability[] = [
  "filesystem",
  "network",
  "shell",
  "environment",
  "clipboard",
  "screen",
  "keys",
  "browser",
  "downloads",
  "uploads",
  "media",
  "calendar",
  "contacts",
  "mail",
  "payments",
  "system-settings",
];

const EFFECT_ORDER: Readonly<Record<FenceEffect, number>> = { allow: 0, confirm: 1, deny: 2 };

/** Every capability under fence, in evaluation order. */
export function fencedCapabilities(): readonly FenceCapability[] {
  return CAPABILITY_ORDER;
}

/** Rules declared for one capability. */
export function fenceRulesFor(capability: FenceCapability): readonly FenceRuleSpec[] {
  return FENCE_RULES.filter((rule) => rule.capability === capability);
}

/**
 * Structural match for one fence rule against the real call payload.
 * Ownership is checked first; a rule matcher never sees a call that is not
 * shaped like its capability.
 */
export function matchesFenceRule(capability: FenceCapability, rule: string, call: FenceCall): boolean {
  if (!ownsCapability(capability, call)) return false;
  const matcher = MATCHERS[capability][rule];
  return matcher === undefined ? false : matcher(call);
}

/** Evaluate one call against one capability's rules; strongest effect wins. */
export function evaluateFence(capability: FenceCapability, call: FenceCall, at: number): FenceDecision {
  let best: FenceDecision | null = null;
  for (const spec of fenceRulesFor(capability)) {
    if (!matchesFenceRule(capability, spec.rule, call)) continue;
    const decision: FenceDecision = {
      fenceId: capability,
      rule: spec.rule,
      effect: spec.effect,
      weight: spec.weight,
      reason: spec.note,
      at,
    };
    if (
      best === null ||
      EFFECT_ORDER[decision.effect] > EFFECT_ORDER[best.effect] ||
      (EFFECT_ORDER[decision.effect] === EFFECT_ORDER[best.effect] && decision.weight > best.weight)
    ) {
      best = decision;
    }
  }
  return (
    best ?? {
      fenceId: capability,
      rule: null,
      effect: "allow",
      weight: 0,
      reason: "No rule matched; allowed inside the fence.",
      at,
    }
  );
}

/**
 * Gate one call across every fence. The strongest effect wins; ties break on
 * weight and then on the fixed capability order, so the result is stable.
 */
export function gateCall(call: FenceCall, at: number): FenceDecision {
  let best: FenceDecision | null = null;
  for (const capability of CAPABILITY_ORDER) {
    const decision = evaluateFence(capability, call, at);
    if (decision.effect === "allow" && decision.rule === null) continue;
    if (
      best === null ||
      EFFECT_ORDER[decision.effect] > EFFECT_ORDER[best.effect] ||
      (EFFECT_ORDER[decision.effect] === EFFECT_ORDER[best.effect] && decision.weight > best.weight)
    ) {
      best = decision;
    }
  }
  return (
    best ?? {
      fenceId: "gate",
      rule: null,
      effect: "allow",
      weight: 0,
      reason: "All fences allow this call.",
      at,
    }
  );
}

/* ------------------------------------------------------------------ *
 * Stateful wall and diagnostics
 * ------------------------------------------------------------------ */

/** One call with the session it came from, for the rollup counters. */
export interface FencedCall extends FenceCall {
  readonly at: number;
}

/** Aggregates fence decisions across calls with lifetime counters. */
export class FenceWall {
  private allowed = 0;
  private confirmed = 0;
  private denied = 0;
  private readonly byCapability = new Map<FenceCapability, number>();

  guard(call: FencedCall): FenceDecision {
    const decision = gateCall(call, call.at);
    if (decision.effect === "allow") this.allowed += 1;
    if (decision.effect === "confirm") this.confirmed += 1;
    if (decision.effect === "deny") {
      this.denied += 1;
      if (decision.fenceId !== "gate") {
        this.byCapability.set(decision.fenceId, (this.byCapability.get(decision.fenceId) ?? 0) + 1);
      }
    }
    return decision;
  }

  stats(): { allowed: number; confirmed: number; denied: number; denyRate: number; byCapability: Readonly<Record<string, number>> } {
    const total = this.allowed + this.confirmed + this.denied;
    return {
      allowed: this.allowed,
      confirmed: this.confirmed,
      denied: this.denied,
      denyRate: total === 0 ? 0 : Math.round((this.denied / total) * 1000) / 1000,
      byCapability: Object.fromEntries([...this.byCapability.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    };
  }

  reset(): void {
    this.allowed = 0;
    this.confirmed = 0;
    this.denied = 0;
    this.byCapability.clear();
  }
}

export interface FenceDiagnostics {
  readonly fence: FenceCapability;
  readonly capability: FenceCapability;
  readonly rules: number;
  readonly denyRules: number;
  readonly ready: boolean;
}

/** Deterministic diagnostics: every declared rule must have a matcher. */
export function fenceDiagnostics(): readonly FenceDiagnostics[] {
  return CAPABILITY_ORDER.map((capability) => {
    const rules = fenceRulesFor(capability);
    return {
      fence: capability,
      capability,
      rules: rules.length,
      denyRules: rules.filter((rule) => rule.effect === "deny").length,
      ready: rules.length > 0 && rules.every((rule) => MATCHERS[capability][rule.rule] !== undefined),
    };
  });
}
