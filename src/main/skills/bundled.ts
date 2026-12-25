/**
 * SelfImpulse — the twelve first-party bundled skills.
 *
 * Real playbook content, shipped as TypeScript-exported Markdown
 * strings: every entry follows the skill package format (frontmatter
 * with name/version/title/purpose/tools/rings; body with Purpose,
 * When to use, Steps, Guardrails, Verification), every entry has at
 * least seven parseable steps, and every entry validates against the
 * manifest field rules. On first boot `createSkillsServices` signs
 * the canonical manifests with a locally generated first-boot key
 * and installs all of them; the bundle is also the reference corpus
 * for what a good skill looks like when the Do→Learn→Improve loop
 * drafts new ones.
 *
 * The catalog covers the recurring operational work a SelfImpulse
 * agent is expected to do: inbox triage, meeting preparation,
 * competitive monitoring, release notes, incident triage, data
 * lifecycle hygiene, weekly digests, customer follow-ups, repository
 * hygiene, changelog auditing, calendar defense, and spend review.
 *
 * Public surface: `BUNDLED_SKILLS`, and one named export per skill.
 */

/**
 * The bundled catalog. One entry per skill: the package `name` and the
 * full Markdown document.
 */
export interface BundledSkill {
  /** Kebab-case package name (matches the frontmatter). */
  name: string
  /** The complete signed-at-boot Markdown package. */
  markdown: string
}

/** 1 — inbox-zero-triage */
export const INBOX_ZERO_TRIAGE = `---
name: inbox-zero-triage
version: 1.0.0
title: Inbox Zero Triage
purpose: "Triage an entire inbox down to zero with deterministic rules: label, delegate, schedule or archive every message so nothing unread survives the pass."
tools: mail.search, mail.read, mail.label, mail.draft, calendar.create
rings: ring1, ring2
---

# Purpose

Process a backlog of unread email in a single disciplined pass. The skill
never "sort of" handles mail: every message leaves the triage in exactly
one of four states — acted on now, delegated with a tracked owner,
scheduled with a calendar slot, or archived as noise. The pass ends with
zero unread messages and a written summary of what was deferred and why.

# When to use

- The inbox has more unread messages than can be read in the next ten
  minutes, or triage was not run in the last 24 hours.
- The user asks for "inbox zero", "clear my inbox", or a morning triage.
- Do NOT use for sending new outbound campaigns — this skill only
  processes what already arrived.

# Steps

- [ ] Step 1: count the unread backlog with mail.search (unread, any folder) and record the number as the starting baseline.
- [ ] Step 2: batch-read the oldest 25 unread messages with mail.read and classify each into act / delegate / schedule / archive using the rules below.
- [ ] Step 3: for every act item under two minutes, draft the reply now with mail.draft and mark it done.
- [ ] Step 4: for every delegate item, draft a hand-off note with the owner name and the deadline, then move the thread to the delegated label.
- [ ] Step 5: for every schedule item, create a calendar.create slot of at least 25 minutes with the thread linked in the description.
- [ ] Step 6: archive every noise item (newsletters, automated alerts already covered by other monitors) with mail.label archive.
- [ ] Step 7: repeat the batch loop until mail.search reports zero unread messages.
- [ ] Step 8: write the closing summary: counts per bucket, deferred items with owners and dates, and anything that needs the user's decision.

# Guardrails

- Never mark a message read without first classifying it — unread means untriaged.
- Never delete a message; archiving is the only removal path and it stays searchable.
- If a thread looks like a legal, HR, or security escalation, stop and surface it to the user immediately instead of delegating.
- Cap the pass at 90 minutes of work; if the backlog remains, schedule a follow-up triage instead of pushing through fatigue.
- Drafts are never sent automatically — mail.draft only; the user or a higher-ring skill sends.

# Verification

- mail.search with the unread filter returns exactly zero messages at the end.
- Every delegated thread carries an owner name and a deadline in its label note.
- Every scheduled item has a calendar slot with the thread reference.
- The closing summary counts match the starting baseline (acted + delegated + scheduled + archived = baseline).
`

