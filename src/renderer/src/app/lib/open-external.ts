import { toast } from "@/lib/orbit-toast";

/**
 * External-link handling for the Electron renderer.
 *
 * Main denies every `window.open` (Electron returns null), so anchors with
 * target="_blank" and `window.open(...)` calls silently did nothing — or
 * worse, read the null return backwards. All external links go through
 * the validated bridge door instead: main opens public https and plain
 * mailto: URLs in the system browser/mail client and reports whether it
 * actually opened the link.
 *
 * Outside Electron (plain browser dev), there is no bridge: clicks fall
 * through to normal anchor behaviour and OAuth uses window.open.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  if (!api || typeof api.openExternal !== "function") return false;
  try {
    return await api.openExternal(url);
  } catch {
    return false;
  }
}

/** True when the Electron bridge door exists (vs plain-browser fallback). */
export function hasExternalBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.selfimpulse?.openExternal === "function"
  );
}

/**
 * onClick for anchors: in Electron, prevent the (denied) default navigation
 * and open via the bridge, toasting honestly when main refuses the URL.
 * Without the bridge, let the default happen (browser dev still works).
 */
export function externalAnchorOnClick(
  event: { preventDefault: () => void },
  url: string,
): void {
  if (!hasExternalBridge()) return;
  event.preventDefault();
  void openExternalUrl(url).then((opened) => {
    if (!opened) {
      toast.error("Couldn't open that link", {
        description: url,
      });
    }
  });
}
