import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { BookingDraft, PaymentSpec } from "./payments";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

function checkSpec(input: unknown): PaymentSpec {
  const s = (input ?? {}) as { kind?: unknown; seniorId?: unknown; coachId?: unknown; packId?: unknown; draft?: unknown };
  const id = (v: unknown, re: RegExp, msg: string) => { const x = String(v ?? ""); if (!re.test(x)) throw new Error(msg); return x; };
  const seniorId = id(s.seniorId, /^[0-9a-f-]{36}$/i, "Unknown senior.");
  if (s.kind === "care_plan") return { kind: "care_plan", seniorId };
  if (s.kind === "pack") return { kind: "pack", seniorId, coachId: id(s.coachId, /^[A-Za-z0-9_-]{1,64}$/, "Unknown coach."), packId: id(s.packId, /^pk-[a-z0-9]{6,40}$/, "Unknown pack.") };
  if (s.kind === "booking") {
    const draft = s.draft as BookingDraft | undefined;
    if (!draft || typeof draft !== "object" || JSON.stringify(draft).length > 20000) throw new Error("Booking details are missing.");
    if (!["fitness", "meal", "medicine", "therapy"].includes(String(draft.type))) throw new Error("Unknown booking type.");
    id(draft.partnerId, /^[A-Za-z0-9_-]{1,64}$/, "Unknown partner.");
    return { kind: "booking", seniorId, draft };
  }
  throw new Error("Unknown payment.");
}

/**
 * Step 1 of every payment: the server prices it (catalogue + settings), creates the Razorpay order for exactly
 * that amount and, when the partner has a Razorpay Route linked account, attaches their share as a transfer.
 * Refuses when the Razorpay secret isn't stored (no unverified payments).
 */
