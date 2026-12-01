import { useState } from "react";
import { CalendarCheck, HeartHandshake, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { UpiCheckout } from "@/components/Shell";
import { useStore } from "@/lib/store";
import { activeCarePlan, coveredUntil, RENEW_PLAN_DAYS } from "@/lib/revenue";

const fmt = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/**
 * WellNest Care Plan: the family's monthly subscription, needed for every booking. Paid once a month through
 * Razorpay (no auto-debit); paying early adds the new month after the current one.
 * `compact` is the short banner shown on booking pages when there is no active plan.
 */
export function CarePlanCard({ compact = false }: { compact?: boolean }) {
  const { db, senior, me, cloud, refresh } = useStore();
  const [paying, setPaying] = useState(false);
  if (!cloud || !senior || !me || (me.role !== "senior" && me.role !== "family")) return null;
  const { carePlanPrice: price, carePlanDays: days } = db.settings;
  const active = activeCarePlan(db.carePlans, senior.id);
  const until = coveredUntil(db.carePlans, senior.id);
  const endingSoon = !!active && !!until && until.getTime() - Date.now() <= RENEW_PLAN_DAYS * 86400000 * 2;
  if (compact && active) return null;
  const who = me.id === senior.id ? "you" : senior.name.split(" ")[0];
  const buy = (
    <Button variant="care" size="care" className={`btn ${active ? "btn-outline" : "btn-primary"}`} onClick={() => setPaying(true)}>
      {active ? `Renew · ₹${price} for ${days} more days` : `Start Care Plan · ₹${price} / month`}
    </Button>
  );
  const checkout = paying && (
    <UpiCheckout open amount={price} title="WellNest Care Plan" spec={{ kind: "care_plan", seniorId: senior.id }}
      onClose={() => setPaying(false)} onDone={() => setPaying(false)} onPaid={async () => { await refresh(); }} />
  );

  if (compact) return (
    <aside id="care-plan" className="surface mb-4 flex flex-wrap items-center gap-3 border-amber-300 bg-amber-50 p-4" role="status">
      <HeartHandshake className="h-6 w-6 shrink-0 text-amber-700" />
      <p className="min-w-0 flex-1 basis-60 text-sm"><strong>Start the WellNest Care Plan to book.</strong> ₹{price} a month covers every booking for {who} — one place to book, pay and keep family updated.</p>
      {buy}{checkout}
    </aside>
  );

  return (
    <section id="care-plan" className={`surface mt-6 p-5 ${active ? "" : "border-primary/40"}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="flex items-center gap-2 text-lg font-bold"><ShieldCheck className="h-5 w-5 text-primary" />WellNest Care Plan</h2>
          {active ? (
            <p className="mt-1 flex items-center gap-1.5 font-semibold text-success"><CalendarCheck className="h-4 w-4" />Active until {fmt(until!)}{active.free ? " · given by WellNest" : ""}</p>
          ) : (
            <p className="mt-1 font-semibold text-amber-700">Not active — bookings are paused for {who}.</p>
          )}
          <p className="mt-2 text-sm text-muted-foreground">₹{price} for {days} days. One place to book coaches, therapists, meals and medicines, pay, and keep the family updated. Paid once — it never renews automatically; we remind you {RENEW_PLAN_DAYS} days before it ends.</p>
          {endingSoon && <p className="mt-2 text-sm font-semibold text-amber-700">Ending soon — renew now so bookings don’t stop.</p>}
        </div>
        {buy}
      </div>
      {checkout}
    </section>
  );
}
