"use client";

/* ============================================================================
   LIVE - the table
   ----------------------------------------------------------------------------
   A table is one shared goal and a short list of joint actions across desks on
   the same network. Hosting opens a table and shows its code; joining takes a
   code (optionally with the host's address). A joint action needs every seated
   desk to turn its key before it can be published, and publishing starts the
   work on each desk. Everything here reads and writes the real table service;
   an idle table, a missing bridge and a refused action all say so plainly.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import { InlineActivity } from "@/components/loaders";
import { Check, Handshake, KeyRound, Play, RefreshCw } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { hasOpenProposal, ownSeat, proposalSeats } from "@shared/table";
import type {
  TableGoalInput,
  TableHostInput,
  TableJoinInput,
  TableProposal,
  TableProposalInput,
  TableSeat,
  TableState,
} from "@shared/types";

interface TableBridge {
  tableGetState?: () => Promise<TableState>;
  tableHost?: (input: TableHostInput) => Promise<TableState>;
  tableJoin?: (input: TableJoinInput) => Promise<TableState>;
  tableSetGoal?: (input: TableGoalInput) => Promise<TableState>;
  tablePropose?: (input: TableProposalInput) => Promise<TableState>;
  tableTurnKey?: (proposalId: string) => Promise<TableState>;
  tableWithdraw?: (proposalId: string) => Promise<TableState>;
  tablePublish?: (proposalId: string) => Promise<TableState>;
  tableMarkDone?: (proposalId: string) => Promise<TableState>;
  tableLeave?: () => Promise<TableState>;
}

const BRIDGE_MISSING = "The desktop bridge did not answer.";

function bridge(): TableBridge | undefined {
  return (window as unknown as { selfimpulse?: TableBridge }).selfimpulse;
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : BRIDGE_MISSING;
}

function seatLabel(seat: TableSeat): string {
  return `Seat ${seat.toUpperCase()}`;
}

function when(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const STATUS_LABEL: Record<TableProposal["status"], string> = {
  pending: "Waiting for keys",
  approved: "Co-signed, ready to publish",
  withdrawn: "Withdrawn",
  published: "Published",
};

export function TablePanel(): JSX.Element {
  const [state, setState] = useState<TableState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busyRef = useRef(false);

  const [mode, setMode] = useState<"host" | "join">("host");
  const [hostName, setHostName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [joinAddress, setJoinAddress] = useState("");
  const [joinName, setJoinName] = useState("");
  const [goalTitle, setGoalTitle] = useState("");
  const [goalDetail, setGoalDetail] = useState("");
  const [goalDue, setGoalDue] = useState("");
  const [editingGoal, setEditingGoal] = useState(false);
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalSummary, setProposalSummary] = useState("");

  const readState = useCallback(async (quiet = false): Promise<void> => {
    if (busyRef.current) return;
    const b = bridge();
    if (!b?.tableGetState) {
      setUnavailable("This build does not expose the table bridge.");
      setLoading(false);
      return;
    }
    if (!quiet) setLoading(true);
    try {
      const next = await b.tableGetState();
      if (next && typeof next === "object") setState(next);
      setUnavailable(null);
      setError(null);
    } catch (err) {
      if (!quiet) setError(errorText(err));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void readState();
    const timer = window.setInterval(() => void readState(true), 2500);
    return () => window.clearInterval(timer);
  }, [readState]);

  const act = async (key: string, run: (b: TableBridge) => Promise<TableState>): Promise<boolean> => {
    const b = bridge();
    if (!b) {
      setUnavailable("This build does not expose the table bridge.");
      return false;
    }
    if (busyRef.current) return false;
    busyRef.current = true;
    setPending(key);
    setActionError(null);
    setNotice(null);
    try {
      const next = await run(b);
      if (next && typeof next === "object") setState(next);
      setUnavailable(null);
      return true;
    } catch (err) {
      setActionError(errorText(err));
      return false;
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  };

  const host = async (): Promise<void> => {
    const ok = await act("host", async (b) => {
      if (!b.tableHost) throw new Error("The table bridge did not expose hosting.");
      return b.tableHost({ name: hostName.trim() });
    });
    if (ok) {
      setNotice("Table open. Share the code with the other desk.");
      setHostName("");
    }
  };

  const join = async (): Promise<void> => {
    const code = joinCode.trim().toUpperCase().replace(/\s+/g, "");
    if (!code) {
      setActionError("Enter the table code first.");
      return;
    }
    const ok = await act("join", async (b) => {
      if (!b.tableJoin) throw new Error("The table bridge did not expose joining.");
      const input: TableJoinInput = { code, name: joinName.trim() };
      if (joinAddress.trim()) input.address = joinAddress.trim();
      return b.tableJoin(input);
    });
    if (ok) {
      setNotice("Joined the table.");
      setJoinCode("");
      setJoinAddress("");
      setJoinName("");
    }
  };

  const saveGoal = async (): Promise<void> => {
    const title = goalTitle.trim();
    if (!title) {
      setActionError("Give the shared goal a title.");
      return;
    }
    const ok = await act("goal", async (b) => {
      if (!b.tableSetGoal) throw new Error("The table bridge did not expose setting a goal.");
      return b.tableSetGoal({ title, detail: goalDetail.trim(), due: goalDue.trim() });
    });
    if (ok) {
      setGoalTitle("");
      setGoalDetail("");
      setGoalDue("");
      setEditingGoal(false);
      setNotice("Shared goal saved.");
    }
  };

  const propose = async (): Promise<void> => {
    const title = proposalTitle.trim();
    const summary = proposalSummary.trim();
    if (!title || !summary) {
      setActionError("A joint action needs a title and a short description.");
      return;
    }
    const ok = await act("propose", async (b) => {
      if (!b.tablePropose) throw new Error("The table bridge did not expose proposing.");
      return b.tablePropose({ title, summary });
    });
    if (ok) {
      setProposalTitle("");
      setProposalSummary("");
      setNotice("Proposed. Every seated desk must turn its key.");
    }
  };

  const action = (key: string, run: (b: TableBridge) => Promise<TableState>) => () => {
    void act(key, run);
  };

  return (
    <section
      aria-label="Table"
      className="rounded-[26px] border border-border bg-card p-5 shadow-[0_18px_40px_-28px_var(--elev-shade)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Handshake className="mt-0.5 size-4 shrink-0 text-ring" strokeWidth={1.8} aria-hidden />
          <div>
            <h2 className="font-serif text-[1.25rem] leading-tight text-foreground">Table</h2>
            <p className="mt-1 max-w-[62ch] text-[length:var(--t-12)] text-muted-foreground">
              Share one goal with another desk and co-sign joint actions. Publishing a co-signed action starts
              the work on every desk at the table.
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Refresh table state"
          title="Refresh table state"
          onClick={() => void readState()}
          disabled={pending !== null}
          className={iconButton}
        >
          <RefreshCw
            className={cn("size-4", (loading || pending !== null) && "animate-spin motion-reduce:animate-none")}
            strokeWidth={1.8}
            aria-hidden
          />
        </button>
      </div>

      {unavailable ? (
        <div className="mt-4 rounded-[var(--shape-control)] border border-border bg-secondary/30 px-3 py-3">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">Table unavailable</p>
          <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">{unavailable}</p>
          <button type="button" onClick={() => void readState()} className={cn(secondaryButton, "mt-2")}>
            Try again
          </button>
        </div>
      ) : loading && !state ? (
        <div className="mt-4">
          <InlineActivity label="Reading the table" />
        </div>
      ) : !state ? (
        <div className="mt-4">
          <p role="alert" className="text-[length:var(--t-12)] text-destructive">
            {error ?? "The table did not answer."}
          </p>
          <button type="button" onClick={() => void readState()} className={cn(secondaryButton, "mt-2")}>
            Try again
          </button>
        </div>
      ) : state.role === "idle" ? (
        <div className="mt-4">
          <div role="group" aria-label="Table mode" className="flex items-center gap-1">
            <ChoiceButton label="Host a table" active={mode === "host"} onSelect={() => setMode("host")} />
            <ChoiceButton label="Join with a code" active={mode === "join"} onSelect={() => setMode("join")} />
          </div>
          <form
            className="mt-3 flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (mode === "host") void host();
              else void join();
            }}
          >
            {mode === "host" ? (
              <>
                <Field
                  label="Your name at the table"
                  value={hostName}
                  onChange={setHostName}
                  placeholder="Defaults to your assistant's name"
                />
                <p className="text-[length:var(--t-11)] text-muted-foreground">
                  Opening a table listens on this machine and advertises the code on this network.
                </p>
                <button type="submit" disabled={pending !== null} className={cn(primaryButton, "self-start")}>
                  {pending === "host" ? "Opening…" : "Open a table"}
                </button>
              </>
            ) : (
              <>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field
                    label="Table code"
                    value={joinCode}
                    onChange={setJoinCode}
                    placeholder="Six characters"
                    mono
                  />
                  <Field
                    label="Your name at the table"
                    value={joinName}
                    onChange={setJoinName}
                    placeholder="Defaults to your assistant's name"
                  />
                </div>
                <Field
                  label="Host address (optional)"
                  value={joinAddress}
                  onChange={setJoinAddress}
                  placeholder="Only needed when the code is not discovered on this network"
                  mono
                />
                <button type="submit" disabled={pending !== null} className={cn(primaryButton, "self-start")}>
                  {pending === "join" ? "Joining…" : "Join the table"}
                </button>
              </>
            )}
          </form>
          <Messages actionError={actionError} notice={notice} />
        </div>
      ) : (
        <TableSeated
          state={state}
          pending={pending}
          actionError={actionError}
          notice={notice}
          onRefresh={() => void readState()}
          onLeave={action("leave", async (b) => {
            if (!b.tableLeave) throw new Error("The table bridge did not expose leaving.");
            return b.tableLeave();
          })}
          onTurnKey={(id) =>
            action("key", async (b) => {
              if (!b.tableTurnKey) throw new Error("The table bridge did not expose turning a key.");
              return b.tableTurnKey(id);
            })()
          }
          onWithdraw={(id) =>
            action("withdraw", async (b) => {
              if (!b.tableWithdraw) throw new Error("The table bridge did not expose withdrawing.");
              return b.tableWithdraw(id);
            })()
          }
          onPublish={(id) =>
            action("publish", async (b) => {
              if (!b.tablePublish) throw new Error("The table bridge did not expose publishing.");
              return b.tablePublish(id);
            })()
          }
          onMarkDone={(id) =>
            action("done", async (b) => {
              if (!b.tableMarkDone) throw new Error("The table bridge did not expose marking done.");
              return b.tableMarkDone(id);
            })()
          }
          goalTitle={goalTitle}
          goalDetail={goalDetail}
          goalDue={goalDue}
          editingGoal={editingGoal}
          onEditingGoal={setEditingGoal}
          onGoalTitle={setGoalTitle}
          onGoalDetail={setGoalDetail}
          onGoalDue={setGoalDue}
          onSaveGoal={() => void saveGoal()}
          proposalTitle={proposalTitle}
          proposalSummary={proposalSummary}
          onProposalTitle={setProposalTitle}
          onProposalSummary={setProposalSummary}
          onPropose={() => void propose()}
        />
      )}
    </section>
  );
}

/* ——— seated at a table ——— */

