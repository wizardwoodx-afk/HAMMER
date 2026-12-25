"use client";

/* ============================================================================
   COMPUTER module — the real terminal
   ----------------------------------------------------------------------------
   A live PTY on this machine via the desktop bridge (terminal:create →
   node-pty): cmd.exe on Windows, $SHELL elsewhere. Every keystroke goes to
   the real shell in a task workspace — dir, cls, ipconfig, powershell, npm,
   all of it. There is no sandbox interpreter and no simulated output: if
   the bridge is absent (browser preview) the panel says so, honestly.
   Two main-process gates apply, surfaced in-panel rather than hidden:
   shell access must be enabled (Settings → Permissions; one-click enable
   here, user-consented), and the shell opens in a real task workspace
   (the taskId prop selects it; a synthetic id gets its own dedicated task).
   ========================================================================= */

import { useEffect, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { SquareTerminal } from '@/components/ui/icons';
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { cn } from "@/lib/utils";

export function RealTerminal({
  taskId,
  title = "Local terminal",
  className,
}: {
  /** workspace id the shell opens in (created by the main process) */
  taskId: string;
  title?: string;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsShell, setNeedsShell] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [shellLabel, setShellLabel] = useState<string | null>(null);
  const [exited, setExited] = useState(false);

  useEffect(() => {
    /* a retry is a fresh attempt: nothing from the failed run may linger */
    setError(null);
    setExited(false);
    setShellLabel(null);
    setNeedsShell(false);

    const host = hostRef.current;
    const bridge = window.selfimpulse;
    const api = bridge?.terminal;
    if (!host || !api) {
      setError(
        "Terminal unavailable — this surface needs the desktop app (no shell bridge in a browser preview).",
      );
      return;
    }

    let cancelled = false;
    let sessionId: string | null = null;
    let offData: (() => void) | undefined;
    const subs: { disposeInput?: { dispose: () => void } } = {};
    let resizeObserver: ResizeObserver | undefined;

    const computed = getComputedStyle(document.documentElement);
    const bgToken = computed.getPropertyValue("--background").trim() || "oklch(15% 0 0)";
    const fgToken = computed.getPropertyValue("--foreground").trim() || "oklch(1 0 0)";
    const term = new Terminal({
      cursorBlink: true,
      /* the xterm accessibility tree: screen readers hear the buffer and the
         live line, not just an unlabeled canvas */
      screenReaderMode: true,
      fontFamily: '"Spline Sans Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 10_000,
      theme: {
        background: bgToken,
        foreground: fgToken,
        cursor: fgToken,
        cursorAccent: bgToken,
        selectionBackground: "color-mix(in oklch, var(--foreground) 18%, transparent)",
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    try {
      fitAddon.fit();
    } catch {
      /* container not sized yet — ResizeObserver fits as soon as it is */
    }
    term.focus();

    subs.disposeInput = term.onData((data) => {
      if (sessionId) void api.write(sessionId, data).catch(() => undefined);
    });

    void (async () => {
      try {
        /* gate 1 — shell access (Settings → Permissions), user-consented */
        const settings =
          typeof bridge?.getSettings === "function"
            ? await bridge.getSettings().catch(() => null)
            : null;
        /* fail closed: if settings could not be read, shell access is
           unknown, and unknown is not permission to open a PTY */
        if (!cancelled && (!settings || !settings.allowShell)) {
          setNeedsShell(true);
          return;
        }
        /* gate 2 — the shell opens in a real task workspace. The taskId prop
           names that workspace: a real task id is used as-is, and a synthetic
           id (a machine or the local terminal) gets its own dedicated task
           instead of every terminal sharing one "Local terminal". */
        const tasks =
          typeof bridge?.listTasks === "function"
            ? await bridge.listTasks().catch(() => [])
            : [];
        const requested = taskId ? tasks.find((tk) => tk.id === taskId) : undefined;
        const dedicatedTitle = `Terminal · ${taskId || "local"}`.slice(0, 120);
        const existing =
          requested ?? tasks.find((tk) => tk.title === dedicatedTitle);
        const workspaceTaskId =
          existing?.id ??
          (
            await bridge.createTask({
              title: dedicatedTitle,
              objective: `Workspace for ${title}`,
              mode: "chat",
              permissionMode: "manual",
            })
          ).id;
        if (cancelled) return;
        const info = await api.create({
          taskId: workspaceTaskId,
          cols: Math.max(term.cols, 20),
          rows: Math.max(term.rows, 5),
          title,
        });
        if (cancelled) {
          void api.stop(info.id).catch(() => undefined);
          return;
        }
        sessionId = info.id;
        setShellLabel(info.shell.split(/[\\/]/).pop() ?? info.shell);

        const replay = await api.buffer(info.id).catch(() => "");
        if (!cancelled && replay) term.write(replay);

        offData = api.onData((event) => {
          if (cancelled || event.sessionId !== info.id) return;
          term.write(event.data);
          if (event.stream === "system" && event.data.includes("[process exited")) {
            setExited(true);
          }
        });

        resizeObserver = new ResizeObserver(() => {
          if (cancelled) return;
          try {
            fitAddon.fit();
          } catch {
            return;
          }
          if (sessionId) {
            void api.resize(sessionId, term.cols, term.rows).catch(() => undefined);
          }
        });
        resizeObserver.observe(host);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Terminal could not start.");
        }
      }
    })();

    return () => {
      cancelled = true;
      offData?.();
      subs.disposeInput?.dispose();
      resizeObserver?.disconnect();
      if (sessionId) void api.stop(sessionId).catch(() => undefined);
      term.dispose();
    };
  }, [taskId, title, attempt]);

  return (
    <div className={cn("flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-background", className)}>
      <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-3 py-2 text-[length:var(--t-12)] text-white/70">
        <SquareTerminal className="size-3.5" strokeWidth={1.7} aria-hidden />
        <span className="font-medium text-white/85">{title}</span>
        {shellLabel ? (
          <span className="font-mono text-[length:var(--t-11)] text-white/45">{shellLabel}</span>
        ) : null}
        <span
          className={cn(
            "ml-auto font-mono text-[length:var(--t-11)] text-white/45",
            !error && !needsShell && !exited && !shellLabel && "shine-text text-white/70",
          )}
          aria-live="polite"
        >
          {error ? "unavailable" : needsShell ? "shell disabled" : exited ? "exited" : shellLabel ? "connected" : "starting…"}
        </span>
      </div>
      {needsShell ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="max-w-md text-[length:var(--t-13)] leading-relaxed text-white/60">
            Shell access is off. The terminal runs real commands on this machine, so
            SelfImpulse keeps it behind Settings → Permissions. Enable it to use this terminal —
            you can turn it off again any time.
          </p>
          <button
            type="button"
            onClick={() => {
              void window.selfimpulse
                ?.saveSettings({ allowShell: true })
                .then(() => {
                  setNeedsShell(false);
                  setAttempt((a) => a + 1);
                })
                .catch(() => {
                  toast.error("Could not enable shell access", {
                    description:
                      "The permission was not saved. Try again, or enable it in Settings → Permissions.",
                  });
                });
            }}
            className="inline-flex h-8 items-center rounded-[var(--shape-control)] bg-foreground px-4 text-[length:var(--t-13)] font-medium text-background transition-transform active:scale-[0.97]"
          >
            Enable shell access
          </button>
        </div>
      ) : error || exited ? (
        <div
          role="alert"
          aria-live="assertive"
          className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
        >
          <p className="max-w-md text-[length:var(--t-13)] leading-relaxed text-white/60">
            {exited ? "The shell exited." : error}
          </p>
          <button
            type="button"
            onClick={() => {
              /* clear first: the retry effect needs the terminal host mounted */
              setError(null);
              setExited(false);
              setAttempt((a) => a + 1);
            }}
            className="inline-flex h-8 items-center rounded-[var(--shape-control)] bg-foreground px-4 text-[length:var(--t-13)] font-medium text-background transition-transform active:scale-[0.97]"
          >
            Retry terminal
          </button>
        </div>
      ) : (
        <div ref={hostRef} className="min-h-0 flex-1 px-2 py-1.5 [&_.xterm]:h-full" />
      )}
    </div>
  );
}

export default RealTerminal;
