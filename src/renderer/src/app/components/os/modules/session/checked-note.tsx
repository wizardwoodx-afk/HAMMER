"use client";

/* What the app itself can say about a finished reply, in a few words at the
   end of the line that carries the time. A reply that only talked says
   nothing. Pressing the words shows what was looked at, and leads to the job
   on the Checked work page. */

import type { TaskProof } from "@shared/types";
import { Check, X } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSelfImpulse } from "@/lib/stores/os-store";
import "./checked-note.css";

const times = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface CheckedWords {
  tone: "good" | "look" | "plain";
  /** the few words on the line */
  line: string;
}

/** The words for one reply, or null when there is nothing worth saying. */
export function checkedWords(proof: TaskProof): CheckedWords | null {
  const { journal, verification, said } = proof;
  if (!journal.ok && (journal.records > 0 || journal.brokenAt !== undefined)) return { tone: "look", line: "The record of this job was changed" };
  if (verification) {
    const passed = verification.results.filter((result) => result.result === "pass").length;
    const all = verification.results.length;
    if (verification.overall === "pass") return { tone: "good", line: all > 1 ? `Checked, all ${all} points hold` : "Checked, it holds" };
    if (verification.overall === "fail") return { tone: "look", line: `Checked, ${passed} of ${all} points hold` };
    return { tone: "look", line: "Could not be checked" };
  }
  if (said) {
    if (said.unanswered) return { tone: "look", line: "Not clear whether it went out" };
    if (said.unbacked.length > 0) return { tone: "look", line: "Says more than was done" };
    if (said.undone) return { tone: "look", line: "Nothing was sent" };
    if (said.untraced?.length) return { tone: "look", line: `${times(said.untraced.length, "amount")} without a source` };
    const did = [
      said.sent > 0 && `${said.sent} sent out`,
      said.changed > 0 && times(said.changed, "change"),
      said.sent + said.changed === 0 && said.looked > 0 && `looked in ${times(said.looked, "place")}`,
    ].filter(Boolean);
    if (did.length > 0) return { tone: "plain", line: did.join(", ") };
  }
  return null;
}

export function CheckedNote({ proof, taskId }: { proof: TaskProof; taskId?: string | null | undefined }) {
  const setModule = useSelfImpulse((s) => s.setModule);
  const words = checkedWords(proof);
  if (!words) return null;
  const { verification, said, journal } = proof;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-checked={words.tone} className="si-checked">
          {words.line}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={6} className="si-checked-panel" aria-label="What was checked">
        {verification && (
          <>
            <h4>{verification.goalTitle}</h4>
            <ul>
              {verification.results.map((result) => (
                <li key={result.criterionId} data-result={result.result}>
                  <i aria-label={result.result === "pass" ? "Holds" : result.result === "fail" ? "Does not hold" : "Could not tell"} role="img">
                    {result.result === "pass" ? <Check size={11} strokeWidth={3} /> : result.result === "fail" ? <X size={11} strokeWidth={3} /> : "?"}
                  </i>
                  <span>
                    {result.description}
                    {result.note && <small>{result.note}</small>}
                    {result.command && <code>{result.command}</code>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {said && said.unbacked.length > 0 && (
          <>
            <h4>Said, with nothing on record to show it</h4>
            <ul>
              {said.unbacked.map((line) => (
                <li key={line} data-result="fail">
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {said?.undone && <p>You asked for something to go out. No tool that reaches other people was used.</p>}
        {said?.untraced && said.untraced.length > 0 && (
          <p>These amounts are in the reply but in nothing it read: {said.untraced.map((n) => Number(n).toLocaleString()).join(", ")}.</p>
        )}
        {said?.unanswered && <p>A send ended without an answer. Look in the app it was sent from before trying again.</p>}
        {said && (
          <p>
            {[
              `Looked ${times(said.looked, "time")}`,
              `changed something here ${times(said.changed, "time")}`,
              `reached someone else ${times(said.sent, "time")}`,
            ].join(", ")}
            .
          </p>
        )}
        {journal.records > 0 && <p>{journal.ok ? `${times(journal.records, "step")} on record, none altered since.` : `The record does not match from step ${journal.brokenAt ?? 1} on.`}</p>}
        {taskId && (
          <button type="button" onClick={() => setModule("proof")} className="si-checked-more">
            Open checked work
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
