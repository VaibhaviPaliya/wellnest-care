/**
 * Razorpay checkout (test mode) — browser side.
 * The Key ID is public by design (Razorpay sends it to every browser), so it lives in code.
 * The Key Secret never does: the server reads it from the locked `app_secrets` table (see payments.server.ts).
 */
export const RAZORPAY_KEY_ID = "rzp_test_U1jiZUH20jnd4t";
export const RAZORPAY_TEST_MODE = RAZORPAY_KEY_ID.startsWith("rzp_test_");
const CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";

export interface RazorpaySuccess { razorpay_payment_id: string; razorpay_order_id?: string; razorpay_signature?: string; }
export interface RazorpayFailure { error?: { description?: string; reason?: string } }
export interface RazorpayOptions {
  key: string; amount: number; currency: "INR"; name: string; description: string; order_id?: string;
  prefill?: { name?: string; contact?: string; email?: string };
  notes?: Record<string, string>;
  theme?: { color: string };
  handler: (response: RazorpaySuccess) => void;
  modal?: { ondismiss?: () => void; confirm_close?: boolean };
  /** Which payment methods the checkout shows (Razorpay "display configuration"). */
  config?: { display: { hide?: { method: string }[]; preferences?: { show_default_blocks: boolean } } };
}

/**
 * Methods hidden at checkout. Pay Later and cardless EMI need a credit check by SMS with the lender
 * (no SMS is ever sent in test mode, and seniors rarely qualify), and card EMI is not offered for
 * small amounts — so they only confuse people. UPI, cards, netbanking and wallets stay.
 */
export const HIDDEN_METHODS = [{ method: "paylater" }, { method: "cardless_emi" }, { method: "emi" }];
interface RazorpayInstance { open: () => void; on: (event: "payment.failed", cb: (r: RazorpayFailure) => void) => void; }
declare global { interface Window { Razorpay?: new (options: RazorpayOptions) => RazorpayInstance } }

/** A booking as the page will save it; the server prices it from the catalogue (never from the browser). */
export type BookingDraft = { type: "fitness" | "meal" | "medicine" | "therapy"; partnerId: string } & Record<string, unknown>;
/** What a payment is for. The server works out the amount, the commission and the partner's share from this. */
export type PaymentSpec =
  | { kind: "booking"; seniorId: string; draft: BookingDraft }
  | { kind: "pack"; seniorId: string; coachId: string; packId: string }
  | { kind: "care_plan"; seniorId: string };

let loading: Promise<void> | null = null;
/** Loads Razorpay's checkout script once. */
export function loadRazorpay(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("Payments run in the browser only."));
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = CHECKOUT_SRC;
    s.async = true;
    s.onload = () => (window.Razorpay ? resolve() : reject(new Error("Razorpay did not load.")));
    s.onerror = () => { loading = null; reject(new Error("Could not reach Razorpay. Check your internet connection.")); };
    document.body.appendChild(s);
  });
  return loading;
}

/** Rupees → paise, the unit Razorpay expects. */
export const toPaise = (rupees: number) => Math.round(rupees * 100);
