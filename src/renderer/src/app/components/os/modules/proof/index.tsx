"use client";

/* ============================================================================
   PROOF OF WORK - what was finished, and how anyone would know
   ----------------------------------------------------------------------------
   An agent saying it is done is not proof, so its words never move a seal
   here. A seal is filled only by something outside it: a check the app ran, a
   file that is really there, or the person who asked for the work.
   ========================================================================= */

import { PageTitle } from "@/components/os/primitives/page-title";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import type { ProofEntry, ProofSignoff, ProofStanding } from "@shared/desk";
import { ArrowLeft, Check, Plus, X } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PageBody, PageScroll, formatTime } from "@/components/os/primitives";
import { deskApi, onDesk, plain, useDeskFeed } from "@/lib/stores/desk-store";
import { isLive, type WorkRun } from "@/lib/work-record";
import { SidePanel, useSideHost } from "../../shell/side-panel";
import { Face, useCast, useCastRuns } from "../live/cast";
import { openChat } from "../live/open-chat";
import { Seal } from "./seal";
import { LedgerSection } from "./ledger";
import "./proof.css";

const WORD: Record<ProofStanding, string> = {
  kept: "Checked",
  missed: "Fell short",
  unsure: "Not certain",
  unchecked: "Not checked",
  broken: "Record damaged",
};

const MEANS: Record<ProofStanding, string> = {
  kept: "Every check of the finish line passed. The app ran them, not the agent.",
  missed: "A check failed, or the job stopped on an error.",
  unsure: "The app could not settle every check by itself. It needs your eyes.",
  unchecked: "No finish line was set, so there is only the agent's word for it.",
  broken: "The step log does not add up. Something in it was changed after it was written.",
};

type Filter = "all" | "look" | ProofStanding;

/** The ones that want a person: nothing settled them and nobody signed. */
const EMPTY_PROOF: ProofEntry[] = [];

function wantsEyes(entry: ProofEntry, signed: ProofSignoff | undefined): boolean {
  return !signed && entry.standing !== "kept" && entry.standing !== "unchecked";
}

