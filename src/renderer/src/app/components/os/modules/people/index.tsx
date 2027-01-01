"use client";

/* ============================================================================
   PEOPLE module — the company directory
   ----------------------------------------------------------------------------
   The humans behind the work. The desktop backend exposes no company
   directory: there is no people source in the bridge contract, so the module
   shows an honest empty state instead of an invented roster. The one real
   identity the app knows is the signed-in account, which lives in Settings.
   ========================================================================= */

import { PageBody, PageHeader } from "@/components/os/primitives";
import { StartHere, type Starter } from "@/components/os/start-here";

/* jobs worth giving an agent while this page is empty */
const STARTERS: Starter[] = [
  {
    title: "Make a contact list",
    prompt: "Make a list of my customers and suppliers from the files in [folder], with phone and email. Mark anything that looks out of date.",
  },
  {
    title: "Who can do what",
    prompt: "Ask me about each person on the team, then write a list of who can do which job and who can stand in for them.",
  },
];

export function PeopleModule() {
  return (
    <div className="scrollbar-minimal h-full overflow-y-auto">
      <PageBody className="max-w-6xl">
        <PageHeader
          title="People"
          subtitle="The people you work with, and what they are good at."
        />

        <StartHere
          title="No people directory yet"
          description="This page will list the people you work with. Until then, your agents can keep the list for you."
          starters={STARTERS}
        />
      </PageBody>
    </div>
  );
}

export default PeopleModule;
