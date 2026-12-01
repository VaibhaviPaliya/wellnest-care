import { Button } from "@/components/ui/button";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BadgeCheck, FileUp, Check } from "lucide-react";
import { toast } from "sonner";
import { PageTitle, Shell, UpiCheckout } from "@/components/Shell";
import { useStore } from "@/lib/store";
import { CarePlanCard } from "@/components/CarePlan";
import { partnersFor } from "@/lib/partners";
import { ServiceArea } from "@/components/ServiceArea";
import { PartnerAvatar } from '@/components/PartnerAvatar';
import { RatingBadge } from '@/components/RatingBadge';
import { DELIVERY_LEAD_MS, dayLabel, isSlotOpen, openDays, sessionDate } from "@/lib/booking-rules";
import { useNow } from "@/hooks/use-now";
import { Link } from "@tanstack/react-router";

export const Route = createFileRoute("/pharmacy")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { title: "Medicines & Doorstep Delivery | WellNest" },
      { name: "description", content: "Upload a doctor’s prescription or pick your medicines, send to a verified pharmacy and track delivery." },
      { property: "og:title", content: "Medicines & Doorstep Delivery | WellNest" },
      { property: "og:description", content: "Prescription medicines from verified pharmacies, delivered home." },
    ],
  }),
  component: () => <Shell roles={["senior", "family"]}><Pharmacy /></Shell>,
});

