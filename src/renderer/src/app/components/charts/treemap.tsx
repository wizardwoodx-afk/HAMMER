"use client";

/* Areas inside areas: who did the work, and which chats it went into. */

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { squarify } from "./treemap-layout";
import "./work-charts.css";

export interface TreemapLeaf {
  key: string;
  label: string;
  value: number;
}
export interface TreemapGroup {
  key: string;
  label: string;
  color: string;
  mark?: ReactNode;
  leaves: TreemapLeaf[];
}

export function Treemap({
  groups,
  height = 320,
  format,
  onPick,
  label,
}: {
  groups: readonly TreemapGroup[];
  height?: number;
  format: (value: number) => string;
  onPick?: (leaf: TreemapLeaf) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const plots = useMemo(() => {
    const totals = groups.map((group) => ({ key: group.key, value: group.leaves.reduce((sum, leaf) => sum + leaf.value, 0) }));
    return squarify(totals, width, height).map((block) => {
      const group = groups.find((entry) => entry.key === block.key)!;
      const total = totals.find((entry) => entry.key === block.key)!.value;
      const headed = block.h > 84 && block.w > 92;
      const top = headed ? 38 : 6;
      return {
        block,
        group,
        total,
        headed,
        top,
        leaves: squarify(group.leaves, Math.max(0, block.w - 16), Math.max(0, block.h - top - 10)),
      };
    });
  }, [groups, width, height]);

  return (
    <div ref={ref} role="group" aria-label={label} className="si-treemap" style={{ height }}>
      {plots.map(({ block, group, total, headed, top, leaves }) => {
        const most = Math.max(...group.leaves.map((leaf) => leaf.value));
        return (
          <section key={group.key} aria-label={`${group.label}: ${format(total)}`} className="si-plot" style={{ transform: `translate(${block.x}px, ${block.y}px)`, width: block.w, height: block.h, "--k": group.color } as CSSProperties}>
            {headed && (
              <header>
                {group.mark}
                <b>{group.label}</b>
                {block.w > 168 && <span>{format(total)}</span>}
              </header>
            )}
            {leaves.map((leaf) => {
              const item = group.leaves.find((entry) => entry.key === leaf.key)!;
              const roomy = leaf.w > 62 && leaf.h > 30;
              /* a title wraps as far as its tile allows before it is cut */
              const lines = Math.max(1, Math.floor((leaf.h - (leaf.h > 48 ? 34 : 14)) / 15));
              return (
                <button
                  key={leaf.key}
                  type="button"
                  title={`${item.label}: ${format(item.value)}`}
                  aria-label={`${item.label}: ${format(item.value)}`}
                  onClick={() => onPick?.(item)}
                  style={{ transform: `translate(${leaf.x + 8}px, ${leaf.y + top}px)`, width: leaf.w, height: leaf.h, "--deep": `${Math.round(24 + 52 * Math.sqrt(item.value / most))}%` } as CSSProperties}
                >
                  <span>
                    {roomy && <b style={{ WebkitLineClamp: lines }}>{item.label}</b>}
                    {roomy && leaf.h > 48 && <i>{format(item.value)}</i>}
                  </span>
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
