"use client";

/* ============================================================================
   APPLICATION ADAPTERS — every local app runtime this computer can drive,
   straight from the main-process registry (appAdapters). Health is probed,
   never assumed: builtins verify their libraries load, external CLIs are
   discovered on disk, and "Re-check" runs full probes (CLI versions).
   A missing app says so with its install hint instead of a fake ready state.
   ========================================================================= */

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { ChevronDown, LayoutGrid, Play, RefreshCw, Search } from "@/components/ui/icons";
import type {
  AdapterOperationRecord,
  AdapterResourceDraft,
  AppAdapterExecuteResult,
  AppAdapterInfo,
  AppInstance,
  ContextBundle,
  ContextBundleCheck,
  McpHostView
} from "@shared/appAdapters";

const ACTIVE_INSTANCE_STORAGE_KEY = "selfimpulse.active-instance.v1";

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
import { cn } from "@/lib/utils";
import { rovingTabKeyDown } from "@/lib/roving-tabs";

const WORKSPACE_STORAGE_KEY = "selfimpulse.adapter-workspace.v1";

/** Example params JSON per well-known operation, shown as textarea placeholder. */
function paramsPlaceholder(operation: string): string {
  switch (operation) {
    case "extract-text":
    case "read-info":
      return '{ "path": "notes/report.docx" }';
    case "create-document":
      return '{ "filename": "brief.docx", "markdown": "# Title\\n\\nBody text" }';
    case "create-pdf":
      return '{ "filename": "brief.pdf", "markdown": "# Title\\n\\nBody text" }';
    case "create-spreadsheet":
      return '{ "filename": "budget.xlsx", "sheets": [{ "name": "Sheet1", "rows": [["A", "B"], [1, 2]] }] }';
    case "create-presentation":
      return '{ "filename": "deck.pptx", "slides": [{ "title": "Hello", "bullets": ["One"] }] }';
    case "convert-to-pdf":
      return '{ "path": "notes/report.md" }';
    case "run-commands":
      return '{ "commands": [{ "command": "status" }] }';
    case "convert":
      return '{ "input": "in.docx", "output": "out.pdf" }';
    default:
      return "{}";
  }
}

function healthDot(health: AppAdapterInfo["health"]): string {
  switch (health) {
    case "ready":
      return "bg-emerald-500";
    case "missing":
      return "bg-muted-foreground/40";
    default:
      return "bg-amber-500";
  }
}

function healthLabel(health: AppAdapterInfo["health"]): string {
  switch (health) {
    case "ready":
      return "Ready";
    case "missing":
      return "Not installed";
    default:
      return "Unverified";
  }
}

function reasonOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** A read that failed is unknown - never an empty list. One retry per list. */
function ListError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="mt-1.5 flex flex-wrap items-center gap-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-3 py-2"
    >
      <p className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded-full px-2 py-0.5 text-[length:var(--t-11)] font-medium text-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        Retry
      </button>
    </div>
  );
}

