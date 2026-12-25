/**
 * CSP builder: composes the Content-Security-Policy for the renderer from
 * explicit allowlists — no wildcard hosts, no unsafe-eval ever. The
 * desktop main process uses this single source of truth.
 */

export interface CspOptions {
  readonly allowInlineStyles: boolean;
  readonly allowDataImages: boolean;
  readonly allowedConnectHosts: readonly string[];
  readonly allowedFontHosts: readonly string[];
  readonly reportOnly: boolean;
}

export const DEFAULT_CSP_OPTIONS: CspOptions = {
  allowInlineStyles: true, // React inline style props require it; no remote styles ever
  allowDataImages: true,   // font data URIs and inline SVG
  allowedConnectHosts: [], // local-only by default
  allowedFontHosts: [],
  reportOnly: false,
}

const BANNED_DIRECTIVE_VALUES = new Set(["*", "http:", "https:", "unsafe-eval", "data:"]);

function sanitizeToken(token: string): string | null {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (BANNED_DIRECTIVE_VALUES.has(trimmed)) {
    return null;
  }
  // Only scheme-relative https hosts and explicit schemes survive.
  if (/^https?:\/\/[a-z0-9.-]+$/iu.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?$/iu.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function sourceList(sources: readonly string[], extra: readonly string[] = []): string {
  const tokens = [...sources.map(sanitizeToken), ...extra].filter((token) => token !== null) as string[];
  return tokens.length > 0 ? tokens.join(" ") : "'none'";
}

export interface BuiltCsp {
  readonly header: string;
  readonly directives: Readonly<Record<string, string>>;
  readonly problems: readonly string[];
}

export function buildCsp(options: Partial<CspOptions> = {}): BuiltCsp {
  const opts = { ...DEFAULT_CSP_OPTIONS, ...options };
  const problems: string[] = [];
  const self = "'self' app://co-think";

  const styleSrc = [self, ...(opts.allowInlineStyles ? ["'unsafe-inline'"] : [])].join(" ");
  const imgSrc = [self, ...(opts.allowDataImages ? ["data:"] : [])].join(" ");
  const connectSrc = opts.allowedConnectHosts.length > 0 ? [self, ...opts.allowedConnectHosts.map(sanitizeToken).filter((token) => token !== null) as string[]].join(" ") : self;
  const fontSrc = opts.allowedFontHosts.length > 0 ? [self, ...opts.allowedFontHosts.map(sanitizeToken).filter((token) => token !== null) as string[]].join(" ") : `${self} data:`;

  if (opts.allowedConnectHosts.length > 0) {
    problems.push("connect-src includes remote hosts — network activity becomes observable from the renderer");
  }

  const directives: Record<string, string> = {
    "default-src": self,
    "script-src": self,
    "style-src": styleSrc,
    "font-src": fontSrc,
    "img-src": imgSrc,
    "connect-src": connectSrc,
    "form-action": "'none'",
    "frame-ancestors": "'none'",
    "object-src": "'none'",
    "base-uri": "'none'",
  };

  const header = Object.entries(directives)
    .map(([directive, value]) => `${directive} ${value}`)
    .join("; ");

  return { header: `${header}${opts.reportOnly ? "" : ""}`, directives, problems };
}

/**
 * Validate a URL that content wants to load; used by will-navigate guards.
 *
 * The comparison is on parsed scheme + host, never a string prefix: a prefix
 * check would accept `app://co-think.evil.com` for the origin
 * `app://co-think`. Credentials in the URL are refused, and anything that is
 * not the app origin (including file: and remote https) is denied.
 */
export function isAllowedNavigation(url: string, appOrigin: string): boolean {
  let target: URL
  let base: URL
  try {
    target = new URL(url)
    base = new URL(appOrigin)
  } catch {
    return false
  }
  if (target.protocol !== base.protocol) return false
  if (target.host !== base.host) return false
  if (target.username !== '' || target.password !== '') return false
  return true
}
