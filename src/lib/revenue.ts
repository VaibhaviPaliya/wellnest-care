/** How WellNest earns (batch 6): Care Plan, commission and delivery fee. Rates come from Cloud app_settings. */

export interface CarePlan { id: string; seniorId: string; starts: string; ends: string; price: number; verified: boolean; free: boolean }
export interface Settings { commissionPct: number; deliveryFeeMeal: number; deliveryFeeMedicine: number; carePlanPrice: number; carePlanDays: number; prescriptionEstimate: number }

/** Used until Cloud settings load (same values as the migration's defaults). */
export const DEFAULT_SETTINGS: Settings = { commissionPct: 12, deliveryFeeMeal: 30, deliveryFeeMedicine: 20, carePlanPrice: 199, carePlanDays: 30, prescriptionEstimate: 250 };
const KEYS: Record<string, keyof Settings> = {
  commission_pct: "commissionPct", delivery_fee_meal: "deliveryFeeMeal", delivery_fee_medicine: "deliveryFeeMedicine",
  care_plan_price: "carePlanPrice", care_plan_days: "carePlanDays", prescription_estimate: "prescriptionEstimate",
};
export const SETTING_KEY = Object.fromEntries(Object.entries(KEYS).map(([k, v]) => [v, k])) as Record<keyof Settings, string>;

export function settingsFrom(rows: { key: string; value: number | string }[]): Settings {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) { const k = KEYS[r.key]; if (k && Number.isFinite(Number(r.value))) out[k] = Number(r.value); }
  return out;
}

export const RENEW_PLAN_DAYS = 3;

/** The senior's Care Plan that is active right now, if any. */
export function activeCarePlan(plans: CarePlan[], seniorId: string | undefined, now = new Date()): CarePlan | undefined {
  const t = now.getTime();
  return plans.filter((p) => p.seniorId === seniorId && new Date(p.starts).getTime() <= t && new Date(p.ends).getTime() > t)
    .sort((a, b) => b.ends.localeCompare(a.ends))[0];
}

/** Last day of cover, counting plans already paid for that start later (early renewals). */
export function coveredUntil(plans: CarePlan[], seniorId: string | undefined): Date | null {
  const mine = plans.filter((p) => p.seniorId === seniorId).sort((a, b) => b.ends.localeCompare(a.ends));
  return mine[0] ? new Date(mine[0].ends) : null;
}

/** Marker "plan:<id>" when cover ends within 3 days and hasn't been extended or reminded yet. */
export function carePlanReminderDue(plans: CarePlan[], seniorId: string, alerted: string[], now = new Date()): string | null {
  const last = plans.filter((p) => p.seniorId === seniorId).sort((a, b) => b.ends.localeCompare(a.ends))[0];
  if (!last) return null;
  const left = new Date(last.ends).getTime() - now.getTime();
  const marker = `plan:${last.id}`;
  return left > 0 && left <= RENEW_PLAN_DAYS * 86400000 && !alerted.includes(marker) ? marker : null;
}

/** Commission and partner share for an amount before delivery fee (rounded to the rupee, like the server). */
export const split = (base: number, pct: number) => { const commission = Math.round((base * pct) / 100); return { commission, partnerShare: base - commission }; };
