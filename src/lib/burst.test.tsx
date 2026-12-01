import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { bookingKey, isSlotOpen, openDays, validCity } from "./booking-rules";

afterEach(() => { cleanup(); vi.useRealTimers(); });

// 2 Dec 2026, 17:30 local: today's 10:00 and 16:00 have passed.
const evening = new Date(2026, 11, 2, 17, 30);

describe("past times are never offered", () => {
  it("hides today when all its slots have passed and still offers the requested number of days", () => {
    expect(isSlotOpen(0, "16:00", evening)).toBe(false);
    expect(isSlotOpen(0, "10:00", evening)).toBe(false);
    expect(openDays(["10:00", "16:00"], 4, evening)).toEqual([1, 2, 3, 4]);
  });
  it("keeps today while a slot at least an hour away is left", () => {
    const morning = new Date(2026, 11, 2, 8, 0);
    expect(openDays(["10:00", "16:00"], 4, morning)).toEqual([0, 1, 2, 3]);
    expect(isSlotOpen(0, "10:00", new Date(2026, 11, 2, 9, 30))).toBe(false); // less than an hour's notice
  });
});

describe("city is required", () => {
  it("accepts real city names and rejects blanks, numbers and junk", () => {
    for (const c of ["Pune", "New Delhi", "Bengaluru", "St. Thomas Mount", "बेंगलुरु", "Coimbatore-South"]) expect(validCity(c)).toBe(true);
    for (const c of ["", "  ", "P", "12345", "<script>", undefined]) expect(validCity(c)).toBe(false);
  });
});

describe("double taps", () => {
  it("an action button ignores repeat taps within a second", () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<Button className="btn btn-primary" onClick={onClick}>Pay</Button>);
    const b = screen.getByRole("button", { name: "Pay" });
    for (let i = 0; i < 10; i++) fireEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1100);
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(2);
  });
  it("while a request is running the button is disabled and extra taps are ignored", async () => {
    let finish!: () => void;
    const onClick = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    render(<Button onClick={onClick}>Send OTP</Button>);
    const b = screen.getByRole("button", { name: "Send OTP" });
    fireEvent.click(b); fireEvent.click(b); fireEvent.click(b);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(b).toBeDisabled();
    finish();
    await vi.waitFor(() => expect(b).not.toBeDisabled());
  });
  it("quantity +/− buttons marked repeatable still count every tap", () => {
    const onClick = vi.fn();
    render(<Button className="btn btn-primary" repeatable onClick={onClick}>+</Button>);
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: "+" }));
    expect(onClick).toHaveBeenCalledTimes(5);
  });
  it("two attempts at the same booking or payment share one key", () => {
    const b = { type: "fitness" as const, seniorId: "s1", partnerId: "co-1", when: "2026-12-03T04:30:00.000Z" };
    expect(bookingKey(b)).toBe(bookingKey({ ...b }));
    expect(bookingKey({ ...b, when: "2026-12-03T10:30:00.000Z" })).not.toBe(bookingKey(b));
    expect(bookingKey({ ...b, upiRef: "pay_123" })).toBe("pay:pay_123");
  });
});
