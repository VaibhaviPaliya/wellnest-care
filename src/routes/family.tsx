import { Button } from "@/components/ui/button";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Link2, UserRound } from "lucide-react";
import { PageTitle, Shell } from "@/components/Shell";
import { useStore } from "@/lib/store";
import { CONDITION_LABEL, DEMO_OTP } from "@/lib/seed";
import { sendLinkCode } from "@/lib/family.functions";
import { useCountdown } from "@/components/MobileVerify";
import { addressOf } from "@/lib/pincode";
import { HealthForm } from "@/components/HealthForm";

export const Route = createFileRoute("/family")({
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { title: "Family Linking | WellNest" },
      { name: "description", content: "Link to your parent’s WellNest account to monitor bookings and receive alerts." },
      { property: "og:title", content: "Family Linking | WellNest" },
      { property: "og:description", content: "Stay connected to your loved one’s care." },
    ],
  }),
  component: () => <Shell roles={["family"]}><Family /></Shell>,
});

function Family() {
  const { db, me, senior, linkSenior, setActiveSenior, saveHealth, cloud } = useStore();
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState<{ mode: "sms" | "demo"; ref?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useCountdown();
  const [editing, setEditing] = useState(false);
  const linked = db.users.filter((u) => me?.linkedSeniorIds.includes(u.id));
  // The code goes by SMS to the SENIOR's phone; they read it out. Without it, nobody can link to their account.
  const send = async () => {
    setBusy(true);
    try {
      const r = cloud ? await sendLinkCode({ data: { phone } }) : { mode: "demo" as const, ref: undefined, resendAfter: 30 };
      setSent({ mode: r.mode, ref: r.ref }); setOtp(""); timer.start(r.resendAfter);
      toast.success(r.mode === "sms" ? `Code sent by SMS to +91 ${phone}. Ask them to read it out to you.` : `Demo mode — use code ${DEMO_OTP}.`);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't send the code."); }
    finally { setBusy(false); }
  };
  const link = async () => {
    if (!cloud && otp !== DEMO_OTP) return toast.error("That code is not correct.");
    setBusy(true);
    const err = await linkSenior(phone, otp, sent?.ref);
    setBusy(false);
    if (err) toast.error(err); else { toast.success("Linked! You’ll now get their alerts."); setPhone(""); setOtp(""); setSent(null); }
  };
  return (
    <>
      <PageTitle title="Family" sub="Seniors you look after." back={linked.length > 0} />
      <ul className="grid gap-4 md:grid-cols-2">
        {linked.map((s) => (
          <li key={s.id} className={`surface p-5 ${senior?.id === s.id ? "border-primary" : ""}`}>
            <div className="flex items-center gap-3"><UserRound className="h-10 w-10 text-primary" /><div><h2 className="text-base font-semibold">{s.name}</h2><p className="text-muted-foreground">+91 {s.phone}</p></div></div>
            <div className="mt-3 flex flex-wrap gap-1">{s.health?.conditions.map((c) => <span key={c} className="tag">{CONDITION_LABEL[c]}</span>) ?? <span className="text-muted-foreground">Health data not shared</span>}</div>
            {senior?.id === s.id ? <p className="mt-3 font-bold text-success">Currently managing</p> : <Button variant="care" size="care" className="btn btn-outline mt-3" onClick={() => setActiveSenior(s.id)}>Manage {s.name.split(" ")[0]}</Button>}
          </li>
        ))}
      </ul>
      {senior?.consent?.given && <section className="mt-6 max-w-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-bold">{senior.name.split(" ")[0]}’s health profile</h2><Button variant="care" size="care" className="btn btn-outline" onClick={() => setEditing(!editing)}>{editing ? "Close" : "Edit profile"}</Button></div>
        {editing && <HealthForm key={senior.id} initial={senior.health} initialAddress={addressOf(senior)} submitLabel="Save profile" onSubmit={(health, address) => { saveHealth(health, address); setEditing(false); toast.success("Profile updated for your senior."); }} />}
      </section>}
      <div className="surface mt-6 max-w-xl p-6">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Link2 className="h-6 w-6" />Link a senior</h2>
        <p className="mt-1 text-muted-foreground">We’ll text a code to the senior’s phone. They read it out to you — that’s how they agree to share their bookings and health profile with you.</p>
        <label htmlFor="sp" className="mb-1 mt-4 block font-bold">Senior’s mobile number</label>
        <input id="sp" className="field" inputMode="numeric" maxLength={10} value={phone} onChange={(e) => { setPhone(e.target.value.replace(/\D/g, "")); setSent(null); setOtp(""); }} />
        {sent && (<>
          <label htmlFor="so" className="mb-1 mt-4 block font-bold">Code from their phone{sent.mode === "demo" ? ` (demo: ${DEMO_OTP})` : ""}</label>
          <input id="so" className="field" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} />
          <p className="mt-1 text-sm">{timer.left > 0 ? <span className="text-muted-foreground">Resend in {timer.left}s</span> : <button type="button" className="font-semibold text-primary underline" disabled={busy} onClick={() => void send()}>Resend code</button>}</p>
        </>)}
        <Button variant="care" size="care" className="btn btn-primary mt-4 w-full" disabled={phone.length !== 10 || busy || (!!sent && otp.length < 4)} onClick={() => void (sent ? link() : send())}>{sent ? "Link account" : busy ? "Sending…" : "Send code to their phone"}</Button>
      </div>
    </>
  );
}
