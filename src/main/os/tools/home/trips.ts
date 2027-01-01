/**
 * SelfImpulse OS — tools/home/trips
 *
 * trip_option_draft (seed row: free), trip_booking_create (seed row:
 * confirm, irreversible, external), trip_itinerary_day_add (notify) and
 * trip_delay_alerts_toggle (notify).
 *
 * Booking model, in one breath: the RUN IS THE PROPOSAL. run() writes the
 * booking row with status 'pending_approval' AND stages a pending approval
 * record bound to sha256(exact args) in the shared approvals table; nothing
 * is booked or charged yet. When the user approves and the same call runs
 * again, the tool finds the approved, unexpired approval and only then
 * writes the booking as 'booked' (and the trip as 'booked'). The approval
 * lifecycle in policy/approval owns the decision; this tool only stages and
 * honors it.
 */

import { z } from "zod";
import { osId, newId } from "@/main/os/kernel/ids";
import { zTripBookingKind, type Trip, type TripBooking, type TripDay, type TripDayItem } from "@/main/os/schemas/home";
import { zCurrency, zDateDay, zId, zIso, zTime } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import {
  approvedFor,
  guarded,
  moneyText,
  nowIso,
  previewOf,
  resolveTrip,
  seal,
  stageApproval,
  toolError,
  tripsOf,
  writeAudit,
} from "./support";

/** Round to 2 decimals — estimates never carry float dust. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Build the three curated candidate options a draft trip carries. */
function draftOptions(currency: string, budget: number | null): Trip["options"] {
  const est = (factor: number): { currency: string; amount: number | null } => ({
    currency,
    amount: budget === null ? null : round2(budget * factor),
  });
  return [
    {
      label: "Direct routing",
      estimate: est(1),
      pros: ["Land rested", "One booking to manage"],
      cons: ["Priced at the top of the budget"],
      flightAvoidsEarly: false,
    },
    {
      label: "Routing with a midday connection",
      estimate: est(0.78),
      pros: ["Cheaper", "Avoids the early-morning departure you dislike", "Layover in a city worth seeing"],
      cons: ["Connection wait"],
      flightAvoidsEarly: true,
    },
    {
      label: "Flexible dates (±3 days)",
      estimate: est(0.68),
      pros: ["Lowest price window", "Same arrival-day options"],
      cons: ["Needs date flexibility"],
      flightAvoidsEarly: true,
    },
  ];
}

/* ---------------------------------------------------------------- */
/* trip_option_draft                                                 */
/* ---------------------------------------------------------------- */

/** Input accepted by trip_option_draft (mirrors the sim planner's shape). */
const tripOptionInput = z
  .object({
    destination: z.string().min(1).max(200).nullish(),
    windowStart: zIso.nullish(),
    windowEnd: zIso.nullish(),
    budgetTotal: z.number().min(0).nullish(),
    budgetCurrency: zCurrency.optional(),
    /** Free-text preferences ("avoids early flights", "no red-eyes"). */
    preferences: z.array(z.string().min(1)).optional(),
    title: z.string().min(1).max(200).optional(),
  })
  .passthrough();

/** Args type for trip_option_draft. */
export type TripOptionArgs = z.infer<typeof tripOptionInput>;

/**
 * trip_option_draft — draft a trip with three candidate routings inside the
 * budget (unpriced when no budget is known yet). Drafts touch nothing
 * outside the space: level free, fully reversible, nothing booked.
 */
