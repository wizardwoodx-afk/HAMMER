"use client";

/* ============================================================================
   SECURITY - Policy check
   ----------------------------------------------------------------------------
   The backend does not publish its rule list, so there is no table to fake
   here. It does answer one action/resource question at a time; that answer is
   shown verbatim, with the matching rule id when one exists.
   ========================================================================= */

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Scale } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

interface PolicyVerdict {
  effect: "allow" | "deny";
  ruleId: string | null;
}

function policyBridge() {
  if (typeof window === "undefined") return undefined;
  const shell = window.selfimpulse?.securityShell;
  if (!shell || typeof shell.policyCheck !== "function") return undefined;
  return shell;
}

export function PolicyCheck() {
  const [action, setAction] = useState("");
  const [resource, setResource] = useState("");
  const [verdict, setVerdict] = useState<PolicyVerdict | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  const check = async (event: FormEvent) => {
    event.preventDefault();
    const bridge = policyBridge();
    if (!bridge) {
      setUnavailable(true);
      return;
    }
    if (!action.trim() || !resource.trim()) {
      setError("Enter both an action and a resource.");
      return;
    }
    setBusy(true);
    setError(null);
    setVerdict(null);
    try {
      setVerdict(await bridge.policyCheck({ action: action.trim(), resource: resource.trim() }));
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "The policy check did not answer.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Policy check" className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex items-start gap-3">
        <span
          className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-border bg-secondary/50 text-muted-foreground"
          aria-hidden
        >
          <Scale className="size-4" strokeWidth={1.7} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[length:var(--t-13)] font-semibold text-foreground">Check one action</h3>
          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            The backend does not list its rules, but it will tell you whether a single action on a
            resource is allowed.
          </p>
        </div>
      </div>

      {unavailable ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground">
          The security shell bridge is not available in this window.
        </p>
      ) : (
        <form onSubmit={(event) => void check(event)} className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="policy-action"
                className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
              >
                Action
              </label>
              <Input
                id="policy-action"
                value={action}
                onChange={(event) => setAction(event.target.value)}
                placeholder="shell:run"
                disabled={busy}
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="policy-resource"
                className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
              >
                Resource
              </label>
              <Input
                id="policy-resource"
                value={resource}
                onChange={(event) => setResource(event.target.value)}
                placeholder="workspace"
                disabled={busy}
              />
            </div>
          </div>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? "Checking…" : "Check policy"}
          </Button>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}

      {verdict && (
        <p
          role="status"
          className={cn(
            "mt-3 inline-flex items-center gap-2 rounded-[var(--shape-control)] border px-2.5 py-1.5 text-[length:var(--t-12)]",
            verdict.effect === "allow"
              ? "border-success/25 bg-success/10 text-success"
              : "border-destructive/25 bg-destructive/10 text-destructive",
          )}
        >
          <span className="font-medium">{verdict.effect === "allow" ? "Allowed" : "Denied"}</span>
          <span className="text-muted-foreground">
            {verdict.ruleId ? `Rule ${verdict.ruleId}` : "No matching rule"}
          </span>
        </p>
      )}
    </section>
  );
}
