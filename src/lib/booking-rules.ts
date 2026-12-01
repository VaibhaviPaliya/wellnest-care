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

export function isSlotAvailable(day: number, slot: string, coachId: string, bookings: Booking[], now = new Date(), type: Booking["type"] = "fitness"): boolean {
  const date = sessionDate(day, slot, now);
  return date > now && !bookings.some((b) => b.type === type && b.partnerId === coachId && b.status !== "cancelled" && new Date(b.when).getTime() === date.getTime());
}