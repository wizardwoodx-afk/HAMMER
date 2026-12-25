"use client";

/* ============================================================================
   SETTINGS · MODEL DIALOG
   ----------------------------------------------------------------------------
   Add or rename one declared model id. The id is stored verbatim in settings;
   the parent decides how to persist it and reports whether the write landed.
   ========================================================================= */

import { useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldLabel, GhostButton, PrimaryButton, TextInput } from "./shared";

export function ModelDialog({
  open,
  onOpenChange,
  mode,
  providerName,
  initialValue = "",
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "add" | "rename";
  providerName: string;
  initialValue?: string;
  /** Resolves true when the write landed and the dialog should close. */
  onSubmit: (value: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState(initialValue);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    setSaving(false);
  }, [open, initialValue]);

  const submit = async () => {
    const trimmed = value.trim();
    if (!trimmed) {
      toast.error("Enter a model id", { description: "It is exactly what the provider expects." });
      return;
    }
    setSaving(true);
    try {
      const saved = await onSubmit(trimmed);
      if (saved) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md rounded-xl">
        <DialogHeader>
          <DialogTitle className="text-[length:var(--t-15)]">
            {mode === "add" ? `Add model to ${providerName}` : `Rename model in ${providerName}`}
          </DialogTitle>
          <DialogDescription className="text-[length:var(--t-13)] leading-relaxed">
            The model id is stored verbatim in settings and used for routing. No pricing, context or
            speed metadata is invented for it.
          </DialogDescription>
        </DialogHeader>

        <div>
          <FieldLabel htmlFor="model-id">Model id</FieldLabel>
          <TextInput
            id="model-id"
            mono
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void submit()}
            placeholder="your-model-id"
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <DialogFooter>
          <GhostButton onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </GhostButton>
          <PrimaryButton onClick={() => void submit()} spinning={saving} disabled={saving}>
            {mode === "add" ? "Add model" : "Save name"}
          </PrimaryButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
