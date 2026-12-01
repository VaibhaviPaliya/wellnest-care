/**
 * Server-only pricing for payments (batch 6): what a payment must be, who gets what, and where it goes.
 * Bookings are priced by the database's booking_quote() from the catalogue; packs and the Care Plan from
 * the catalogue and app_settings. The browser never decides an amount.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaymentSpec } from "./payments";

export type Expected = {
  amount: number; base: number; deliveryFee: number; commission: number; partnerShare: number;
  partnerKind: string | null; partnerId: string | null; routeAccount: string | null; title: string;
};

const KIND: Record<string, string> = { fitness: "coach", meal: "kitchen", medicine: "pharmacy", therapy: "therapist" };
// The fields of a booking that decide its price (everything else is ignored here).
const PRICED = ["type", "partnerId", "subscriptionId", "serviceId", "items", "prescription"] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export async function expectedFor(spec: PaymentSpec, user: SupabaseClient): Promise<Expected> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const admin = supabaseAdmin as Any;
  const userDb = user as Any;
  if (!/^[0-9a-f-]{36}$/i.test(spec.seniorId)) throw new Error("Unknown senior.");
  const { data: can } = await userDb.rpc("can_manage_senior", { _senior: spec.seniorId });
  if (!can) throw new Error("You can pay only for yourself or a senior you're linked to.");
  const settings = new Map<string, number>(((await admin.from("app_settings").select("key,value")).data ?? []).map((r: { key: string; value: number }) => [r.key, Number(r.value)]));
  const pct = settings.get("commission_pct") ?? 12;

  if (spec.kind !== "care_plan") {
    const { data: active } = await userDb.rpc("has_care_plan", { _senior: spec.seniorId });
    if (!active) throw new Error("Start the WellNest Care Plan first — it's needed for every booking.");
  }
  const route = async (partnerId: string) => ((await admin.from("partner_payout_accounts").select("route_account").eq("partner_id", partnerId).maybeSingle()).data?.route_account as string | undefined) ?? null;

  if (spec.kind === "care_plan") {
    const price = settings.get("care_plan_price") ?? 199;
    return { amount: price, base: price, deliveryFee: 0, commission: 0, partnerShare: 0, partnerKind: null, partnerId: null, routeAccount: null, title: "WellNest Care Plan" };
  }
  if (spec.kind === "pack") {
    const { data: row } = await admin.from("catalog").select("data").eq("kind", "coach").eq("id", spec.coachId).maybeSingle();
    const coach = row?.data as { name?: string; verified?: boolean; packs?: { id: string; title: string; price: number }[] } | undefined;
    const pack = coach?.verified ? coach.packs?.find((p) => p.id === spec.packId) : undefined;
    if (!coach || !pack) throw new Error("This pack is no longer available.");
    const commission = Math.round((pack.price * pct) / 100);
    return { amount: pack.price, base: pack.price, deliveryFee: 0, commission, partnerShare: pack.price - commission, partnerKind: "coach", partnerId: spec.coachId, routeAccount: await route(spec.coachId), title: `${coach.name} · ${pack.title}` };
  }
  const draft = Object.fromEntries(PRICED.filter((k) => spec.draft[k] !== undefined).map((k) => [k, spec.draft[k]]));
  const { data: q, error } = await userDb.rpc("booking_quote", { _data: draft });
  if (error) throw new Error(error.message);
  const partnerId = String(spec.draft.partnerId);
  return {
    amount: Number(q.amount), base: Number(q.base), deliveryFee: Number(q.deliveryFee), commission: Number(q.commission), partnerShare: Number(q.partnerShare),
    partnerKind: KIND[spec.draft.type] ?? null, partnerId, routeAccount: await route(partnerId), title: String(spec.draft["title"] ?? "WellNest booking").slice(0, 120),
  };
}