function Pharmacy() {
  const { db, medicines, createBooking, senior } = useStore();
  const nav = useNavigate();
  const [mode, setMode] = useState<"upload" | "select">("upload");
  const [file, setFile] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [day, setDay] = useState(1);
  const [slot, setSlot] = useState("09:00");
  const [picked, setPicked] = useState<string[]>([]);
  const pharmacies = partnersFor(db.pharmacies, "pharmacy", senior?.pincode);
  const [ph, setPh] = useState(pharmacies[0]?.id ?? "");
  const [pay, setPay] = useState(false);

  const meds = medicines.filter((m) => picked.includes(m.id));
  const subtotal = mode === "select" ? meds.reduce((s, m) => s + m.price, 0) : db.settings.prescriptionEstimate;
  const fee = db.settings.deliveryFeeMedicine;
  const total = subtotal + fee;
  const pharmacy = pharmacies.find((p) => p.id === ph);
  const now = useNow();
  const DELIVERY = ["09:00", "13:00", "18:00"];
  const days = openDays(DELIVERY, 4, now, DELIVERY_LEAD_MS);
  const times = DELIVERY.filter((s) => isSlotOpen(day, s, now, DELIVERY_LEAD_MS));
  const slotOk = days.includes(day) && times.includes(slot);
  // Keep the chosen day/time valid as the clock moves on (e.g. today's last slot passes while the page is open).
  useEffect(() => {
    if (slotOk) return;
    const d = days.includes(day) ? day : days[0] ?? 1;
    setDay(d);
    setSlot(DELIVERY.find((s) => isSlotOpen(d, s, now, DELIVERY_LEAD_MS)) ?? "09:00");
  }, [slotOk, day, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const can = !!pharmacy && !reading && slotOk && (mode === "upload" ? !!attachment : picked.length > 0);
  const upload = (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    setFile(null); setAttachment(null);
    if (!chosen) return;
    if (!["image/jpeg", "image/png", "application/pdf"].includes(chosen.type) || chosen.size > 1024 * 1024) {
      input.value = ""; toast.error("Choose a JPG, PNG or PDF no larger than 1 MB."); return;
    }
    setReading(true);
    const reader = new FileReader();
    reader.onload = () => { if (typeof reader.result === "string") { setAttachment(reader.result); setFile(chosen.name); } setReading(false); };
    reader.onerror = () => { setReading(false); toast.error("Could not read that file. Please try again."); };
    reader.readAsDataURL(chosen);
  };
  if (!senior?.consent?.given || !senior.health) return <p>This senior must complete their consent and health profile first. <Link to="/home" className="text-primary underline">Go home</Link></p>;

  return (
    <>
      <PageTitle title="Medicines & Delivery" sub="Only licensed, verified pharmacies. Pharmacist checks every prescription." />
      <CarePlanCard compact />
      <ServiceArea what="pharmacies" />
      <div className="flex gap-2">
        <Button variant="care" size="care" className="chip" aria-pressed={mode === "upload"} onClick={() => setMode("upload")}>Upload prescription</Button>
        <Button variant="care" size="care" className="chip" aria-pressed={mode === "select"} onClick={() => setMode("select")}>Select medicines</Button>
      </div>

      <div className="mt-5 grid gap-6 md:grid-cols-2">
        <div className="surface p-5">
          {mode === "upload" ? (
            <>
              <h2 className="text-lg font-bold">1. Doctor’s prescription</h2>
              <label className="mt-4 flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed p-8 text-center hover:border-primary">
                <FileUp className="h-10 w-10 text-primary" />
                <span className="text-base font-bold">{reading ? "Reading file…" : file ?? "Tap to upload photo or PDF"}</span>
                <span className="text-muted-foreground">JPG, PNG or PDF · up to 1 MB · test data only</span>
                <input type="file" accept="image/jpeg,image/png,application/pdf" className="sr-only" onChange={(e) => upload(e.target)} />
              </label>
              <p className="mt-3 text-muted-foreground">Estimated ₹{db.settings.prescriptionEstimate} — final price confirmed by the pharmacist.</p>
            </>
          ) : (
            <>
              <h2 className="text-lg font-bold">1. Prescribed medicines</h2>
              <p className="mt-2 text-muted-foreground">The pharmacy reviews all medicine requests before confirming delivery.</p>
              <ul className="mt-3 space-y-2">
                {medicines.map((m) => {
                  const on = picked.includes(m.id);
                  return (
                    <li key={m.id}>
                      <Button variant="care" size="care" onClick={() => setPicked((p) => (on ? p.filter((x) => x !== m.id) : [...p, m.id]))} aria-pressed={on} className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left ${on ? "border-primary bg-secondary" : ""}`}>
                        <span className={`grid h-7 w-7 place-items-center rounded-md border ${on ? "border-primary bg-primary text-primary-foreground" : ""}`}>{on && <Check className="h-5 w-5" />}</span>
                        <span className="flex-1"><strong>{m.name}</strong><span className="block text-sm text-muted-foreground">{m.dose}</span></span>
                        <span className="font-bold">₹{m.price}</span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>

        <div className="surface h-fit p-5">
          <h2 className="text-lg font-bold">2. Choose pharmacy</h2>
          <ul className="mt-3 space-y-2">
            {pharmacies.map((p) => (
              <li key={p.id}>
                <Button variant="care" size="care" onClick={() => setPh(p.id)} aria-pressed={ph === p.id} className={`w-full flex-col items-start gap-0.5 rounded-xl border p-3 text-left ${ph === p.id ? "border-primary bg-secondary" : ""}`}>
                  <span className="flex items-center gap-3"><PartnerAvatar kind="pharmacy" id={p.id} name={p.name} size={44} /><strong className="flex items-center gap-1">{p.name}<BadgeCheck className="h-5 w-5 text-success" aria-label="Verified" /></strong></span>
                  <span className="text-muted-foreground">{p.area} · delivers in ~{p.eta}</span>
                  <RatingBadge type="medicine" partnerId={p.id} className="mt-1 flex" />
                </Button>
              </li>
            ))}
          </ul>
          {pharmacies.length === 0 && <p className="mt-3 text-muted-foreground">{senior?.pincode ? `No verified pharmacy delivers to ${senior.pincode} yet.` : "Add a pincode to see pharmacies near you."}</p>}
          <h3 className="mt-5 text-base font-semibold">3. Delivery date & time</h3>
          <div className="mt-2 flex flex-wrap gap-2">{days.map((i) => <Button variant="care" size="care" key={i} className="chip" aria-pressed={day === i} onClick={() => { setDay(i); setSlot(DELIVERY.find((s) => isSlotOpen(i, s, now, DELIVERY_LEAD_MS)) ?? "09:00"); }}>{dayLabel(i, now)}</Button>)}</div>
          <div className="mt-2 flex flex-wrap gap-2">{times.map((s) => <Button variant="care" size="care" key={s} className="chip" aria-pressed={slot === s} onClick={() => setSlot(s)}>{s}</Button>)}</div>
          <p className="mt-4 flex justify-between"><span>Medicines</span><span>₹{subtotal}</span></p>
          <p className="flex justify-between text-muted-foreground"><span>Delivery</span><span>₹{fee}</span></p>
          <p className="mt-2 flex justify-between border-t pt-2 text-base font-semibold"><span>Total</span><span>₹{total}</span></p>
          <Button variant="care" size="care" className="btn btn-accent mt-4 w-full" disabled={!can} onClick={() => setPay(true)}>Send to pharmacy & pay</Button>
        </div>
      </div>

      <UpiCheckout open={pay} amount={total} title={`Medicines from ${pharmacy?.name}`}
        spec={senior && pharmacy ? { kind: "booking", seniorId: senior.id, draft: { type: "medicine", partnerId: pharmacy.id, ...(mode === "upload" ? { prescription: file ?? "prescription" } : { items: meds.map((m) => ({ medicineId: m.id, qty: 1 })) }), title: `Medicines from ${pharmacy.name}` } } : undefined}
        onClose={() => setPay(false)}
        onDone={() => { setPay(false); nav({ to: "/activity" }); }}
        onPaid={(paymentRef) => {
          if (!can || !pharmacy) throw new Error("Please choose a pharmacy, medicines and a future delivery time.");
          createBooking({ type: "medicine", title: mode === "upload" ? "Prescription order" : "Medicine order", partnerId: ph, partnerName: pharmacy.name, amount: total, when: sessionDate(day, slot).toISOString(), detail: mode === "upload" ? `Prescription: ${file}` : meds.map((m) => m.name).join(", "), prescription: mode === "upload" ? file ?? "prescription" : undefined, items: mode === "upload" ? undefined : meds.map((m) => ({ medicineId: m.id, name: m.name, qty: 1, price: m.price })), prescriptionData: mode === "upload" ? attachment ?? undefined : undefined, upiRef: paymentRef });
          toast.success("Sent to pharmacy! Track delivery under Bookings.");
        }} />
    </>
  );
}
