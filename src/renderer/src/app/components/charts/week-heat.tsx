"use client";

/* The hours of a week. Each cell is a drop of light: size and strength both
   carry the count, so it still reads without colour. */

import { useState, type CSSProperties } from "react";
import "./work-charts.css";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function WeekHeat({ moments, label }: { moments: readonly number[]; label: string }) {
  const cells = new Map<string, number>();
  for (const at of moments) {
    const date = new Date(at);
    const key = `${(date.getDay() + 6) % 7}-${date.getHours()}`;
    cells.set(key, (cells.get(key) ?? 0) + 1);
  }
  const most = Math.max(1, ...cells.values());
  const [over, setOver] = useState<{ day: number; hour: number; count: number } | null>(null);
  return (
    <div className="si-heat" role="img" aria-label={label} onPointerLeave={() => setOver(null)}>
      <div className="si-heat-grid">
        {DAYS.map((day, row) => (
          <div key={day} className="si-heat-row">
            <span>{day.slice(0, 3)}</span>
            {Array.from({ length: 24 }, (_, hour) => {
              const count = cells.get(`${row}-${hour}`) ?? 0;
              return (
                <i
                  key={hour}
                  data-on={count > 0 || undefined}
                  data-over={(over?.day === row && over.hour === hour) || undefined}
                  onPointerEnter={() => setOver({ day: row, hour, count })}
                  style={{ "--v": count === 0 ? 0 : 0.28 + 0.72 * Math.sqrt(count / most), "--at": row + hour } as CSSProperties}
                />
              );
            })}
          </div>
        ))}
        <div className="si-heat-row si-heat-hours" aria-hidden>
          <span />
          {Array.from({ length: 24 }, (_, hour) => (
            <em key={hour}>{hour % 6 === 0 ? hour : ""}</em>
          ))}
        </div>
      </div>
      <p aria-live="off">
        {over
          ? `${DAYS[over.day]} at ${over.hour}:00 · ${over.count === 0 ? "nothing" : `${over.count} ${over.count === 1 ? "step" : "steps"}`}`
          : "Point at an hour to see its steps"}
      </p>
    </div>
  );
}
