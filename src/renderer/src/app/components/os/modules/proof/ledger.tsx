"use client";

/* ============================================================================
   LEDGERS - passports, proof records and team playbooks
   ----------------------------------------------------------------------------
   Three things the main process keeps for us, read through the bridge and
   never invented here. Each block states plainly when it is loading, empty,
   unavailable outside the desktop app, or failed to read.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentCapability, AgentPassport, ProofOfWorkCertificate, ProofOfWorkRecord, TeamPlaybook } from "@shared/types";
import { Check, RefreshCw, Trash2 } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Bridge = NonNullable<Window["selfimpulse"]>;

type View<T> =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; items: T[] };

function bridge(): Bridge | undefined {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function when(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function useLedger<T>(read: (api: Bridge) => Promise<T[]> | undefined, round: number): { view: View<T>; reload: () => void } {
  const [view, setView] = useState<View<T>>({ kind: "loading" });
  const [tick, setTick] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    let alive = true;
    const api = bridge();
    let call: Promise<T[]> | undefined;
    try {
      call = api ? readRef.current(api) : undefined;
    } catch (error) {
      setView({ kind: "error", message: messageOf(error) });
      return;
    }
    if (!call) {
      setView({ kind: "unavailable" });
      return;
    }
    setView({ kind: "loading" });
    call.then(
      (items) => {
        if (alive) setView({ kind: "ready", items });
      },
      (error: unknown) => {
        if (alive) setView({ kind: "error", message: messageOf(error) });
      },
    );
    return () => {
      alive = false;
    };
  }, [tick, round]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { view, reload };
}

function StateLine({
  view,
  what,
  empty,
  onRetry,
  children,
}: {
  view: View<unknown>;
  what: string;
  empty: string;
  onRetry: () => void;
  children: () => React.ReactNode;
}) {
  if (view.kind === "loading") return <p className="si-ledger-note">Reading {what}…</p>;
  if (view.kind === "unavailable") return <p className="si-ledger-note">The desktop app reads {what}.</p>;
  if (view.kind === "error") {
    return (
      <div className="si-ledger-note si-ledger-error" role="alert">
        <span>
          Could not read {what}: {view.message}
        </span>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  if (view.items.length === 0) return <p className="si-ledger-note">{empty}</p>;
  return <>{children()}</>;
}

/* ------------------------------------------------------------- the block --- */

export function LedgerSection() {
  const [round, setRound] = useState(0);
  const refresh = () => setRound((n) => n + 1);

  return (
    <section aria-label="Passports, proof records and playbooks" className="si-ledger">
      <div className="si-ledger-head">
        <div>
          <h2>Passports, proof records and playbooks</h2>
          <p>What the desktop app keeps signed for agents and the team sessions they worked in.</p>
        </div>
        <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={refresh}>
          <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden />
          Refresh
        </Button>
      </div>

      <Passports round={round} />
      <ProofRecords round={round} />
      <Playbooks round={round} />
    </section>
  );
}

/* -------------------------------------------------------------- passports --- */

type Verdict = { valid: boolean; reason?: string } | { error: string };

