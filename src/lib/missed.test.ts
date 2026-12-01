import { describe, expect, it } from "vitest";
import { canCancel, canReportNoShow, isClosed, shownStatus } from "./booking-rules";
import type { Booking } from "./seed";

const now = new Date("2026-12-01T10:00:00Z");
const b = (over: Partial<Booking>): Booking => ({ id: "b", type: "fitness", seniorId: "s", bookedBy: "s", title: "Yoga", partnerId: "c", partnerName: "Ananya", amount: 299, when: "2026-11-28T01:00:00Z", createdAt: "", status: "confirmed", detail: "", upiRef: "pay_x", ...over });

describe("not attended", () => {
  it("shows a session never started an hour after its time as missed", () => {
    expect(shownStatus(b({}), now)).toBe("missed");
    expect(shownStatus(b({ when: "2026-12-01T09:30:00Z" }), now)).toBe("confirmed"); // 30 min late: still waiting
    expect(shownStatus(b({ status: "completed" }), now)).toBe("completed");
    expect(shownStatus(b({ type: "meal" }), now)).toBe("confirmed"); // deliveries are not "attended"
  });
  it("treats missed as closed and not cancellable", () => {
    expect(isClosed({ status: "missed" })).toBe(true);
    expect(canCancel(b({ status: "missed", when: "2026-12-05T10:00:00Z" }), now)).toBe(false);
  });
  it("lets the family report a no-show once, within 7 days", () => {
    expect(canReportNoShow(b({}), now)).toBe(true);
    expect(canReportNoShow(b({ noShowReportedAt: "2026-11-29T00:00:00Z" }), now)).toBe(false);
    expect(canReportNoShow(b({ when: "2026-11-20T01:00:00Z" }), now)).toBe(false);
  });
});