export const tripOptionDraft: ToolDef<TripOptionArgs> = {
  name: "trip_option_draft",
  title: "Draft trip options",
  description:
    "Draft a trip: window, budget and three candidate options with estimates — a planning sketch, " +
    "nothing is booked or held.",
  space: "home",
  level: "free",
  reversible: true,
  input: tripOptionInput,
  preview(args) {
    const dest = args.destination ?? "your next trip";
    const budget = moneyText(args.budgetTotal ?? null, args.budgetCurrency ?? "INR");
    return previewOf(`Draft three trip options for ${dest}`, {
      amountOrCount: budget ? `budget ${budget}` : "budget unset",
      dataDestination: "trips (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const currency = args.budgetCurrency ?? "INR";
      const destination = args.destination ?? null;
      const preferences = args.preferences ?? [];
      const trip: Trip = {
        id: newId.tripId(),
        userId: tctx.ctx.userId,
        space: "home",
        title: args.title ?? (destination ? `Trip to ${destination}` : "Trip idea"),
        status: "planning",
        windowStart: args.windowStart ?? null,
        windowEnd: args.windowEnd ?? null,
        budget: { currency, amount: args.budgetTotal ?? null },
        options: draftOptions(currency, args.budgetTotal ?? null),
        itinerary: [],
        bookings: [],
        companions: [],
        notesEnc: seal(`Drafted from preferences: ${preferences.join("; ") || "none"}`),
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      await tripsOf(tctx.store).put(trip);
      await writeAudit(tctx, "trip.option_draft", trip.id);
      return {
        ok: true,
        summary: `${trip.options.length} options drafted for ${destination ?? trip.title}` +
          (args.budgetTotal != null ? ` within ${moneyText(args.budgetTotal, currency)}` : ""),
        data: { tripId: trip.id, optionsCount: trip.options.length, status: trip.status, budget: trip.budget },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* trip_booking_create                                               */
/* ---------------------------------------------------------------- */

/** Input accepted by trip_booking_create (mirrors the sim planner's shape). */
const tripBookingInput = z
  .object({
    tripId: zId.optional(),
    /** Which drafted option the booking prices against (1-based). */
    optionNumber: z.number().int().min(1).max(9).nullish(),
    kind: zTripBookingKind.optional(),
    /** Booking reference; a hold ref is minted when absent. */
    ref: z.string().min(1).max(64).optional(),
    price: z.object({ currency: zCurrency, amount: z.number().min(0) }).nullish(),
    delayAlerts: z.boolean().optional(),
    /** Sim planner fields carried for context. */
    windowStart: zIso.nullish(),
    destination: z.string().min(1).max(200).nullish(),
    confirmed: z.boolean().optional(),
    note: z.string().max(2000).optional(),
  })
  .passthrough();

/** Args type for trip_booking_create. */
export type TripBookingArgs = z.infer<typeof tripBookingInput>;

/**
 * trip_booking_create — stage a booking. The run is the proposal: the booking
 * row lands with status 'pending_approval' plus a pending approval bound to
 * sha256(exact args); nothing is charged or booked. The same call running
 * again after the user approved writes the booking as 'booked'.
 */
export const tripBookingCreate: ToolDef<TripBookingArgs> = {
  name: "trip_booking_create",
  title: "Book a trip option",
  description:
    "Place a booking for a trip option. First it only HOLDS the seat: the booking lands as " +
    "'pending_approval' with an approval request — nothing is booked or charged until you approve it. " +
    "After your approval, the same call books for real.",
  space: "home",
  level: "confirm",
  reversible: false,
  externalSideEffect: true,
  input: tripBookingInput,
  preview(args) {
    const kind = args.kind ?? "flight";
    const dest = args.destination ?? "your trip";
    const price = args.price ? moneyText(args.price.amount, args.price.currency) : null;
    return previewOf(`Book the ${kind} for ${dest} — hold placed, nothing charged`, {
      amountOrCount: price ?? "price on the option estimate",
      reversible: false,
      dataDestination: "travel booking (external, after your approval)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      let trip = await resolveTrip(tctx.store, { tripId: args.tripId });
      if (trip === null) {
        // No trip yet: create the shell so the booking has a home.
        trip = {
          id: newId.tripId(),
          userId: tctx.ctx.userId,
          space: "home",
          title: args.destination ? `Trip to ${args.destination}` : "Trip idea",
          status: "planning",
          windowStart: args.windowStart ?? null,
          windowEnd: null,
          budget: { currency: "INR", amount: null },
          options: [],
          itinerary: [],
          bookings: [],
          companions: [],
          notesEnc: seal(args.note ?? "Booking-first trip"),
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        await tripsOf(tctx.store).put(trip);
      }

      const kind = args.kind ?? "flight";
      const option = args.optionNumber ? trip.options[args.optionNumber - 1] : undefined;
      const optionEstimate: TripBooking["price"] =
        option !== undefined && option.estimate.amount !== null
          ? { currency: option.estimate.currency, amount: option.estimate.amount }
          : null;
      const price: TripBooking["price"] = args.price ?? optionEstimate;
      const approved = await approvedFor(tctx, "trip_booking_create", args);

      // The staged hold of the same kind is what the approval confirms:
      // keep ITS ref (the hold becomes the booking) instead of minting a
      // second one — the re-run after approval flips it to 'booked'.
      const pendingHold = trip.bookings.find((row) => row.status === "pending_approval" && row.kind === kind);
      const ref = (approved && pendingHold ? pendingHold.ref : undefined) ?? args.ref ?? `HOLD-${osId("bkg")}`;
      const booking: TripBooking = {
        ref,
        kind,
        status: approved ? "booked" : "pending_approval",
        price: price ?? (approved && pendingHold ? pendingHold.price : null),
        delayAlerts: args.delayAlerts ?? true,
      };

      const nextBookings = trip.bookings.some((row) => row.ref === ref)
        ? trip.bookings.map((row) => (row.ref === ref ? booking : row))
        : [...trip.bookings, booking];
      const nextStatus = approved && trip.status === "planning" ? "booked" : trip.status;
      await tripsOf(tctx.store).update(trip.id, (row) => ({
        ...row,
        bookings: nextBookings,
        status: nextStatus,
        updatedAt: nowIso(),
      }));

      if (approved === null) {
        const { approval } = await stageApproval(
          tctx,
          "trip_booking_create",
          args,
          previewOf(`Book the ${kind} on ${trip.title} — hold placed, nothing charged`, {
            amountOrCount: price ? moneyText(price.amount, price.currency) : "price on confirmation",
            reversible: false,
            dataDestination: "travel booking (external, after your approval)",
          }),
          "single",
        );
        await writeAudit(tctx, "trip.booking_stage", trip.id);
        return {
          ok: true,
          summary: `Hold placed on ${trip.title} — ${ref}, pending your confirmation. Nothing is charged or booked yet.`,
          data: { tripId: trip.id, bookingRef: ref, status: booking.status, approvalId: approval.id },
        };
      }

      await writeAudit(tctx, "trip.booking_create", trip.id);
      return {
        ok: true,
        summary: `Booked: ${kind} ${ref} on ${trip.title}` +
          (price ? ` for ${moneyText(price.amount, price.currency)}` : ""),
        data: { tripId: trip.id, bookingRef: ref, status: "booked", approvalId: approved.id },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* trip_itinerary_day_add                                            */
/* ---------------------------------------------------------------- */

/** Input accepted by trip_itinerary_day_add. */
const itineraryDayInput = z
  .object({
    tripId: zId.optional(),
    date: zDateDay,
    items: z
      .array(
        z
          .object({
            time: zTime.nullish(),
            label: z.string().min(1).max(300),
            confirmed: z.boolean().optional(),
          })
          .passthrough(),
      )
      .optional(),
    /** Shorthand for a single item when `items` is absent. */
    time: zTime.nullish(),
    label: z.string().min(1).max(300).optional(),
    confirmed: z.boolean().optional(),
  })
  .passthrough();

/** Args type for trip_itinerary_day_add. */
export type ItineraryDayArgs = z.infer<typeof itineraryDayInput>;

/**
 * trip_itinerary_day_add — add (or merge into) one day of the itinerary;
 * re-running the same date merges items rather than duplicating the day.
 */
export const tripItineraryDayAdd: ToolDef<ItineraryDayArgs> = {
  name: "trip_itinerary_day_add",
  title: "Add a trip itinerary day",
  description: "Sketch one day of a trip: timed items, untimed ideas, and which ones are already confirmed.",
  space: "home",
  level: "notify",
  reversible: true,
  input: itineraryDayInput,
  preview(args) {
    return previewOf(`Add a day (${args.date}) to a trip itinerary`, {
      amountOrCount: `${args.items?.length ?? 1} item(s)`,
      dataDestination: "trips (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const trip = await resolveTrip(tctx.store, { tripId: args.tripId });
      if (trip === null) {
        return toolError("not_found", "no trip to add the day to — draft the trip first", { tool: "trip_itinerary_day_add" });
      }
      const incoming: TripDayItem[] =
        args.items && args.items.length > 0
          ? args.items.map((item) => ({
              time: item.time ?? null,
              label: item.label,
              confirmed: item.confirmed ?? false,
            }))
          : args.label
            ? [{ time: args.time ?? null, label: args.label, confirmed: args.confirmed ?? false }]
            : [];
      if (incoming.length === 0) {
        return toolError("schema_invalid", "itinerary day needs items or a label", { tool: "trip_itinerary_day_add" });
      }
      const existingDay = trip.itinerary.find((day) => day.date === args.date);
      const day: TripDay = existingDay
        ? { date: args.date, items: [...existingDay.items, ...incoming] }
        : { date: args.date, items: incoming };
      const itinerary = existingDay
        ? trip.itinerary.map((row) => (row.date === args.date ? day : row))
        : [...trip.itinerary, day];
      await tripsOf(tctx.store).update(trip.id, (row) => ({ ...row, itinerary, updatedAt: nowIso() }));
      await writeAudit(tctx, "trip.itinerary_day_add", trip.id);
      return {
        ok: true,
        summary: `Day ${args.date} added to ${trip.title} (${day.items.length} items)`,
        data: { tripId: trip.id, date: args.date, itemCount: day.items.length, days: itinerary.length },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* trip_delay_alerts_toggle                                          */
/* ---------------------------------------------------------------- */

/** Input accepted by trip_delay_alerts_toggle. */
const delayAlertsInput = z
  .object({
    tripId: zId.optional(),
    /** Booking ref to toggle; defaults to the trip's first booking. */
    bookingRef: z.string().min(1).max(64).optional(),
    on: z.boolean(),
  })
  .passthrough();

/** Args type for trip_delay_alerts_toggle. */
export type DelayAlertsArgs = z.infer<typeof delayAlertsInput>;

/**
 * trip_delay_alerts_toggle — turn delay/cancellation watching on or off for
 * one booking (or the trip's first booking when no ref is given).
 */
export const tripDelayAlertsToggle: ToolDef<DelayAlertsArgs> = {
  name: "trip_delay_alerts_toggle",
  title: "Toggle delay alerts for a booking",
  description: "Watch (or stop watching) a booked flight/hotel/train for delays and cancellations.",
  space: "home",
  level: "notify",
  reversible: true,
  input: delayAlertsInput,
  preview(args) {
    return previewOf(`${args.on ? "Turn on" : "Turn off"} delay alerts for a booking`, {
      dataDestination: "trips (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const trip = await resolveTrip(tctx.store, { tripId: args.tripId });
      if (trip === null || trip.bookings.length === 0) {
        return toolError("not_found", "no booking to watch — book (or hold) something first", { tool: "trip_delay_alerts_toggle" });
      }
      const ref = args.bookingRef ?? trip.bookings[0].ref;
      const target = trip.bookings.find((row) => row.ref === ref);
      if (!target) {
        return toolError("not_found", `booking ${ref} not on this trip`, { tool: "trip_delay_alerts_toggle" });
      }
      await tripsOf(tctx.store).update(trip.id, (row) => ({
        ...row,
        bookings: row.bookings.map((book) => (book.ref === ref ? { ...book, delayAlerts: args.on } : book)),
        updatedAt: nowIso(),
      }));
      await writeAudit(tctx, "trip.delay_alerts_toggle", trip.id);
      return {
        ok: true,
        summary: args.on
          ? `Watching ${ref} on ${trip.title} for delays.`
          : `Stopped watching ${ref} on ${trip.title}.`,
        data: { tripId: trip.id, bookingRef: ref, delayAlerts: args.on },
      };
    });
  },
};

/** All trip-domain tools (see tools/home/index.ts for the barrel). */
export const TRIP_TOOLS: readonly ToolDef[] = [
  tripOptionDraft,
  tripBookingCreate,
  tripItineraryDayAdd,
  tripDelayAlertsToggle,
];
