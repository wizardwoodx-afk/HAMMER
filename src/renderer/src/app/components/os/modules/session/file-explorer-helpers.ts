/* Pure helpers for the file explorer dock — split out so tests can import
   them without pulling the dock's component/bridge dependency chain. */

const IMAGE_MIME: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
};

/** MIME type when the file name marks a previewable image, else undefined. */
export function imageMimeForName(name: string): string | undefined {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return IMAGE_MIME[ext];
}

/** Images render as images (zoomable); svg often arrives as classified
 *  image but is read back as UTF-8 text — extension check covers it. */
export function isPreviewImage(name: string, fileKind?: string): boolean {
  return fileKind === "image" || imageMimeForName(name) !== undefined;
}

/** Data URL for the preview pane from whichever form the reader returned. */
export function imageDataUrl(name: string, content?: string, base64?: string): string | null {
  const mime = imageMimeForName(name) ?? "image/png";
  if (base64) return `data:${mime};base64,${base64}`;
  if (content && mime === "image/svg+xml") {
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(content)))}`;
  }
  return null;
}
