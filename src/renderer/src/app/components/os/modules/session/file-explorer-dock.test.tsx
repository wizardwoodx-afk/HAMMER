import { describe, expect, it } from "vitest";
import { imageDataUrl, imageMimeForName, isPreviewImage } from "./file-explorer-helpers";

describe("file-explorer-dock helpers", () => {
  it("maps image extensions to mime types", () => {
    expect(imageMimeForName("mascot.svg")).toBe("image/svg+xml");
    expect(imageMimeForName("shot.PNG")).toBe("image/png");
    expect(imageMimeForName("photo.jpg")).toBe("image/jpeg");
    expect(imageMimeForName("notes.md")).toBeUndefined();
    expect(imageMimeForName("archive")).toBeUndefined();
  });

  it("treats classified images and image extensions as previewable", () => {
    expect(isPreviewImage("a.png")).toBe(true);
    expect(isPreviewImage("a.svg")).toBe(true);
    expect(isPreviewImage("a.bin", "image")).toBe(true);
    expect(isPreviewImage("a.txt", "text")).toBe(false);
    expect(isPreviewImage("a.tsx", "code")).toBe(false);
  });

  it("builds data URLs from base64 bytes and from svg text", () => {
    expect(imageDataUrl("a.png", undefined, "QUJD")).toBe("data:image/png;base64,QUJD");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>hi</text></svg>';
    const url = imageDataUrl("a.svg", svg, undefined);
    expect(url?.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const decoded = decodeURIComponent(escape(atob((url ?? "").split(",")[1] ?? "")));
    expect(decoded).toBe(svg);
  });

  it("returns null when there is nothing to render", () => {
    expect(imageDataUrl("a.png")).toBeNull();
    expect(imageDataUrl("a.txt", "hello")).toBeNull();
  });
});
