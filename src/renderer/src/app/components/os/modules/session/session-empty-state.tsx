"use client";

import { memo } from "react";
import { motion } from "framer-motion";
import { IdlePresence } from "@/components/os/primitives";
import { EASE_SMOOTH } from "@/components/transitions";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { AgentFace } from "./agent-face";

/* ============================================================================
   SESSION MODULE — the zero-turn empty state
   ----------------------------------------------------------------------------
   What a brand-new session looks like before its first word: the agent's
   face and its name. Deliberately calm: no illustrations, no gradient
   washes, no example cards — the same paper and one avatar.

   The avatar is not a portrait — it is a PRESENCE: wrapped in the
   keep-alive layer (IdlePresence), it breathes on the ambient beat while
   it waits, so the empty state reads as a live room, not a paused one.
   ========================================================================= */

export interface SessionEmptyStateProps {
  /** the agent that will answer first */
  agent: OsAgent;
}

export const SessionEmptyState = memo(function SessionEmptyState({
  agent,
}: SessionEmptyStateProps) {
  return (
    <div className="flex animate-module-enter flex-col items-center py-10 sm:py-14">
      <motion.div
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.45, ease: EASE_SMOOTH }}
      >
        <IdlePresence seed={`session-empty:${agent.id}`} className="rounded-[var(--shape-control)]">
          <AgentFace agent={agent} size={64} />
        </IdlePresence>
      </motion.div>

      <motion.h2
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.05, ease: EASE_SMOOTH }}
        className="mt-4 text-[length:var(--t-18)] font-medium tracking-tight text-foreground"
      >
        {agent.name?.trim() || agent.title?.trim() || "SelfImpulse"}
      </motion.h2>
      <motion.p
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.1, ease: EASE_SMOOTH }}
        className="mt-1 text-center text-[length:var(--t-13)] leading-relaxed text-muted-foreground"
      >
        {agent.title?.trim() ? `${agent.title.trim().replace(/\.$/, "")}. Ask anything.` : "Ask anything."}
      </motion.p>
    </div>
  );
});
