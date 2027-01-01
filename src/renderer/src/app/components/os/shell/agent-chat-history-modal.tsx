"use client";

/* ============================================================================
   AGENT CHAT HISTORY MODAL — floating Image 2-style pop-up
   ----------------------------------------------------------------------------
   Opens centered over the workspace when a user clicks any agent in the
   left sidebar: left rail shows the agent's real mascot avatar, search box,
   "+ New chat", and "Open agent page"; right pane scrolls that agent's full
   chat history so you can inspect and jump directly into any thread.
   ========================================================================= */

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, MessageSquare, Plus, Search, X } from "@/components/ui/icons";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";
import { timeAgo } from "@/components/os/primitives";
import { AgentAvatar } from "../modules/agents/agent-avatar";
import type { AgentRowModel } from "../modules/agents/agent-sidebar-row";

export interface AgentChatHistoryModalProps {
  agent: AgentRowModel;
  chats: readonly OsSessionSummary[];
  onClose: () => void;
  onPickChat: (chatId: string) => void;
  onNewChat: (agentId: string) => void;
  onOpenAgentPage: (agentId: string) => void;
}

export function AgentChatHistoryModal({
  agent,
  chats,
  onClose,
  onPickChat,
  onNewChat,
  onOpenAgentPage,
}: AgentChatHistoryModalProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (!q) return sorted;
    return sorted.filter((chat) => (chat.title || "New chat").toLowerCase().includes(q));
  }, [chats, query]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${agent.name} chat history`}
      className="fixed inset-0 z-[2147482000] flex items-center justify-center bg-black/35 p-4 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[min(560px,82vh)] w-[min(780px,94vw)] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#161618] text-[#f5f5f7] shadow-[0_24px_64px_rgba(0,0,0,0.55),0_2px_8px_rgba(0,0,0,0.35)]">
        {/* Left rail — elevated neutral graphite (matches Image 2) */}
        <aside className="flex w-[224px] shrink-0 flex-col gap-3 border-r border-white/[0.08] bg-[#1d1d20] p-4">
          <div className="flex items-center gap-2.5">
            <AgentAvatar
              size={36}
              shape={agent.shape}
              colour={agent.colour}
              face={agent.face}
              seed={agent.id}
              status={agent.presence === "idle" ? undefined : agent.presence}
              statusRingClassName="ring-[#1d1d20]"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold text-[#f5f5f7]">{agent.name}</div>
              <div className="truncate text-[11px] text-[#98989f]">
                {agent.subtitle || "Coworker"}
              </div>
            </div>
          </div>

          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-[#98989f]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search chats…"
              autoFocus
              className="h-8 w-full rounded-lg border border-white/[0.08] bg-[#2a2a2e] pl-8 pr-2.5 text-[12px] text-[#f5f5f7] placeholder:text-[#8e8e93] outline-none transition-colors focus-visible:border-white/[0.24] focus-visible:ring-2 focus-visible:ring-white/[0.12]"
            />
          </label>

          <button
            type="button"
            onClick={() => {
              onNewChat(agent.id);
              onClose();
            }}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-[#f5f5f7] px-3 text-[12px] font-medium text-[#141416] transition-opacity hover:opacity-90"
          >
            <Plus className="size-3.5" strokeWidth={2} />
            New chat
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenAgentPage(agent.id);
              onClose();
            }}
            className="inline-flex h-8 w-full items-center justify-between rounded-lg border border-white/[0.10] bg-white/[0.04] px-2.5 text-[12px] font-medium text-[#e5e5e7] transition-colors hover:bg-white/[0.09]"
          >
            <span>Open agent page</span>
            <ArrowUpRight className="size-3.5 text-[#98989f]" />
          </button>

          <div className="mt-auto text-[11px] tabular-nums text-[#8e8e93]">
            {chats.length} {chats.length === 1 ? "conversation" : "conversations"}
          </div>
        </aside>

        {/* Right pane — calm neutral charcoal list (NOT pure black) */}
        <div className="flex min-w-0 flex-1 flex-col bg-[#161618]">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/[0.08] px-5">
            <h2 className="text-[14px] font-semibold text-[#f5f5f7]">Chat history</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close chat history"
              className="flex size-7 items-center justify-center rounded-md text-[#98989f] transition-colors hover:bg-white/[0.08] hover:text-[#f5f5f7]"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {filtered.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                <MessageSquare className="size-6 text-[#6e6e73]" />
                <p className="text-[13px] font-medium text-[#f5f5f7]">
                  {query.trim() ? "No matching chats" : `No chats with ${agent.name} yet`}
                </p>
                <p className="text-[12px] text-[#98989f]">
                  {query.trim() ? "Try another search term." : "Start a new conversation to see it here."}
                </p>
              </div>
            ) : (
              <ul className="space-y-1">
                {filtered.map((chat) => (
                  <li key={chat.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onPickChat(chat.id);
                        onClose();
                      }}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-white/[0.07]"
                    >
                      <MessageSquare className="size-4 shrink-0 text-[#98989f]" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#f5f5f7]">
                        {chat.title || "New chat"}
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-[#8e8e93]">
                        {timeAgo(chat.updatedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
