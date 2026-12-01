import { Button } from "@/components/ui/button";
import { dayLabel, isSlotOpen, isSlotTaken, openDays } from "@/lib/booking-rules";
import type { Booking } from "@/lib/seed";

/**
 * Day and time chips for a coach or therapist. Past times (and times less than an hour away) are not shown at
 * all; times someone else has booked are shown greyed out as "Booked".
 */
export function SlotPicker({ slots, partnerId, type, bookings, days, now, day, slot, onChange }: {
  slots: string[]; partnerId: string; type: Booking["type"]; bookings: Booking[]; days: number; now: Date;
  day: number; slot: string; onChange: (day: number, slot: string) => void;
}) {
  const free = (d: number, s: string) => isSlotOpen(d, s, now) && !isSlotTaken(d, s, partnerId, bookings, now, type);
  const offsets = openDays(slots, days, now);
  const times = slots.filter((s) => isSlotOpen(day, s, now));
  return (
    <>
      <p className="mb-2 mt-4 font-bold">Day</p>
      <div className="flex flex-wrap gap-2">
        {offsets.map((d) => (
          <Button variant="care" size="care" key={d} className="chip" aria-pressed={day === d} disabled={!slots.some((s) => free(d, s))}
            onClick={() => onChange(d, slots.find((s) => free(d, s)) ?? "")}>{dayLabel(d, now)}</Button>
        ))}
      </div>
      <p className="mb-2 mt-4 font-bold">Time</p>
      {times.length === 0 ? <p className="text-muted-foreground">No times left on this day. Please choose another day.</p> : (
        <div className="flex flex-wrap gap-2">
          {times.map((s) => {
            const taken = isSlotTaken(day, s, partnerId, bookings, now, type);
            return (
              <Button variant="care" size="care" key={s} className="chip" disabled={taken} aria-pressed={slot === s} onClick={() => onChange(day, s)}>
                {s}{taken && <span className="text-xs"> · Booked</span>}
              </Button>
            );
          })}
        </div>
      )}
    </>
  );
}

/** First bookable (day, slot) within the next `days` days, or null. */
export function firstFreeSlot(slots: string[], partnerId: string, type: Booking["type"], bookings: Booking[], days: number, now = new Date()): { day: number; slot: string } | null {
  for (const d of openDays(slots, days, now)) {
    const s = slots.find((x) => isSlotOpen(d, x, now) && !isSlotTaken(d, x, partnerId, bookings, now, type));
    if (s) return { day: d, slot: s };
  }
  return null;
}