export function AppAdaptersPanel() {
  const [adapters, setAdapters] = useState<AppAdapterInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // Inline operation runner (one adapter open at a time).
  const [openAdapterId, setOpenAdapterId] = useState<string | null>(null);
  const [runOperation, setRunOperation] = useState("");
  const [runWorkspace, setRunWorkspace] = useState<string>(() => {
    try {
      return window.localStorage.getItem(WORKSPACE_STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [runParamsText, setRunParamsText] = useState("{}");
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<AppAdapterExecuteResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [history, setHistory] = useState<AdapterOperationRecord[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const reloadHistory = useCallback(() => {
    const api = window.selfimpulse;
    if (!api?.appAdapters?.history) {
      setHistoryError("Operation history is unavailable in this window.");
      return;
    }
    setHistoryError(null);
    void api
      .appAdapters.history({ limit: 8 })
      .then((records) => {
        setHistory(records);
        setHistoryError(null);
      })
      .catch((err: unknown) =>
        setHistoryError(reasonOf(err, "Could not read the operation history.")),
      );
  }, []);

  useEffect(() => {
    reloadHistory();
  }, [reloadHistory]);

  // Resource draft lifecycle (open → stage → commit, revision-checked).
  const [resAdapterId, setResAdapterId] = useState("documents");
  const [resPath, setResPath] = useState("");
  const [resDraft, setResDraft] = useState<AdapterResourceDraft | null>(null);
  const [resContent, setResContent] = useState("");
  const [resBusy, setResBusy] = useState(false);
  const [resError, setResError] = useState<string | null>(null);
  const [resNotice, setResNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<AdapterResourceDraft[] | null>(null);
  const [draftsError, setDraftsError] = useState<string | null>(null);

  const reloadDrafts = useCallback(() => {
    const api = window.selfimpulse;
    if (!api?.appAdapters?.resources?.list) {
      setDraftsError("Resource drafts are unavailable in this window.");
      return;
    }
    setDraftsError(null);
    void api
      .appAdapters.resources.list()
      .then((list) => {
        setDrafts(list);
        setDraftsError(null);
      })
      .catch((err: unknown) => setDraftsError(reasonOf(err, "Could not read the resource drafts.")));
  }, []);

  useEffect(() => {
    reloadDrafts();
  }, [reloadDrafts]);

  const resAct = (work: () => Promise<void>) => {
    if (resBusy) return;
    setResBusy(true);
    setResError(null);
    setResNotice(null);
    void work()
      .catch((err: unknown) => setResError(err instanceof Error ? err.message : "Resource action failed."))
      .finally(() => {
        setResBusy(false);
        reloadDrafts();
      });
  };

  const openResource = () =>
    resAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.resources?.open) throw new Error("Resource lifecycle is unavailable in this window.");
      if (!runWorkspace.trim()) throw new Error("Enter an absolute workspace folder path first.");
      if (!resPath.trim()) throw new Error("Enter a workspace-relative file path to open.");
      const opened = await api.appAdapters.resources.open({
        adapterId: resAdapterId,
        workspace: runWorkspace.trim(),
        path: resPath.trim(),
      });
      setResDraft(opened.draft);
      setResContent(opened.draft.contentPreview ?? "");
      setResNotice(
        opened.draft.baseSha256
          ? `Opened at base revision ${opened.draft.baseRevision} (${opened.sizeBytes} bytes).`
          : "Opened as a new file (base revision 0).",
      );
    });

  const stageResource = () =>
    resAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.resources?.stage || !resDraft) return;
      const staged = await api.appAdapters.resources.stage(resDraft.id, resContent);
      setResDraft(staged);
      setResNotice("Staged. The file on disk is untouched until commit.");
    });

  const commitResource = () =>
    resAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.resources?.commit || !resDraft) return;
      const committed = await api.appAdapters.resources.commit(resDraft.id);
      setResDraft(committed.draft);
      setResNotice(
        `Committed${committed.fileRevision ? ` as revision ${committed.fileRevision}` : ""}` +
          `${committed.fileSha256 ? ` (sha ${committed.fileSha256.slice(0, 12)}…)` : ""}.`,
      );
      reloadHistory();
    });

  const discardResource = () =>
    resAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.resources?.discard || !resDraft) return;
      const discarded = await api.appAdapters.resources.discard(resDraft.id);
      setResDraft(discarded);
      setResNotice("Draft discarded. The file was not changed.");
    });

  // Context bundles: named revisioned sets of workspace resources.
  const [bundleName, setBundleName] = useState("");
  const [bundlePathsText, setBundlePathsText] = useState("");
  const [bundleBusy, setBundleBusy] = useState(false);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [bundles, setBundles] = useState<ContextBundle[] | null>(null);
  const [bundlesError, setBundlesError] = useState<string | null>(null);
  const [confirmBundleId, setConfirmBundleId] = useState<string | null>(null);
  const [bundleChecks, setBundleChecks] = useState<Record<string, ContextBundleCheck>>({});

  const reloadBundles = useCallback(() => {
    const api = window.selfimpulse;
    if (!api?.appAdapters?.bundles?.list) {
      setBundlesError("Context bundles are unavailable in this window.");
      return;
    }
    setBundlesError(null);
    void api
      .appAdapters.bundles.list()
      .then((list) => {
        setBundles(list);
        setBundlesError(null);
      })
      .catch((err: unknown) => setBundlesError(reasonOf(err, "Could not read the context bundles.")));
  }, []);

  useEffect(() => {
    reloadBundles();
  }, [reloadBundles]);

  const bundleAct = (work: () => Promise<void>) => {
    if (bundleBusy) return;
    setBundleBusy(true);
    setBundleError(null);
    void work()
      .catch((err: unknown) => setBundleError(err instanceof Error ? err.message : "Bundle action failed."))
      .finally(() => {
        setBundleBusy(false);
        reloadBundles();
      });
  };

  const createBundle = () =>
    bundleAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.bundles?.create) throw new Error("Context bundles are unavailable in this window.");
      if (!runWorkspace.trim()) throw new Error("Enter an absolute workspace folder path first.");
      const paths = bundlePathsText
        .split(/[\n,]+/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (!bundleName.trim() || paths.length === 0) {
        throw new Error("Give the bundle a name and at least one workspace-relative path.");
      }
      await api.appAdapters.bundles.create({ name: bundleName.trim(), workspace: runWorkspace.trim(), paths });
      setBundleName("");
      setBundlePathsText("");
    });

  const checkBundle = (bundleId: string) =>
    bundleAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.bundles?.check) return;
      const check = await api.appAdapters.bundles.check(bundleId);
      setBundleChecks((prev) => ({ ...prev, [bundleId]: check }));
    });

  const deleteBundle = (bundleId: string) =>
    bundleAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.bundles?.delete) return;
      await api.appAdapters.bundles.delete(bundleId);
      setBundleChecks((prev) => {
        const next = { ...prev };
        delete next[bundleId];
        return next;
      });
    });

  // Application instances (tabs): persisted open-app sessions.
  const [instances, setInstances] = useState<AppInstance[] | null>(null);
  const [instancesError, setInstancesError] = useState<string | null>(null);
  const [activeInstanceId, setActiveInstanceId] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(ACTIVE_INSTANCE_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [instAdapterId, setInstAdapterId] = useState("documents");
  const [instPath, setInstPath] = useState("");
  const [instDraft, setInstDraft] = useState<AdapterResourceDraft | null>(null);
  const [instContent, setInstContent] = useState("");
  const [instBusy, setInstBusy] = useState(false);
  const [instError, setInstError] = useState<string | null>(null);
  const [instNotice, setInstNotice] = useState<string | null>(null);

  const reloadInstances = useCallback(() => {
    const api = window.selfimpulse;
    if (!api?.appAdapters?.instances?.list) {
      setInstancesError("Application instances are unavailable in this window.");
      return;
    }
    setInstancesError(null);
    void api
      .appAdapters.instances.list({ state: "open" })
      .then((list) => {
        setInstances(list);
        setInstancesError(null);
      })
      .catch((err: unknown) =>
        setInstancesError(reasonOf(err, "Could not read the open instances.")),
      );
  }, []);

  useEffect(() => {
    reloadInstances();
  }, [reloadInstances]);

  const instAct = (work: () => Promise<void>) => {
    if (instBusy) return;
    setInstBusy(true);
    setInstError(null);
    setInstNotice(null);
    void work()
      .catch((err: unknown) => setInstError(err instanceof Error ? err.message : "Instance action failed."))
      .finally(() => {
        setInstBusy(false);
        reloadInstances();
      });
  };

  const rememberActive = (id: string | null) => {
    setActiveInstanceId(id);
    try {
      if (id) window.localStorage.setItem(ACTIVE_INSTANCE_STORAGE_KEY, id);
      else window.localStorage.removeItem(ACTIVE_INSTANCE_STORAGE_KEY);
    } catch {
      /* storage unavailable — tab state still works for this session */
    }
  };

  const loadInstanceDraft = async (draftId: string | undefined) => {
    const api = window.selfimpulse;
    if (!draftId || !api?.appAdapters?.resources?.get) {
      setInstDraft(null);
      setInstContent("");
      return;
    }
    const draft = await api.appAdapters.resources.get(draftId);
    setInstDraft(draft);
    setInstContent(draft.stagedContent ?? draft.contentPreview ?? "");
  };

  const selectInstance = (instanceId: string, activate: boolean) =>
    instAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.instances) return;
      const instance = activate
        ? await api.appAdapters.instances.activate(instanceId)
        : await api.appAdapters.instances.get(instanceId);
      rememberActive(instance.id);
      await loadInstanceDraft(instance.draftId);
    });

  useEffect(() => {
    if (activeInstanceId) {
      void selectInstance(activeInstanceId, false);
    }
    // Mount-only restore of the remembered tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createInstance = () =>
    instAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.instances?.create) throw new Error("Application instances are unavailable in this window.");
      if (!runWorkspace.trim()) throw new Error("Enter an absolute workspace folder path first.");
      const created = await api.appAdapters.instances.create({
        adapterId: instAdapterId,
        workspace: runWorkspace.trim(),
        path: instPath.trim() || undefined,
      });
      rememberActive(created.instance.id);
      if (created.draft) {
        setInstDraft(created.draft);
        setInstContent(created.draft.contentPreview ?? "");
        setInstNotice(`Opened at base revision ${created.draft.baseRevision}.`);
      } else {
        setInstDraft(null);
        setInstContent("");
        setInstNotice("Instance opened with no file attached.");
      }
    });

  const stageInstance = () =>
    instAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.instances?.stage || !activeInstanceId) return;
      const draft = await api.appAdapters.instances.stage(activeInstanceId, instContent);
      setInstDraft(draft);
      setInstNotice("Staged through the instance. The file is untouched until commit.");
    });

  const commitInstance = () =>
    instAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.instances?.commit || !activeInstanceId) return;
      const result = await api.appAdapters.instances.commit(activeInstanceId);
      if (result.draft) {
        setInstDraft(result.draft);
        setInstContent(result.draft.contentPreview ?? "");
      }
      setInstNotice(
        `Committed${result.commit.fileRevision ? ` as revision ${result.commit.fileRevision}` : ""} — instance rotated to a fresh draft.`,
      );
      reloadHistory();
    });

  const closeInstance = () =>
    instAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.instances?.close || !activeInstanceId) return;
      await api.appAdapters.instances.close(activeInstanceId);
      rememberActive(null);
      setInstDraft(null);
      setInstContent("");
      setInstNotice("Instance closed; its uncommitted draft was discarded.");
    });

  // Supervised MCP hosts: list / restart / call through the registry.
  const [mcpHosts, setMcpHosts] = useState<McpHostView[] | null>(null);
  const [mcpHostsError, setMcpHostsError] = useState<string | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const [mcpSelectedId, setMcpSelectedId] = useState<string | null>(null);
  const [mcpTool, setMcpTool] = useState("");
  const [mcpArgsText, setMcpArgsText] = useState("{}");
  const [mcpResult, setMcpResult] = useState<string | null>(null);

  const reloadMcpHosts = useCallback(() => {
    const api = window.selfimpulse;
    if (!api?.appAdapters?.mcp?.list) {
      setMcpHostsError("Supervised MCP hosts are unavailable in this window.");
      return;
    }
    setMcpHostsError(null);
    void api
      .appAdapters.mcp.list()
      .then((hosts) => {
        setMcpHosts(hosts);
        setMcpHostsError(null);
        setMcpSelectedId((prev) => prev ?? hosts.find((h) => h.status === "ready")?.serverId ?? hosts[0]?.serverId ?? null);
      })
      .catch((err: unknown) => setMcpHostsError(reasonOf(err, "Could not read the MCP hosts.")));
  }, []);

  useEffect(() => {
    reloadMcpHosts();
  }, [reloadMcpHosts]);

  const mcpAct = (work: () => Promise<void>) => {
    if (mcpBusy) return;
    setMcpBusy(true);
    setMcpError(null);
    setMcpNotice(null);
    void work()
      .catch((err: unknown) => setMcpError(err instanceof Error ? err.message : "MCP host action failed."))
      .finally(() => {
        setMcpBusy(false);
        reloadMcpHosts();
        reloadHistory();
      });
  };

  const restartMcpHost = (serverId: string) =>
    mcpAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.mcp?.restart) return;
      const host = await api.appAdapters.mcp.restart(serverId);
      setMcpNotice(`"${host.name}" is ${host.status} with ${host.tools.length} tool(s).`);
      setMcpSelectedId(serverId);
    });

  const callMcpTool = () =>
    mcpAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.mcp?.call || !mcpSelectedId) return;
      if (!runWorkspace.trim()) throw new Error("Enter an absolute workspace folder path first (calls are recorded against it).");
      let args: Record<string, unknown> = {};
      const text = mcpArgsText.trim();
      if (text && text !== "{}") {
        const parsed: unknown = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Arguments must be a JSON object.");
        }
        args = parsed as Record<string, unknown>;
      }
      const result = await api.appAdapters.mcp.call({
        serverId: mcpSelectedId,
        tool: mcpTool,
        workspace: runWorkspace.trim(),
        args,
      });
      setMcpResult(result.text);
    });

  const loadDraft = (draftId: string) =>
    resAct(async () => {
      const api = window.selfimpulse;
      if (!api?.appAdapters?.resources?.get) return;
      const draft = await api.appAdapters.resources.get(draftId);
      setResDraft(draft);
      setResAdapterId(draft.adapterId);
      setResPath(draft.path);
      setResContent(draft.stagedContent ?? draft.contentPreview ?? "");
    });

  const toggleRunner = (adapter: AppAdapterInfo) => {
    if (openAdapterId === adapter.id) {
      setOpenAdapterId(null);
      return;
    }
    setOpenAdapterId(adapter.id);
    setRunOperation(adapter.executableOperations[0] ?? "");
    setRunParamsText("{}");
    setRunResult(null);
    setRunError(null);
  };

  const runAdapterOperation = (adapter: AppAdapterInfo) => {
    const api = window.selfimpulse;
    if (!api?.appAdapters?.execute || running) return;
    if (!runWorkspace.trim()) {
      setRunError("Enter an absolute workspace folder path first (files resolve inside it).");
      return;
    }
    let params: Record<string, unknown> = {};
    const text = runParamsText.trim();
    if (text && text !== "{}") {
      try {
        const parsed: unknown = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setRunError("Parameters must be a JSON object.");
          return;
        }
        params = parsed as Record<string, unknown>;
      } catch {
        setRunError("Parameters are not valid JSON.");
        return;
      }
    }
    setRunning(true);
    setRunError(null);
    setRunResult(null);
    try {
      window.localStorage.setItem(WORKSPACE_STORAGE_KEY, runWorkspace.trim());
    } catch {
      /* storage unavailable — the field still works for this session */
    }
    void api
      .appAdapters.execute({
        adapterId: adapter.id,
        operation: runOperation,
        workspace: runWorkspace.trim(),
        params,
      })
      .then(setRunResult)
      .catch((err: unknown) =>
        setRunError(err instanceof Error ? err.message : "Operation failed."),
      )
      .finally(() => {
        setRunning(false);
        reloadHistory();
      });
  };

  useEffect(() => {
    let cancelled = false;
    const api = window.selfimpulse;
    if (!api?.appAdapters?.list) {
      setLoading(false);
      setError("Application registry is unavailable in this window.");
      return;
    }
    void api
      .appAdapters.list()
      .then((list) => {
        if (!cancelled) setAdapters(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load applications.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const recheck = () => {
    const api = window.selfimpulse;
    if (!api?.appAdapters?.probeAll || probing) return;
    setProbing(true);
    setError(null);
    void api
      .appAdapters.probeAll()
      .then(setAdapters)
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : "Re-check failed."),
      )
      .finally(() => setProbing(false));
  };

  const counts = useMemo(() => {
    const list = adapters ?? [];
    return {
      ready: list.filter((a) => a.health === "ready").length,
      missing: list.filter((a) => a.health === "missing").length,
      unknown: list.filter((a) => a.health === "unknown").length,
      total: list.length,
    };
  }, [adapters]);

  const visible = useMemo(() => {
    const list = adapters ?? [];
    const q = query.trim().toLowerCase();
    const filtered = q
      ? list.filter(
          (a) =>
            a.label.toLowerCase().includes(q) ||
            a.category.toLowerCase().includes(q) ||
            a.extensions.some((ext) => ext.includes(q)),
        )
      : list;
    return [...filtered].sort((a, b) => a.label.localeCompare(b.label));
  }, [adapters, query]);

  return (
    <section className="panel-surface rounded-xl p-4" aria-label="Application adapters">
      <div className="flex flex-wrap items-center gap-3">
        <LayoutGrid className="size-4 text-muted-foreground" strokeWidth={1.7} aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="text-[length:var(--t-13)] font-medium text-foreground">Applications</h2>
          <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            {adapters === null
              ? "Reading the application registry…"
              : `${counts.ready} ready · ${counts.missing} not installed · ${counts.unknown} not checked, out of ${counts.total} on this computer.`}
          </p>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.7}
            aria-hidden
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by name or .docx…"
            aria-label="Filter applications"
            className="h-8 w-44 rounded-[var(--shape-control)] border border-border bg-secondary/40 pl-7 pr-2 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
          />
        </div>
        <button
          type="button"
          onClick={recheck}
          disabled={probing || loading}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-3 text-[length:var(--t-12)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50",
          )}
        >
          <RefreshCw className="size-3.5" strokeWidth={1.7} aria-hidden />
          {probing ? <LiveWord text="Probing…" /> : "Re-check"}
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <div className="mt-4">
          <OsLoader label="Loading applications" />
        </div>
      ) : visible.length === 0 ? (
        <p className="mt-4 text-[length:var(--t-12)] text-muted-foreground">
          {query ? `No applications match “${query}”.` : "No applications registered."}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-border/60">
          {visible.map((adapter) => (
            <li key={adapter.id} className="py-2.5">
              <div className="flex items-start gap-3">
              <span
                className={cn("mt-1.5 size-2 shrink-0 rounded-full", healthDot(adapter.health))}
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[length:var(--t-13)] font-medium text-foreground">
                    {adapter.label}
                  </span>
                  <span className="rounded-full border border-border bg-secondary/50 px-1.5 py-px text-[length:var(--t-11)] text-muted-foreground">
                    {adapter.kind === "builtin" ? "Built-in" : adapter.category}
                  </span>
                  {adapter.source && (
                    <span className="rounded-full border border-border bg-secondary/50 px-1.5 py-px text-[length:var(--t-11)] text-muted-foreground">
                      {adapter.source === "bundled" ? "Bundled" : "Your install"}
                    </span>
                  )}
                  {adapter.version && (
                    <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {adapter.version}
                    </span>
                  )}
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {healthLabel(adapter.health)}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {adapter.purpose}
                </p>
                {adapter.healthDetail && adapter.health !== "ready" && (
                  <p
                    className="mt-0.5 truncate text-[length:var(--t-11)] text-muted-foreground"
                    title={adapter.healthDetail}
                  >
                    {adapter.healthDetail}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5 pt-0.5">
                <div className="flex flex-wrap justify-end gap-1">
                  {adapter.extensions.slice(0, 5).map((ext) => (
                    <span
                      key={ext}
                      className="rounded border border-border/70 bg-secondary/40 px-1.5 py-px font-mono text-[length:var(--t-11)] text-muted-foreground"
                    >
                      {ext}
                    </span>
                  ))}
                  {adapter.extensions.length > 5 && (
                    <span className="px-1 py-px text-[length:var(--t-11)] text-muted-foreground">
                      +{adapter.extensions.length - 5}
                    </span>
                  )}
                </div>
                {adapter.health === "ready" && adapter.executableOperations.length > 0 && (
                  <button
                    type="button"
                    onClick={() => toggleRunner(adapter)}
                    aria-expanded={openAdapterId === adapter.id}
                    className="inline-flex items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2 py-1 text-[length:var(--t-11)] font-medium text-foreground transition-transform active:scale-[0.97]"
                  >
                    <Play className="size-3" strokeWidth={1.7} aria-hidden />
                    Run operation
                    <ChevronDown
                      className={cn("size-3 transition-transform", openAdapterId === adapter.id && "rotate-180")}
                      strokeWidth={1.7}
                      aria-hidden
                    />
                  </button>
                )}
              </div>
              </div>

              {openAdapterId === adapter.id && (
                <div className="mt-3 rounded-lg border border-border bg-secondary/30 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-[length:var(--t-11)] font-medium text-muted-foreground" htmlFor={`adapter-op-${adapter.id}`}>
                      Operation
                    </label>
                    <select
                      id={`adapter-op-${adapter.id}`}
                      value={runOperation}
                      onChange={(e) => setRunOperation(e.target.value)}
                      className="h-8 rounded-[var(--shape-control)] border border-border bg-background px-2 text-[length:var(--t-12)] text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    >
                      {adapter.executableOperations.map((op) => (
                        <option key={op} value={op}>
                          {op}
                        </option>
                      ))}
                    </select>
                    <input
                      value={runWorkspace}
                      onChange={(e) => setRunWorkspace(e.target.value)}
                      placeholder="Workspace folder (absolute path)"
                      aria-label="Workspace folder path"
                      className="h-8 min-w-56 flex-1 rounded-[var(--shape-control)] border border-border bg-background px-2 font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    />
                    <button
                      type="button"
                      onClick={() => runAdapterOperation(adapter)}
                      disabled={running}
                      className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
                    >
                      <Play className="size-3.5" strokeWidth={1.7} aria-hidden />
                      {running ? "Running…" : "Run"}
                    </button>
                  </div>
                  <textarea
                    value={runParamsText}
                    onChange={(e) => setRunParamsText(e.target.value)}
                    placeholder={paramsPlaceholder(runOperation)}
                    aria-label="Operation parameters as JSON"
                    rows={3}
                    spellCheck={false}
                    className="mt-2 w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-2 py-1.5 font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  />
                  <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                    Parameters are JSON; file paths resolve inside the workspace. Executable here:{" "}
                    {adapter.executableOperations.join(", ")}.
                  </p>
                  {runError && (
                    <p className="mt-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
                      {runError}
                    </p>
                  )}
                  {runResult && (
                    <div className="mt-2">
                      <p className="text-[length:var(--t-12)] font-medium text-foreground">{runResult.summary}</p>
                      {runResult.filePath && (
                        <p className="mt-0.5 break-all font-mono text-[length:var(--t-11)] text-muted-foreground">
                          {runResult.filePath}
                        </p>
                      )}
                      {(runResult.text || runResult.data !== undefined) && (
                        <pre className="scrollbar-minimal mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-[var(--shape-control)] border border-border bg-background p-2 font-mono text-[length:var(--t-11)] text-foreground">
                          {runResult.text ?? JSON.stringify(runResult.data, null, 2)}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 border-t border-border/60 pt-3">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Resource drafts</h3>
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          Open a workspace file in an adapter, stage replacement text, then commit — the commit lands only if
          the file still matches the revision captured at open. A changed file is a conflict, never an overwrite.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            value={resAdapterId}
            onChange={(e) => setResAdapterId(e.target.value)}
            aria-label="Resource adapter"
            className="h-8 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2 text-[length:var(--t-12)] text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            {(adapters ?? []).filter((a) => a.health === "ready").length === 0 ? (
              <option value="documents">documents</option>
            ) : (
              (adapters ?? [])
                .filter((a) => a.health === "ready")
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))
            )}
          </select>
          <input
            value={resPath}
            onChange={(e) => setResPath(e.target.value)}
            placeholder="notes/report.md"
            aria-label="Resource path"
            className="h-8 min-w-40 flex-1 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2 font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
          />
          <button
            type="button"
            onClick={openResource}
            disabled={resBusy}
            className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-3 text-[length:var(--t-12)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
          >
            Open resource
          </button>
        </div>

        {resDraft && (
          <div className="mt-2 rounded-lg border border-border bg-secondary/30 p-3">
            <div className="flex flex-wrap items-center gap-2 text-[length:var(--t-11)] text-muted-foreground">
              <span className="font-mono text-foreground">{resDraft.path}</span>
              <span className="rounded-full border border-border bg-secondary/50 px-1.5 py-px">{resDraft.state}</span>
              <span>
                base r{resDraft.baseRevision}
                {resDraft.baseSha256 ? ` · sha ${resDraft.baseSha256.slice(0, 12)}…` : " · new file"}
              </span>
              {resDraft.stagedSha256 && <span>staged sha {resDraft.stagedSha256.slice(0, 12)}…</span>}
            </div>
            <textarea
              value={resContent}
              onChange={(e) => setResContent(e.target.value)}
              aria-label="Staged content"
              rows={5}
              spellCheck={false}
              placeholder="Staged text replaces the file on commit…"
              className="mt-2 w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-2 py-1.5 font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={stageResource}
                disabled={resBusy || (resDraft.state !== "open" && resDraft.state !== "staged")}
                className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-3 text-[length:var(--t-12)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
              >
                Stage
              </button>
              <button
                type="button"
                onClick={commitResource}
                disabled={resBusy || resDraft.state !== "staged"}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
              >
                <Play className="size-3.5" strokeWidth={1.7} aria-hidden />
                Commit
              </button>
              <button
                type="button"
                onClick={discardResource}
                disabled={resBusy || resDraft.state === "committed" || resDraft.state === "discarded"}
                className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border px-3 text-[length:var(--t-12)] font-medium text-muted-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {resError && (
          <p className="mt-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
            {resError}
          </p>
        )}
        {resNotice && !resError && (
          <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">{resNotice}</p>
        )}

        {draftsError && <ListError message={draftsError} onRetry={reloadDrafts} />}
        {drafts && drafts.length > 0 && (
          <ul className="mt-2 space-y-1">
            {drafts.slice(0, 6).map((d) => (
              <li key={d.id} className="flex items-baseline gap-2 text-[length:var(--t-11)]">
                <button
                  type="button"
                  onClick={() => loadDraft(d.id)}
                  className="flex min-h-6 min-w-0 flex-1 items-center truncate text-left text-muted-foreground transition-colors hover:text-foreground"
                  title={`${d.adapterId} · ${d.path} · ${d.state}`}
                >
                  <span className="font-mono text-foreground">{d.adapterId}</span> · {d.path} · {d.state} · base r
                  {d.baseRevision}
                  {d.hasStagedContent ? " · staged" : ""}
                </button>
                <span className="shrink-0 tabular-nums text-muted-foreground">{relativeTime(d.updatedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-4 border-t border-border/60 pt-3">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Context bundles</h3>
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          Pin a set of workspace files at their current revisions. Checking re-hashes the live files and reports
          unchanged / changed / missing per file.
        </p>
        <div className="mt-2 flex flex-wrap items-start gap-2">
          <input
            value={bundleName}
            onChange={(e) => setBundleName(e.target.value)}
            placeholder="Bundle name"
            aria-label="Bundle name"
            className="h-8 w-44 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
          />
          <textarea
            value={bundlePathsText}
            onChange={(e) => setBundlePathsText(e.target.value)}
            placeholder={"Workspace-relative paths, one per line:\nnotes/report.md\nsrc/index.ts"}
            aria-label="Bundle resource paths"
            rows={2}
            spellCheck={false}
            className="min-w-52 flex-1 resize-y rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2 py-1.5 font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
          />
          <button
            type="button"
            onClick={createBundle}
            disabled={bundleBusy}
            className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-3 text-[length:var(--t-12)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
          >
            Create bundle
          </button>
        </div>
        {bundleError && (
          <p className="mt-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
            {bundleError}
          </p>
        )}
        {bundlesError ? (
          <ListError message={bundlesError} onRetry={reloadBundles} />
        ) : bundles === null ? (
          <div className="mt-2">
            <OsLoader label="Reading bundles" />
          </div>
        ) : bundles.length === 0 ? (
          <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">
            No context bundles yet — pin a set of files above to track their revisions together.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {bundles.map((bundle) => {
              const check = bundleChecks[bundle.id];
              return (
                <li key={bundle.id} className="rounded-lg border border-border bg-secondary/30 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[length:var(--t-12)] font-medium text-foreground">{bundle.name}</span>
                    <span className="text-[length:var(--t-11)] text-muted-foreground">
                      {bundle.entries.length} resource{bundle.entries.length === 1 ? "" : "s"} · {relativeTime(bundle.createdAt)}
                    </span>
                    <span className="flex-1" />
                    <button
                      type="button"
                      onClick={() => checkBundle(bundle.id)}
                      disabled={bundleBusy}
                      className="inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2 text-[length:var(--t-11)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
                    >
                      Check
                    </button>
                    {confirmBundleId === bundle.id ? (
                      <span
                        className="inline-flex items-center gap-1"
                        role="group"
                        aria-label={`Confirm deleting ${bundle.name}`}
                      >
                        <button
                          type="button"
                          onClick={() => setConfirmBundleId(null)}
                          disabled={bundleBusy}
                          className="inline-flex h-7 items-center rounded-[var(--shape-control)] px-2 text-[length:var(--t-11)] font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmBundleId(null);
                            deleteBundle(bundle.id);
                          }}
                          disabled={bundleBusy}
                          className="inline-flex h-7 items-center rounded-[var(--shape-control)] bg-destructive px-2 text-[length:var(--t-11)] font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
                        >
                          Confirm delete
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmBundleId(bundle.id)}
                        disabled={bundleBusy}
                        className="inline-flex h-7 items-center rounded-[var(--shape-control)] px-2 text-[length:var(--t-11)] font-medium text-muted-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                  {check ? (
                    <ul className="mt-1.5 space-y-0.5">
                      {check.entries.map((entry) => (
                        <li key={entry.path} className="flex items-baseline gap-2 font-mono text-[length:var(--t-11)]">
                          <span
                            className={cn(
                              "size-1.5 shrink-0 translate-y-px rounded-full",
                              entry.status === "unchanged"
                                ? "bg-emerald-500"
                                : entry.status === "changed"
                                  ? "bg-amber-500"
                                  : "bg-destructive/70",
                            )}
                            aria-hidden
                          />
                          <span className="text-foreground">{entry.path}</span>
                          <span className="text-muted-foreground">
                            {entry.status} · captured r{entry.capturedRevision}
                            {entry.status === "changed" ? ` → now r${entry.currentRevision}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {bundle.entries.map((e) => `${e.path} r${e.revision}`).join(" · ")}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mt-4 border-t border-border/60 pt-3">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Application instances</h3>
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          Open applications as tabs. An instance opened on a file holds its live draft — stage and commit through
          the tab; committing rotates it to a fresh draft on the new revision.
        </p>

        {instances && instances.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5" role="tablist" aria-label="Open application instances">
            {instances.map((instance) => (
              <button
                key={instance.id}
                type="button"
                role="tab"
                aria-selected={activeInstanceId === instance.id}
                tabIndex={
                  (instances.some((i) => i.id === activeInstanceId)
                    ? activeInstanceId
                    : instances[0]?.id) === instance.id
                    ? 0
                    : -1
                }
                onKeyDown={rovingTabKeyDown}
                onClick={() => selectInstance(instance.id, true)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[length:var(--t-11)] font-medium transition-colors",
                  activeInstanceId === instance.id
                    ? "border-ring/50 bg-ring/15 text-foreground"
                    : "border-border bg-secondary/50 text-muted-foreground hover:text-foreground",
                )}
              >
                <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
                {instance.label}
                {instance.path ? ` · ${baseName(instance.path)}` : ""}
              </button>
            ))}
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            value={instAdapterId}
            onChange={(e) => setInstAdapterId(e.target.value)}
            aria-label="Instance adapter"
            className="h-8 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2 text-[length:var(--t-12)] text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            {(adapters ?? []).filter((a) => a.health === "ready").length === 0 ? (
              <option value="documents">documents</option>
            ) : (
              (adapters ?? [])
                .filter((a) => a.health === "ready")
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))
            )}
          </select>
          <input
            value={instPath}
            onChange={(e) => setInstPath(e.target.value)}
            placeholder="File to open in the instance (optional)"
            aria-label="Instance file path"
            className="h-8 min-w-40 flex-1 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2 font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
          />
          <button
            type="button"
            onClick={createInstance}
            disabled={instBusy}
            className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-3 text-[length:var(--t-12)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
          >
            Open instance
          </button>
        </div>

        {activeInstanceId && (
          <div className="mt-2 rounded-lg border border-border bg-secondary/30 p-3">
            <div className="flex flex-wrap items-center gap-2 text-[length:var(--t-11)] text-muted-foreground">
              <span className="font-mono text-foreground">
                {(instances ?? []).find((i) => i.id === activeInstanceId)?.label ?? activeInstanceId}
              </span>
              {instDraft && (
                <>
                  <span className="font-mono">{instDraft.path}</span>
                  <span className="rounded-full border border-border bg-secondary/50 px-1.5 py-px">{instDraft.state}</span>
                  <span>
                    base r{instDraft.baseRevision}
                    {instDraft.baseSha256 ? ` · sha ${instDraft.baseSha256.slice(0, 12)}…` : " · new file"}
                  </span>
                </>
              )}
            </div>
            {instDraft ? (
              <textarea
                value={instContent}
                onChange={(e) => setInstContent(e.target.value)}
                aria-label="Instance staged content"
                rows={4}
                spellCheck={false}
                className="mt-2 w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-2 py-1.5 font-mono text-[length:var(--t-12)] text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              />
            ) : (
              <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
                This instance has no file attached — open a new instance with a path to edit through it.
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={stageInstance}
                disabled={instBusy || !instDraft}
                className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-3 text-[length:var(--t-12)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
              >
                Stage
              </button>
              <button
                type="button"
                onClick={commitInstance}
                disabled={instBusy || !instDraft || instDraft.state !== "staged"}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
              >
                <Play className="size-3.5" strokeWidth={1.7} aria-hidden />
                Commit
              </button>
              <button
                type="button"
                onClick={closeInstance}
                disabled={instBusy}
                className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border px-3 text-[length:var(--t-12)] font-medium text-muted-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
              >
                Close instance
              </button>
            </div>
          </div>
        )}

        {instError && (
          <p className="mt-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
            {instError}
          </p>
        )}
        {instNotice && !instError && (
          <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">{instNotice}</p>
        )}
        {instancesError ? (
          <ListError message={instancesError} onRetry={reloadInstances} />
        ) : (
          instances !== null &&
          instances.length === 0 &&
          !activeInstanceId && (
            <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">
              No open instances — open one above and it becomes a tab here.
            </p>
          )
        )}
      </div>

      <div className="mt-4 border-t border-border/60 pt-3">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Supervised MCP hosts</h3>
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          External MCP servers under registry supervision: health at a glance, restart through the supervisor, and
          tool calls that are allowlist-checked and recorded in the history book.
        </p>

        {mcpHostsError ? (
          <ListError message={mcpHostsError} onRetry={reloadMcpHosts} />
        ) : mcpHosts === null ? (
          <div className="mt-2">
            <OsLoader label="Reading MCP hosts" />
          </div>
        ) : mcpHosts.length === 0 ? (
          <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">
            No MCP servers are configured. Add one in Settings → Extensions → MCPs and it will be supervised here.
          </p>
        ) : (
          <>
            <ul className="mt-2 divide-y divide-border/60">
              {mcpHosts.map((host) => (
                <li key={host.serverId} className="flex items-center gap-3 py-2">
                  <span
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      host.health === "ready"
                        ? "bg-emerald-500"
                        : host.health === "unknown"
                          ? "bg-amber-500"
                          : "bg-muted-foreground/40",
                    )}
                    aria-hidden
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setMcpSelectedId(host.serverId);
                      setMcpTool(host.tools[0] ?? "");
                      setMcpResult(null);
                    }}
                    className="min-w-0 flex-1 text-left"
                    aria-pressed={mcpSelectedId === host.serverId}
                  >
                    <span className="block truncate text-[length:var(--t-12)] font-medium text-foreground">
                      {host.name}
                    </span>
                    <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                      {host.status}
                      {host.error ? ` · ${host.error}` : ""} · {host.tools.length} tool{host.tools.length === 1 ? "" : "s"}
                      {host.tools.length > 0 ? `: ${host.tools.slice(0, 6).join(", ")}${host.tools.length > 6 ? "…" : ""}` : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => restartMcpHost(host.serverId)}
                    disabled={mcpBusy}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2 text-[length:var(--t-11)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
                  >
                    <RefreshCw className="size-3" strokeWidth={1.7} aria-hidden />
                    Restart
                  </button>
                </li>
              ))}
            </ul>

            {mcpSelectedId && (
              <div className="mt-2 rounded-lg border border-border bg-secondary/30 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-[length:var(--t-11)] font-medium text-muted-foreground" htmlFor="mcp-tool-select">
                    Tool
                  </label>
                  <select
                    id="mcp-tool-select"
                    value={mcpTool}
                    onChange={(e) => setMcpTool(e.target.value)}
                    className="h-8 rounded-[var(--shape-control)] border border-border bg-background px-2 font-mono text-[length:var(--t-12)] text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    {(mcpHosts.find((h) => h.serverId === mcpSelectedId)?.tools ?? []).map((tool) => (
                      <option key={tool} value={tool}>
                        {tool}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={callMcpTool}
                    disabled={mcpBusy || !mcpTool}
                    className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:opacity-50"
                  >
                    <Play className="size-3.5" strokeWidth={1.7} aria-hidden />
                    {mcpBusy ? "Calling…" : "Call tool"}
                  </button>
                </div>
                <textarea
                  value={mcpArgsText}
                  onChange={(e) => setMcpArgsText(e.target.value)}
                  aria-label="MCP tool arguments as JSON"
                  rows={2}
                  spellCheck={false}
                  placeholder='Tool arguments as JSON, e.g. { "path": "notes.md" }'
                  className="mt-2 w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-2 py-1.5 font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
                />
                {mcpResult !== null && (
                  <pre className="scrollbar-minimal mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-[var(--shape-control)] border border-border bg-background p-2 font-mono text-[length:var(--t-11)] text-foreground">
                    {mcpResult}
                  </pre>
                )}
              </div>
            )}
          </>
        )}

        {mcpError && (
          <p className="mt-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
            {mcpError}
          </p>
        )}
        {mcpNotice && !mcpError && (
          <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">{mcpNotice}</p>
        )}
      </div>

      <div className="mt-4 border-t border-border/60 pt-3">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">Recent operations</h3>
        {historyError ? (
          <ListError message={historyError} onRetry={reloadHistory} />
        ) : history === null ? (
          <div className="mt-1.5">
            <OsLoader label="Reading history" />
          </div>
        ) : history.length === 0 ? (
          <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
            No operations executed yet — run one above and it will be recorded here with its file revision.
          </p>
        ) : (
          <ul className="mt-1.5 space-y-1">
            {history.map((record) => (
              <li key={record.id} className="flex items-baseline gap-2 text-[length:var(--t-11)]">
                <span
                  className={cn("size-1.5 shrink-0 translate-y-px rounded-full", record.ok ? "bg-emerald-500" : "bg-destructive/70")}
                  aria-hidden
                />
                <span className="shrink-0 font-mono text-foreground">
                  {record.adapterId}:{record.operation}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground" title={record.ok ? record.summary : record.error}>
                  {record.ok ? record.summary : `Failed: ${record.error ?? "unknown error"}`}
                </span>
                {record.filePath && (
                  <span
                    className="shrink-0 font-mono text-muted-foreground"
                    title={`${record.filePath}${record.fileSha256 ? `\nsha256 ${record.fileSha256}` : ""}`}
                  >
                    {baseName(record.filePath)}
                    {record.fileRevision ? ` r${record.fileRevision}` : ""}
                  </span>
                )}
                <span className="shrink-0 tabular-nums text-muted-foreground">{relativeTime(record.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