/** 2 — meeting-prep-brief */
export const MEETING_PREP_BRIEF = `---
name: meeting-prep-brief
version: 1.0.0
title: Meeting Prep Brief
purpose: "Build a one-page pre-meeting brief from the calendar entry, attendee history, related notes, and open threads, so no meeting starts cold."
tools: calendar.read, notes.search, mail.search, people.lookup
rings: ring1
---

# Purpose

Produce a compact, factual brief before a scheduled meeting: who is
attending and what they own, the last interactions with each attendee,
open commitments from earlier threads, and the agenda items the
calendar entry declares. The brief is written, not improvised — every
claim in it traces to a retrieved note, mail thread, or calendar field.

# When to use

- Between 60 and 10 minutes before any meeting with two or more
  attendees that the user is expected to join.
- On demand when the user asks "prep me for the 3pm" or equivalent.
- Do NOT use for cancelled meetings or meetings the user has declined.

# Steps

- [ ] Step 1: read the target calendar entry with calendar.read and extract title, time, attendees, and the description.
- [ ] Step 2: for each external attendee, run people.lookup to get role, team, and the relationship context.
- [ ] Step 3: for each attendee, run mail.search for the most recent three threads involving them.
- [ ] Step 4: run notes.search with the meeting title and attendee names to surface prior notes and decisions.
- [ ] Step 5: collect every open action item that references an attendee or the meeting topic.
- [ ] Step 6: assemble the brief: attendees and stakes, last-touch summary, open items with owners, agenda, and three suggested talking points.
- [ ] Step 7: deliver the brief at least ten minutes before start and file it in notes under the meeting tag.

# Guardrails

- The brief contains only retrieved facts; when something is unknown, write "unknown" rather than guessing.
- Never include personal-life speculation about attendees — professional context only.
- Skip preparation for meetings marked free or focus time on the calendar.
- Keep the brief under 400 words; depth belongs in the linked threads, not the brief.

# Verification

- Every attendee in the calendar entry appears in the brief with at least one retrieved fact or an explicit unknown.
- All open action items referencing an attendee are listed with their owner.
- The brief was filed to notes and the meeting tag resolves to it.
`

/** 3 — competitor-watch */
export const COMPETITOR_WATCH = `---
name: competitor-watch
version: 1.0.0
title: Competitor Watch
purpose: "Run a scheduled sweep of tracked competitors' public channels, diff it against the last snapshot, and report only what actually changed since the previous pass."
tools: web.fetch, notes.search, notes.create, diff.text
rings: ring1
---

# Purpose

Keep a disciplined, diff-based watch over the public surface of a
tracked competitor list: changelogs, pricing pages, blogs, and job
boards. Each pass produces a delta report — what changed since the
last snapshot — and updates the stored snapshot so the next pass has
a fresh baseline. No speculation, no filler: only observed changes
with source URLs and dates.

# When to use

- On the scheduled watch cadence (default: daily on weekdays).
- On demand when the user asks "what changed with our competitors".
- Do NOT use for deep one-off competitive research; that is a research
  task with human steering, not a monitoring pass.

# Steps

- [ ] Step 1: load the tracked competitor list and the last snapshot from notes.search with the competitor-watch tag.
- [ ] Step 2: fetch each competitor's changelog page with web.fetch and store the normalized text.
- [ ] Step 3: fetch each competitor's pricing page and blog index with web.fetch.
- [ ] Step 4: run diff.text between each fetched page and its previous snapshot, keeping only non-empty diffs.
- [ ] Step 5: for every diff, classify it as release, pricing, hiring, or messaging based on the changed lines.
- [ ] Step 6: write the delta report to notes.create under the competitor-watch tag, including source URLs and fetch timestamps.
- [ ] Step 7: update the snapshot notes so the next pass diffs against today's state.

# Guardrails

- Only public pages are fetched; no authenticated scraping, no login-gated content.
- A fetch failure is reported as "unavailable this pass" — never silently skipped, never retried more than twice.
- No competitive conclusions in the report; changes are facts with sources, interpretation is the user's.
- Respect each site's robots directives; a disallowed page is marked blocked, not worked around.

# Verification

- Every tracked competitor appears in the report with either a classified change or an explicit no-change / unavailable status.
- Every reported change carries its source URL and fetch timestamp.
- The stored snapshot now matches what was fetched this pass, so a re-run immediately after reports no changes.
`

