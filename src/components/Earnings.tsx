import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { IndianRupee } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStore } from "@/lib/store";
import { fmtWhen } from "@/components/Shell";
import type { Settings } from "@/lib/revenue";
import {
  PAYOUT_LABEL, allPayments, grantCarePlan, markPayout, myEarnings, openPayouts, resolveNoShow, routeAccounts, setRouteAccount, setSetting,
  type Earning, type PaymentRow,
} from "@/lib/revenueApi";

const rs = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const monthStart = () => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d; };
const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl bg-muted p-3">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p className="text-xl font-bold">{value}</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

/** Partner dashboard: this month's sales, WellNest's commission, the partner's share and payout status. */
export function PartnerEarnings() {
  const { cloud, db } = useStore();
  const [rows, setRows] = useState<Earning[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { if (cloud) void myEarnings().then(setRows).catch((e) => setError(e instanceof Error ? e.message : "Couldn't load earnings.")); }, [cloud, db.bookings.length]);
  if (!cloud) return null;
  const month = (rows ?? []).filter((r) => new Date(r.created_at) >= monthStart() && r.payout !== "refund_due" && r.payout !== "refunded");
  const due = (rows ?? []).filter((r) => r.payout === "due");
  return (
    <section className="surface mt-6 p-5">
      <h2 className="flex items-center gap-2 text-lg font-bold"><IndianRupee className="h-5 w-5 text-primary" />Earnings</h2>
      <p className="text-sm text-muted-foreground">WellNest keeps a {db.settings.commissionPct}% commission on each booking and pack (not on delivery fees, which go to WellNest). The rest is yours — sent automatically by Razorpay once your payout account is linked, otherwise paid by WellNest every week.</p>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      {rows && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="This month’s orders" value={String(month.length)} />
            <Stat label="Customers paid" value={rs(sum(month, (r) => r.base))} note="before delivery fees" />
            <Stat label="WellNest commission" value={rs(sum(month, (r) => r.commission))} />
            <Stat label="Your share" value={rs(sum(month, (r) => r.partner_share))} note={due.length ? `${rs(sum(due, (r) => r.partner_share))} waiting to be paid` : undefined} />
          </div>
          <ul className="mt-4 divide-y text-sm">
            {rows.slice(0, 15).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{fmtWhen(r.created_at)} · {r.kind === "pack" ? "Pack sale" : "Booking"} · {rs(r.base)} − {rs(r.commission)}</span>
                <span className="font-semibold">{rs(r.partner_share)} · <span className={r.payout === "due" || r.payout === "refund_due" ? "text-amber-700" : "text-success"}>{PAYOUT_LABEL[r.payout]}</span>{r.payout_ref ? ` · ${r.payout_ref}` : ""}</span>
              </li>
            ))}
            {!rows.length && <li className="py-2 text-muted-foreground">No paid orders yet.</li>}
          </ul>
        </>
      )}
    </section>
  );
}

const SETTING_FIELDS: [keyof Settings, string, string][] = [
  ["commissionPct", "Commission (%)", "Taken from every booking and pack, before delivery fees."],
  ["carePlanPrice", "Care Plan price (₹)", "Monthly subscription families pay; needed for every booking."],
  ["carePlanDays", "Care Plan length (days)", ""],
  ["deliveryFeeMeal", "Meal delivery fee (₹)", "Kept by WellNest."],
  ["deliveryFeeMedicine", "Medicine delivery fee (₹)", "Kept by WellNest."],
  ["prescriptionEstimate", "Prescription order estimate (₹)", "Charged for upload-a-prescription orders."],
];

