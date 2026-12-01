import { describe, expect, it } from "vitest";
import { activeCarePlan, carePlanReminderDue, coveredUntil, settingsFrom, split, type CarePlan } from "./revenue";

const now = new Date("2026-11-29T10:00:00Z");
const plan = (id: string, starts: string, ends: string): CarePlan => ({ id, seniorId: "s", starts, ends, price: 199, verified: true, free: false });

describe("revenue helpers", () => {
  it("reads settings with defaults", () => {
    expect(settingsFrom([{ key: "commission_pct", value: "15" }]).commissionPct).toBe(15);
    expect(settingsFrom([]).carePlanPrice).toBe(199);
  });
  it("splits commission like the slide (12% of ₹4,736 ≈ ₹568)", () => {
    expect(split(4736, 12)).toEqual({ commission: 568, partnerShare: 4168 });
    expect(split(299, 12)).toEqual({ commission: 36, partnerShare: 263 });
  });
  it("finds the active Care Plan and early renewals", () => {
    const a = plan("a", "2026-11-10T00:00:00Z", "2026-12-10T00:00:00Z"), b = plan("b", "2026-12-10T00:00:00Z", "2027-01-09T00:00:00Z");
    expect(activeCarePlan([a, b], "s", now)?.id).toBe("a");
    expect(coveredUntil([a, b], "s")?.toISOString()).toBe("2027-01-09T00:00:00.000Z");
    expect(activeCarePlan([plan("old", "2026-10-01T00:00:00Z", "2026-10-31T00:00:00Z")], "s", now)).toBeUndefined();
  });
  it("reminds once, 3 days before cover ends", () => {
    const ending = plan("e", "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z");
    expect(carePlanReminderDue([ending], "s", [], now)).toBe("plan:e");
    expect(carePlanReminderDue([ending], "s", ["plan:e"], now)).toBeNull();
    expect(carePlanReminderDue([ending, plan("n", "2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z")], "s", [], now)).toBeNull();
  });
});