/** 4 — release-notes */
export const RELEASE_NOTES = `---
name: release-notes
version: 1.0.0
title: Release Notes Drafting
purpose: "Turn a merged-PR list between two git tags into user-facing release notes grouped by feature, fix, and housekeeping, each entry traceable to its PR."
tools: repo.log, repo.read, notes.create
rings: ring1
---

# Purpose

Draft honest release notes from what actually shipped: read the
merged pull requests between the previous release tag and the new
one, group them by user impact (features, fixes, housekeeping), and
write one line per PR in user language, each traceable to its PR
number. The draft is written for the people installing the release,
not for the engineers who wrote it.

# When to use

- After a release tag exists and the user asks for release notes, a
  changelog entry, or "what's in this version".
- Before publishing any versioned build.
- Do NOT use for untagged work-in-progress branches.

# Steps

- [ ] Step 1: read the two tags with repo.log and enumerate every merged PR between them, in merge order.
- [ ] Step 2: for each PR, read title, description, and touched areas with repo.read to understand the user-visible effect.
- [ ] Step 3: classify each PR into feature, fix, or housekeeping; drop pure refactors with no user-visible effect from the headline sections.
- [ ] Step 4: write one user-language line per retained PR, prefixing the PR number in parentheses.
- [ ] Step 5: assemble the notes: version header, highlights (at most three), then features, fixes, and housekeeping sections.
- [ ] Step 6: note the breaking changes section at the top when any PR touches public interfaces, quoting the migration step from its description.
- [ ] Step 7: save the draft with notes.create under the release tag and present it for review before any publishing.

# Guardrails

- Never invent a change: every line must carry a PR number that exists in the enumerated range.
- Never publish; the draft is saved and reviewed, publishing is a human action.
- Security-relevant fixes are described without exploit detail — "hardens X" not the vulnerability mechanics.
- If the tag range is empty, say so explicitly instead of padding with unrelated PRs.

# Verification

- Every PR in the tag range appears either in a section or in the explicitly listed no-user-impact remainder.
- Every retained line carries its PR number.
- The draft is filed under the release tag and reads as user-facing prose, not commit messages.
`

/** 5 — incident-triage */
export const INCIDENT_TRIAGE = `---
name: incident-triage
version: 1.0.0
title: Incident Triage
purpose: "Take a fresh alert through severity classification, blast-radius assessment, stakeholder identification, and a first mitigation proposal within the first minutes of an incident."
tools: alerts.fetch, metrics.query, repo.read, chat.post, calendar.hold
rings: ring1, ring2
---

# Purpose

Structure the first ten minutes of an incident: establish severity
from signals, bound the blast radius with metrics, identify the
on-call owners and stakeholders, open the incident channel with a
written timeline, and propose the first mitigation — all before
improvisation takes over.

# When to use

- When a page or critical alert fires and no incident channel exists
  yet, or the existing one has no written timeline.
- When the user reports a live production symptom (errors, latency,
  data loss suspicion).
- Do NOT use for scheduled maintenance or known-flapping alerts.

# Steps

- [ ] Step 1: fetch the triggering alert with alerts.fetch and write the incident title, time, and raw signal into the timeline.
- [ ] Step 2: query the affected service's error rate and latency for the last hour with metrics.query to confirm impact and trend.
- [ ] Step 3: classify severity (SEV1 through SEV3) from user impact: data loss or full outage is SEV1, partial degradation SEV2, cosmetic or internal-only SEV3.
- [ ] Step 4: read the owning service's runbook and recent deploys with repo.read to find the most recent change near the onset time.
- [ ] Step 5: identify on-call and stakeholders, then post the structured summary to the incident channel with chat.post.
- [ ] Step 6: propose the first mitigation from the runbook (rollback, feature flag, or scale-out) and record it as a proposal awaiting ack.
- [ ] Step 7: create a remediation hold on the calendar with calendar.hold for the post-incident review slot.

# Guardrails

- Never execute a mitigation that mutates production without an explicit human ack — this skill proposes, it does not apply.
- Never speculate about root cause in the channel; the timeline records observations, hypotheses are labeled as such.
- Severity can be raised at any time but only lowered after the incident commander confirms.
- Every timeline entry is timestamped; backfilling without a marker is forbidden.

# Verification

- The incident channel has a timeline whose first entry is the alert and whose entries are all timestamped.
- Severity is stated with the evidence that justified it.
- A first mitigation proposal exists, references the runbook, and is awaiting ack.
- The post-incident review hold is on the calendar.
`

