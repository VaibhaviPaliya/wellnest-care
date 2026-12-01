import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const users = [
  { id: "11111111-1111-1111-1111-111111111111", name: "Chinmay", username: "chinmay", phone: "9000000001", roles: ["admin"], listings: [], isMe: true },
  { id: "22222222-2222-2222-2222-222222222222", name: "Kamala Iyer", username: "kamala", phone: "9000000002", city: "Bengaluru", roles: ["senior"], listings: [], isMe: false },
  { id: "33333333-3333-3333-3333-333333333333", name: "Meera Nair", username: "meera", roles: ["partner"], listings: ["Meera Yoga (coach)"], isMe: false },
  { id: "44444444-4444-4444-4444-444444444444", name: "Ravi", roles: ["delivery"], listings: [], isMe: false },
];
const calls: { send: number; del: unknown[] } = { send: 0, del: [] };
vi.mock("@/lib/admin-users.functions", () => ({
  listUsersForAdmin: async () => users,
  listAdminAudit: async () => [{ id: 1, at: "2026-12-02T10:00:00Z", adminLabel: "Chinmay", targetLabel: "Old account (@old)", targetRole: "family", reason: "Duplicate", details: {} }],
  sendAdminDeleteCode: async () => { calls.send++; return { via: "sms", to: "+91 90xxxxx001", ref: "r1", resendAfter: 30 }; },
  adminDeleteUser: async (a: unknown) => { calls.del.push(a); return { ok: true, summary: { cancelled_bookings: 1 } }; },
}));
vi.mock("@/lib/store", () => ({ useStore: () => ({ cloud: true }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AdminUsers } from "./AdminUsers";
afterEach(cleanup);

describe("Admin user list", () => {
  it("lists every type of user, filters by role and searches", async () => {
    render(<AdminUsers />);
    await screen.findByText("Kamala Iyer");
    for (const n of ["Chinmay", "Meera Nair", "Ravi"]) expect(screen.getByText(n)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Partners \(1\)/ }));
    expect(screen.queryByText("Kamala Iyer")).toBeNull();
    expect(screen.getByText("Meera Nair")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^All \(4\)/ }));
    fireEvent.change(screen.getByLabelText("Search users"), { target: { value: "bengaluru" } });
    expect(screen.getByText("Kamala Iyer")).toBeTruthy();
    expect(screen.queryByText("Meera Nair")).toBeNull();
    expect(screen.getByText("Old account (@old)")).toBeTruthy(); // deletion log
  });

  it("the admin can't delete their own account here", async () => {
    render(<AdminUsers />);
    const me = (await screen.findByText("Chinmay")).closest("li")!;
    expect(within(me).getByRole("button", { name: /Delete/ })).toBeDisabled();
  });

  it("deleting needs a reason and the OTP; the code and reason go to the server", async () => {
    calls.send = 0; calls.del = [];
    render(<AdminUsers />);
    const row = (await screen.findByText("Meera Nair")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: /Delete/ }));
    const send = await screen.findByRole("button", { name: "Send approval code" });
    expect(send).toBeDisabled(); // no reason yet
    expect(within(screen.getByRole("dialog")).getByText(/Meera Yoga \(coach\)/)).toBeTruthy(); // tells the admin what goes
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Licence expired" } });
    fireEvent.click(screen.getByRole("button", { name: "Send approval code" }));
    const del = await screen.findByRole("button", { name: "Delete permanently" });
    expect(calls.send).toBe(1);
    expect(del).toBeDisabled(); // no code yet
    fireEvent.change(screen.getByLabelText(/Enter the code/), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(calls.del).toHaveLength(1));
    expect(calls.del[0]).toEqual({ data: { userId: users[2].id, code: "123456", ref: "r1", reason: "Licence expired" } });
  });
});
