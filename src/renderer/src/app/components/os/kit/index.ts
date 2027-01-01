/**
 * The component kit (round twenty-eight) — one import line for the whole set:
 *
 *   import { DataTable, ChatContainer, GanttChart } from "@/components/os/kit";
 *
 * Prefer the per-domain files (`./forms`, `./navigation`, `./data`, `./chat`,
 * `./coding`, `./collab`, `./media`, `./feedback`, `./settings`, `./charts`)
 * when you want a narrower import; this barrel is convenience only.
 */

export * from "./forms";
export * from "./navigation";
export * from "./data";
export * from "./chat";
export * from "./coding";
export * from "./collab";
export * from "./media";
export * from "./feedback";
export * from "./settings";
export * from "./charts";
// media.tsx re-exports PDFPreview from coding.tsx; pin it here so the
// barrel surface stays unambiguous.
export { PDFPreview } from "./coding";