/** 6 — data-export-cleanup */
export const DATA_EXPORT_CLEANUP = `---
name: data-export-cleanup
version: 1.0.0
title: Data Export Cleanup
purpose: "Audit exported data directories for stale artifacts, produce a categorized deletion proposal with sizes and ages, and execute only the approved deletions."
tools: fs.list, fs.stat, notes.create, fs.delete
rings: ring1, ring2
---

# Purpose

Export directories grow without limit. This skill audits them:
inventory every artifact, categorize by age and type, propose what can
go, get the deletion list approved, and then execute exactly the
approved list — with a written record of what was removed.

# When to use

- On the monthly cleanup cadence, or when the export directory passes
  its size threshold.
- On demand when the user asks for a storage cleanup.
- Do NOT use on directories under legal hold or active audit.

# Steps

- [ ] Step 1: inventory the export directory recursively with fs.list and fs.stat, recording name, size, and mtime for every artifact.
- [ ] Step 2: categorize each artifact by type (csv, zip, log, other) and by age bucket (under 7 days, 7-30, 30-90, over 90).
- [ ] Step 3: mark artifacts touched in the last 7 days as protected — never proposed for deletion.
- [ ] Step 4: build the deletion proposal: every unprotected artifact older than 90 days, plus zip artifacts older than 30 days, with sizes and total reclaimed estimate.
- [ ] Step 5: write the proposal to notes.create under the cleanup tag and present it for approval with the total size at stake.
- [ ] Step 6: after explicit approval, delete exactly the approved paths with fs.delete, one at a time, verifying each removal.
- [ ] Step 7: record the executed deletions and the reclaimed size in the cleanup note, closing the audit trail.

# Guardrails

- Never delete before an explicit, item-level approval; the proposal is not consent.
- Protected artifacts (age under 7 days, or referenced by a legal hold) are never proposed.
- fs.delete runs only on paths that appeared in the approved list — no glob expansion at execution time.
- A failed deletion stops the pass and reports; it does not skip silently.

# Verification

- Every artifact in the directory at audit time appears in the proposal or in the protected list.
- The executed deletion list matches the approved list exactly.
- The post-cleanup inventory contains none of the deleted paths.
- The cleanup note records proposal, approval, execution, and reclaimed size.
`

/** 7 — weekly-status-digest */
export const WEEKLY_STATUS_DIGEST = `---
name: weekly-status-digest
version: 1.0.0
title: Weekly Status Digest
purpose: "Compile the week's shipped work, open threads, and next-week focus from activity sources into a one-screen digest every Friday."
tools: repo.log, tasks.query, mail.search, notes.create
rings: ring1
---

# Purpose

Write the weekly status digest from evidence: merged PRs, closed and
opened tasks, key mail threads, and the previous week's commitments.
The digest answers three questions in one screen: what shipped, what
is still open, and what is next week's focus. Every line traces to a
source the reader can open.

# When to use

- Friday afternoon on the weekly cadence, or Monday morning when the
  user asks for the weekly recap.
- On demand ("catch me up on the week").
- Do NOT use mid-week; a partial-week digest is misleading.

# Steps

- [ ] Step 1: enumerate merged PRs and closed tasks for the last seven days with repo.log and tasks.query.
- [ ] Step 2: enumerate newly opened tasks and blockers added this week with tasks.query.
- [ ] Step 3: read last week's digest from notes.search to extract its "next week" commitments.
- [ ] Step 4: run mail.search for threads from the team that had more than three messages this week (decision-dense threads).
- [ ] Step 5: reconcile: which of last week's commitments shipped, which slipped, and which were dropped with reason.
- [ ] Step 6: write the digest: shipped (with PR/task refs), open threads (with owners), slipped commitments (with reasons), and next week's focus (at most three items).
- [ ] Step 7: file the digest with notes.create under the weekly tag and present it for the user's adjustments.

# Guardrails

- Every shipped line carries a PR or task reference; no reference, no line.
- Slipped items must carry a reason sourced from the week's material, not invented.
- The digest never evaluates people — work items only.
- Cap the digest at one screen; anything longer moves to the appendix notes.

# Verification

- Each of last week's commitments appears as shipped, slipped, or dropped with a reason.
- Every line in "shipped" and "open threads" carries a source reference.
- The digest is filed under the weekly tag and is under one screen of text.
`

