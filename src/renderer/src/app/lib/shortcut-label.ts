import { currentPlatform } from "@/lib/keymap/keys";

/**
 * A shortcut as this computer writes it. The app stores shortcuts in Mac
 * symbols; on Windows and Linux those keys do not exist, so a person there
 * reads "Ctrl K" instead of a symbol their keyboard does not have.
 */
export function shortcutLabel(keys: string, platform = currentPlatform()): string {
  if (platform === "darwin") return keys;
  return keys
    .replace(/⌘/g, "Ctrl ")
    .replace(/⇧/g, "Shift ")
    .replace(/⌥/g, "Alt ")
    .replace(/[↵⏎]/g, "Enter")
    .replace(/ {2,}/g, " ")
    .trim();
}
