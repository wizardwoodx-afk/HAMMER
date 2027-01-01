/* When an automation runs, in words a person would say, and the next few times
   it will. Schedules are stored as five-part cron lines; nobody has to read one. */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface Rule {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  anyDom: boolean;
  anyDow: boolean;
}

function field(text: string, low: number, high: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[3] ? Number(m[3]) : 1;
    const from = m[1] === undefined ? low : Number(m[1]);
    const to = m[2] !== undefined ? Number(m[2]) : m[1] === undefined || m[3] ? high : from;
    if (step < 1 || from < low || to > high || from > to) return null;
    for (let value = from; value <= to; value += step) out.add(value);
  }
  return out;
}

function read(cron: string): Rule | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minute = field(parts[0]!, 0, 59);
  const hour = field(parts[1]!, 0, 23);
  const dom = field(parts[2]!, 1, 31);
  const month = field(parts[3]!, 1, 12);
  const week = field(parts[4]!, 0, 7);
  if (!minute || !hour || !dom || !month || !week) return null;
  const dow = new Set([...week].map((day) => day % 7));
  return { minute, hour, dom, month, dow, anyDom: parts[2]!.startsWith("*"), anyDow: parts[4]!.startsWith("*") };
}

const clock = (hour: number, minute: number) =>
  new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "Every weekday at 8:30 am". `null` when only the cron line itself says it. */
export function whenWords(cron: string): string | null {
  const rule = read(cron);
  if (!rule || rule.month.size !== 12) return null;
  if (rule.hour.size === 24 && rule.anyDom && rule.anyDow) {
    if (rule.minute.size === 60) return "Every minute";
    if (rule.minute.size === 1) return "Every hour";
    const gap = 60 / rule.minute.size;
    return Number.isInteger(gap) && [...rule.minute].every((m) => m % gap === 0) ? `Every ${gap} minutes` : null;
  }
  if (rule.minute.size !== 1 || rule.hour.size > 3) return null;
  const minute = [...rule.minute][0]!;
  const at = [...rule.hour].sort((a, b) => a - b).map((hour) => clock(hour, minute)).join(" and ");
  if (rule.anyDom && rule.anyDow) return `Every day at ${at}`;
  if (rule.anyDom) {
    const days = [...rule.dow].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    const key = days.join(",");
    if (key === "1,2,3,4,5") return `Every weekday at ${at}`;
    if (key === "6,0") return `Weekends at ${at}`;
    return `Every ${days.map((day) => DAYS[day]).join(" and ")} at ${at}`;
  }
  if (rule.anyDow && rule.dom.size === 1) return `Day ${[...rule.dom][0]} of every month at ${at}`;
  return null;
}

/** The runs due from `from` until `until`, soonest first, at most `most`. */
export function nextRuns(cron: string, from: Date, until: Date, most = 200): Date[] {
  const rule = read(cron);
  const out: Date[] = [];
  if (!rule) return out;
  const day = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const hours = [...rule.hour].sort((a, b) => a - b);
  const minutes = [...rule.minute].sort((a, b) => a - b);
  for (; day <= until; day.setDate(day.getDate() + 1)) {
    if (!rule.month.has(day.getMonth() + 1)) continue;
    const dom = rule.dom.has(day.getDate());
    const dow = rule.dow.has(day.getDay());
    /* cron's own rule: with both a date and a weekday given, either will do */
    if (!(rule.anyDom || rule.anyDow ? dom && dow : dom || dow)) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
        if (at <= from) continue;
        if (at > until || out.length >= most) return out;
        out.push(at);
      }
    }
  }
  return out;
}

/** "Today at 6:00 pm", "Tomorrow at 9:00 am", "Monday at 9:00 am", "4 Jan at 9:00 am". */
export function dayWords(at: Date, now: Date): string {
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(at) - start(now)) / 86_400_000);
  const day =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : days > 1 && days < 7
          ? DAYS[at.getDay()]!
          : at.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `${day} at ${clock(at.getHours(), at.getMinutes())}`;
}
