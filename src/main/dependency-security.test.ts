/**
 * C003 — dependency security invariants.
 *
 * These assertions pin the two decisions that close the P1 dependency work:
 *
 *  1. `whatsapp-web.js` may not resolve `puppeteer` 24.x. Version 24 pulls the
 *     unpatched `extract-zip`, `basic-ftp`, `get-uri`, `proxy-agent`,
 *     `pac-proxy-agent` and `chromium-bidi`'s zod 3.x chain. Puppeteer 25 uses
 *     `@puppeteer/browsers` 3.x (no archive extraction) and chromium-bidi with
 *     zod 4.x, which removed every high-severity advisory in the chain.
 *  2. `camoufox-js` declares `glob` but never imports it, so its glob /
 *     minimatch advisories are not on a reachable code path.
 *
 * The lockfile, not the installed tree, is asserted so the invariant is
 * reviewable in a clean clone.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");
const readJson = <T>(path: string): T => JSON.parse(read(path)) as T;

interface Lock {
  packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
}

describe("WhatsApp / puppeteer chain (C003)", () => {
  const pkg = readJson<{
    overrides?: Record<string, unknown>;
  }>("package.json");
  const lock = readJson<Lock>("package-lock.json");

  it("overrides the puppeteer version whatsapp-web.js pins", () => {
    const whatsapp = pkg.overrides?.["whatsapp-web.js"] as
      | { puppeteer?: string }
      | undefined;
    expect(whatsapp?.puppeteer).toBe("25.17.0");
  });

  it("resolves puppeteer 25 and @puppeteer/browsers 3 in the lockfile", () => {
    expect(lock.packages["node_modules/puppeteer"]?.version).toMatch(/^25\./);
    expect(lock.packages["node_modules/@puppeteer/browsers"]?.version).toMatch(
      /^3\./,
    );
    expect(lock.packages["node_modules/chromium-bidi"]?.version).toMatch(/^157\./);
  });

  it("does not install the vulnerable high-severity chain", () => {
    for (const name of [
      "extract-zip",
      "basic-ftp",
      "get-uri",
      "pac-proxy-agent",
      "proxy-agent",
    ]) {
      expect(
        lock.packages[`node_modules/${name}`],
        `${name} must not be installed`,
      ).toBeUndefined();
    }
    // chromium-bidi 157 uses zod 4.x; a nested zod 3.x would be the vulnerable
    // copy that GHSA-mrhx-c7xc-m3w5 describes.
    expect(
      lock.packages["node_modules/chromium-bidi/node_modules/zod"],
    ).toBeUndefined();
    expect(lock.packages["node_modules/zod"]?.version).toMatch(/^4\./);
  });
});

describe("WhatsApp SDK import boundary (C003)", () => {
  const source = read("src/main/backend/gateway/channels/whatsapp/index.ts");

  it("does not statically import the SDK", () => {
    expect(source).not.toMatch(
      /^import\s+(?!type\b)[^;]*from\s+["']whatsapp-web\.js["']/m,
    );
    expect(source).toMatch(/import type \{[^}]*\} from "whatsapp-web\.js"/);
  });

  it("imports the SDK dynamically inside connect()", () => {
    expect(source).toMatch(/await import\("whatsapp-web\.js"\)/);
  });
});

describe("Camoufox glob reachability (C003 residual)", () => {
  it("does not import glob anywhere in its shipped dist", () => {
    const dist = join(process.cwd(), "node_modules/camoufox-js/dist");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(?:js|cjs|mjs)$/.test(entry.name)) files.push(path);
      }
    };
    walk(dist);

    const importers = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return /(?:require\(\s*|from\s*|import\(\s*)["']glob(?:\/[^"']*)?["']/.test(
        text,
      );
    });
    expect(importers).toEqual([]);
  });
});