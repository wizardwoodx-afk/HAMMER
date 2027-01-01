import { useSelfImpulse } from "@/lib/stores/os-store";
import { useWindowStore } from "@/lib/stores/window-store";

/** Go to a chat, as one clean page. */
export function openChat(id: string): void {
  useWindowStore.getState().setWindowsMode(false);
  useSelfImpulse.getState().openSession(id);
}
