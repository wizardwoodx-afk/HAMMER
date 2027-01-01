/**
 * Platform-aware key labels. The app runs on macOS and Windows; a Mac chord
 * glyph shown beside Windows window buttons is simply wrong. Rendering the
 * right label in one place keeps every shortcut reading the same way.
 */

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  return /mac/i.test(platform ?? navigator.platform ?? navigator.userAgent ?? "");
}

/** Turn a chord using the Mac glyphs into the label for this platform. */
export function keyLabel(chord: string): string {
  if (isMacPlatform()) return chord;
  return chord.replace(/⌘/g, "Ctrl ").replace(/⇧/g, "Shift ").trim();
}
