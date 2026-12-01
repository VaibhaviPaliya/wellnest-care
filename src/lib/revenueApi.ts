/** Cloud calls for earnings, payouts and rates (migration 0011). The database enforces who may do what. */
import { supabase } from "@/integrations/supabase/client";
import type { Settings } from "./revenue";
import { SETTING_KEY } from "./revenue";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const friendly = (m: string) => (/does not exist|schema cache/i.test(m) ? "This needs the latest Cloud update (run the latest batch SQL)." : m);
async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(friendly(error.message));
  return data as T;
}

export type Payout = "none" | "route" | "due" | "paid" | "refund_due" | "refunded" | "disputed";
export interface Earning { id: string; kind: "booking" | "pack"; booking_id: string | null; created_at: string; amount: number; base: number; commission: number; delivery_fee: number; partner_share: number; payout: Payout; payout_ref: string | null; paid_out_at: string | null }
export interface PaymentRow extends Omit<Earning, "kind"> { user_id: string; senior_id: string | null; partner_kind: string | null; partner_id: string | null; routed: boolean; verified: boolean; kind: "booking" | "pack" | "care_plan" }

export const PAYOUT_LABEL: Record<Payout, string> = {
  none: "—", route: "Sent by Razorpay Route", due: "Payout due", paid: "Paid out", refund_due: "Refund due", refunded: "Refunded", disputed: "On hold — no-show report",
};

export const myEarnings = () => rpc<Earning[]>("partner_earnings");
export async function allPayments(since: Date): Promise<PaymentRow[]> {
  const { data, error } = await db.from("payments").select("*").gte("created_at", since.toISOString()).order("created_at", { ascending: false }).limit(2000);
  if (error) throw new Error(friendly(error.message));
  return data as PaymentRow[];
}
export async function openPayouts(): Promise<PaymentRow[]> {
  const { data, error } = await db.from("payments").select("*").in("payout", ["due", "refund_due"]).order("created_at").limit(2000);
  if (error) throw new Error(friendly(error.message));
  return data as PaymentRow[];
}
export async function routeAccounts(): Promise<Record<string, string>> {
  const { data, error } = await db.from("partner_payout_accounts").select("partner_id,route_account");
  if (error) throw new Error(friendly(error.message));
  return Object.fromEntries(((data ?? []) as { partner_id: string; route_account: string }[]).map((r) => [r.partner_id, r.route_account]));
}
export const markPayout = (ids: string[], ref: string, status: "paid" | "refunded") => rpc<number>("admin_mark_payout", { _ids: ids, _ref: ref, _status: status });
export const setRouteAccount = (partnerId: string, account: string) => rpc("admin_set_route_account", { _partner: partnerId, _account: account });
export const setSetting = (key: keyof Settings, value: number) => rpc("admin_set_setting", { _key: SETTING_KEY[key], _value: value });
export const grantCarePlan = (seniorId: string, days: number) => rpc<string>("admin_grant_care_plan", { _senior: seniorId, _days: days });
export const reportNoShow = (bookingId: string) => rpc("report_no_show", { _booking: bookingId });
export const resolveNoShow = (bookingId: string, refund: boolean) => rpc("admin_resolve_no_show", { _booking: bookingId, _refund: refund });