/** 8 — customer-followups */
export const CUSTOMER_FOLLOWUPS = `---
name: customer-followups
version: 1.0.0
title: Customer Follow-Ups
purpose: "Sweep customer conversations for promised follow-ups that are due, draft each owed reply with its context, and track them until sent."
tools: mail.search, notes.search, mail.draft, tasks.create
rings: ring1, ring2
---

# Purpose

Promises made to customers in mail threads are easy to lose. This
skill sweeps the last two weeks of customer conversations, extracts
every commitment with a date or an implied deadline, checks each one
against today, drafts the due replies with full thread context, and
creates tracking tasks so nothing owed quietly disappears.

# When to use

- On the daily morning cadence, or when the user asks about follow-ups.
- Before any scheduled customer call, to make sure nothing owed is
  pending with that customer.
- Do NOT use on internal-only threads; the tag filter selects
  customer conversations.

# Steps

- [ ] Step 1: sweep the last 14 days of customer-tagged mail with mail.search, collecting threads with recent activity.
- [ ] Step 2: for each thread, extract commitments: phrases promising a reply, an artifact, or an update, with their stated dates.
- [ ] Step 3: check each commitment against today and mark it due (date passed or within 24h), upcoming, or delivered.
- [ ] Step 4: for each due commitment, load the thread context with mail.search and notes.search for the customer's history.
- [ ] Step 5: draft the follow-up reply with mail.draft, leading with the promised item and linking the thread history.
- [ ] Step 6: create a tracking task per drafted reply with tasks.create, owner and due date set.
- [ ] Step 7: write the sweep summary: delivered, upcoming, and due counts, plus each draft's thread reference.

# Guardrails

- Drafts only — nothing is sent without the user's review.
- A commitment without a clear date defaults to due within two business days, and the draft says so.
- Never draft an apology that admits fault on the user's behalf; state facts and next steps only.
- Threads marked escalated to legal or executive are listed but not drafted.

# Verification

- Every extracted commitment is classified due / upcoming / delivered.
- Every due commitment has a drafted reply with its thread linked.
- Every draft has a tracking task with owner and due date.
- The sweep summary counts match the classifications.
`

/** 9 — repo-hygiene */
export const REPO_HYGIENE = `---
name: repo-hygiene
version: 1.0.0
title: Repository Hygiene
purpose: "Audit a repository for stale branches, unmerged drafts, untracked files, and outdated dependencies, then produce a prioritized cleanup plan with exact commands."
tools: repo.log, repo.read, fs.list, notes.create
rings: ring1
---

# Purpose

Repositories rot quietly. This skill walks one repository through the
hygiene checklist: branches older than the merge window, pull
requests past review age, untracked files that survived weeks,
dependency updates past their safe window — and produces a cleanup
plan with exact commands, ordered by risk, that a human reviews
before anything runs.

# When to use

- On the weekly hygiene cadence per active repository.
- On demand when the user asks "is this repo healthy".
- Do NOT use mid-release: run it when the release train is not in the station.

# Steps

- [ ] Step 1: enumerate branches with repo.log and flag every branch with no commits in the last 30 days.
- [ ] Step 2: enumerate open pull requests and flag every one older than 14 days without review activity.
- [ ] Step 3: walk the working tree with fs.list and flag untracked files older than 7 days.
- [ ] Step 4: read the manifest files with repo.read and list dependencies more than two minor versions behind.
- [ ] Step 5: check branch protection and required checks config with repo.read, flagging missing protections on the main branch.
- [ ] Step 6: assemble the cleanup plan ordered by risk: deletions (branches, untracked files), then merges (stale PRs with owners), then dependency bumps grouped by major/minor.
- [ ] Step 7: file the plan with notes.create under the repo-hygiene tag with the exact commands per item, and present it for approval.

# Guardrails

- This skill never executes the cleanup; it produces a plan for human approval.
- A branch with an open PR or recent review activity is never proposed for deletion.
- Dependency majors are proposed one at a time with migration notes from their changelogs, never bundled.
- Untracked files that look like local credentials are flagged for secure deletion, not listed with contents.

# Verification

- Every branch, PR, untracked file, and outdated dependency appears in the plan or in the explicit keep list.
- Every plan item carries its exact command.
- The plan is ordered by risk and filed under the repo-hygiene tag.
`

