import { Button } from "@/components/ui/button";
import { safeFileUrl, safeWebUrl } from "@/lib/safeUrl";
import { ReviewForm } from "@/components/ReviewForm";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Star, Dumbbell, Soup, Pill, HandHeart } from "lucide-react";
import { toast } from "sonner";
import { PageTitle, Shell, fmtWhen, STATUS_LABEL } from "@/components/Shell";
import { useStore } from "@/lib/store";
import { PartnerAvatar } from '@/components/PartnerAvatar';
import { arrivalWindow } from '@/lib/care';

const clock = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
import type { Booking, Status } from "@/lib/seed";
import { FLOW, canCancel, canReportNoShow, isClosed, shownStatus } from "@/lib/booking-rules";
import { reportNoShow } from "@/lib/revenueApi";
import { BookingTracker } from '@/components/BookingTracker';
import { useT } from "@/lib/i18n";

export const Route = createFileRoute("/activity")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { title: "Bookings & Orders | WellNest" },
      { name: "description", content: "Track fitness sessions, meal orders and medicine deliveries, and leave reviews." },
      { property: "og:title", content: "Bookings & Orders | WellNest" },
      { property: "og:description", content: "Track and review your WellNest services." },
    ],
  }),
  component: () => <Shell roles={["senior", "family"]}><Activity /></Shell>,
});

const ICON = { fitness: Dumbbell, meal: Soup, medicine: Pill, therapy: HandHeart };

function Activity() {
  const { db, senior } = useStore();
  const { t } = useT();
  const [tab, setTab] = useState<"active" | "past">("active");
  if (!senior) return null;
  const all = db.bookings.filter((b) => b.seniorId === senior.id);
  const list = all.filter((b) => (tab === "active" ? !isClosed({ status: shownStatus(b) }) : isClosed({ status: shownStatus(b) })));
  return (
    <>
      <PageTitle title="Bookings & Orders" sub={t("For {name}", { name: senior.name })} />
      <div className="mb-5 flex gap-2">
        <Button variant="care" size="care" className="chip" aria-pressed={tab === "active"} onClick={() => setTab("active")}>{t("Active")}</Button>
        <Button variant="care" size="care" className="chip" aria-pressed={tab === "past"} onClick={() => setTab("past")}>{t("Past")}</Button>
      </div>
      <ul className="space-y-4">
        {list.map((b) => <BookingCard key={b.id} b={b} />)}
        {list.length === 0 && <p className="surface p-5 text-base text-muted-foreground">{t("Nothing here yet.")}</p>}
      </ul>
    </>
  );
}

