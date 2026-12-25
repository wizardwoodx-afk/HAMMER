"use client";

/* ============================================================================
   MEMORY — Retrieval and capture
   ----------------------------------------------------------------------------
   Reads and writes through the declared sovereign memory channels: semantic
   search across the five layers, distilled lessons, reusable procedures, plus
   fact and note capture. Library import and workspace sync ride the preload
   memory door. Every empty or refused state is reported as it came back.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { BookMarked, BookOpen, Lightbulb, Search } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { invokeSovereign, SOVEREIGN_CHANNELS } from "@/lib/sovereign-bridge";
import { toMemory } from "@/lib/api/os-bridge";
import { useOsBoot } from "@/lib/stores/os-boot-store";

interface SearchHit {
  layer: string;
  id: string;
  title: string;
  text: string;
  score: number;
  matchedTokens: string[];
}

interface LessonView {
  id: string;
  topic: string;
  worked: string;
  failed: string;
  correction: string;
  appliedCount: number;
  learnedAt: string;
}

interface ProcedureView {
  id: string;
  name: string;
  body: string;
  version: number;
  updatedAt: string;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function numberOr(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function arrayAt(raw: unknown, key: string): unknown[] {
  const value = record(raw)[key];
  return Array.isArray(value) ? value : [];
}

function selectHits(raw: unknown): SearchHit[] {
  return arrayAt(raw, "results")
    .map((entry) => {
      const hit = record(entry);
      return {
        layer: text(hit.layer, "unknown"),
        id: text(hit.id),
        title: text(hit.title, "Untitled"),
        text: text(hit.text),
        score: numberOr(hit.score),
        matchedTokens: Array.isArray(hit.matchedTokens) ? hit.matchedTokens.map(String) : [],
      };
    })
    .filter((hit) => hit.id || hit.title);
}

function selectLessons(raw: unknown): LessonView[] {
  return arrayAt(raw, "lessons")
    .map((entry) => {
      const lesson = record(entry);
      return {
        id: text(lesson.id),
        topic: text(lesson.topic, "General"),
        worked: text(lesson.worked),
        failed: text(lesson.failed),
        correction: text(lesson.correction),
        appliedCount: numberOr(lesson.appliedCount),
        learnedAt: text(lesson.learnedAt),
      };
    })
    .filter((lesson) => lesson.id);
}

function selectProcedures(raw: unknown): ProcedureView[] {
  return arrayAt(raw, "procedures")
    .map((entry) => {
      const procedure = record(entry);
      return {
        id: text(procedure.id),
        name: text(procedure.name, "Untitled procedure"),
        body: text(procedure.body),
        version: numberOr(procedure.version, 1),
        updatedAt: text(procedure.updatedAt),
      };
    })
    .filter((procedure) => procedure.id);
}

type View<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: T };

function useChannel<T>(channel: string, select: (raw: unknown) => T): View<T> {
  const [view, setView] = useState<View<T>>({ status: "loading" });
  useEffect(() => {
    let active = true;
    setView({ status: "loading" });
    void invokeSovereign(channel).then((result) => {
      if (!active) return;
      setView(
        result.ok
          ? { status: "ready", data: select(result.data) }
          : { status: "error", message: result.error.message },
      );
    });
    return () => {
      active = false;
    };
  }, [channel, select]);
  return view;
}

const EMPTY_LINE = "text-[length:var(--t-12)] leading-relaxed text-muted-foreground";

function ErrorLine({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-[var(--shape-control)] border border-destructive/25 bg-destructive/8 px-2.5 py-1.5 text-[length:var(--t-12)] leading-relaxed text-destructive"
    >
      {message}
    </p>
  );
}

function CardTitle({
  icon: Icon,
  title,
  description,
}: {
  icon: typeof Search;
  title: string;
  description: string;
}) {
  return (
    <div>
      <h3 className="flex items-center gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
        <Icon className="size-3.5 text-ring" strokeWidth={1.8} aria-hidden />
        {title}
      </h3>
      <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

function LibraryTools() {
  const [importText, setImportText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const [workspacePath, setWorkspacePath] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const importMemories = async () => {
    const payload = importText.trim();
    if (!payload) return;
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.importMemories !== "function") {
      setImportError("The memory bridge is not exposed in this window.");
      return;
    }
    setImporting(true);
    setImportError(null);
    setImportMessage(null);
    try {
      const notes = await api.importMemories(payload);
      useOsBoot.setState((state) => ({
        data: { ...state.data, memoryDocs: notes.map(toMemory) },
      }));
      setImportMessage(`Imported. The library now holds ${notes.length} note${notes.length === 1 ? "" : "s"}.`);
      setImportText("");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const syncWorkspace = async () => {
    const path = workspacePath.trim();
    if (!path) return;
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.syncWorkspaceMemory !== "function") {
      setSyncError("The memory bridge is not exposed in this window.");
      return;
    }
    setSyncing(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const changed = await api.syncWorkspaceMemory(path);
      setSyncMessage(
        changed
          ? "Workspace scan finished and updated memory."
          : "Workspace scan finished with no changes to memory.",
      );
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <section className="rounded-xl border border-border bg-card/45 p-4">
      <CardTitle
        icon={BookMarked}
        title="Library tools"
        description="Import exported notes or scan an allowed workspace folder for durable memories."
      />
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void importMemories();
          }}
        >
          <label htmlFor="memory-import-text" className="block text-[length:var(--t-12)] font-medium text-foreground">
            Import memories
          </label>
          <Textarea
            id="memory-import-text"
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            rows={3}
            placeholder="Paste exported memory text…"
            className="bg-background/60 text-[length:var(--t-13)]"
          />
          {importError && <ErrorLine message={importError} />}
          {importMessage && (
            <p className="text-[length:var(--t-12)] leading-relaxed text-success">{importMessage}</p>
          )}
          <Button
            type="submit"
            size="sm"
            disabled={importing || !importText.trim()}
            className="h-8 text-[length:var(--t-12)]"
          >
            {importing ? "Importing…" : "Import"}
          </Button>
        </form>

        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void syncWorkspace();
          }}
        >
          <label htmlFor="memory-sync-path" className="block text-[length:var(--t-12)] font-medium text-foreground">
            Sync workspace memory
          </label>
          <Input
            id="memory-sync-path"
            value={workspacePath}
            onChange={(event) => setWorkspacePath(event.target.value)}
            placeholder="Folder path"
            className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
          />
          {syncError && <ErrorLine message={syncError} />}
          {syncMessage && (
            <p className="text-[length:var(--t-12)] leading-relaxed text-success">{syncMessage}</p>
          )}
          <Button
            type="submit"
            size="sm"
            disabled={syncing || !workspacePath.trim()}
            className="h-8 text-[length:var(--t-12)]"
          >
            {syncing ? "Scanning…" : "Sync workspace"}
          </Button>
        </form>
      </div>
    </section>
  );
}

function FactCard() {
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [source, setSource] = useState("user");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.memoryFactSave, {
      key: key.trim(),
      value: value.trim(),
      source: source.trim() || "user",
    });
    if (result.ok) {
      setMessage(`Saved fact ${key.trim()}.`);
      setKey("");
      setValue("");
    } else {
      setError(result.error.message);
    }
    setSaving(false);
  };

  return (
    <form
      className="rounded-xl border border-border bg-card/45 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
        Add a fact
      </h3>
      <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        A verified key and value the memory store carries forward.
      </p>
      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor="memory-fact-key" className="sr-only">
            Fact key
          </label>
          <Input
            id="memory-fact-key"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder="Fact key, e.g. release.day"
            className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
          />
        </div>
        <div>
          <label htmlFor="memory-fact-value" className="sr-only">
            Fact value
          </label>
          <Input
            id="memory-fact-value"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Fact value"
            className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
          />
        </div>
        <div>
          <label htmlFor="memory-fact-source" className="sr-only">
            Fact source
          </label>
          <Input
            id="memory-fact-source"
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder="Source"
            className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
          />
        </div>
        <div className="flex items-end">
          <Button
            type="submit"
            size="sm"
            disabled={saving || !key.trim() || !value.trim()}
            className="h-9 text-[length:var(--t-12)]"
          >
            {saving ? "Saving…" : "Save fact"}
          </Button>
        </div>
      </div>
      {error && (
        <div className="mt-2">
          <ErrorLine message={error} />
        </div>
      )}
      {message && (
        <p className="mt-2 text-[length:var(--t-12)] leading-relaxed text-success">{message}</p>
      )}
    </form>
  );
}

function NoteCard() {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    const tagList = tags
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.memoryNoteSave, {
      title: title.trim(),
      body: body.trim(),
      tags: tagList,
    });
    if (result.ok) {
      setMessage(`Saved note ${title.trim()}.`);
      setTitle("");
      setBody("");
      setTags("");
    } else {
      setError(result.error.message);
    }
    setSaving(false);
  };

  return (
    <form
      className="rounded-xl border border-border bg-card/45 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
        Add a note
      </h3>
      <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        A searchable note that joins semantic retrieval and the write ledger.
      </p>
      <div className="mt-2.5 space-y-2">
        <label htmlFor="memory-note-title" className="sr-only">
          Note title
        </label>
        <Input
          id="memory-note-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Note title"
          className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
        />
        <label htmlFor="memory-note-body" className="sr-only">
          Note body
        </label>
        <Textarea
          id="memory-note-body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={3}
          placeholder="What should the note hold?"
          className="bg-background/60 text-[length:var(--t-13)]"
        />
        <label htmlFor="memory-note-tags" className="sr-only">
          Note tags
        </label>
        <Input
          id="memory-note-tags"
          value={tags}
          onChange={(event) => setTags(event.target.value)}
          placeholder="Tags, comma separated"
          className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
        />
      </div>
      <div className="mt-2">
        <Button
          type="submit"
          size="sm"
          disabled={saving || !title.trim() || !body.trim()}
          className="h-8 text-[length:var(--t-12)]"
        >
          {saving ? "Saving…" : "Save note"}
        </Button>
      </div>
      {error && (
        <div className="mt-2">
          <ErrorLine message={error} />
        </div>
      )}
      {message && (
        <p className="mt-2 text-[length:var(--t-12)] leading-relaxed text-success">{message}</p>
      )}
    </form>
  );
}

export function MemoryRetrievalPanel() {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  const lessons = useChannel(SOVEREIGN_CHANNELS.memoryLessons, selectLessons);
  const procedures = useChannel(SOVEREIGN_CHANNELS.memoryProcedures, selectProcedures);

  const runSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearchError(null);
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.memorySearch, { query: q, k: 8 });
    if (result.ok) {
      setHits(selectHits(result.data));
    } else {
      setHits(null);
      setSearchError(result.error.message);
    }
    setSearching(false);
  }, [query]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <section className="rounded-xl border border-border bg-card/45 p-4">
        <CardTitle
          icon={Search}
          title="Semantic search"
          description="Search facts, notes, entities, lessons and procedures across the local memory layers."
        />
        <form
          className="mt-2.5 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch();
          }}
        >
          <label htmlFor="memory-semantic-query" className="sr-only">
            Search memory layers
          </label>
          <Input
            id="memory-semantic-query"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Ask across everything memory holds…"
            className="h-9 min-w-0 flex-1 basis-48 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
          />
          <Button
            type="submit"
            size="sm"
            disabled={searching || !query.trim()}
            className="h-9 text-[length:var(--t-12)]"
          >
            {searching ? "Searching…" : "Search memory"}
          </Button>
        </form>
        <div className="mt-3">
          {searchError ? (
            <ErrorLine message={searchError} />
          ) : hits === null ? (
            <p className={EMPTY_LINE}>Enter a query to search the memory layers.</p>
          ) : hits.length === 0 ? (
            <p className={EMPTY_LINE}>
              Nothing in memory matched that query. Save a fact or note and search again.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/70">
              {hits.map((hit) => (
                <li key={`${hit.layer}-${hit.id}`} className="py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="shrink-0 rounded-full border border-border bg-secondary/60 px-1.5 py-px font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {hit.layer}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
                      {hit.title}
                    </span>
                    <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                      {hit.score.toFixed(3)}
                    </span>
                  </div>
                  {hit.text && (
                    <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                      {hit.text}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card/45 p-4">
        <CardTitle
          icon={Lightbulb}
          title="Lessons"
          description="Distilled corrections from completed work, ranked by how often they changed a later decision."
        />
        <div className="mt-3">
          {lessons.status === "loading" ? (
            <p className={EMPTY_LINE}>Reading lessons…</p>
          ) : lessons.status === "error" ? (
            <ErrorLine message={lessons.message} />
          ) : lessons.data.length === 0 ? (
            <p className={EMPTY_LINE}>
              No lessons recorded yet. Lessons appear after the agent distills what worked and what
              failed.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/70">
              {lessons.data.map((lesson) => (
                <li key={lesson.id} className="py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
                      {lesson.topic}
                    </span>
                    <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                      applied {lesson.appliedCount} time{lesson.appliedCount === 1 ? "" : "s"}
                    </span>
                  </div>
                  {lesson.correction && (
                    <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-foreground/85">
                      {lesson.correction}
                    </p>
                  )}
                  {lesson.worked && (
                    <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                      Worked: {lesson.worked}
                    </p>
                  )}
                  {lesson.failed && (
                    <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                      Failed: {lesson.failed}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card/45 p-4">
        <CardTitle
          icon={BookOpen}
          title="Procedures"
          description="Versioned Markdown playbooks the agent can reuse."
        />
        <div className="mt-3">
          {procedures.status === "loading" ? (
            <p className={EMPTY_LINE}>Reading procedures…</p>
          ) : procedures.status === "error" ? (
            <ErrorLine message={procedures.message} />
          ) : procedures.data.length === 0 ? (
            <p className={EMPTY_LINE}>
              No procedures recorded yet. Procedures appear when a playbook is saved to memory.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/70">
              {procedures.data.map((procedure) => (
                <li key={procedure.id} className="py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
                      {procedure.name}
                    </span>
                    <span className="shrink-0 rounded-full border border-border bg-secondary/60 px-1.5 py-px font-mono text-[length:var(--t-11)] text-muted-foreground">
                      v{procedure.version}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                    {procedure.body}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <FactCard />
        <NoteCard />
      </div>

      <LibraryTools />
    </div>
  );
}