interface SeatedProps {
  state: TableState;
  pending: string | null;
  actionError: string | null;
  notice: string | null;
  onRefresh: () => void;
  onLeave: () => void;
  onTurnKey: (id: string) => void;
  onWithdraw: (id: string) => void;
  onPublish: (id: string) => void;
  onMarkDone: (id: string) => void;
  goalTitle: string;
  goalDetail: string;
  goalDue: string;
  editingGoal: boolean;
  onEditingGoal: (value: boolean) => void;
  onGoalTitle: (value: string) => void;
  onGoalDetail: (value: string) => void;
  onGoalDue: (value: string) => void;
  onSaveGoal: () => void;
  proposalTitle: string;
  proposalSummary: string;
  onProposalTitle: (value: string) => void;
  onProposalSummary: (value: string) => void;
  onPropose: () => void;
}

function TableSeated(props: SeatedProps): JSX.Element {
  const { state, pending, actionError, notice, onRefresh, onLeave } = props;
  const me = ownSeat(state);
  const open = hasOpenProposal(state.proposals);
  return (
    <div className="mt-4 flex flex-col gap-4">
      <div className="grid gap-2 rounded-[var(--shape-control)] border border-border bg-secondary/30 p-3 sm:grid-cols-3">
        <div>
          <p className="text-[length:var(--t-11)] text-muted-foreground">You are</p>
          <p className="text-[length:var(--t-13)] font-medium text-foreground">
            {state.role === "host" ? "Host" : "Guest"} · {seatLabel(me)}
          </p>
        </div>
        <div>
          <p className="text-[length:var(--t-11)] text-muted-foreground">Table code</p>
          <p className="font-mono text-[length:var(--t-15)] font-medium tracking-[0.14em] text-foreground">
            {state.code ?? "—"}
          </p>
        </div>
        <div>
          <p className="text-[length:var(--t-11)] text-muted-foreground">Status</p>
          <p className="text-[length:var(--t-13)] font-medium text-foreground">
            {state.connected ? "Connected" : "Reconnecting"}
            {state.address ? (
              <span className="font-normal text-muted-foreground">
                {" "}
                · {state.address}
                {state.port ? `:${state.port}` : ""}
              </span>
            ) : null}
          </p>
        </div>
      </div>

      <section aria-label="Seats" className="flex flex-col gap-1.5">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">At the table</h3>
        <ul className="flex flex-wrap gap-1.5">
          {state.peers.map((peer) => (
            <li
              key={peer.seat}
              className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card px-2.5 py-1 text-[length:var(--t-12)] text-foreground"
            >
              <span
                aria-hidden
                className={cn("size-1.5 rounded-full", peer.online ? "bg-success" : "bg-muted-foreground/50")}
              />
              {peer.name}
              <span className="text-muted-foreground">
                · {seatLabel(peer.seat)}
                {peer.seat === me ? " (you)" : ""} · {peer.online ? "online" : "offline"}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Shared goal" className="flex flex-col gap-2">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Shared goal</h3>
        {state.goal && !props.editingGoal ? (
          <div className="rounded-[var(--shape-control)] border border-border bg-secondary/20 p-3">
            <p className="text-[length:var(--t-13)] font-medium text-foreground">{state.goal.title}</p>
            {state.goal.detail && (
              <p className="mt-1 whitespace-pre-wrap text-[length:var(--t-12)] text-muted-foreground">
                {state.goal.detail}
              </p>
            )}
            <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
              {state.goal.due ? `Due ${state.goal.due} · ` : ""}
              Set by {seatLabel(state.goal.setBy)}
              {state.goal.updatedAt ? ` · ${when(state.goal.updatedAt)}` : ""}
            </p>
            <button
              type="button"
              onClick={() => props.onEditingGoal(true)}
              className={cn(secondaryButton, "mt-2")}
              disabled={pending !== null}
            >
              Change goal
            </button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              props.onSaveGoal();
            }}
          >
            <Field label="Goal title" value={props.goalTitle} onChange={props.onGoalTitle} placeholder="What both desks are working toward" />
            <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
              <Field label="Detail (optional)" value={props.goalDetail} onChange={props.onGoalDetail} placeholder="Scope, constraints, anything shared" />
              <Field label="Due (optional)" value={props.goalDue} onChange={props.onGoalDue} placeholder="Friday" />
            </div>
            <div className="flex items-center gap-1.5">
              <button type="submit" disabled={pending !== null} className={primaryButton}>
                {pending === "goal" ? "Saving…" : "Set goal"}
              </button>
              {state.goal && (
                <button
                  type="button"
                  onClick={() => props.onEditingGoal(false)}
                  className={secondaryButton}
                  disabled={pending !== null}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        )}
      </section>

      <section aria-label="Joint actions" className="flex flex-col gap-2">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Joint actions</h3>
        {state.proposals.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            Nothing proposed yet. A joint action is one thing both desks agree to do, each turning a key before it starts.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {state.proposals.map((proposal) => (
              <ProposalRow
                key={proposal.id}
                proposal={proposal}
                me={me}
                pending={pending !== null}
                onTurnKey={props.onTurnKey}
                onWithdraw={props.onWithdraw}
                onPublish={props.onPublish}
                onMarkDone={props.onMarkDone}
              />
            ))}
          </ul>
        )}
        {open ? (
          <p className="text-[length:var(--t-11)] text-muted-foreground">
            Finish or withdraw the open joint action before proposing another.
          </p>
        ) : (
          <form
            className="flex flex-col gap-2 rounded-[var(--shape-control)] border border-border bg-secondary/20 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              props.onPropose();
            }}
          >
            <Field label="Joint action title" value={props.proposalTitle} onChange={props.onProposalTitle} placeholder="What both desks agree to do" />
            <Field label="What are you agreeing to?" value={props.proposalSummary} onChange={props.onProposalSummary} placeholder="A sentence both desks can hold each other to" />
            <button type="submit" disabled={pending !== null} className={cn(primaryButton, "self-start")}>
              {pending === "propose" ? "Proposing…" : "Propose action"}
            </button>
          </form>
        )}
      </section>

      <Messages actionError={actionError} notice={notice} />

      <section aria-label="Table ledger" className="flex flex-col gap-1.5">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Ledger</h3>
        {state.ledger.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            What happens at the table is recorded here, newest first.
          </p>
        ) : (
          <ol className="max-h-56 divide-y divide-border/60 overflow-auto rounded-[var(--shape-control)] border border-border">
            {state.ledger.map((entry) => (
              <li key={entry.id} className="flex items-start gap-2 px-2.5 py-1.5">
                <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {when(entry.at)}
                </span>
                <span className="min-w-0 flex-1 text-[length:var(--t-12)] text-foreground">{entry.text}</span>
                <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                  {entry.actor === "joint" ? "Joint" : seatLabel(entry.actor)} · {entry.status}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
        <button type="button" onClick={onRefresh} disabled={pending !== null} className={secondaryButton}>
          Refresh
        </button>
        <button
          type="button"
          onClick={onLeave}
          disabled={pending !== null}
          className={cn(destructiveButton)}
        >
          {pending === "leave" ? "Leaving…" : "Leave table"}
        </button>
      </div>
    </div>
  );
}

function ProposalRow({
  proposal,
  me,
  pending,
  onTurnKey,
  onWithdraw,
  onPublish,
  onMarkDone,
}: {
  proposal: TableProposal;
  me: TableSeat;
  pending: boolean;
  onTurnKey: (id: string) => void;
  onWithdraw: (id: string) => void;
  onPublish: (id: string) => void;
  onMarkDone: (id: string) => void;
}): JSX.Element {
  const seats = proposalSeats(proposal);
  const myKey = Boolean(proposal.keys[me]);
  const myDone = Boolean(proposal.done?.[me]);
  const mine = proposal.proposedBy === me;
  return (
    <li className="rounded-[var(--shape-control)] border border-border bg-card p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">{proposal.title}</p>
          <p className="mt-0.5 whitespace-pre-wrap text-[length:var(--t-12)] text-muted-foreground">
            {proposal.summary}
          </p>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full border px-2 py-0.5 text-[length:var(--t-11)]",
            proposal.status === "withdrawn"
              ? "border-destructive/40 text-destructive"
              : "border-border/70 text-muted-foreground",
          )}
        >
          {STATUS_LABEL[proposal.status]}
        </span>
      </div>
      <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
        Proposed by {seatLabel(proposal.proposedBy)}
        {proposal.createdAt ? ` · ${when(proposal.createdAt)}` : ""}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {seats.map((seat) => (
          <span
            key={seat}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[length:var(--t-11)]",
              proposal.keys[seat]
                ? "border-success/40 bg-success/10 text-foreground"
                : "border-border/70 text-muted-foreground",
            )}
          >
            <KeyRound className="size-3" strokeWidth={1.9} aria-hidden />
            {seatLabel(seat)}
            {proposal.keys[seat] ? " turned" : " waiting"}
          </span>
        ))}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {proposal.status === "pending" && !myKey && (
          <button
            type="button"
            disabled={pending}
            onClick={() => onTurnKey(proposal.id)}
            className={primaryButton}
          >
            <KeyRound className="size-3.5" strokeWidth={1.9} aria-hidden />
            Turn your key
          </button>
        )}
        {proposal.status === "pending" && mine && (
          <button
            type="button"
            disabled={pending}
            onClick={() => onWithdraw(proposal.id)}
            className={destructiveButton}
          >
            Withdraw
          </button>
        )}
        {proposal.status === "approved" && (
          <>
            <button
              type="button"
              disabled={pending}
              onClick={() => onPublish(proposal.id)}
              className={primaryButton}
            >
              <Play className="size-3.5" strokeWidth={1.9} aria-hidden />
              Publish and start work
            </button>
            <span className="text-[length:var(--t-11)] text-muted-foreground">
              Publishing starts a task on every desk.
            </span>
          </>
        )}
        {proposal.status === "published" && !myDone && (
          <button
            type="button"
            disabled={pending}
            onClick={() => onMarkDone(proposal.id)}
            className={secondaryButton}
          >
            <Check className="size-3.5" strokeWidth={1.9} aria-hidden />
            Mark my side done
          </button>
        )}
        {proposal.status === "published" && myDone && (
          <span className="text-[length:var(--t-11)] text-muted-foreground">Your side is done.</span>
        )}
      </div>
    </li>
  );
}

function Messages({ actionError, notice }: { actionError: string | null; notice: string | null }): JSX.Element | null {
  if (!actionError && !notice) return null;
  return (
    <div className="flex flex-col gap-1">
      {actionError && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {actionError}
        </p>
      )}
      {notice && (
        <p role="status" className="text-[length:var(--t-12)] text-muted-foreground">
          {notice}
        </p>
      )}
    </div>
  );
}

function ChoiceButton({ label, active, onSelect }: { label: string; active: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "h-7 rounded-full px-3 text-[length:var(--t-12)] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        active
          ? "bg-foreground/[0.08] text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  mono,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-[length:var(--t-11)] text-muted-foreground">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        className={cn(inputClass, mono && "font-mono")}
      />
    </label>
  );
}

const inputClass =
  "min-w-0 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-3 py-1.5 text-[length:var(--t-12)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring/60";

const primaryButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] bg-primary px-3.5 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50";

const secondaryButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-3 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50";

const destructiveButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border border-destructive/40 bg-destructive/[0.06] px-3 text-[length:var(--t-12)] font-medium text-destructive transition-colors hover:bg-destructive/15 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50";

const iconButton =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-40";