export const startPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: { spec: PaymentSpec }) => ({ spec: checkSpec(i?.spec) }))
  .handler(async ({ data, context }) => {
    const { expectedFor } = await import("./money.server");
    const { getRazorpaySecret, createRazorpayOrder } = await import("./payments.server");
    const exp = await expectedFor(data.spec, context.supabase);
    if (exp.amount < 1) throw new Error("There is nothing to pay for this booking.");
    const secret = await getRazorpaySecret();
    if (!secret) throw new Error("Online payments aren't set up yet. Please contact WellNest support.");
    const receipt = `wn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    let orderId: string | null = null;
    let routed = false;
    if (exp.routeAccount && exp.partnerShare > 0) {
      try {
        orderId = await createRazorpayOrder(secret, exp.amount * 100, receipt, exp.title, [{ account: exp.routeAccount, amount: exp.partnerShare * 100, currency: "INR", notes: { partner: exp.partnerId ?? "", kind: data.spec.kind } }]);
        routed = true;
      } catch { orderId = null; } // Route not active or account not ready: pay the partner manually instead.
    }
    orderId ??= await createRazorpayOrder(secret, exp.amount * 100, receipt, exp.title);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await (supabaseAdmin as Any).from("payment_orders").insert({ order_id: orderId, user_id: context.userId, kind: data.spec.kind, amount: exp.amount, partner_id: exp.partnerId, routed });
    if (error) throw new Error("Couldn't start the payment. Please try again.");
    return { orderId, amount: exp.amount };
  });

/**
 * Step 2, after Razorpay says the payment succeeded: checks the signature, that the payment is for the order
 * this server created and for exactly the expected amount, and that it hasn't been used. Then records it in the
 * payments ledger (commission, delivery fee, partner share, payout status) and, for packs and the Care Plan,
 * adds them. A booking is saved by the app straight after and is matched to this payment by the database.
 */
export const confirmPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: { spec: PaymentSpec; paymentId: string; orderId?: string; signature?: string }) => {
    const ok = (v: unknown, re: RegExp) => typeof v === "string" && re.test(v);
    if (!ok(i?.paymentId, /^pay_[A-Za-z0-9]+$/)) throw new Error("Payment reference missing.");
    if (i.orderId !== undefined && !ok(i.orderId, /^order_[A-Za-z0-9]+$/)) throw new Error("Bad order reference.");
    if (i.signature !== undefined && !ok(i.signature, /^[a-f0-9]{64}$/)) throw new Error("Bad payment signature.");
    return { spec: checkSpec(i.spec), paymentId: i.paymentId, orderId: i.orderId, signature: i.signature };
  })
  .handler(async ({ data, context }) => {
    const { expectedFor } = await import("./money.server");
    const { getRazorpaySecret, signatureMatches } = await import("./payments.server");
    const { RAZORPAY_KEY_ID } = await import("./payments");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as Any;
    const { spec } = data;
    const exp = await expectedFor(spec, context.supabase);

    const { data: used } = await admin.from("payments").select("id").eq("id", data.paymentId).maybeSingle();
    if (used) throw new Error("This payment has already been used.");

    const secret = await getRazorpaySecret();
    if (!secret) throw new Error("Online payments aren't set up yet. Please contact WellNest support.");
    let verified = false, routed = false;
    {
      if (!data.orderId || !data.signature || !(await signatureMatches(secret, data.orderId, data.paymentId, data.signature))) throw new Error("Payment could not be verified.");
      const { data: order } = await admin.from("payment_orders").select("*").eq("order_id", data.orderId).maybeSingle();
      if (!order || order.user_id !== context.userId || order.kind !== spec.kind || order.amount !== exp.amount) throw new Error("This payment doesn't match the order. Please contact support with your payment reference.");
      const res = await fetch(`https://api.razorpay.com/v1/payments/${data.paymentId}`, { headers: { Authorization: "Basic " + btoa(`${RAZORPAY_KEY_ID}:${secret}`) }, signal: AbortSignal.timeout(10_000) });
      const pay = (await res.json().catch(() => ({}))) as { status?: string; amount?: number; order_id?: string };
      if (!res.ok || !["authorized", "captured"].includes(pay.status ?? "") || pay.order_id !== data.orderId || pay.amount !== exp.amount * 100)
        throw new Error("The payment doesn't match the price. Please contact support with your payment reference.");
      verified = true;
      routed = !!order.routed;
    }

    const { error: payErr } = await admin.from("payments").insert({
      id: data.paymentId, order_id: data.orderId ?? null, user_id: context.userId, senior_id: spec.seniorId, kind: spec.kind,
      amount: exp.amount, base: exp.base, delivery_fee: exp.deliveryFee, commission: exp.commission,
      partner_kind: exp.partnerKind, partner_id: exp.partnerId, partner_share: exp.partnerShare,
      routed, payout: exp.partnerId && exp.partnerShare > 0 ? (routed ? "route" : "due") : "none", verified,
    });
    if (payErr) {
      // The same payment confirmed twice at once (double tap, retry): the first request records it and does the rest.
      if ((payErr as { code?: string }).code === "23505") return { verified, duplicate: true };
      throw new Error("Payment received, but it couldn't be recorded. Please contact support with your payment reference.");
    }

    const now = new Date();
    const notify = async (title: string, body: string) => {
      const { data: links } = await admin.from("family_links").select("family_id").eq("senior_id", spec.seniorId);
      const targets = [spec.seniorId, ...((links ?? []) as { family_id: string }[]).map((l) => l.family_id)];
      await admin.from("notices").insert(targets.map((user_id) => ({ id: `n-${crypto.randomUUID().replace(/-/g, "")}`, user_id, senior_id: spec.seniorId, data: { title, body, at: now.toISOString(), read: false } })));
    };

    if (spec.kind === "care_plan") {
      // 0016: one plan per payment, and plans bought at the same moment stack instead of overlapping.
      const rec = await admin.rpc("record_care_plan", { _senior: spec.seniorId, _payment: data.paymentId, _price: exp.amount, _verified: verified });
      if (!rec.error && rec.data) {
        const ends = new Date((rec.data as { ends: string }).ends);
        if ((rec.data as { created?: boolean }).created) await notify("WellNest Care Plan active", `Bookings are open until ${ends.toLocaleDateString("en-IN")} · ₹${exp.amount} paid · no automatic renewal`);
        return { verified };
      }
      const { data: setting } = await admin.from("app_settings").select("value").eq("key", "care_plan_days").maybeSingle();
      const days = Number(setting?.value ?? 30);
      const { data: last } = await admin.from("care_plans").select("ends").eq("senior_id", spec.seniorId).order("ends", { ascending: false }).limit(1);
      const from = new Date(Math.max(now.getTime(), last?.[0] ? new Date(last[0].ends).getTime() : 0));
      const ends = new Date(from.getTime() + days * 86400000);
      const { error } = await admin.from("care_plans").insert({ id: `cp-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, senior_id: spec.seniorId, starts: from.toISOString(), ends: ends.toISOString(), price: exp.amount, payment_id: data.paymentId, verified });
      if (error) throw new Error("Payment received, but the Care Plan couldn't be started. Please contact support with your payment reference.");
      await notify("WellNest Care Plan active", `Bookings are open until ${ends.toLocaleDateString("en-IN")} · ₹${exp.amount} paid · no automatic renewal`);
    }

    if (spec.kind === "pack") {
      const { data: row } = await admin.from("catalog").select("data").eq("kind", "coach").eq("id", spec.coachId).maybeSingle();
      const coach = row?.data as { name?: string; packs?: { id: string; title: string; sessions: number; days: number; price: number }[] };
      const pack = coach.packs!.find((p) => p.id === spec.packId)!;
      const id = `sub-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const sub = { id, seniorId: spec.seniorId, planId: "", coachId: spec.coachId, packId: pack.id, title: pack.title, sessions: pack.sessions, remaining: pack.sessions,
        price: pack.price, starts: now.toISOString(), ends: new Date(now.getTime() + pack.days * 86400000).toISOString(), cancelled: false, paymentRef: data.paymentId, verified };
      const { error } = await admin.from("care_items").insert({ id, kind: "subscription", senior_id: spec.seniorId, data: sub });
      if (error) throw new Error("Payment received, but the pack couldn't be saved. Please contact support with your payment reference.");
      await notify(`Pack bought: ${pack.title}`, `${pack.sessions} sessions with ${coach.name} · valid until ${new Date(sub.ends).toLocaleDateString("en-IN")} · ₹${pack.price} paid · no automatic renewal`);
    }
    return { verified };
  });
