/**
 * Natural-language schedule intent parsing for chat.
 *
 * The user should be able to SAY the schedule in chat — "wake me at 9am
 * tomorrow to check the build", "remind me in 10 minutes to…", "every
 * weekday at 8:30 summarize the inbox" — and have the agent create it
 * directly, no form-filling. This parser is deterministic (the same class
 * of typed pattern extraction the memory engine uses): relative offsets,
 * clock times today/tomorrow, daily/weekday/hourly recurrences. It
 * returns null when the text carries no scheduling intent + parseable
 * time, so callers can safely run it over every user message.
 */

export interface ScheduleIntent {
  /** Cron expression (5-field). */
  cron: string
  /** True for one-time schedules (auto-disable after firing). */
  oneShot: boolean
  /** What the agent should do when it fires (the "to …" clause). */
  prompt: string
  /** Short human title derived from the prompt. */
  title: string
  /** Human description of when it fires, for confirmations. */
  whenLabel: string
}

const INTENT_RE = /\b(remind me|wake me|schedule|set (?:a )?(?:reminder|alarm)|ping me|nudge me|every (?:\d+\s+minutes?|day|weekday|morning|evening|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/**
 * Dedupe key for prompts: lowercase, punctuation-stripped, leading
 * reminder verbs ("remind SelfImpulse to…", "wake me to…") removed — the tool
 * path and the chat-fallback path phrase the same instruction
 * differently, and both must dedupe to one schedule.
 */
export function normalizeSchedulePromptKey(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .replace(/^\s*(remind|wake|ping|nudge|schedule)\s+(?:\S+\s+){0,2}?to\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function titleFromPrompt(prompt: string): string {
  const t = prompt.trim().replace(/\s+/g, ' ')
  return t.length <= 64 ? t : `${t.slice(0, 61)}…`
}

function clockToMinutes(raw: string): number | null {
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(raw)
  if (!m) return null
  let hour = Number(m[1])
  const minute = m[2] ? Number(m[2]) : 0
  const suffix = m[3]?.toLowerCase()
  if (suffix === 'pm' && hour < 12) hour += 12
  if (suffix === 'am' && hour === 12) hour = 0
  if (hour > 23 || minute > 59) return null
  return hour * 60 + minute
}

function promptFrom(text: string): string {
  const to = /\bto\s+(.+)$/is.exec(text)
  if (to) return to[1]!.trim().replace(/[.!?]+$/, '')
  const cleaned = text
    .replace(INTENT_RE, '')
    .replace(/\b(in \d+\s*(?:minutes?|mins?|hours?|hrs?)|tomorrow|today|tonight|at \d{1,2}(?::\d{2})?\s*(?:am|pm)?|every (?:day|weekday|morning|evening|hour))\b/gi, '')
    .replace(/^\s*(to|please|at|on)\s+/i, '')
    .trim()
  return cleaned || text.trim()
}

export function parseScheduleIntent(text: string, now: Date = new Date()): ScheduleIntent | null {
  const sentence = String(text || '').trim()
  if (!sentence || !INTENT_RE.test(sentence)) return null

  const prompt = promptFrom(sentence)
  if (prompt.length < 3) return null
  const title = titleFromPrompt(prompt)

  // Recurring patterns first ("every weekday at 8:30", "every hour")
  const everyMinutes = /every\s+(\d+)\s+minutes?/i.exec(sentence)
  if (everyMinutes) {
    const n = Math.min(59, Math.max(1, Number(everyMinutes[1])))
    return { cron: `*/${n} * * * *`, oneShot: false, prompt, title, whenLabel: `every ${n} minute(s)` }
  }
  if (/every\s+hour\b/i.test(sentence)) {
    return { cron: '0 * * * *', oneShot: false, prompt, title, whenLabel: 'every hour' }
  }
  const clockMatch = /\bat\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i.exec(sentence) ??
    /\b(\d{1,2}:\d{2}\s*(?:am|pm)?)\b/i.exec(sentence)
  const clockMins = clockMatch ? clockToMinutes(clockMatch[1]!) : null

  if (clockMins !== null) {
    const hour = Math.floor(clockMins / 60)
    const minute = clockMins % 60
    const weekdayWord = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b/i.exec(sentence)
    const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    if (weekdayWord) {
      const dow = dayNames.indexOf(weekdayWord[1]!.toLowerCase())
      return {
        cron: `${minute} ${hour} * * ${dow}`,
        oneShot: false, prompt, title,
        whenLabel: `every ${weekdayWord[1]} at ${pad(hour)}:${pad(minute)}`
      }
    }
    if (/\bevery\s+(weekday|day|morning|evening)\b/i.test(sentence)) {
      const weekdayOnly = /weekday/i.test(sentence)
      return {
        cron: `${minute} ${hour} * * ${weekdayOnly ? '1-5' : '*'}`,
        oneShot: false, prompt, title,
        whenLabel: `${weekdayOnly ? 'every weekday' : 'every day'} at ${pad(hour)}:${pad(minute)}`
      }
    }
    const when = new Date(now)
    when.setHours(hour, minute, 0, 0)
    const tomorrow = /tomorrow/i.test(sentence)
    if (tomorrow || when.getTime() <= now.getTime()) when.setDate(when.getDate() + 1)
    return {
      cron: `${when.getMinutes()} ${when.getHours()} ${when.getDate()} ${when.getMonth() + 1} *`,
      oneShot: true, prompt, title,
      whenLabel: when.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    }
  }

  // Relative offsets: "in 10 minutes", "in 2 hours"
  const rel = /\bin\s+(\d+)\s*(minutes?|mins?|hours?|hrs?)\b/i.exec(sentence)
  if (rel) {
    const amount = Number(rel[1])
    const unit = rel[2]!.toLowerCase()
    const deltaMs = unit.startsWith('h') ? amount * 3_600_000 : amount * 60_000
    const when = new Date(now.getTime() + deltaMs)
    // Cron has minute precision: round up so a sub-minute remainder never
    // fires in the past.
    if (when.getSeconds() > 0) when.setMinutes(when.getMinutes() + 1, 0, 0)
    return {
      cron: `${when.getMinutes()} ${when.getHours()} ${when.getDate()} ${when.getMonth() + 1} *`,
      oneShot: true, prompt, title,
      whenLabel: `in ${amount} ${unit} (${when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })})`
    }
  }

  return null
}
