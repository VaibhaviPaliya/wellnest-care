import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@/lib/revenue";
import { seedPharmacies } from "@/lib/seed";

let pincode = "560004";
const cloud = true;
const reads: string[] = [];
let lastPharmacy: string | undefined;
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: unknown) => o, useNavigate: () => () => {}, Link: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/Shell", () => ({ PageTitle: ({ title }: { title: string }) => <h1>{title}</h1>, Shell: ({ children }: { children: unknown }) => children, UpiCheckout: () => null }));
vi.mock("@/components/CarePlan", () => ({ CarePlanCard: () => null }));
vi.mock("@/components/ServiceArea", () => ({ ServiceArea: () => null }));
vi.mock("@/components/PartnerAvatar", () => ({ PartnerAvatar: () => null }));
vi.mock("@/components/RatingBadge", () => ({ RatingBadge: () => null }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }) }));
vi.mock("@/lib/compressImage", () => ({ fileToUploadable: async (f: File) => ({ dataUrl: "data:image/jpeg;base64,AAAA", name: f.name }) }));
vi.mock("@/lib/medicines", async () => { const { seedMedicines } = await import("@/lib/seed"); return { useMedicines: () => ({ medicines: seedMedicines, loading: false }) }; });
vi.mock("@/lib/rx.functions", () => ({
  readPrescription: async ({ data }: { data: { file: string; pharmacyId?: string } }) => {
    reads.push(data.file); lastPharmacy = data.pharmacyId;
    return { isPrescription: true, readable: true, doctor: "Dr. Rao", lines: [
      { written: "Tab Glycomet 500 1-0-1", medicineId: "m1", qty: 2 }, { written: "Tab Pantocid 40", medicineId: null, qty: 1 }], warnings: [], medicines: [] };
  },
}));
vi.mock("@/lib/store", () => ({
  useStore: () => ({
    cloud, createBooking: vi.fn(),
    senior: { id: "s1", name: "Kamala", pincode, consent: { given: true }, health: { conditions: [] } },
    db: { pharmacies: seedPharmacies, settings: DEFAULT_SETTINGS },
  }),
}));

import { Route } from "@/routes/pharmacy";
const Page = (Route as unknown as { component: () => ReactElement }).component;
afterEach(cleanup);

describe("Medicines page", () => {
  it("explains why the order can't be sent when no pharmacy serves the pincode", () => {
    pincode = "603102";
    render(<Page />);
    expect(screen.getByText(/No verified pharmacy delivers to 603102 yet, so the order can't be sent/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send to pharmacy & pay" })).toBeDisabled();
    pincode = "560004";
  });

  it("reads an uploaded prescription and adds the matched medicines to the cart", async () => {
    render(<Page />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "rx.jpg", { type: "image/jpeg" })] } });
    await screen.findByText(/What we read/);
    expect(reads).toHaveLength(1);
    expect(screen.getByText(/Not on this pharmacy’s list/)).toBeTruthy(); // Pantocid isn't on the list
    await waitFor(() => expect(screen.getByText("× 2")).toBeTruthy()); // Metformin × 2 in the cart
    expect(screen.getByText("₹110")).toBeTruthy(); // 2 × ₹45 + ₹20 delivery
    expect(screen.getByRole("button", { name: "Send to pharmacy & pay" })).not.toBeDisabled();
  });

  it("asks the chosen pharmacy's list when reading", async () => {
    render(<Page />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "rx.jpg", { type: "image/jpeg" })] } });
    await screen.findByText(/What we read/);
    expect(lastPharmacy).toBe("p3"); // the pharmacy serving 560004
  });

  it("choosing medicines yourself uses quantities", () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Select medicines" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Amlodipine" }));
    fireEvent.click(screen.getByRole("button", { name: "One more Amlodipine" }));
    expect(screen.getByText("₹140")).toBeTruthy(); // 2 × ₹60 + ₹20
  });
});
