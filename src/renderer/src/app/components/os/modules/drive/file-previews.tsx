"use client";

/* ============================================================================
   DRIVE module — the no-preview surface
   ----------------------------------------------------------------------------
   Where the app honestly cannot render a file: binary bytes it will not
   decode, or a file whose body the source never provided. It shows the
   metadata that IS known (name, size, modified time, kind) and says why
   there is no preview. It never composes a believable stand-in body.
   ========================================================================= */

import { FileX } from '@/components/ui/icons';
import { EmptyState, formatBytes, timeAgo } from "@/components/os/primitives";

export function NoPreview({
  name,
  sizeBytes,
  updatedAt,
  language,
  reason,
  agentName,
}: {
  name: string;
  sizeBytes?: number;
  updatedAt?: string;
  language?: string;
  /** why the content is not shown — binary, too large, or not provided */
  reason: string;
  agentName?: string;
}) {
  const meta = [
    language ? language.toUpperCase() : null,
    sizeBytes != null ? formatBytes(sizeBytes) : null,
    updatedAt ? `modified ${timeAgo(updatedAt)}` : null,
    agentName ? `last touched by ${agentName}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mx-auto max-w-md">
      <EmptyState
        icon={FileX}
        title="No preview available"
        description={`${name}${meta ? ` (${meta})` : ""} — ${reason}`}
      />
    </div>
  );
}