/** 10 — changelog-audit */
export const CHANGELOG_AUDIT = `---
name: changelog-audit
version: 1.0.0
title: Changelog Audit
purpose: "Verify that the changelog is complete and truthful by diffing every tagged release against the merged PRs it should cover, then drafting the missing entries."
tools: repo.log, repo.read, notes.create
rings: ring1
---

# Purpose

Changelogs drift from reality. This skill reconstructs the truth from
git: for every tag pair in the changelog's coverage window, it lists
the merged PRs and checks that each one is represented — correctly
grouped, correctly worded, PR number intact. Missing or wrong entries
are drafted; the audit report records every discrepancy found.

# When to use

- After every release, before the changelog is published.
- On the monthly audit cadence, or on demand when the user doubts the
  changelog.
- Do NOT use on repositories with no tags — there is nothing to diff.

# Steps

- [ ] Step 1: enumerate all tags with repo.log and pair them chronologically into release ranges.
- [ ] Step 2: for each range, list the merged PRs with their titles and descriptions with repo.log.
- [ ] Step 3: read the current changelog with repo.read and parse it into per-version entry lists.
- [ ] Step 4: for each range, diff the PR set against the changelog entries: every PR must appear exactly once, under the right version.
- [ ] Step 5: classify discrepancies: missing PR, wrong version, wrong section (feature/fix), or wrong wording (does not match the PR's user-visible effect).
- [ ] Step 6: draft corrected entries for every discrepancy, in the changelog's own voice and format.
- [ ] Step 7: file the audit report with notes.create: per-version verdicts, the discrepancy list, and the drafted corrections.

# Guardrails

- The audit never edits the changelog directly; corrections are drafts in the report.
- A PR with no user-visible effect is expected to be absent — flag it in the audit note, not as a changelog error.
- Version numbers are taken from tags only, never from prose in the changelog.
- Wording judgments cite the PR description line they are based on.

# Verification

- Every tag range in the window has a verdict: clean or with a listed discrepancy set.
- Every discrepancy has a drafted correction in the changelog's format.
- The report's PR accounting closes: each merged PR is either in the changelog, drafted, or explicitly marked no-user-impact.
`

/** 11 — calendar-guard */
export const CALENDAR_GUARD = `---
name: calendar-guard
version: 1.0.0
title: Calendar Guard
purpose: "Defend the calendar against overload: audit the coming week for conflicts, missing focus blocks, meeting overload, and travel-impossible sequences, then propose concrete fixes."
tools: calendar.read, calendar.update, calendar.create, notes.create
rings: ring1, ring2
---

# Purpose

A calendar left unattended fills with conflicts, back-to-back
marathons, and impossible travel. This skill audits the coming seven
days: overlapping events, meetings without agendas, focus-time
erosion, and physically impossible sequences — then proposes exact
moves: which meetings to decline, which to shift, which agendas to
request, and where to re-establish focus blocks.

# When to use

- Sunday evening or Monday morning on the weekly cadence.
- On demand when the user asks "is my week sane" or reports calendar
  chaos.
- Do NOT use on shared team calendars the user does not own.

# Steps

- [ ] Step 1: read the coming seven days with calendar.read, collecting every event with attendees and locations.
- [ ] Step 2: detect hard conflicts — overlapping events where the user is a required attendee in both.
- [ ] Step 3: detect soft conflicts — back-to-back meetings with locations requiring travel time, or more than six hours of meetings in one day.
- [ ] Step 4: detect missing structure — days with zero focus blocks, or meetings lacking any agenda or description.
- [ ] Step 5: rank the findings by damage: hard conflicts first, then focus erosion, then agenda debt.
- [ ] Step 6: propose fixes per finding: decline, shorten, move with concrete alternative slots, or request an agenda from the organizer.
- [ ] Step 7: apply only pre-approved fix classes with calendar.update (decline uninvited optional events), create restored focus blocks with calendar.create, and file the audit with notes.create.

# Guardrails

- Never decline a meeting where the user is the organizer or the only required attendee — surface it instead.
- Only the explicitly pre-approved fix classes are auto-applied; everything else waits for approval.
- Travel-time estimates between distant locations are conservative (add buffer); a proposal may be wrong-but-cautious, never optimistic.
- Focus blocks are protected slots: creating them never displaces an accepted meeting.

# Verification

- Every hard conflict found is either fixed or surfaced with a reason it cannot be.
- The week's meeting hours and focus hours are reported before and after the pass.
- Every auto-applied change belongs to a pre-approved class.
- The audit is filed with all findings, fixes, and leftovers.
`