function Passports({ round }: { round: number }) {
  const { view, reload } = useLedger<AgentPassport>((api) => (typeof api.passportList === "function" ? api.passportList() : undefined), round);
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [checking, setChecking] = useState<string | null>(null);

  const verify = async (passportId: string) => {
    const api = bridge();
    if (!api || typeof api.passportVerify !== "function") return;
    setChecking(passportId);
    try {
      const result = await api.passportVerify(passportId);
      setVerdicts((now) => ({ ...now, [passportId]: { valid: result.valid, ...(result.reason ? { reason: result.reason } : {}) } }));
    } catch (error) {
      setVerdicts((now) => ({ ...now, [passportId]: { error: messageOf(error) } }));
    } finally {
      setChecking(null);
    }
  };

  const now = Date.now();

  return (
    <section aria-label="Agent passports" className="si-ledger-block">
      <h3>Agent passports</h3>
      <StateLine view={view} what="agent passports" empty="No agent passports have been issued yet." onRetry={reload}>
        {() =>
          view.kind === "ready" ? (
            <ul className="si-ledger-list">
              {view.items.map((passport) => {
                const notYet = now < new Date(passport.validFrom).getTime();
                const expired = now > new Date(passport.validUntil).getTime();
                const verdict = verdicts[passport.passportId];
                return (
                  <li key={passport.passportId} className="si-ledger-card">
                    <div className="si-ledger-row">
                      <div className="min-w-0 flex-1">
                        <b className="si-ledger-title">{passport.agentRole}</b>
                        <span className="si-ledger-meta">
                          <span className="si-ledger-code">{passport.agentId}</span>
                          {passport.principalName && <span>for {passport.principalName}</span>}
                        </span>
                      </div>
                      <span className="si-ledger-badge" data-tone={passport.revoked ? "bad" : expired || notYet ? "warn" : "good"}>
                        {passport.revoked ? "Revoked" : expired ? "Expired" : notYet ? "Not yet valid" : "In date"}
                      </span>
                    </div>

                    {passport.revoked && (
                      <p className="si-ledger-warn">
                        Revoked{passport.revocationReason ? `: ${passport.revocationReason}` : " with no reason recorded"}.
                      </p>
                    )}

                    <div className="si-ledger-chips" aria-label="Capabilities">
                      {passport.capabilities.length === 0 ? (
                        <span className="si-ledger-note">No capabilities granted.</span>
                      ) : (
                        passport.capabilities.map((capability: AgentCapability) => (
                          <span key={capability} className="si-ledger-chip">
                            {capability}
                          </span>
                        ))
                      )}
                    </div>

                    <p className="si-ledger-meta">
                      <span>Valid {when(passport.validFrom)} to {when(passport.validUntil)}</span>
                      <span className="si-ledger-code">{passport.passportId}</span>
                    </p>

                    <div className="si-ledger-actions">
                      <Button size="sm" variant="outline" disabled={checking === passport.passportId} onClick={() => void verify(passport.passportId)}>
                        {checking === passport.passportId ? "Verifying…" : "Verify"}
                      </Button>
                      {verdict && "valid" in verdict && (
                        <span className="si-ledger-verdict" data-tone={verdict.valid ? "good" : "bad"} role="status">
                          {verdict.valid ? <Check className="size-3.5" strokeWidth={2.4} aria-hidden /> : null}
                          {verdict.valid ? "Valid" : `Not valid${verdict.reason ? `: ${verdict.reason}` : ""}`}
                        </span>
                      )}
                      {verdict && "error" in verdict && (
                        <span className="si-ledger-verdict" data-tone="bad" role="status">
                          Could not verify: {verdict.error}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null
        }
      </StateLine>
    </section>
  );
}

/* ----------------------------------------------------------- proof records --- */

function signatureClean(record: ProofOfWorkRecord): boolean {
  return record.verificationPassed && record.signature.trim().length > 0 && record.keyId.trim().length > 0;
}

function ProofRecords({ round }: { round: number }) {
  const { view, reload } = useLedger<ProofOfWorkRecord>(
    (api) => (typeof api.proofOfWorkList === "function" ? api.proofOfWorkList() : undefined),
    round,
  );
  const [certificates, setCertificates] = useState<Record<string, ProofOfWorkCertificate>>({});
  const [exporting, setExporting] = useState<string | null>(null);
  const [exportError, setExportError] = useState<Record<string, string>>({});

  const exportCertificate = async (sessionId: string) => {
    const api = bridge();
    if (!api || typeof api.proofOfWorkExportCertificate !== "function") return;
    setExporting(sessionId);
    setExportError((now) => {
      const next = { ...now };
      delete next[sessionId];
      return next;
    });
    try {
      const certificate = await api.proofOfWorkExportCertificate(sessionId ? { teamSessionId: sessionId } : {});
      setCertificates((now) => ({ ...now, [sessionId]: certificate }));
    } catch (error) {
      setExportError((now) => ({ ...now, [sessionId]: messageOf(error) }));
    } finally {
      setExporting(null);
    }
  };

  const groups = view.kind === "ready" ? groupBySession(view.items) : [];

  return (
    <section aria-label="Proof of work records" className="si-ledger-block">
      <h3>Proof records</h3>
      <StateLine view={view} what="proof records" empty="No signed proof records yet. They appear when a team session records verified work." onRetry={reload}>
        {() =>
          groups.map(([sessionId, records]) => {
            const clean = records.every(signatureClean);
            const certificate = certificates[sessionId];
            const trouble = exportError[sessionId];
            return (
              <div key={sessionId || "unknown"} className="si-ledger-group">
                <div className="si-ledger-row">
                  <span className="si-ledger-meta">
                    Session <span className="si-ledger-code">{sessionId || "unassigned"}</span>, {records.length} {records.length === 1 ? "record" : "records"}
                  </span>
                  {clean ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={exporting === sessionId}
                      onClick={() => void exportCertificate(sessionId)}
                    >
                      {exporting === sessionId ? "Exporting…" : "Export certificate"}
                    </Button>
                  ) : (
                    <span className="si-ledger-note">Export waits until every record in this session is verified and signed.</span>
                  )}
                </div>

                <ul className="si-ledger-list">
                  {records.map((record) => (
                    <li key={record.proofId} className="si-ledger-card">
                      <div className="si-ledger-row">
                        <div className="min-w-0 flex-1">
                          <b className="si-ledger-title">{record.summary}</b>
                          <span className="si-ledger-meta">
                            <span>{record.authorName}</span>
                            <span>{record.roleId}</span>
                            <span>{record.isAgent ? "Agent" : "Person"}</span>
                            <span>{when(record.timestamp)}</span>
                          </span>
                        </div>
                        <span className="si-ledger-badge" data-tone={record.verificationPassed ? "good" : "bad"}>
                          {record.verificationPassed ? "Verified" : "Not verified"}
                        </span>
                      </div>
                      {record.verificationDetails && <p className="si-ledger-meta">{record.verificationDetails}</p>}
                      <p className="si-ledger-meta">
                        {record.signature.trim() && record.keyId.trim() ? (
                          <span>
                            Signed by <span className="si-ledger-code">{record.keyId}</span>
                          </span>
                        ) : (
                          <span className="si-ledger-warn">No signature on this record.</span>
                        )}
                        <span className="si-ledger-code">{record.stepOrTaskId}</span>
                      </p>
                    </li>
                  ))}
                </ul>

                {trouble && (
                  <p className="si-ledger-warn" role="alert">
                    Could not export the certificate: {trouble}
                  </p>
                )}
                {certificate && (
                  <div className="si-ledger-cert" role="status">
                    <b>Certificate {certificate.certificateId}</b>
                    <span>
                      Issued {when(certificate.issuedAt)}. {certificate.verifiedCount} of {certificate.totalProofs} records verified.
                    </span>
                    <span className="si-ledger-code">Merkle root {certificate.merkleRoot}</span>
                    <span className="si-ledger-code">Signed by {certificate.signerKeyId}</span>
                  </div>
                )}
              </div>
            );
          })
        }
      </StateLine>
    </section>
  );
}

function groupBySession(records: ProofOfWorkRecord[]): Array<[string, ProofOfWorkRecord[]]> {
  const groups = new Map<string, ProofOfWorkRecord[]>();
  for (const record of records) {
    const key = record.teamSessionId ?? "";
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  return [...groups];
}

/* -------------------------------------------------------------- playbooks --- */

function Playbooks({ round }: { round: number }) {
  const { view, reload } = useLedger<TeamPlaybook>(
    (api) => (typeof api.teamPlaybookList === "function" ? api.teamPlaybookList() : undefined),
    round,
  );
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);

  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [sessionId, setSessionId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [snapshotting, setSnapshotting] = useState(false);
  const [snapshotTrouble, setSnapshotTrouble] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const [using, setUsing] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [instantiating, setInstantiating] = useState<string | null>(null);
  const [instantiateTrouble, setInstantiateTrouble] = useState<Record<string, string>>({});
  const [createdTasks, setCreatedTasks] = useState<Record<string, string[]>>({});

  const api = bridge();
  const canSnapshot = !!api && typeof api.teamPlaybookSnapshot === "function";
  const canInstantiate = !!api && typeof api.teamPlaybookInstantiate === "function";

  const snapshot = async () => {
    if (!api || typeof api.teamPlaybookSnapshot !== "function") {
      setSnapshotTrouble("Playbooks can only be saved from the desktop app.");
      return;
    }
    const id = sessionId.trim();
    const name = title.trim();
    if (!id || !name) {
      setSnapshotTrouble("Enter the team session id and a title.");
      return;
    }
    setSnapshotting(true);
    setSnapshotTrouble(null);
    setSaved(null);
    try {
      const book = await api.teamPlaybookSnapshot({
        sessionId: id,
        title: name,
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      setSaved(`Saved ${book.title} from session ${id}.`);
      setSessionId("");
      setTitle("");
      setDescription("");
      setSnapshotOpen(false);
      reload();
    } catch (error) {
      setSnapshotTrouble(`Could not save the playbook: ${messageOf(error)}`);
    } finally {
      setSnapshotting(false);
    }
  };

  const instantiate = async (playbookId: string) => {
    if (!api || typeof api.teamPlaybookInstantiate !== "function") {
      setInstantiateTrouble((now) => ({ ...now, [playbookId]: "Playbooks can only be started from the desktop app." }));
      return;
    }
    const path = workspace.trim();
    if (!path) {
      setInstantiateTrouble((now) => ({ ...now, [playbookId]: "Enter the workspace path for the tasks." }));
      return;
    }
    setInstantiating(playbookId);
    setInstantiateTrouble((now) => {
      const next = { ...now };
      delete next[playbookId];
      return next;
    });
    try {
      const result = await api.teamPlaybookInstantiate({ playbookId, workspacePath: path });
      setCreatedTasks((now) => ({ ...now, [playbookId]: result.taskIds }));
      setUsing(null);
      setWorkspace("");
    } catch (error) {
      setInstantiateTrouble((now) => ({ ...now, [playbookId]: `Could not start the playbook: ${messageOf(error)}` }));
    } finally {
      setInstantiating(null);
    }
  };

  const remove = async (id: string) => {
    const api = bridge();
    if (!api || typeof api.teamPlaybookDelete !== "function") {
      setTrouble("Playbooks can only be deleted from the desktop app.");
      return;
    }
    setDeleting(id);
    setTrouble(null);
    try {
      const ok = await api.teamPlaybookDelete(id);
      if (ok) {
        setRemoved((now) => new Set(now).add(id));
        setConfirming(null);
      } else {
        setTrouble("The playbook was not deleted.");
      }
    } catch (error) {
      setTrouble(`Could not delete the playbook: ${messageOf(error)}`);
    } finally {
      setDeleting(null);
    }
  };

  const shown: View<TeamPlaybook> = view.kind === "ready" ? { kind: "ready", items: view.items.filter((book) => !removed.has(book.id)) } : view;

  return (
    <section aria-label="Team playbooks" className="si-ledger-block">
      <h3>Team playbooks</h3>
      <div className="si-ledger-actions">
        <Button
          size="sm"
          variant="outline"
          aria-expanded={snapshotOpen}
          onClick={() => {
            setSnapshotOpen((open) => !open);
            setSnapshotTrouble(null);
          }}
        >
          {snapshotOpen ? "Close snapshot form" : "Save a session as playbook"}
        </Button>
      </div>
      {snapshotOpen && (
        <form
          className="si-ledger-form"
          onSubmit={(event) => {
            event.preventDefault();
            void snapshot();
          }}
        >
          <label>
            <span>Team session id</span>
            <Input
              autoFocus
              aria-label="Team session id"
              placeholder="Session or task id"
              maxLength={200}
              value={sessionId}
              onChange={(event) => setSessionId(event.target.value)}
            />
          </label>
          <label>
            <span>Title</span>
            <Input
              aria-label="Playbook title"
              placeholder="What this playbook is for"
              maxLength={300}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label>
            <span>Description, optional</span>
            <Input
              aria-label="Playbook description"
              placeholder="What the squad should know"
              maxLength={8000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          {!canSnapshot && <p className="si-ledger-note">Saving a playbook needs the desktop app.</p>}
          <div className="si-ledger-actions">
            <Button type="submit" size="sm" disabled={snapshotting || !canSnapshot}>
              {snapshotting ? "Saving…" : "Save playbook"}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setSnapshotOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {saved && (
        <p className="si-ledger-note" role="status">
          {saved}
        </p>
      )}
      {snapshotTrouble && (
        <p className="si-ledger-warn" role="alert">
          {snapshotTrouble}
        </p>
      )}
      <StateLine view={shown} what="team playbooks" empty="No team playbooks are saved yet." onRetry={reload}>
        {() =>
          shown.kind === "ready" ? (
            <ul className="si-ledger-list">
              {shown.items.map((book) => (
                <li key={book.id} className="si-ledger-card">
                  <div className="si-ledger-row">
                    <div className="min-w-0 flex-1">
                      <b className="si-ledger-title">{book.title}</b>
                      <span className="si-ledger-meta">
                        <span>{book.roles.length} {book.roles.length === 1 ? "role" : "roles"}</span>
                        <span>{book.steps.length} {book.steps.length === 1 ? "step" : "steps"}</span>
                        <span>Updated {when(book.updatedAt)}</span>
                      </span>
                    </div>
                    <div className="si-ledger-actions">
                      {using !== book.id && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={instantiating === book.id}
                          onClick={() => {
                            setUsing(book.id);
                            setWorkspace("");
                            setInstantiateTrouble((now) => {
                              const next = { ...now };
                              delete next[book.id];
                              return next;
                            });
                          }}
                        >
                          Use playbook
                        </Button>
                      )}
                      {confirming !== book.id && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive"
                          disabled={deleting === book.id}
                          onClick={() => setConfirming(book.id)}
                        >
                          <Trash2 className="size-3.5" strokeWidth={1.8} aria-hidden />
                          Delete
                        </Button>
                      )}
                    </div>
                  </div>
                  {book.description && <p className="si-ledger-meta">{book.description}</p>}
                  {book.tags && book.tags.length > 0 && (
                    <div className="si-ledger-chips" aria-label="Tags">
                      {book.tags.map((tag) => (
                        <span key={tag} className="si-ledger-chip">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {confirming === book.id && (
                    <div className="si-ledger-actions">
                      <span className="si-ledger-warn">Delete this playbook? This cannot be undone.</span>
                      <Button size="sm" variant="ghost" disabled={deleting === book.id} onClick={() => setConfirming(null)}>
                        Keep it
                      </Button>
                      <Button size="sm" variant="destructive" disabled={deleting === book.id} onClick={() => void remove(book.id)}>
                        {deleting === book.id ? "Deleting…" : "Confirm delete"}
                      </Button>
                    </div>
                  )}
                  {using === book.id && (
                    <form
                      className="si-ledger-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void instantiate(book.id);
                      }}
                    >
                      <label>
                        <span>Workspace path</span>
                        <Input
                          autoFocus
                          aria-label={`Workspace path for ${book.title}`}
                          placeholder="Folder for the new tasks"
                          maxLength={1000}
                          value={workspace}
                          onChange={(event) => setWorkspace(event.target.value)}
                        />
                      </label>
                      {!canInstantiate && <p className="si-ledger-note">Starting a playbook needs the desktop app.</p>}
                      <div className="si-ledger-actions">
                        <Button type="submit" size="sm" disabled={instantiating === book.id || !canInstantiate}>
                          {instantiating === book.id ? "Starting…" : "Create tasks"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setUsing(null)}>
                          Cancel
                        </Button>
                      </div>
                    </form>
                  )}
                  {instantiateTrouble[book.id] && (
                    <p className="si-ledger-warn" role="alert">
                      {instantiateTrouble[book.id]}
                    </p>
                  )}
                  {createdTasks[book.id] && (
                    <p className="si-ledger-note" role="status">
                      {createdTasks[book.id].length === 0
                        ? "The playbook started, but no task ids were returned."
                        : `Started ${createdTasks[book.id].length} ${createdTasks[book.id].length === 1 ? "task" : "tasks"}: `}
                      {createdTasks[book.id].map((taskId) => (
                        <span key={taskId} className="si-ledger-code">
                          {taskId}{" "}
                        </span>
                      ))}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : null
        }
      </StateLine>
      {trouble && (
        <p className="si-ledger-warn" role="alert">
          {trouble}
        </p>
      )}
    </section>
  );
}