export function ProofModule() {
  const { view } = useDeskFeed();
  const [entries, setEntries] = useState<ProofEntry[] | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState<string | null>(null);
  const [line, setLine] = useState<WorkRun | null>(null);
  const beside = useSideHost((state) => state.host);
  const { runs, who } = useCastRuns();
  const live = useMemo(() => runs.filter(isLive), [runs]);

  const load = useCallback(async () => {
    const api = deskApi();
    if (!api) {
      setEntries([]);
      setTrouble("Finished jobs are read in the desktop app.");
      return;
    }
    try {
      setEntries(await api.proof());
      setTrouble(null);
    } catch (error) {
      setEntries([]);
      setTrouble(plain(error));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, live.length]);

  const list = useMemo(() => entries ?? EMPTY_PROOF, [entries]);
  const counts = useMemo(() => {
    const found = { kept: 0, missed: 0, unsure: 0, unchecked: 0, broken: 0 } satisfies Record<ProofStanding, number>;
    for (const entry of list) found[entry.standing] += 1;
    return found;
  }, [list]);
  const look = useMemo(
    () => list.filter((entry) => wantsEyes(entry, view.signoffs[entry.taskId])).length,
    [list, view.signoffs],
  );
  const shown = useMemo(
    () =>
      list.filter((entry) =>
        filter === "all" ? true : filter === "look" ? wantsEyes(entry, view.signoffs[entry.taskId]) : entry.standing === filter,
      ),
    [list, filter, view.signoffs],
  );
  const days = useMemo(() => {
    const byDay = new Map<string, ProofEntry[]>();
    for (const entry of shown) {
      const day = new Date(entry.at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
      byDay.set(day, [...(byDay.get(day) ?? []), entry]);
    }
    return [...byDay];
  }, [shown]);
  const open = list.find((entry) => entry.taskId === picked) ?? null;

  const step = (by: number) => {
    const at = shown.findIndex((entry) => entry.taskId === picked);
    const next = shown[Math.max(0, Math.min(shown.length - 1, at + by))];
    if (next) setPicked(next.taskId);
  };

  const paper = open && (
    <Certificate key={open.taskId} entry={open} signed={view.signoffs[open.taskId]} onClose={() => setPicked(null)} onChanged={() => void load()} />
  );

  if (open && !beside) {
    return (
      <PageScroll>
        <PageBody className="max-w-2xl">
          <Button variant="ghost" size="sm" className="-ml-2 mb-2 text-muted-foreground" onClick={() => setPicked(null)}>
            <ArrowLeft className="size-4" strokeWidth={1.8} aria-hidden />
            All finished work
          </Button>
          {paper}
        </PageBody>
      </PageScroll>
    );
  }

  const chips: Array<[Filter, string, number]> = [
    ["all", "Everything", list.length],
    ["look", "For you to look at", look],
    ["kept", WORD.kept, counts.kept],
    ["missed", WORD.missed, counts.missed],
    ["unsure", WORD.unsure, counts.unsure],
    ["unchecked", WORD.unchecked, counts.unchecked],
    ["broken", WORD.broken, counts.broken],
  ];

  return (
    <PageScroll>
      <PageBody className="max-w-4xl pt-8">
        <header>
          <PageTitle className="si-headline font-serif text-[2.125rem] leading-[1.12] text-balance">
            {entries === null
              ? "Reading the finished work"
              : list.length === 0
                ? "Checked work"
                : look > 0
                  ? `${look} finished ${look === 1 ? "job needs" : "jobs need"} your eyes`
                  : counts.kept > 0
                    ? `${counts.kept} of ${list.length} jobs were checked`
                    : "Nothing has been checked yet"}
          </PageTitle>
          <p className="mt-2 max-w-[58ch] text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
            {trouble ??
              (list.length === 0
                ? "When an agent finishes a job it lands here with what the app could check for itself. Give a job a finish line and it is checked the moment it ends."
                : "A filled seal means something other than the agent confirmed the work. An empty one means you only have its word.")}
          </p>
        </header>

        {list.length > 0 && (
          <div className="si-ribbon" role="img" aria-label={`The last ${Math.min(72, list.length)} jobs: ${chips.slice(2).filter(([, , count]) => count > 0).map(([, word, count]) => `${count} ${word.toLowerCase()}`).join(", ")}`}>
            {list.slice(0, 72).reverse().map((entry) => (
              <i key={entry.taskId} data-standing={entry.standing} data-signed={view.signoffs[entry.taskId]?.verdict} data-on={entry.taskId === picked || undefined} />
            ))}
          </div>
        )}

        {live.length > 0 && (
          <section aria-label="Still running" className="mt-9">
            <h2 className="text-[length:var(--t-14)] font-medium text-foreground">Still running</h2>
            <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">Say now what finished looks like, and it is checked when the job ends.</p>
            <ul className="mt-2">
              {live.slice(0, 5).map((run) => (
                <li key={run.id} className="si-proof-live">
                  <Face person={who(run.agentId)} size={30} status="running" />
                  <span className="min-w-0 flex-1 truncate text-[length:var(--t-14)] text-foreground">{run.title}</span>
                  <Button size="sm" variant="outline" onClick={() => setLine(run)}>Set a finish line</Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {list.length > 0 && (
          <div role="group" aria-label="Which jobs" className="si-proof-filter scrollbar-minimal">
            {chips.filter(([id, , count]) => id === "all" || count > 0).map(([id, word, count]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {word}
                <span>{count}</span>
              </button>
            ))}
          </div>
        )}

        <div
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            step(event.key === "ArrowDown" ? 1 : -1);
            requestAnimationFrame(() => document.querySelector<HTMLElement>(".si-proof-row[aria-pressed='true']")?.focus());
          }}
        >
          {days.map(([day, group]) => (
            <section key={day} aria-label={day} className="mt-6">
              <h2 className="pb-1 text-[length:var(--t-12)] font-medium text-muted-foreground">{day}</h2>
              <ul>
                {group.map((entry) => {
                  const signed = view.signoffs[entry.taskId];
                  const passed = entry.checks.filter((check) => check.result === "pass").length;
                  return (
                    <li key={entry.taskId}>
                      <button type="button" className="si-proof-row" aria-pressed={picked === entry.taskId} onClick={() => setPicked(picked === entry.taskId ? null : entry.taskId)}>
                        <Seal standing={entry.standing} signed={signed?.verdict} size={34} />
                        <span className="min-w-0 flex-1">
                          <b>{entry.title}</b>
                          <span>
                            {who(entry.agentId ?? "").name}
                            {entry.checks.length > 0 && `, ${passed} of ${entry.checks.length} checks passed`}
                            {entry.checks.length === 0 && entry.files.length > 0 && `, ${entry.files.length} ${entry.files.length === 1 ? "file" : "files"}`}
                          </span>
                        </span>
                        <span className="si-proof-word" data-standing={entry.standing}>
                          {signed ? (signed.verdict === "accepted" ? "Accepted by you" : "Sent back") : WORD[entry.standing]}
                        </span>
                        <time dateTime={entry.at}>{formatTime(entry.at)}</time>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        <LedgerSection />
      </PageBody>

      {open && beside && (
        <SidePanel name="proof" label="What was checked" initial={420}>
          <div className="scrollbar-minimal h-full overflow-y-auto overscroll-contain p-5">{paper}</div>
        </SidePanel>
      )}
      {line && <FinishLine run={line} onClose={() => setLine(null)} />}
    </PageScroll>
  );
}

/* ----------------------------------------------------------- the paper --- */

const RESULT = { pass: "Passed", fail: "Failed", inconclusive: "Could not tell" } as const;

function Certificate({ entry, signed, onClose, onChanged }: { entry: ProofEntry; signed: ProofSignoff | undefined; onClose: () => void; onChanged: () => void }) {
  const { who } = useCast();
  const person = who(entry.agentId ?? "");
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const sign = async (verdict: "accepted" | "returned" | null, words?: string) => {
    setBusy(true);
    try {
      await onDesk((api) => api.signoff({ taskId: entry.taskId, verdict, ...(words ? { note: words } : {}) }));
      if (verdict === "returned" && words) {
        /* a returned job goes back to the one who did it, with the reason */
        void window.selfimpulse?.sendMessage?.({ taskId: entry.taskId, text: `This is not finished yet. ${words}` }).catch((error: unknown) => toast.error(plain(error)));
        toast(`Sent back to ${person.name}`, { action: { label: "Open", onClick: () => openChat(entry.taskId) } });
      }
      setReturning(false);
      onChanged();
    } catch (error) {
      toast.error(plain(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article aria-label={`What was checked in ${entry.title}`} className="si-paper">
      <div className="flex items-start gap-4">
        <Seal standing={entry.standing} signed={signed?.verdict} size={64} live />
        <div className="min-w-0 flex-1 pt-1">
          <p className="si-proof-word text-[length:var(--t-14)]!" data-standing={entry.standing}>{WORD[entry.standing]}</p>
          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{MEANS[entry.standing]}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="si-notice-close static!">
          <X className="size-4" strokeWidth={1.8} aria-hidden />
        </button>
      </div>

      <h2 className="mt-5 font-serif text-[1.375rem] leading-snug text-foreground text-balance [overflow-wrap:anywhere]">{entry.title}</h2>
      <p className="mt-2 flex items-center gap-2 text-[length:var(--t-12)] text-muted-foreground">
        <Face person={person} size={24} />
        <span>
          {person.name}, {new Date(entry.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
          {entry.steps > 0 && `, ${entry.steps} ${entry.steps === 1 ? "step" : "steps"}`}
        </span>
      </p>

      {entry.finish && (
        <section>
          <h3>The finish line</h3>
          <p className="text-[length:var(--t-14)] leading-relaxed text-foreground [overflow-wrap:anywhere]">{entry.finish}</p>
        </section>
      )}

      {entry.checks.length > 0 && (
        <section>
          <h3>What was checked</h3>
          <ul className="si-checks">
            {entry.checks.map((check, index) => (
              <li key={index} data-result={check.result}>
                <i aria-hidden>{check.result === "pass" ? <Check className="size-3" strokeWidth={3} /> : check.result === "fail" ? <X className="size-3" strokeWidth={3} /> : "?"}</i>
                <span className="min-w-0 flex-1">
                  <b>{check.what}</b>
                  <span>{RESULT[check.result]}{check.evidence ? `. ${check.evidence}` : ""}</span>
                  {check.hash && (
                    <details>
                      <summary>Fingerprint of what was checked</summary>
                      <code>{check.hash}</code>
                    </details>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {entry.files.length > 0 && (
        <section>
          <h3>What it left behind</h3>
          <ul className="space-y-1 text-[length:var(--t-13)] text-foreground">
            {entry.files.map((file) => <li key={file} className="[overflow-wrap:anywhere]">{file}</li>)}
          </ul>
        </section>
      )}

      {entry.said && (
        <section>
          <h3>What it told you</h3>
          <blockquote>{entry.said}</blockquote>
          <p className="mt-1.5 text-[length:var(--t-12)] text-muted-foreground">Its own words. They do not count towards the seal.</p>
        </section>
      )}

      <section>
        <h3>The step log</h3>
        <p className="text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
          {entry.journalOk === null
            ? "No sealed log was kept for this job."
            : entry.journalOk
              ? "Every step follows from the one before it, so nothing was changed, added or taken out since."
              : "The chain is broken. At least one step was changed after it was written."}
        </p>
      </section>

      <footer>
        {signed ? (
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 text-[length:var(--t-13)] text-foreground">
              {signed.verdict === "accepted" ? "You accepted this" : "You sent this back"} on {new Date(signed.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}.
              {signed.note && <span className="block text-muted-foreground">{signed.note}</span>}
            </p>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void sign(null)}>Undo</Button>
          </div>
        ) : returning ? (
          <form
            className="space-y-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (note.trim()) void sign("returned", note.trim());
            }}
          >
            <label className="block space-y-1.5">
              <span className="text-[length:var(--t-13)] font-medium text-foreground">What is missing?</span>
              <Textarea autoFocus rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} placeholder={`${person.name} starts again from this`} />
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setReturning(false)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={busy || !note.trim()}>Send back</Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={busy} onClick={() => void sign("accepted")}>Accept the work</Button>
            <Button variant="outline" disabled={busy} onClick={() => setReturning(true)}>Send it back</Button>
            <Button variant="ghost" className="text-muted-foreground" onClick={() => openChat(entry.taskId)}>Open the chat</Button>
          </div>
        )}
      </footer>
    </article>
  );
}

/* ----------------------------------------------------- the finish line --- */

interface Draft { what: string; file: string }

function FinishLine({ run, onClose }: { run: WorkRun; onClose: () => void }) {
  const [what, setWhat] = useState("");
  const [checks, setChecks] = useState<Draft[]>([{ what: "", file: "" }]);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (index: number, patch: Partial<Draft>) => setChecks((now) => now.map((draft, at) => (at === index ? { ...draft, ...patch } : draft)));

  const save = async () => {
    const api = deskApi();
    const real = checks.filter((draft) => draft.what.trim() || draft.file.trim());
    if (!api) return;
    if (!what.trim() || real.length === 0) {
      setTrouble("Say what finished looks like, and at least one thing to check.");
      return;
    }
    setSaving(true);
    try {
      await api.finishLine({
        taskId: run.id,
        what: what.trim(),
        checks: real.map((draft) =>
          draft.file.trim()
            ? { kind: "file" as const, file: draft.file.trim(), what: draft.what.trim() || `${draft.file.trim()} exists` }
            : { kind: "person" as const, what: draft.what.trim() },
        ),
      });
      toast("The finish line is set", { description: "It is checked when the job ends." });
      onClose();
    } catch (error) {
      setTrouble(plain(error));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogTitle>What does finished look like?</DialogTitle>
        <DialogDescription>{run.title}</DialogDescription>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Input autoFocus aria-label="What finished looks like" placeholder="The price list is updated for March" value={what} maxLength={200} onChange={(event) => setWhat(event.target.value)} />
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-[length:var(--t-13)] font-medium text-foreground">Check that</legend>
            {checks.map((draft, index) => (
              <div key={index} className="grid grid-cols-[1fr_38%_auto] gap-2">
                <Input aria-label={`Check ${index + 1}`} placeholder="All 40 products are in it" value={draft.what} onChange={(event) => set(index, { what: event.target.value })} />
                <Input aria-label={`File for check ${index + 1}`} placeholder="File, if there is one" value={draft.file} onChange={(event) => set(index, { file: event.target.value })} />
                <button type="button" aria-label={`Remove check ${index + 1}`} disabled={checks.length === 1} onClick={() => setChecks((now) => now.filter((_, at) => at !== index))} className="grid size-9 place-items-center rounded-lg text-muted-foreground hover:text-foreground disabled:opacity-30">
                  <X className="size-4" strokeWidth={1.8} aria-hidden />
                </button>
              </div>
            ))}
            <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">The app looks for the files itself. Everything else waits for you to say yes.</p>
            {checks.length < 8 && (
              <Button type="button" size="sm" variant="ghost" className="-ml-2 text-muted-foreground" onClick={() => setChecks((now) => [...now, { what: "", file: "" }])}>
                <Plus className="size-4" strokeWidth={1.8} aria-hidden />
                Another check
              </Button>
            )}
          </fieldset>
          {trouble && <p role="alert" className="text-[length:var(--t-12)] text-destructive">{trouble}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>Set it</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default ProofModule;
