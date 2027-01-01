/**
 * SelfImpulse OS — seeds/home
 *
 * `seedHome(store, opts?)` — rich, idempotent demo data for the Home space,
 * built on the deterministic fixture builders (`schemas/fixtures`) with the
 * content-bearing fields re-sealed with the REAL Home keyring (the fixture
 * envelopes are placeholders; tools like people_notes_read must be able to
 * open what the seed wrote). Idempotence is a marker audit row
 * ('seed.home.v1') — a second call skips and reports it.
 *
 * The demo persona: one person in Mumbai — Amara, Dad, Priya, Jonas, Mira
 * and Uncle Ted in the people graph; Kyoto in spring under planning beside a
 * booked coastal road trip; a lipid panel with values, an upcoming GP
 * appointment and an iron supplement on the health timeline; a passport
 * that expires SOON on purpose (the vault expiry scan should find it);
 * INR bills ('Mumbai electricity ₹4,120', 'Netflix ₹649', 'Health
 * insurance ₹18,500 quarterly', one overdue broadband); six reminders, three
 * goals with gentle check-ins, two calendar events, two conversations (one
 * already off the record) and three non-sensitive memories written through
 * the real memory service (never 'sensitive' — consent gates stay quiet on
 * boot).
 */

import { systemClock, isoPlusDays, type Clock } from "@/main/os/kernel/clock";
import { newId, osId } from "@/main/os/kernel/ids";
import { memoryFor } from "@/main/os/memory";
import type { SpaceStore } from "@/main/os/storage";
import {
  fixtureConversation,
  homeFixtureBill,
  homeFixtureGoal,
  homeFixtureHealthRecord,
  homeFixtureJournalEntry,
  homeFixturePerson,
  homeFixtureReminder,
  homeFixtureTrip,
  homeFixtureVaultDoc,
} from "@/main/os/schemas/fixtures";
import type { AuditEntry, Conversation, FileRecord, MemoryWriteProposal } from "@/main/os/schemas/shared";
import type { Bill, Goal, HealthRecord, JournalEntry, Person, Reminder, Trip, VaultDoc } from "@/main/os/schemas/home";
import { calendarOf, seal, tableFor } from "@/main/os/tools/home/support";
import type { CalendarEvent } from "@/main/os/tools/home/support";

/** Marker action the idempotence check looks for in the audit table. */
export const SEED_HOME_MARKER = "seed.home.v1";

/** What seedHome returns — row counts per table (skipped=true on re-run). */
export interface SeedHomeCounts {
  skipped: boolean;
  people: number;
  journal: number;
  trips: number;
  health: number;
  bills: number;
  vault: number;
  reminders: number;
  goals: number;
  calendarEvents: number;
  files: number;
  conversations: number;
  memories: number;
}

/** Hours helper for the few sub-day offsets (default clock is injectable). */
function plusHours(iso: string, hours: number): string {
  return new Date(Date.parse(iso) + hours * 3_600_000).toISOString();
}

/**
 * Seed the Home space with curated demo data. Idempotent: when the
 * 'seed.home.v1' marker row exists the call skips everything and returns
 * skipped=true with zero counts. All timestamps derive from `opts.clock`
 * (default: the system clock) so the demo data is always "live" relative to
 * whenever the seed runs.
 */
