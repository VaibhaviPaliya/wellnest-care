import { Button } from "@/components/ui/button";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BadgeCheck, FileUp, Minus, Plus, RefreshCw, ScanText, Trash2, X } from "lucide-react";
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
import { useMedicines } from "@/lib/medicines";
import { fileToUploadable } from "@/lib/compressImage";
import { readPrescription } from "@/lib/rx.functions";
import type { RxReading } from "@/lib/rx";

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
  const { db, createBooking, senior, cloud } = useStore();
  const nav = useNavigate();
  const [mode, setMode] = useState<"upload" | "select">("upload");
  const [file, setFile] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [rx, setRx] = useState<{ state: "idle" | "reading" | "done" | "error"; result?: RxReading; error?: string }>({ state: "idle" });
  const [cart, setCart] = useState<Record<string, number>>({});
  const [day, setDay] = useState(1);
  const [slot, setSlot] = useState("09:00");
  const pharmacies = partnersFor(db.pharmacies, "pharmacy", senior?.pincode);
  const [ph, setPh] = useState(pharmacies[0]?.id ?? "");
  const [pay, setPay] = useState(false);
  // Each pharmacy has its own list (WellNest's defaults + its own prices and additions).
  const { medicines, loading: listLoading } = useMedicines(cloud, ph || undefined);
  // Switching pharmacy: drop cart items the new pharmacy doesn't sell.
  useEffect(() => {
    if (listLoading) return;
    const gone = Object.keys(cart).filter((id) => !medicines.some((m) => m.id === id));
    if (!gone.length) return;
    setCart((c) => { const n = { ...c }; for (const id of gone) delete n[id]; return n; });
    toast.message(`${gone.length} medicine${gone.length > 1 ? "s" : ""} in your cart ${gone.length > 1 ? "aren't" : "isn't"} sold by this pharmacy and ${gone.length > 1 ? "were" : "was"} removed.`);
  }, [medicines, listLoading]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pharmacies load after the page opens (Cloud): pick the first one once they arrive.
  useEffect(() => { if (!pharmacies.some((p) => p.id === ph) && pharmacies[0]) setPh(pharmacies[0].id); }, [pharmacies, ph]);

  const lines = medicines.filter((m) => (cart[m.id] ?? 0) > 0).map((m) => ({ ...m, qty: cart[m.id] }));
  const itemsTotal = lines.reduce((s, m) => s + m.price * m.qty, 0);
  const subtotal = lines.length ? itemsTotal : attachment ? db.settings.prescriptionEstimate : 0;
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
  const busy = preparing || rx.state === "reading";
  const blocker = !pharmacy ? (senior?.pincode ? `No verified pharmacy delivers to ${senior.pincode} yet, so the order can't be sent.` : "Add your pincode so we can find a pharmacy near you.")
    : busy ? "Reading your prescription…" : !lines.length && !attachment ? "Upload a prescription or add medicines first." : !slotOk ? "Choose a delivery time." : null;
  const can = !blocker;
  const setQty = (id: string, q: number) => setCart((c) => { const n = { ...c }; if (q <= 0) delete n[id]; else n[id] = Math.min(10, q); return n; });

  const read = async (dataUrl: string) => {
    if (!cloud) { setRx({ state: "error", error: "Prescription reading works when you're signed in to WellNest Cloud." }); return; }
    setRx({ state: "reading" });
    try {
      const r = await readPrescription({ data: { file: dataUrl, pharmacyId: ph || undefined } });
      setRx({ state: "done", result: r });
      const found = r.lines.filter((l) => l.medicineId);
      if (found.length) {
        setCart((c) => { const n = { ...c }; for (const l of found) n[l.medicineId!] = Math.max(n[l.medicineId!] ?? 0, l.qty); return n; });
        toast.success(`Added ${found.length} medicine${found.length > 1 ? "s" : ""} from the prescription to your cart. Please check them.`);
      } else if (r.readable) toast.message("None of the prescribed medicines are on our list. The pharmacist will add them.");
    } catch (e) { setRx({ state: "error", error: e instanceof Error ? e.message : "The prescription couldn't be read." }); }
  };
  const upload = async (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    input.value = "";
    if (!chosen) return;
    setPreparing(true);
    try {
      const { dataUrl, name } = await fileToUploadable(chosen);
      setAttachment(dataUrl); setFile(name); setPreparing(false);
      void read(dataUrl);
    } catch (e) { setPreparing(false); toast.error(e instanceof Error ? e.message : "Could not open that file. Please try again."); }
  };
  const removeFile = () => { setFile(null); setAttachment(null); setRx({ state: "idle" }); };
  const byId = (id: string | null) => medicines.find((m) => m.id === id);
  if (!senior?.consent?.given || !senior.health) return <p>This senior must complete their consent and health profile first. <Link to="/home" className="text-primary underline">Go home</Link></p>;

  const stepper = (id: string, qty: number, label: string) => (
    <span className="flex items-center gap-1">
      <Button variant="care" size="care" repeatable className="btn btn-outline min-h-10 px-2" aria-label={`One less ${label}`} onClick={() => setQty(id, qty - 1)}>{qty <= 1 ? <Trash2 className="h-4 w-4" /> : <Minus className="h-4 w-4" />}</Button>
      <span className="w-6 text-center font-bold" aria-live="polite">{qty}</span>
      <Button variant="care" size="care" repeatable className="btn btn-outline min-h-10 px-2" aria-label={`One more ${label}`} disabled={qty >= 10} onClick={() => setQty(id, qty + 1)}><Plus className="h-4 w-4" /></Button>
    </span>
  );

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
                <span className="text-base font-bold">{preparing ? "Preparing photo…" : file ?? "Tap to take a photo or upload"}</span>
                <span className="text-muted-foreground">Photo or PDF · large phone photos are shrunk automatically</span>
                <input type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => void upload(e.target)} />
              </label>
              {file && <button type="button" className="mt-2 flex items-center gap-1 text-sm font-semibold text-destructive underline" onClick={removeFile}><X className="h-4 w-4" />Remove prescription</button>}
              <p className="mt-2 text-xs text-muted-foreground">WellNest uses AI to read the prescription and fill your cart. The pharmacist still checks every medicine before delivery.</p>

              {rx.state === "reading" && <p className="mt-4 flex items-center gap-2 font-semibold"><ScanText className="h-5 w-5 animate-pulse text-primary" />Reading your prescription…</p>}
              {rx.state === "error" && (
                <div className="mt-4 rounded-xl border border-accent p-3">
                  <p>{rx.error}</p>
                  <p className="mt-1 text-sm text-muted-foreground">You can still send the prescription — the pharmacist will add the medicines. Or choose them under “Select medicines”.</p>
                  {attachment && cloud && <Button variant="care" size="care" className="btn btn-outline mt-2" onClick={() => read(attachment)}><RefreshCw className="h-4 w-4" />Try reading again</Button>}
                </div>
              )}
              {rx.state === "done" && rx.result && (
                <div className="mt-4">
                  <h3 className="font-bold">What we read{rx.result.doctor ? ` · ${rx.result.doctor}` : ""}{rx.result.date ? ` · ${rx.result.date}` : ""}</h3>
                  {!rx.result.readable && <p className="mt-1 text-muted-foreground">We couldn't read the medicines clearly. The pharmacist will read the prescription and add them.</p>}
                  <ul className="mt-2 space-y-2">
                    {rx.result.lines.map((l, i) => {
                      const m = byId(l.medicineId);
                      return (
                        <li key={i} className="rounded-xl border p-3">
                          <p className="text-sm text-muted-foreground">Written: “{l.written}”{l.instructions ? ` · ${l.instructions}` : ""}</p>
                          {m ? (
                            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                              <span><strong>{m.name}</strong> <span className="text-sm text-muted-foreground">{m.dose} · ₹{m.price}</span></span>
                              {(cart[m.id] ?? 0) > 0 ? stepper(m.id, cart[m.id], m.name) : <Button variant="care" size="care" className="btn btn-outline min-h-10" onClick={() => setQty(m.id, l.qty)}>Add again</Button>}
                            </div>
                          ) : <p className="mt-1 text-sm">{l.medicineId ? "Not sold by this pharmacy — choose another pharmacy, or the pharmacist will advise." : "Not on this pharmacy’s list — the pharmacist will check it and add it."}</p>}
                        </li>
                      );
                    })}
                  </ul>
                  {rx.result.warnings.length > 0 && <ul className="mt-2 list-disc pl-5 text-sm text-muted-foreground">{rx.result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
                </div>
              )}
              {!lines.length && attachment && <p className="mt-3 text-muted-foreground">Estimated ₹{db.settings.prescriptionEstimate} — final price confirmed by the pharmacist.</p>}
            </>
          ) : (
            <>
              <h2 className="text-lg font-bold">1. Choose medicines</h2>
              <p className="mt-2 text-muted-foreground">The pharmacy reviews all medicine requests before confirming delivery.</p>
              {listLoading ? <p className="mt-3 text-muted-foreground">Loading medicines…</p> : medicines.length === 0 ? <p className="mt-3 text-muted-foreground">No medicines are listed yet. Upload a prescription instead.</p> : (
                <ul className="mt-3 space-y-2">
                  {medicines.map((m) => {
                    const q = cart[m.id] ?? 0;
                    return (
                      <li key={m.id} className={`flex items-center gap-3 rounded-xl border p-3 ${q ? "border-primary bg-secondary" : ""}`}>
                        <span className="flex-1"><strong>{m.name}</strong><span className="block text-sm text-muted-foreground">{m.dose} · ₹{m.price}</span></span>
                        {q ? stepper(m.id, q, m.name) : <Button variant="care" size="care" className="btn btn-outline min-h-10" aria-label={`Add ${m.name}`} onClick={() => setQty(m.id, 1)}><Plus className="h-4 w-4" />Add</Button>}
                      </li>
                    );
                  })}
                </ul>
              )}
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
          <h3 className="mt-5 text-base font-semibold">Your cart</h3>
          {lines.length === 0 && !attachment && <p className="text-muted-foreground">Empty.</p>}
          <ul className="mt-1 space-y-1">
            {lines.map((m) => <li key={m.id} className="flex justify-between gap-2"><span>{m.name} <span className="text-muted-foreground">× {m.qty}</span></span><span>₹{m.price * m.qty}</span></li>)}
            {attachment && <li className="flex justify-between gap-2 text-muted-foreground"><span>Prescription attached{lines.length ? "" : " (pharmacist adds the medicines)"}</span><span>{lines.length ? "" : `~₹${db.settings.prescriptionEstimate}`}</span></li>}
          </ul>
          <p className="mt-4 flex justify-between"><span>Medicines</span><span>₹{subtotal}</span></p>
          <p className="flex justify-between text-muted-foreground"><span>Delivery</span><span>₹{fee}</span></p>
          <p className="mt-2 flex justify-between border-t pt-2 text-base font-semibold"><span>Total</span><span>₹{total}</span></p>
          <Button variant="care" size="care" className="btn btn-accent mt-4 w-full" disabled={!can} onClick={() => setPay(true)}>Send to pharmacy & pay</Button>
          {blocker && <p className="mt-2 text-sm text-muted-foreground" role="status">{blocker}</p>}
        </div>
      </div>

      <UpiCheckout open={pay} amount={total} title={`Medicines from ${pharmacy?.name}`}
        spec={senior && pharmacy ? { kind: "booking", seniorId: senior.id, draft: { type: "medicine", partnerId: pharmacy.id, ...(attachment ? { prescription: file ?? "prescription" } : {}), ...(lines.length ? { items: lines.map((m) => ({ medicineId: m.id, qty: m.qty })) } : {}), title: `Medicines from ${pharmacy.name}` } } : undefined}
        onClose={() => setPay(false)}
        onDone={() => { setPay(false); nav({ to: "/activity" }); }}
        onPaid={(paymentRef) => {
          if (!can || !pharmacy) throw new Error("Please choose a pharmacy, medicines and a future delivery time.");
          createBooking({
            type: "medicine", title: attachment ? "Prescription order" : "Medicine order", partnerId: ph, partnerName: pharmacy.name, amount: total,
            when: sessionDate(day, slot).toISOString(),
            detail: [lines.map((m) => `${m.name} × ${m.qty}`).join(", "), attachment ? `Prescription: ${file}` : ""].filter(Boolean).join(" · "),
            prescription: attachment ? file ?? "prescription" : undefined,
            items: lines.length ? lines.map((m) => ({ medicineId: m.id, name: m.name, qty: m.qty, price: m.price })) : undefined,
            prescriptionData: attachment ?? undefined, upiRef: paymentRef,
          });
          toast.success("Sent to pharmacy! Track delivery under Bookings.");
        }} />
    </>
  );
}
