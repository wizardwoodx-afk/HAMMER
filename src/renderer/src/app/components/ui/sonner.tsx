"use client"

import { OrbitHost } from "@/components/os/shell/orbit"
import { IslandProvider } from "@/components/os/island-v2/IslandProvider"

/* ============================================================================
   ORBIT — the one floating surface (round eleven supersedes the toast law)
   ----------------------------------------------------------------------------
   Toasts are transient system feedback, not content: they live in ONE
   morphing pill at the top center of the window — never a stack in a
   corner, never over the composer, never competing with the bottom dock.
   The pill rests invisible, fronts the newest note as a frosted card, and
   shrinks to a compact badge while board approvals wait. Older notes peek
   behind the front card; hovering the island pauses its clock and lists
   them. Escape dismisses the front note while focus is inside the island,
   Alt+T focuses its close key, and every note carries a real close button.
   Inline notices stay in the flow where the thing they describe lives; the
   bell's popover remains the durable center.

   This module keeps the historic path/name (`@/components/ui/sonner`,
   `Toaster`) so the app root mount never changes; the calls themselves now
   land in `@/lib/orbit-toast`, the sonner-shaped surface over the island.
   toast.dismiss() clears the island from anywhere, Escape clears the front
   note while focus is inside it.
   ========================================================================= */

const Toaster = () => (
  <IslandProvider>
    <OrbitHost />
  </IslandProvider>
)

export { Toaster }