export async function seedHome(
  store: SpaceStore,
  opts: { clock?: Clock; userId?: string } = {},
): Promise<SeedHomeCounts> {
  const clock = opts.clock ?? systemClock;
  const now = clock.iso();
  const userId = opts.userId ?? "usr_seed_home";
  const fx = { userId, at: now } as const;

  const audit = tableFor<AuditEntry>(store, "audit");
  const marker = await audit.find({ where: { action: SEED_HOME_MARKER }, limit: 1 });
  if (marker.length > 0) {
    return {
      skipped: true,
      people: 0,
      journal: 0,
      trips: 0,
      health: 0,
      bills: 0,
      vault: 0,
      reminders: 0,
      goals: 0,
      calendarEvents: 0,
      files: 0,
      conversations: 0,
      memories: 0,
    };
  }

  /* ---------------- People: the six-person graph ---------------- */

  const personNotes: Readonly<Record<string, string>> = {
    Amara: "Met in the 2019 book club. Vegetarian. Sends the best long voice notes. Hates surprise gifts — plan together.",
    Dad: "Prefers evening calls; mornings are rushed. Misses hearing about the running. Grumbles about the weather app.",
    Priya: "Neighbour and running partner. Keeps a spare key for water emergencies. Bakes on Sundays.",
    Jonas: "Ex-colleague turned climbing friend. Allergic to small talk, loves gear talk. Moved to Hamburg in March.",
    Mira: "Partner. Reads late into the night. Prefers train travel over flights when the route is short.",
    "Uncle Ted": "Calls every few Sundays. Collects stamps and grudges against his internet provider. Send him the occasional photo.",
  };
  const personGifts: Readonly<Record<string, string[]>> = {
    Amara: ["Blue Note vinyl reissue", "Handwritten recipe zine"],
    Dad: ["Wool hiking socks", "A framed photo from the Lisbon trip"],
    Priya: ["Ceramic pour-over set"],
    Jonas: ["Chalk bag in his odd colour scheme"],
    Mira: ["Lisboa city guidebook", "A second bookmark for the nightstand"],
    "Uncle Ted": ["A printed photo, actual paper, with a note"],
  };

  const people: Person[] = [];
  for (let i = 0; i < 6; i += 1) {
    const base = homeFixturePerson(fx);
    const curated: Person = {
      ...base,
      notesEnc: seal(personNotes[base.name] ?? "Notes for this person."),
      giftIdeas: personGifts[base.name] ?? [],
      importantDates:
        base.name === "Amara"
          ? [{ label: "Finished first 10k", date: isoPlusDays(now, -480).slice(0, 10) }]
          : base.name === "Dad"
            ? [{ label: "Retired from the workshop", date: isoPlusDays(now, -900).slice(0, 10) }]
            : base.importantDates,
    };
    people.push(curated);
    await tableFor<Person>(store, "people").put(curated);
  }
  const byName = (name: string): Person => people.find((person) => person.name === name) ?? people[0];

  /* ---------------- Journal: four real entries ---------------- */

  const journalSeed: readonly { base: JournalEntry; text: string }[] = [
    {
      base: homeFixtureJournalEntry(fx),
      text: "Six kilometers before the rain started. Legs felt light after the rest day. The new route past the mill is a keeper.",
    },
    {
      base: homeFixtureJournalEntry(fx),
      text: "Coffee, two chapters, no phone until noon. Should do this more often — the afternoon felt twice as long.",
    },
    {
      base: homeFixtureJournalEntry(fx),
      text: "Said no to the Friday-evening call. Awkward for a minute, fine afterwards. Writing it down so I remember it went fine.",
    },
    {
      base: homeFixtureJournalEntry(fx),
      text: "Slept badly, third night this week. Cutting coffee after two. Not fixing everything today.",
    },
  ];
  const journal: JournalEntry[] = journalSeed.map(({ base, text }, index) => ({
    ...base,
    title: index === 0 ? "Tuesday miles" : index === 1 ? "A good slow morning" : index === 2 ? "Boundary notes" : null,
    mood: index === 0 ? "good" : index === 1 ? "great" : index === 2 ? "ok" : "flat",
    energy: index === 0 ? 4 : index === 1 ? 3 : 2,
    tags: index === 0 ? ["running"] : index === 1 ? ["reading", "slow"] : index === 2 ? ["work-boundary"] : ["sleep"],
    textEnc: seal(text),
    createdAt: isoPlusDays(now, -1 - index),
  }));
  for (const entry of journal) {
    await tableFor<JournalEntry>(store, "journal").put(entry);
  }

  /* ---------------- Trips: Kyoto (planning) + coastal (booked) ---------- */

  const kyoto: Trip = {
    ...homeFixtureTrip(fx),
    title: "Kyoto in spring",
    status: "planning",
    windowStart: isoPlusDays(now, 90),
    windowEnd: isoPlusDays(now, 97),
    budget: { currency: "INR", amount: 185000 },
    options: [
      {
        label: "Direct routing",
        estimate: { currency: "INR", amount: 185000 },
        pros: ["Land rested", "One booking to manage"],
        cons: ["Priced at the top of the budget"],
        flightAvoidsEarly: false,
      },
      {
        label: "Routing with a midday connection",
        estimate: { currency: "INR", amount: 148000 },
        pros: ["Cheaper", "No dawn departures", "Layover in a city worth seeing"],
        cons: ["Connection wait"],
        flightAvoidsEarly: true,
      },
      {
        label: "Flexible dates (±3 days)",
        estimate: { currency: "INR", amount: 126000 },
        pros: ["Lowest price window", "Cherry-blossom odds improve"],
        cons: ["Needs date flexibility"],
        flightAvoidsEarly: true,
      },
    ],
    itinerary: [
      {
        date: isoPlusDays(now, 90).slice(0, 10),
        items: [
          { time: "06:30", label: "Fushimi Inari at dawn", confirmed: true },
          { time: "10:30", label: "Nishiki market walk", confirmed: true },
          { time: null, label: "Evening: find a standing bar", confirmed: false },
        ],
      },
      {
        date: isoPlusDays(now, 91).slice(0, 10),
        items: [
          { time: "09:00", label: "Arashiyama bamboo grove", confirmed: true },
          { time: "14:00", label: "Tea ceremony (the one Mira wants)", confirmed: false },
        ],
      },
      {
        date: isoPlusDays(now, 92).slice(0, 10),
        items: [
          { time: "08:00", label: "Philosopher's path", confirmed: false },
          { time: null, label: "Keep the last day unplanned", confirmed: false },
        ],
      },
    ],
    bookings: [],
    companions: [byName("Mira").id],
    notesEnc: seal("Want the midday routing — no dawn departures. Keep the last day unplanned. Check the tea ceremony dates again before booking."),
  };

  const coast: Trip = {
    ...homeFixtureTrip(fx),
    title: "Coastal road trip",
    status: "booked",
    windowStart: isoPlusDays(now, 35),
    windowEnd: isoPlusDays(now, 40),
    budget: { currency: "INR", amount: 60000 },
    options: [
      {
        label: "Three relaxed days",
        estimate: { currency: "INR", amount: 60000 },
        pros: ["Time to stop where it is pretty", "No night driving"],
        cons: ["One more night's stay"],
        flightAvoidsEarly: true,
      },
      {
        label: "Two long days",
        estimate: { currency: "INR", amount: 44000 },
        cons: ["Long afternoon behind the wheel"],
        pros: ["Cheaper", "Back a day earlier"],
        flightAvoidsEarly: true,
      },
    ],
    itinerary: [
      {
        date: isoPlusDays(now, 35).slice(0, 10),
        items: [
          { time: "07:00", label: "Leave before the traffic", confirmed: true },
          { time: "13:00", label: "Lunch stop past Ratnagiri — the cliff stretch", confirmed: true },
        ],
      },
      {
        date: isoPlusDays(now, 36).slice(0, 10),
        items: [
          { time: "09:30", label: "Slow morning, beach walk", confirmed: false },
          { time: "17:00", label: "Reach the stay before dark", confirmed: true },
        ],
      },
    ],
    bookings: [
      { ref: "CST-8841", kind: "other", status: "booked", price: { currency: "INR", amount: 4100 }, delayAlerts: false },
      { ref: "SAG-INN-12", kind: "hotel", status: "booked", price: { currency: "INR", amount: 8200 }, delayAlerts: false },
    ],
    companions: [byName("Amara").id, byName("Priya").id],
    notesEnc: seal("Amara navigates, Priya picks the playlists. The car is booked; the stay is booked. Leave early to beat the traffic."),
  };
  for (const trip of [kyoto, coast]) {
    await tableFor<Trip>(store, "trips").put(trip);
  }

  /* ---------------- Health: lab values, appointment, medicine ---------- */

  const lipid: HealthRecord = {
    ...homeFixtureHealthRecord(fx),
    kind: "lab_report",
    title: "Lipid panel — annual check",
    occurredAt: isoPlusDays(now, -21),
    dataEnc: seal(
      JSON.stringify({
        testName: "Lipid panel",
        values: [
          { name: "LDL cholesterol", value: 128, unit: "mg/dL", range: "<100" },
          { name: "HDL cholesterol", value: 54, unit: "mg/dL", range: ">40" },
          { name: "HbA1c", value: 5.4, unit: "%", range: "4.0–5.6" },
        ],
      }),
    ),
    doctorQuestions: [
      "Is the LDL trend since last year anything to act on?",
      "Does the HbA1c change anything about my current diet?",
    ],
    nextSteps: ["Repeat panel in six months"],
    followUpAt: isoPlusDays(now, 40),
  };
  const appointment: HealthRecord = {
    ...homeFixtureHealthRecord(fx),
    kind: "appointment",
    title: "GP check-in — Dr. Okafor",
    occurredAt: isoPlusDays(now, 12),
    dataEnc: seal(
      JSON.stringify({
        doctor: "Dr. Okafor",
        clinic: "City Health Centre",
        prepQuestions: ["Bring the lipid trend from last year", "Ask about the iron refill"],
      }),
    ),
    doctorQuestions: ["Ask about the LDL trend", "Ask about the iron refill"],
    nextSteps: ["Book the follow-up ultrasound after the visit"],
    followUpAt: isoPlusDays(now, 19),
  };
  const iron: HealthRecord = {
    ...homeFixtureHealthRecord(fx),
    kind: "medicine",
    title: "Iron supplement refill",
    occurredAt: isoPlusDays(now, -60),
    dataEnc: seal(JSON.stringify({ medicine: "Ferrous sulfate 325 mg", cadence: "daily, with vitamin C", refillDue: "soon" })),
    doctorQuestions: ["Should the dosage change with the new lab values?"],
    nextSteps: ["Order the refill before the Kyoto trip"],
    followUpAt: null,
  };
  for (const record of [lipid, appointment, iron]) {
    await tableFor<HealthRecord>(store, "health").put(record);
  }

  /* ---------------- Bills: INR, one overdue, one paid ------------------ */

  const billSeed: readonly Bill[] = [
    {
      ...homeFixtureBill(fx),
      name: "Mumbai electricity",
      amount: { currency: "INR", value: 4120 },
      dueAt: isoPlusDays(now, 6),
      status: "upcoming",
      recurrence: "monthly",
      source: "bank_readonly",
      paidAt: null,
    },
    {
      ...homeFixtureBill(fx),
      name: "Netflix",
      amount: { currency: "INR", value: 649 },
      dueAt: isoPlusDays(now, 3),
      status: "auto",
      recurrence: "monthly",
      source: "bank_readonly",
      paidAt: null,
    },
    {
      ...homeFixtureBill(fx),
      name: "Health insurance",
      amount: { currency: "INR", value: 18500 },
      dueAt: isoPlusDays(now, 62),
      status: "upcoming",
      recurrence: "quarterly",
      source: "manual",
      paidAt: null,
    },
    {
      ...homeFixtureBill(fx),
      name: "Airtel broadband",
      amount: { currency: "INR", value: 999 },
      dueAt: isoPlusDays(now, -3),
      status: "overdue",
      recurrence: "monthly",
      source: "bank_readonly",
      paidAt: null,
    },
    {
      ...homeFixtureBill(fx),
      name: "Gym membership",
      amount: { currency: "INR", value: 2200 },
      dueAt: isoPlusDays(now, -2),
      status: "paid",
      recurrence: "monthly",
      source: "bank_readonly",
      paidAt: isoPlusDays(now, -2),
    },
  ];
  for (const bill of billSeed) {
    await tableFor<Bill>(store, "bills").put(bill);
  }

  /* ---------------- Vault + sealed file bytes -------------------------- */

  const passportFile: FileRecord = {
    id: newId.fileId(),
    userId,
    space: "home",
    path: "vault/2027/passport.pdf",
    mime: "application/pdf",
    bytesEnc: seal("%PDF-1.7 (sealed placeholder passport bytes)"),
    sizeBytes: 1_240_000,
    keyRef: "key_home_v1",
    sourceKind: "vault",
    expiresAt: isoPlusDays(now, 45),
    createdAt: now,
  };
  const insuranceFile: FileRecord = {
    id: newId.fileId(),
    userId,
    space: "home",
    path: "vault/2027/health-insurance-policy.pdf",
    mime: "application/pdf",
    bytesEnc: seal("%PDF-1.7 (sealed placeholder policy bytes)"),
    sizeBytes: 860_000,
    keyRef: "key_home_v1",
    sourceKind: "vault",
    expiresAt: isoPlusDays(now, 300),
    createdAt: now,
  };
  for (const file of [passportFile, insuranceFile]) {
    await tableFor<FileRecord>(store, "files").put(file);
  }

  const vaultSeed: readonly VaultDoc[] = [
    {
      ...homeFixtureVaultDoc(fx),
      kind: "id",
      title: "Passport — Republic of India",
      expiresAt: isoPlusDays(now, 45), // expiring soon, on purpose
      fileRef: passportFile.id,
      mime: "application/pdf",
      sizeBytes: 1_240_000,
      tags: ["travel", "id"],
    },
    {
      ...homeFixtureVaultDoc(fx),
      kind: "insurance",
      title: "Health insurance policy 2027",
      expiresAt: isoPlusDays(now, 300),
      fileRef: insuranceFile.id,
      mime: "application/pdf",
      sizeBytes: 860_000,
      tags: ["insurance", "health"],
    },
    {
      ...homeFixtureVaultDoc(fx),
      kind: "receipt",
      title: "Laptop purchase receipt",
      expiresAt: null,
      fileRef: null,
      mime: "image/jpeg",
      sizeBytes: 320_000,
      tags: ["taxes", "hardware"],
    },
    {
      ...homeFixtureVaultDoc(fx),
      kind: "warranty",
      title: "Espresso machine warranty",
      expiresAt: isoPlusDays(now, 200),
      fileRef: null,
      mime: "application/pdf",
      sizeBytes: 180_000,
      tags: ["kitchen"],
    },
  ];
  for (const doc of vaultSeed) {
    await tableFor<VaultDoc>(store, "vault").put(doc);
  }

  /* ---------------- Reminders: six real nudges ------------------------- */

  const reminderSeed: readonly { label: string; note: string; dueAt: string; recurrence: Reminder["recurrence"] }[] = [
    { label: "Pay Mumbai electricity", note: "₹4,120 — the direct-debit mandate has a lag", dueAt: isoPlusDays(now, 3), recurrence: null },
    { label: "Call Dad on his birthday", note: "Evening, after eight — mornings are rushed", dueAt: isoPlusDays(now, 5), recurrence: "yearly" },
    { label: "Book the dentist cleaning", note: "The clinic near the book shop", dueAt: isoPlusDays(now, 9), recurrence: null },
    { label: "Renew the passport", note: "It expires soon — start the online application", dueAt: plusHours(now, 3), recurrence: null },
    { label: "Water the plants", note: "The fern twice, the rest once", dueAt: isoPlusDays(now, 2), recurrence: "weekly" },
    { label: "Send Priya the Kyoto photos", note: "The ones from the market walk", dueAt: isoPlusDays(now, -1), recurrence: null },
  ];
  const reminders: Reminder[] = reminderSeed.map((seed, index) => ({
    ...homeFixtureReminder(fx),
    labelBlind: "Personal reminder",
    labelEnc: seal(seed.note ? `${seed.label}\n${seed.note}` : seed.label),
    dueAt: seed.dueAt,
    recurrence: seed.recurrence,
    quietHoursRespect: index !== 5,
    doneAt: null,
    createdAt: now,
  }));
  for (const reminder of reminders) {
    await tableFor<Reminder>(store, "reminders").put(reminder);
  }

  /* ---------------- Goals: three, gentle check-ins ---------------------- */

  const goals: Goal[] = [
    {
      ...homeFixtureGoal(fx),
      title: "Run a 10k under 55:00",
      target: "55:00 at the April time trial",
      by: "by the April time trial",
      status: "active",
      checkIn: { enabled: true, cadenceDays: 7, gentle: true },
      progressLog: [
        { at: isoPlusDays(now, -14), note: "Three 5k runs this week — legs feel good" },
        { at: isoPlusDays(now, -7), note: "One slow 8k in the rain; kept the pace honest" },
      ],
    },
    {
      ...homeFixtureGoal(fx),
      title: "Conversational Japanese (A2)",
      target: "Hold a 10-minute café conversation",
      by: "by autumn",
      status: "active",
      checkIn: { enabled: true, cadenceDays: 14, gentle: true },
      progressLog: [{ at: isoPlusDays(now, -10), note: "Held a 4-minute conversation at the café — ordering went smoothly" }],
    },
    {
      ...homeFixtureGoal(fx),
      title: "Sleep 7.5h on weekdays",
      target: "Weekly average ≥ 7h 30m",
      by: null,
      status: "paused",
      checkIn: { enabled: false, cadenceDays: 30, gentle: true },
      progressLog: [{ at: isoPlusDays(now, -21), note: "Average 7h 12m — trending up, pausing the check-ins for a bit" }],
    },
  ];
  for (const goal of goals) {
    await tableFor<Goal>(store, "goals").put(goal);
  }

  /* ---------------- Calendar events: two ------------------------------- */

  const events: CalendarEvent[] = [
    {
      id: osId("cev"),
      userId,
      space: "home",
      title: "Dentist cleaning",
      at: `${isoPlusDays(now, 8).slice(0, 10)}T10:00:00.000Z`,
      durationMin: 60,
      location: "Smile Dental Clinic",
      notesEnc: seal("Booked through the clinic app; bring the insurance card."),
      source: "home",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: osId("cev"),
      userId,
      space: "home",
      title: "Kyoto: pick the routing option",
      at: `${isoPlusDays(now, 30).slice(0, 10)}T09:00:00.000Z`,
      durationMin: 45,
      location: null,
      notesEnc: seal("Decide direct vs midday connection before the flight prices move."),
      source: "home",
      createdAt: now,
      updatedAt: now,
    },
  ];
  for (const event of events) {
    await calendarOf(store).put(event);
  }

  /* ---------------- Conversations: one on, one off the record ---------- */

  const conversations = [
    { ...fixtureConversation({ ...fx, space: "home" }), title: "Weekend planning", mode: "chat" as const },
    { ...fixtureConversation({ ...fx, space: "home" }), title: "Just between us", mode: "off_record" as const },
  ];
  for (const conversation of conversations) {
    await tableFor<Conversation>(store, "conversations").put(conversation);
  }

  /* ---------------- Memories: three, written properly ------------------ */
  // Never 'sensitive' here: the consent gate would need the user, and the
  // demo boot should not open with pending approval questions.

  const memoryService = memoryFor("home", store, { clock, userId });
  const proposals: readonly MemoryWriteProposal[] = [
    {
      type: "people",
      content: "Dad prefers evening calls — mornings are rushed.",
      sourceKind: "user",
      sourceRef: null,
      sensitivity: "normal",
      confidence: 0.9,
    },
    {
      type: "life_fact",
      content: "Keeps Monday evenings free for the family call.",
      sourceKind: "user",
      sourceRef: null,
      sensitivity: "normal",
      confidence: 0.9,
    },
    {
      type: "preference",
      content: "Prefers train travel over flights when the route is under six hours.",
      sourceKind: "user",
      sourceRef: null,
      sensitivity: "normal",
      confidence: 0.85,
    },
  ];
  let memories = 0;
  for (const proposal of proposals) {
    const result = await memoryService.proposeWrite(proposal, { offRecord: false });
    if (result.status === "written") memories += 1;
  }

  /* ---------------- Marker + counts ------------------------------------ */

  const markerEntry: AuditEntry = {
    id: newId.auditId(),
    userId,
    space: "home",
    actor: "system",
    action: SEED_HOME_MARKER,
    objectRef: "seed.home",
    result: "ok",
    createdAt: now,
  };
  await audit.put(markerEntry);
  await store.flush();

  return {
    skipped: false,
    people: people.length,
    journal: journal.length,
    trips: [kyoto, coast].length,
    health: [lipid, appointment, iron].length,
    bills: billSeed.length,
    vault: vaultSeed.length,
    reminders: reminders.length,
    goals: goals.length,
    calendarEvents: events.length,
    files: [passportFile, insuranceFile].length,
    conversations: conversations.length,
    memories,
  };
}