/** 12 — spend-review */
export const SPEND_REVIEW = `---
name: spend-review
version: 1.0.0
title: Spend Review
purpose: "Audit recurring and metered spending across subscriptions and usage lines, flag anomalies against the trailing baseline, and draft a savings plan with concrete cancel/downgrade actions."
tools: billing.read, metrics.query, notes.create, mail.draft
rings: ring1, ring2
---

# Purpose

Spend creeps. This skill reads the current billing period line by
line, compares each recurring line and each metered dimension against
its trailing three-month baseline, flags every anomaly above
threshold, and drafts a savings plan: cancel, downgrade, or
investigate — each action concrete, each number sourced from the
billing data.

# When to use

- On the monthly cadence a day after the billing period closes.
- On demand when the user asks about costs, or when a budget alert
  fires.
- Do NOT use for payroll or one-time capital items — recurring and
  metered spend only.

# Steps

- [ ] Step 1: read the closed period's line items with billing.read, capturing per-line amounts and metered quantities.
- [ ] Step 2: read the previous three periods' line items as the baseline, computing per-line median and range.
- [ ] Step 3: flag every recurring line that appeared for the first time this period, and every line discontinued last period.
- [ ] Step 4: flag every metered line whose quantity exceeds 1.5x its baseline median, pulling metrics.query to find what drove it.
- [ ] Step 5: flag every line whose unit price changed against the baseline.
- [ ] Step 6: draft the savings plan: for each flag, one of cancel (unused lines), downgrade (size vs. usage), or investigate (unexplained growth), with the monthly saving estimate.
- [ ] Step 7: file the audit with notes.create under the spend tag, and draft the vendor mails with mail.draft for the investigate items.

# Guardrails

- No cancellation is executed here — the plan and drafts are reviewed first.
- Usage-to-cost attribution uses only billing and metric data; inferences are labeled as such.
- Lines tied to production-critical infrastructure are never proposed for cancellation without a migration note.
- The savings estimates are monthly and computed from the flagged lines only — no invented totals.

# Verification

- Every line item this period appears in the audit: flagged or in the explicit clean list.
- Every flag carries its baseline numbers and its driver when known.
- The savings plan's estimates sum to the reported total, and every action is cancel / downgrade / investigate.
- Vendor drafts exist for every investigate item.
`

/** The full first-party catalog, in install order. */
export const BUNDLED_SKILLS: readonly BundledSkill[] = [
  { name: 'inbox-zero-triage', markdown: INBOX_ZERO_TRIAGE },
  { name: 'meeting-prep-brief', markdown: MEETING_PREP_BRIEF },
  { name: 'competitor-watch', markdown: COMPETITOR_WATCH },
  { name: 'release-notes', markdown: RELEASE_NOTES },
  { name: 'incident-triage', markdown: INCIDENT_TRIAGE },
  { name: 'data-export-cleanup', markdown: DATA_EXPORT_CLEANUP },
  { name: 'weekly-status-digest', markdown: WEEKLY_STATUS_DIGEST },
  { name: 'customer-followups', markdown: CUSTOMER_FOLLOWUPS },
  { name: 'repo-hygiene', markdown: REPO_HYGIENE },
  { name: 'changelog-audit', markdown: CHANGELOG_AUDIT },
  { name: 'calendar-guard', markdown: CALENDAR_GUARD },
  { name: 'spend-review', markdown: SPEND_REVIEW }
]
