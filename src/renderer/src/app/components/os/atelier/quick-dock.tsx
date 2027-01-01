"use client";

/* ============================================================================
   ATELIER · QUICK DOCK (round seventeen)
   ----------------------------------------------------------------------------
   A glass dock of the four moves Home exists for: start a new chat, meet
   the agents, open the Desk, watch Live. Every button is a real action on
   the workspace store — nothing here is decoration — and each one leans
   toward the pointer (Magnetic) and lifts like a key on hover.

   The dock lives on personal Home under the presence strip: one quiet
   arrangement, now with its controls in arm's reach. It is a <nav>, so it
   announces itself as navigation, and the current module wears the fill.
   ========================================================================= */

import {
  Bot,
  Monitor,
  Radio,
  SquarePen,
  type LucideIcon,
} from "@/components/ui/icons";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { ModuleId } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { Magnetic } from "./motion";

interface DockItem {
  id: string;
  label: string;
  icon: LucideIcon;
  module?: ModuleId;
}

const ITEMS: DockItem[] = [
  { id: "new-chat", label: "New chat", icon: SquarePen },
  { id: "agents", label: "Agents", icon: Bot, module: "agents" },
  { id: "desk", label: "Desk", icon: Monitor, module: "desk" },
  { id: "live", label: "Live", icon: Radio, module: "live" },
];

export function QuickDock({ className }: { className?: string }) {
  const setModule = useSelfImpulse((s) => s.setModule);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);
  const activeModule = useSelfImpulse((s) => s.activeModule);

  return (
    <nav aria-label="Quick actions" className={cn("atelier-dock", className)}>
      {ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive = item.module != null && item.module === activeModule;
        return (
          <Magnetic key={item.id} strength={4}>
            <button
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                if (item.module) setModule(item.module);
                else requestNewSession();
              }}
              className={cn("atelier-dock-btn", isActive && "is-active")}
            >
              <Icon strokeWidth={1.7} aria-hidden />
              <span>{item.label}</span>
            </button>
          </Magnetic>
        );
      })}
    </nav>
  );
}

export default QuickDock;