function BookingCard({ b }: { b: Booking }) {
  const { setStatus, db, me, cloud, refresh } = useStore();
  const { t } = useT();
  const steps = FLOW[b.type];
  const status = shownStatus(b);
  const missed = status === "missed";
  const idx = steps.indexOf(status);
  const [reporting, setReporting] = useState(false);
  const report = async () => {
    setReporting(true);
    try { await reportNoShow(b.id); toast.success("Reported. WellNest will check and refund you if the partner missed it."); await refresh(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Couldn’t send the report."); }
    finally { setReporting(false); }
  };
  const Icon = ICON[b.type];
  const by = db.users.find((u) => u.id === b.bookedBy);
  return (
    <li className="surface p-5">
      <div className="flex flex-wrap items-start gap-3">
        <span className="relative shrink-0"><PartnerAvatar kind={b.type === "fitness" ? "coach" : b.type === "therapy" ? "therapist" : b.type === "meal" ? "kitchen" : "pharmacy"} id={b.partnerId} name={b.partnerName} size={56} /><Icon className="absolute -bottom-1 -right-1 h-6 w-6 rounded-full bg-card p-0.5 text-primary" aria-hidden /></span>
        <div className="min-w-0 flex-1 basis-48">
          <h2 className="text-base font-semibold">{b.title}</h2>
          <p className="text-muted-foreground">{b.partnerName} · {fmtWhen(b.when)}</p>
          <p className="text-muted-foreground">{b.subscriptionId ? 'Subscription credit' : `₹${b.amount} paid · ${b.upiRef}`} · booked by {by?.id === me?.id ? "you" : by?.name}</p>
          {b.tripStartedAt && b.status === "confirmed" && <p className="mt-1 font-bold text-primary">{b.partnerName} is on the way — follow them live below.</p>}
          {(b.type === "fitness" || b.type === "therapy") && !b.videoUrl && !isClosed({ status }) && <p className="mt-1 font-bold">{t(b.type === "therapy" ? "Therapist arrives {from}–{to}" : "Coach arrives {from}–{to}", { from: clock(arrivalWindow(b).from), to: clock(arrivalWindow(b).to) })}</p>}
          {b.deliveryId && b.deliveryName && (
            <p className="mt-2 flex items-center gap-2"><PartnerAvatar kind="delivery" id={b.deliveryId} name={b.deliveryName} size={36} /><span><strong>{b.deliveryName}</strong> · {t("verified delivery partner")}{b.status !== "completed" && b.status !== "cancelled" ? ` · ${t("arrives around {time}", { time: clock(new Date(b.when)) })}` : ""}</span></p>
          )}
          {b.items?.length ? <p className="mt-1">{b.items.map((i) => `${i.qty}× ${i.name}`).join(", ")}</p> : <p className="mt-1">{b.detail}</p>}
        </div>
        <span className="flex flex-col items-end gap-1"><span className={`tag ${missed ? "bg-red-100 text-red-800" : ""}`}>{t(STATUS_LABEL[status])}</span>{!b.subscriptionId && b.status !== "cancelled" && <span className="tag bg-success text-success-foreground">{t("Paid")}</span>}</span>
      </div>
      {safeWebUrl(b.videoUrl) && !isClosed({ status }) && <a href={safeWebUrl(b.videoUrl)} target="_blank" rel="noopener noreferrer" className="btn btn-primary mt-4">Join online class</a>}
      {safeFileUrl(b.prescriptionData) && <a href={safeFileUrl(b.prescriptionData)} download={b.prescription} className="mt-3 inline-block text-primary underline">View prescription: {b.prescription}</a>}
      <BookingTracker booking={b} />

      {missed && (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm">
          <p className="font-semibold text-red-800">This session was never started, so it’s marked as not attended.</p>
          {b.noShowDecision === "refund" ? <p className="mt-1">WellNest approved your report: this session will be refunded{b.subscriptionId ? " and the pack credit has been returned" : ""}.</p>
            : b.noShowDecision === "partner_paid" ? <p className="mt-1">WellNest checked your report and found the session took place, so no refund is due. Contact support if this is wrong.</p>
            : b.noShowReportedAt ? <p className="mt-1">You reported that {b.partnerName} didn’t come. WellNest is checking and will refund you if they missed it.</p>
            : canReportNoShow(b) && cloud ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span>Did {b.partnerName} not come or not start the class?</span>
                <Button variant="care" size="care" className="btn btn-outline bg-card" disabled={reporting} onClick={() => void report()}>Report — {b.type === "therapy" ? "therapist" : "coach"} didn’t come</Button>
              </div>
            ) : null}
          <p className="mt-1 text-muted-foreground">If the session did take place, the {b.type === "therapy" ? "therapist" : "coach"} can mark it done within a day.</p>
        </div>
      )}

      {status !== "cancelled" && !missed && (
        <ol className="mt-4 flex items-center gap-1" aria-label="Progress">
          {steps.map((s, i) => (
            <li key={s} className="flex flex-1 flex-col items-center gap-1 text-center text-sm">
              <span className={`h-2.5 w-full rounded-full ${i <= idx ? "bg-success" : "bg-muted"}`} />
              <span className={i <= idx ? "font-bold" : "text-muted-foreground"}>{(b.type === 'fitness' || b.type === 'therapy') && s === 'in_progress' ? 'Session started' : STATUS_LABEL[s]}</span>
            </li>
          ))}
        </ol>
      )}

      {idx >= 0 && idx < steps.length - 1 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {!cloud && <Button variant="care" size="care" className="btn btn-outline min-h-11 text-base" onClick={() => setStatus(b.id, steps[idx + 1])}>Simulate next update →</Button>}
          {canCancel(b) && <Button variant="care" size="care" className="btn btn-outline min-h-11 text-base text-destructive" onClick={() => { setStatus(b.id, "cancelled"); toast("Cancelled. Demo refund recorded; no real money was charged."); }}>Cancel</Button>}
        </div>
      )}
      {idx >= 0 && idx < steps.length - 1 && !canCancel(b) && <p className="mt-2 text-sm text-muted-foreground">Cancellation closes 2 hours before the scheduled time.</p>}

      {status === "completed" && <ReviewForm b={b} />}
    </li>
  );
}