/** Admin: what WellNest earned this month, payouts and refunds to make, rates, Route accounts and free Care Plans. */
export function AdminRevenue() {
  const { db, refresh } = useStore();
  const [month, setMonth] = useState<PaymentRow[] | null>(null);
  const [open, setOpen] = useState<PaymentRow[]>([]);
  const [accounts, setAccounts] = useState<Record<string, string>>({});
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [form, setForm] = useState<Settings>(db.settings);
  const [grant, setGrant] = useState({ senior: "", days: 30 });
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [m, o, a] = await Promise.all([allPayments(monthStart()), openPayouts(), routeAccounts()]);
      setMonth(m); setOpen(o); setAccounts(a); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't load payments."); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setForm(db.settings); }, [db.settings]);

  const partners = useMemo(() => [
    ...db.coaches.map((p) => ({ id: p.id, name: p.name, kind: "Coach" })), ...db.therapists.map((p) => ({ id: p.id, name: p.name, kind: "Therapist" })),
    ...db.kitchens.map((p) => ({ id: p.id, name: p.name, kind: "Kitchen" })), ...db.pharmacies.map((p) => ({ id: p.id, name: p.name, kind: "Pharmacy" })),
  ].filter((p) => [...db.coaches, ...db.therapists, ...db.kitchens, ...db.pharmacies].some((x) => x.id === p.id && x.verified)), [db]);
  const nameOf = (id: string | null) => partners.find((p) => p.id === id)?.name ?? id ?? "—";

  const live = (month ?? []).filter((r) => r.payout !== "refunded" && r.payout !== "refund_due");
  const plans = sum(live.filter((r) => r.kind === "care_plan"), (r) => r.amount);
  const commission = sum(live, (r) => r.commission);
  const delivery = sum(live, (r) => r.delivery_fee);
  const families = new Set(live.map((r) => r.senior_id)).size;
  const dueBy = new Map<string, PaymentRow[]>();
  for (const r of open.filter((x) => x.payout === "due")) dueBy.set(r.partner_id ?? "?", [...(dueBy.get(r.partner_id ?? "?") ?? []), r]);
  const refunds = open.filter((r) => r.payout === "refund_due");

  const pay = async (ids: string[], key: string, status: "paid" | "refunded") => {
    try { const n = await markPayout(ids, refs[key] ?? "", status); toast.success(`${n} payment${n === 1 ? "" : "s"} marked ${status}.`); await load(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't save."); }
  };
  const decide = async (bookingId: string, refund: boolean) => {
    try { await resolveNoShow(bookingId, refund); toast.success(refund ? "Refund approved — it’s now under Refunds due." : "Report closed — the partner will be paid."); await refresh(); await load(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Couldn’t save."); }
  };
  const saveSettings = async () => {
    try {
      for (const [k] of SETTING_FIELDS) if (form[k] !== db.settings[k]) await setSetting(k, form[k]);
      toast.success("Rates saved. They apply to new payments."); await refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't save."); }
  };

  return (
    <div className="space-y-6">
      {error && <p className="surface p-4 text-destructive">{error}</p>}
      <section className="surface p-5">
        <h2 className="text-lg font-bold">This month</h2>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Stat label="Care Plans" value={rs(plans)} />
          <Stat label="Commission" value={rs(commission)} note={`${db.settings.commissionPct}% of bookings & packs`} />
          <Stat label="Delivery fees" value={rs(delivery)} />
          <Stat label="WellNest earned" value={rs(plans + commission + delivery)} />
          <Stat label="Per paying family" value={families ? rs(Math.round((plans + commission + delivery) / families)) : "—"} note={`${families} famil${families === 1 ? "y" : "ies"}`} />
        </div>
        {(month ?? []).some((r) => !r.verified) && <p className="mt-2 text-sm text-amber-700">Some payments are unverified because the Razorpay secret isn’t stored — check them in the Razorpay dashboard.</p>}
      </section>

      <section className="surface p-5">
        <h2 className="text-lg font-bold">No-show reports</h2>
        <p className="text-sm text-muted-foreground">The family says the coach or therapist didn’t come. Ask the partner, then decide. The payment is on hold until you do.</p>
        <ul className="mt-3 divide-y">
          {db.bookings.filter((b) => b.noShowReportedAt && !b.noShowDecision).map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0 flex-1 basis-56">{fmtWhen(b.when)} · <strong>{b.title}</strong> · {b.partnerName} · {b.subscriptionId ? "pack credit" : rs(b.amount)} · reported {fmtWhen(b.noShowReportedAt!)}</span>
              <Button variant="care" size="care" className="btn btn-primary" onClick={() => void decide(b.id, true)}>Refund the family</Button>
              <Button variant="care" size="care" className="btn btn-outline" onClick={() => void decide(b.id, false)}>It took place — pay partner</Button>
            </li>
          ))}
          {!db.bookings.some((b) => b.noShowReportedAt && !b.noShowDecision) && <li className="py-3 text-muted-foreground">No reports waiting.</li>}
        </ul>
      </section>

      <section className="surface p-5">
        <h2 className="text-lg font-bold">Payouts due</h2>
        <p className="text-sm text-muted-foreground">Partners without a Razorpay Route account are paid by bank transfer. Pay the amount shown, then enter the UTR.</p>
        <ul className="mt-3 divide-y">
          {[...dueBy].map(([pid, rows]) => (
            <li key={pid} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0 flex-1 basis-56 font-semibold">{nameOf(pid)} · {rows.length} order{rows.length === 1 ? "" : "s"} · <span className="text-primary">{rs(sum(rows, (r) => r.partner_share))}</span></span>
              <input className="field w-40" placeholder="UTR / reference" value={refs[pid] ?? ""} onChange={(e) => setRefs({ ...refs, [pid]: e.target.value })} />
              <Button variant="care" size="care" className="btn btn-primary" disabled={!refs[pid]?.trim()} onClick={() => void pay(rows.map((r) => r.id), pid, "paid")}>Mark paid</Button>
            </li>
          ))}
          {!dueBy.size && <li className="py-3 text-muted-foreground">Nothing to pay right now.</li>}
        </ul>
      </section>

      <section className="surface p-5">
        <h2 className="text-lg font-bold">Refunds due</h2>
        <p className="text-sm text-muted-foreground">Paid bookings that were cancelled. Refund them in the Razorpay dashboard (and reverse the Route transfer if one was sent), then record it here.</p>
        <ul className="mt-3 divide-y">
          {refunds.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0 flex-1 basis-56">{fmtWhen(r.created_at)} · {nameOf(r.partner_id)} · <strong>{rs(r.amount)}</strong> · {r.id}{r.routed ? " · Route transfer sent" : ""}</span>
              <input className="field w-40" placeholder="Refund id" value={refs[r.id] ?? ""} onChange={(e) => setRefs({ ...refs, [r.id]: e.target.value })} />
              <Button variant="care" size="care" className="btn btn-outline" disabled={!refs[r.id]?.trim()} onClick={() => void pay([r.id], r.id, "refunded")}>Mark refunded</Button>
            </li>
          ))}
          {!refunds.length && <li className="py-3 text-muted-foreground">No refunds waiting.</li>}
        </ul>
      </section>

      <section className="surface p-5">
        <h2 className="text-lg font-bold">Rates</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {SETTING_FIELDS.map(([k, label, note]) => (
            <label key={k} className="font-bold">{label}
              <input className="field mt-1" inputMode="numeric" value={form[k]} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
              {note && <span className="mt-1 block text-xs font-normal text-muted-foreground">{note}</span>}
            </label>
          ))}
        </div>
        <Button variant="care" size="care" className="btn btn-primary mt-4" onClick={() => void saveSettings()}>Save rates</Button>
      </section>

      <section className="surface p-5">
        <h2 className="text-lg font-bold">Razorpay Route accounts</h2>
        <p className="text-sm text-muted-foreground">Create each partner’s linked account in Razorpay (Route → Linked accounts, with their KYC and bank details), then paste its id (acc_…). Their share is then sent automatically with every payment.</p>
        <ul className="mt-3 divide-y">
          {partners.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1 basis-48">{p.name} <span className="text-muted-foreground">· {p.kind}</span></span>
              <input className="field w-56" placeholder="acc_XXXXXXXXXXXXXX" value={accounts[p.id] ?? ""} onChange={(e) => setAccounts({ ...accounts, [p.id]: e.target.value })} />
              <Button variant="care" size="care" className="btn btn-outline" onClick={() => void setRouteAccount(p.id, accounts[p.id] ?? "").then(() => toast.success("Saved.")).catch((e) => toast.error(e instanceof Error ? e.message : "Couldn't save."))}>Save</Button>
            </li>
          ))}
        </ul>
      </section>

      <section className="surface p-5">
        <h2 className="text-lg font-bold">Give a free Care Plan</h2>
        <p className="text-sm text-muted-foreground">For pilot families, testing or goodwill. It starts after any plan they already have.</p>
        <div className="mt-3 flex flex-wrap gap-3">
          <select className="field w-64" value={grant.senior} onChange={(e) => setGrant({ ...grant, senior: e.target.value })}>
            <option value="">Choose senior…</option>
            {db.users.filter((u) => u.role === "senior").map((u) => <option key={u.id} value={u.id}>{u.name}{u.phone ? ` · ${u.phone}` : ""}</option>)}
          </select>
          <input className="field w-28" inputMode="numeric" aria-label="Days" value={grant.days} onChange={(e) => setGrant({ ...grant, days: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
          <Button variant="care" size="care" className="btn btn-primary" disabled={!grant.senior} onClick={() => void grantCarePlan(grant.senior, grant.days).then(async () => { toast.success("Care Plan given."); await refresh(); }).catch((e) => toast.error(e instanceof Error ? e.message : "Couldn't give the plan."))}>Give plan</Button>
        </div>
      </section>
    </div>
  );
}
