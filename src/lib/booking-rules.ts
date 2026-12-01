import type { Booking, Status, User } from "./seed";

export const FLOW: Record<Booking["type"], Status[]> = {
  fitness: ["confirmed", "in_progress", "completed"],
  meal: ["confirmed", "in_progress", "out_for_delivery", "completed"],
  medicine: ["pending_review", "confirmed", "out_for_delivery", "completed"],
  therapy: ["confirmed", "in_progress", "completed"],
};

/** Finished one way or another: no longer "active" anywhere in the app. */
export const CLOSED: Status[] = ["completed", "cancelled", "missed"];
export const isClosed = (b: Pick<Booking, "status">) => CLOSED.includes(b.status);
/** Sessions not started within this long of their start time count as not attended (Cloud marks them the same way). */
export const MISSED_AFTER_MS = 60 * 60 * 1000;
export const REPORT_DAYS = 7;

/**
 * Status to show. A coach or therapist session still "Confirmed" an hour after its start is shown as
 * "missed" straight away, even before Cloud's close_overdue_bookings() has saved it.
 */
export function shownStatus(b: Pick<Booking, "status" | "type" | "when">, now = new Date()): Status {
  return (b.type === "fitness" || b.type === "therapy") && b.status === "confirmed" && now.getTime() - new Date(b.when).getTime() > MISSED_AFTER_MS ? "missed" : b.status;
}

/** The family can report a missed session within 7 days, once. */
export const canReportNoShow = (b: Booking, now = new Date()) =>
  shownStatus(b, now) === "missed" && !b.noShowReportedAt && now.getTime() - new Date(b.when).getTime() < REPORT_DAYS * 86400000;

export function canManageSenior(actor: User | null, senior: User | null): boolean {
  return !!actor && senior?.role === "senior" &&
    (actor.id === senior.id || (actor.role === "family" && actor.linkedSeniorIds.includes(senior.id)));
}

export function canAccessBooking(actor: User | null, booking: Booking): boolean {
  return !!actor && (actor.role === "admin" || actor.id === booking.seniorId ||
    (actor.role === "family" && actor.linkedSeniorIds.includes(booking.seniorId)));
}

export function canCancel(booking: Booking, now = new Date()): boolean {
  return !["cancelled", "completed", "out_for_delivery", "missed", "in_progress"].includes(booking.status) && new Date(booking.when).getTime() - now.getTime() >= 2 * 60 * 60 * 1000;
}

export function canTransition(booking: Booking, next: Status): boolean {
  const steps = FLOW[booking.type];
  const index = steps.indexOf(booking.status);
  if (next === "cancelled") return canCancel(booking);
  return index >= 0 && steps[index + 1] === next;
}

export function sessionDate(day: number, slot: string, now = new Date()): Date {
  const date = new Date(now);
  date.setDate(date.getDate() + day);
  const [hour, minute] = slot.split(":").map(Number);
  date.setHours(hour, minute, 0, 0);
  return date;
}

/** Coaches and therapists need this much notice: a home-visit slot closer than this (or already past) isn't offered. */
export const VISIT_LEAD_MS = 60 * 60 * 1000;
/** Deliveries (medicines) need this much notice. */
export const DELIVERY_LEAD_MS = 30 * 60 * 1000;
/** Kitchens need this much notice to cook; a meal slot closer than this goes to the next day. */
export const MEAL_LEAD_MS = 45 * 60 * 1000;

/** When a meal ordered now for `slot` (HH:MM) arrives: today, or tomorrow if today's slot is past or too close. */
export function mealTime(slot: string, now = new Date()): Date {
  return isSlotOpen(0, slot, now, MEAL_LEAD_MS) ? sessionDate(0, slot, now) : sessionDate(1, slot, now);
}

/** Still bookable by time alone: in the future by at least the lead time. Past times are never offered. */
export function isSlotOpen(day: number, slot: string, now = new Date(), leadMs = VISIT_LEAD_MS): boolean {
  return sessionDate(day, slot, now).getTime() - now.getTime() >= leadMs;
}

export function isSlotTaken(day: number, slot: string, partnerId: string, bookings: Booking[], now = new Date(), type: Booking["type"] = "fitness"): boolean {
  const t = sessionDate(day, slot, now).getTime();
  return bookings.some((b) => b.type === type && b.partnerId === partnerId && b.status !== "cancelled" && new Date(b.when).getTime() === t);
}

export function isSlotAvailable(day: number, slot: string, coachId: string, bookings: Booking[], now = new Date(), type: Booking["type"] = "fitness"): boolean {
  return isSlotOpen(day, slot, now) && !isSlotTaken(day, slot, coachId, bookings, now, type);
}

/**
 * Day offsets (0 = today) to offer: only days that still have a time left, so "Today" disappears once its last
 * slot has passed and the list moves on to keep `count` days.
 */
export function openDays(slots: string[], count: number, now = new Date(), leadMs = VISIT_LEAD_MS): number[] {
  const out: number[] = [];
  for (let d = 0; out.length < count && d < count + 2; d++) if (slots.some((s) => isSlotOpen(d, s, now, leadMs))) out.push(d);
  return out;
}

export function dayLabel(day: number, now = new Date()): string {
  const d = new Date(now);
  d.setDate(d.getDate() + day);
  const date = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric" });
  return day === 0 ? `Today · ${date}` : day === 1 ? `Tomorrow · ${date}` : date;
}
/** City names: letters (any script), spaces, dots, hyphens and apostrophes, 2–60 characters. */
export const validCity = (c: string | undefined) => /^[\p{L}][\p{L}\p{M} .'-]{1,59}$/u.test((c ?? "").trim());

/** Two booking attempts with the same key within this window are treated as one (double tap / repeat request). */
export const DUPLICATE_WINDOW_MS = 5000;
/**
 * What makes two booking attempts "the same": the payment if there is one; otherwise the senior, partner, time
 * and (for orders) the items or prescription.
 */
export function bookingKey(b: Pick<Booking, "type" | "partnerId" | "when" | "seniorId"> & { upiRef?: string; items?: unknown; prescription?: string; subscriptionId?: string }): string {
  if (b.upiRef && /^pay_/.test(b.upiRef)) return `pay:${b.upiRef}`;
  const visit = b.type === "fitness" || b.type === "therapy";
  return [b.type, b.seniorId, b.partnerId, b.when, visit ? "" : JSON.stringify(b.items ?? null), visit ? "" : b.prescription ?? ""].join("|");
}
