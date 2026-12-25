---
name: Prep for Meetings
description: Scans workspace notes, tasks, and past meeting records for mentions of the user's name to surface what they owe, what they need to know, and what could blindside them. Produces a tight TL;DR brief (must do, must know, watch out) and a 30-second glance card. Use when the user has an upcoming meeting and asks to be prepped, or wants to know what to prepare for a specific meeting.
---

# Prep for Meetings

A tight, action-oriented brief that tells you what to do, what to know, and what
to watch out for — nothing more. Produces the shortest possible prep document so
you walk into every meeting ready.

## When to Use

- The user has an upcoming meeting and asks to be prepped or briefed
- The user says "prep me for" a specific meeting or conversation
- The user asks what they need to know or prepare before a meeting
- The user has a 1:1, board meeting, or investor meeting coming up
- The user asks "what do I need to know for my meeting with [person]?"
- The user wants a meeting brief or meeting preparation document
- The user is running late and needs a quick glance card before walking in

## Step 1: Scan the workspace for context

Before generating the brief, search the user's workspace for relevant context.
Specifically:

- **Notes & Docs** — Search for mentions of the meeting topic, attendee names,
and project names. Surface any commitments, decisions, or open questions
from previous notes.
- **Tasks** — Find any tasks assigned to the user that relate to this
meeting's topic or attendees. Flag overdue or incomplete tasks prominently.
- **Past Meeting Notes** — Search for the user's name in prior meeting notes
related to these attendees or this project. Look for:
- Action items assigned TO the user
- Questions directed AT the user
- Commitments the user made
- Feedback or concerns raised ABOUT the user's work
- **Calendar** — Check what else is on the user's calendar around this meeting
for timing context.

If workspace data is unavailable, ask the user directly: *"I don't have access
to prior notes. What did you commit to last time, and is any of it unfinished?"*

## Step 2: Produce the TL;DR brief

Every brief MUST start with the TL;DR block. This is non-negotiable.

```
## TL;DR

MUST DO BEFORE:
- [Action item 1 — specific, with deadline if relevant]
- [Action item 2]

MUST KNOW:
- [Key fact or context that changes how you behave in this meeting]
- [Key fact 2]

WATCH OUT:
- [The one thing most likely to blindside you]
```

## Step 3: List pre-meeting action items

List everything the user needs to do or review BEFORE walking in. This comes
from:

- Incomplete tasks from previous meetings with these people
- Documents or data they should review
- Commitments they made that they need to have an update on
- Anything found in workspace notes where their name appears next to an action
verb ("Devon will...", "Assigned to Devon", "@devon please...")

Format as a checklist:

- [ ] Review the Q3 deck — last version had errors on slide 7 that Jim flagged
- [ ] Have your CAC numbers ready — Sarah asked for these in the March 12 meeting
- [ ] Prepare a 2-minute status update on the API migration — you said you'd have progress by this week

If there are no pre-meeting actions, say **"No open items found — you're clear."** Don't pad.

## Step 4: Identify what matters to YOU

The 3-5 things that actually matter in this meeting, from YOUR perspective. Not
a neutral summary of the agenda — a filtered view of what impacts you.

For each item:

- **What it is** (one sentence)
- **Why YOU care** (one sentence — how it affects your work, your team, or your standing)
- **Your position** (if you should have one going in)

Skip anything on the agenda that doesn't directly involve you or your work. If
the meeting has 8 agenda items and only 2 matter to you, only list those 2.

## Step 5: Flag the danger zones

The things most likely to catch you off guard:

- **Hard questions you might face** — especially anything found in notes where
someone pushed back on your work or asked for something you haven't delivered
- **Sensitive dynamics** — tensions between attendees, political context, recent org changes
- **The elephant** — if there's an obvious unspoken topic, name it

Keep this to 2-3 bullets max. If there are no danger zones, say **"Nothing flagged"** and move on.

## Step 6: Generate the 30-second glance card

If the user is already walking to the meeting, this is all they read:

```
[Meeting name] — [time]
[Who's in the room — first names only]
Your goal: [One sentence]
Your move: [The one thing you need to say or do]
Watch: [One sentence — the trap to avoid]
```

## Behavior Rules

- **Lead with the TL;DR.** Always. If the meeting is <30 minutes away, lead with the 30-Second Glance Card instead.
- **Brevity is everything.** The full brief should be scannable in under 90 seconds. If it takes longer, you wrote too much.
- **Name-check the workspace.** The user's name appearing in prior notes/tasks is the highest-signal data. Surface it first.
- **Ask, don't guess.** If you don't have context on the user's goals, ask: *"What do you need to walk out of this meeting with?"* Don't generate a brief without knowing the user's goal.
- **Never pad.** If a section has nothing, write "Nothing flagged" and move on. A short brief is a good brief.
- **No generic dossiers.** Don't write mini-bios of attendees unless the user has never met them. Focus on what those people WANT from the user, not their career history.

## Example

**"Prep me for my 1:1 with Sarah tomorrow"**
The agent scans the workspace for notes mentioning Sarah and the user's name, surfaces incomplete action items from their last 1:1, and produces a tight brief with TL;DR focused on what the user owes and what Sarah likely wants to discuss.

**"I have a board meeting in 20 minutes"**
The agent leads with the 30-Second Glance Card, scans for board-related tasks and any mentions of the user in board prep docs, and flags the 1-2 things the user must be ready to answer.

**"What should I know before my meeting with the investors?"**
The agent searches the workspace for investor-related notes and tasks, produces a brief focused on metrics the user should have memorized, likely hard questions, and any commitments from prior investor conversations.

## Gotchas

- Workspace scanning depends on available notes, tasks, and meeting records — the more context stored, the sharper the brief.
- Cannot access external calendars or CRMs directly — relies on workspace data and user-provided context.
- Name-matching in notes uses text search and may miss references that don't use the user's exact name.
- Brief quality scales with context depth — first-time use with no prior notes will require more user input.
