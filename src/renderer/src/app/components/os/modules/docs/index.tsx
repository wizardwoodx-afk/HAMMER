"use client";

/* ============================================================================
   DOCS — Module root
   ----------------------------------------------------------------------------
   The company handbook. The desktop backend exposes no handbook articles:
   the only knowledge surface it owns is the proposal queue (documents it
   distilled and is holding for a decision), rendered by KnowledgeProposals.
   The reader stays as an honest empty state instead of an invented
   library.
   ========================================================================= */

import { PageHeader } from "@/components/os/primitives";
import { KnowledgeProposals } from "./proposals";
import { StartHere, type Starter } from "@/components/os/start-here";

/* jobs worth giving an agent while this page is empty */
const STARTERS: Starter[] = [
  {
    title: "How we take an order",
    prompt: "Interview me about how we take an order, one question at a time, then write it up as a one-page guide.",
  },
  {
    title: "When a machine stops",
    prompt: "Write a one-page guide on what to do when a machine stops: who to call, what to check, what to write down.",
  },
  {
    title: "A new person's first week",
    prompt: "Write a first-week plan for someone new in [job]. Ask me what you need to know.",
  },
  {
    title: "Tidy up old notes",
    prompt: "Read the documents in [folder] and turn them into one clear guide. List anything that disagrees.",
  },
];

/* ——— the module ——— */

export function DocsModule() {
  return (
    /* @container retained: KnowledgeProposals queries pane width (@3xl)
       for its own layout, independent of the removed shelf. */
    <div className="@container flex h-full min-h-0 flex-col bg-background">
      {/* ——— the header — above both panes, always in view ——— */}
      <div className="shrink-0 px-4 pt-6 sm:px-6">
        <PageHeader
          title="Docs"
          subtitle="How things are done, written down for you and your agents."
        />
      </div>

      {/* ——— the backend's pending knowledge queue, when it has one ——— */}
      <KnowledgeProposals />

      {/* ——— one empty state, one pane. The shelf+reader split carried two
             copies of the same "nothing here" message; with no article
             source in the bridge contract there is only the reader to
             speak for the empty library. The shelf returns when articles
             can actually arrive. ——— */}
      <div className="flex min-h-0 flex-1 pt-4">
        <section
          aria-label="Article reader"
          className="scrollbar-minimal flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-4 sm:px-6"
        >
          <StartHere
            title="No handbook yet"
            description="How things are done here, written once so everyone does them the same way."
            starters={STARTERS}
          />
        </section>
      </div>
    </div>
  );
}

export default DocsModule;
