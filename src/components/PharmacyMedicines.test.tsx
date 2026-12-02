import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls: { name: string; args?: Record<string, unknown> }[] = [];
const rows = [
  { id: "m1", name: "Metformin", dose: "500 mg · 30 tabs", price: 45, active: true, is_default: true, sort: 10 },
  { id: "pm-1", name: "Pantoprazole", dose: "40 mg · 15 tabs", price: 85, active: true, is_default: false, sort: 1000 },
];
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: async (name: string, args?: Record<string, unknown>) => { calls.push({ name, args }); return { data: name === "my_pharmacy_medicines" ? rows : "pm-2", error: null }; } } }));
vi.mock("@/lib/store", () => ({ useStore: () => ({ cloud: true }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { PharmacyMedicines } from "./PharmacyMedicines";
afterEach(() => { cleanup(); calls.length = 0; });

describe("A pharmacy's own medicine list", () => {
  it("shows the standard list and its own additions", async () => {
    render(<PharmacyMedicines />);
    await screen.findByDisplayValue("Metformin");
    expect(screen.getByText(/From WellNest’s standard list/)).toBeTruthy();
    expect(screen.getByText("Added by you")).toBeTruthy();
  });
  it("marks a medicine not available and changes a price", async () => {
    render(<PharmacyMedicines />);
    const row = (await screen.findByDisplayValue("Metformin")).closest("li")!;
    fireEvent.change(within(row).getByLabelText("Price of Metformin"), { target: { value: "50" } });
    fireEvent.click(within(row).getByRole("checkbox"));
    fireEvent.click(within(row).getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(calls.find((c) => c.name === "partner_upsert_medicine")).toBeTruthy());
    expect(calls.find((c) => c.name === "partner_upsert_medicine")!.args).toMatchObject({ _id: "m1", _price: 50, _active: false });
  });
  it("adds a medicine it stocks", async () => {
    render(<PharmacyMedicines />);
    await screen.findByDisplayValue("Metformin");
    fireEvent.change(screen.getByLabelText("Medicine name"), { target: { value: "Rosuvastatin" } });
    fireEvent.change(screen.getByLabelText("Price in rupees"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    await waitFor(() => expect(calls.some((c) => c.name === "partner_upsert_medicine" && c.args?._id === null && c.args?._name === "Rosuvastatin")).toBe(true));
  });
});
