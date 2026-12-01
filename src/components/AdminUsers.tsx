import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useCountdown } from "@/components/MobileVerify";
import { useStore } from "@/lib/store";
import { adminDeleteUser, listAdminAudit, listUsersForAdmin, sendAdminDeleteCode, type AdminUserRow, type AuditRow } from "@/lib/admin-users.functions";

const ROLE_LABEL: Record<string, string> = { senior: "Senior", family: "Family", partner: "Partner", delivery: "Delivery", admin: "Admin" };
const FILTERS = [["all", "All"], ["senior", "Seniors"], ["family", "Family"], ["partner", "Partners"], ["delivery", "Delivery"], ["admin", "Admins"], ["none", "Unfinished"]] as const;
const date = (s?: string) => (s ? new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");

/** What will happen, in plain words, before the admin confirms. */
function consequences(u: AdminUserRow): string[] {
  const out = ["Their sign-in, profile and alerts are deleted. They can't sign in again with this account."];
  if (u.roles.includes("senior")) out.push("Their health details, records, bookings, packs and family links are deleted. Upcoming paid bookings are cancelled and marked for refund.");
  if (u.roles.includes("family")) out.push("Their links to seniors are removed. The seniors' own accounts stay.");
  if (u.roles.includes("partner") || u.listings.length) out.push(`Their listing${u.listings.length > 1 ? "s" : ""}${u.listings.length ? ` (${u.listings.join(", ")})` : ""}, dishes, plans and riders are removed. Upcoming bookings with them are cancelled, customers are told, and paid ones are marked for refund.`);
  if (u.roles.includes("delivery")) out.push("Their rider record (including Aadhaar) is removed, and their open deliveries go to another rider.");
  if (u.roles.includes("admin")) out.push("They lose administrator access.");
  out.push("Payment records are kept (needed for accounts), without their name. The deletion is saved in the audit log.");
  return out;
}

export function AdminUsers() {
  const { cloud } = useStore();
  const [users, setUsers] = useState<AdminUserRow[] | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [target, setTarget] = useState<AdminUserRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [u, a] = await Promise.all([listUsersForAdmin(), listAdminAudit()]);
      setUsers(u); setAudit(a);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't load users."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (cloud) void load(); }, [cloud, load]);

  const shown = useMemo(() => (users ?? []).filter((u) => {
    if (filter === "none" ? u.roles.length > 0 : filter !== "all" && !u.roles.includes(filter)) return false;
    const q = query.trim().toLowerCase();
    return !q || [u.name, u.username, u.phone, u.email, u.city, ...u.listings].join(" ").toLowerCase().includes(q);
  }), [users, filter, query]);
  const count = (f: string) => (users ?? []).filter((u) => (f === "all" ? true : f === "none" ? u.roles.length === 0 : u.roles.includes(f))).length;

  if (!cloud) return <div className="surface p-5"><p>User management needs WellNest Cloud. Sign in with your administrator account to see and manage users.</p></div>;

  return (
    <div className="space-y-6">
      <section className="surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">All users</h2>
            <p className="text-muted-foreground">Every account on WellNest. Deleting one needs a code sent to your own mobile number.</p>
          </div>
          <Button variant="care" size="care" className="btn btn-outline" disabled={loading} onClick={() => load()}><RefreshCw className="h-4 w-4" />{loading ? "Loading…" : "Refresh"}</Button>
        </div>
        <input aria-label="Search users" className="field mt-4" placeholder="Search name, username, phone, email, city or listing" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="mt-3 flex flex-wrap gap-2">
          {FILTERS.map(([f, label]) => <Button key={f} variant="care" size="care" className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{label} ({count(f)})</Button>)}
        </div>
        {users === null ? <p className="mt-4 text-muted-foreground">{loading ? "Loading users…" : "No users loaded."}</p> : shown.length === 0 ? <p className="mt-4 text-muted-foreground">No users match.</p> : (
          <ul className="mt-4 divide-y">
            {shown.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="font-bold">{u.name}{u.username && <span className="font-normal text-muted-foreground"> @{u.username}</span>}{u.isMe && <span className="tag ml-2">You</span>}</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">{(u.roles.length ? u.roles : ["none"]).map((r) => <span key={r} className="tag">{ROLE_LABEL[r] ?? "Sign-up not finished"}</span>)}</div>
                  <p className="mt-1 text-sm text-muted-foreground">{[u.phone && `+91 ${u.phone}`, u.email, u.city].filter(Boolean).join(" · ") || "No contact details"}</p>
                  {u.listings.length > 0 && <p className="text-sm text-muted-foreground">Listings: {u.listings.join(", ")}</p>}
                  <p className="text-xs text-muted-foreground">Joined {date(u.createdAt)} · Last sign-in {date(u.lastSignIn)}</p>
                </div>
                <Button variant="care" size="care" className="btn btn-danger" disabled={u.isMe} title={u.isMe ? "Another administrator must remove your account" : undefined} onClick={() => setTarget(u)}>
                  <Trash2 className="h-4 w-4" />Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="surface p-5">
        <h2 className="text-lg font-bold">Deletion log</h2>
        <p className="text-muted-foreground">A permanent record of accounts deleted by administrators. It can't be edited.</p>
        {audit.length === 0 ? <p className="mt-3 text-muted-foreground">No deletions yet.</p> : (
          <ul className="mt-3 divide-y">
            {audit.map((a) => (
              <li key={a.id} className="py-3">
                <p className="font-bold">{a.targetLabel}{a.targetRole && <span className="tag ml-2">{a.targetRole.split(", ").map((r) => ROLE_LABEL[r] ?? r).join(", ")}</span>}</p>
                <p className="text-sm text-muted-foreground">Deleted by {a.adminLabel} · {new Date(a.at).toLocaleString("en-IN")}{a.reason && ` · Reason: ${a.reason}`}</p>
                <p className="text-xs text-muted-foreground">{summaryText(a.details)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {target && <DeleteUserDialog user={target} onClose={() => setTarget(null)} onDone={() => { setTarget(null); void load(); }} />}
    </div>
  );
}

function summaryText(s: Record<string, number>): string {
  const parts = [
    s["cancelled_bookings"] && `${s["cancelled_bookings"]} booking(s) cancelled`, s["refunds_marked"] && `${s["refunds_marked"]} refund(s) due`,
    s["listings_removed"] && `${s["listings_removed"]} listing(s) removed`, s["riders_removed"] && `${s["riders_removed"]} rider(s) removed`,
    s["deliveries_moved"] && `${s["deliveries_moved"]} delivery(ies) reassigned`, s["packs_closed"] && `${s["packs_closed"]} pack(s) closed`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No open orders or listings.";
}

function DeleteUserDialog({ user, onClose, onDone }: { user: AdminUserRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState<{ via: "sms" | "email"; to: string; ref?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useCountdown();
  const send = async () => {
    if (reason.trim().length < 3) return toast.error("Please write why this account is being deleted.");
    setBusy(true);
    try {
      const r = await sendAdminDeleteCode();
      setSent(r); setCode(""); timer.start(r.resendAfter);
      toast.success(r.via === "email" ? `Approval code emailed to ${r.to}.` : `Approval code sent by SMS to ${r.to}.`);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not send the approval code."); }
    finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true);
    try {
      const r = await adminDeleteUser({ data: { userId: user.id, code, ref: sent?.ref, reason } });
      toast.success(`${user.name}'s account has been deleted. ${summaryText(r.summary)}`);
      onDone();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not delete this account."); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogTitle className="flex items-center gap-2 text-lg font-bold"><ShieldAlert className="h-5 w-5 text-destructive" />Delete {user.name}?</DialogTitle>
        <DialogDescription>{user.roles.map((r) => ROLE_LABEL[r] ?? r).join(", ") || "Unfinished sign-up"}{user.phone ? ` · +91 ${user.phone}` : ""}{user.email ? ` · ${user.email}` : ""}. This can't be undone.</DialogDescription>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{consequences(user).map((c) => <li key={c}>{c}</li>)}</ul>
        <label htmlFor="del-reason" className="mt-3 block font-bold">Reason (saved in the deletion log)</label>
        <input id="del-reason" className="field" maxLength={300} placeholder="e.g. Asked to be removed, licence expired, duplicate account" value={reason} disabled={!!sent} onChange={(e) => setReason(e.target.value)} />
        {!sent ? (
          <div className="mt-4 flex gap-2">
            <Button variant="care" size="care" className="btn btn-outline flex-1" onClick={onClose}>Cancel</Button>
            <Button variant="care" size="care" className="btn btn-danger flex-1" disabled={busy || reason.trim().length < 3} onClick={() => send()}>{busy ? "Sending code…" : "Send approval code"}</Button>
          </div>
        ) : (
          <div className="mt-3">
            <label htmlFor="admin-del-code" className="mb-2 block font-bold">Enter the code sent to {sent.to}</label>
            <input id="admin-del-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} className="field text-center text-2xl tracking-[0.4em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            <p className="mt-1 text-sm">
              {timer.left > 0 ? <span className="text-muted-foreground">Didn't get it? Resend in {timer.left}s</span>
                : <button type="button" className="font-semibold text-primary underline" disabled={busy} onClick={() => void send()}>Resend code</button>}
            </p>
            <div className="mt-3 flex gap-2">
              <Button variant="care" size="care" className="btn btn-outline flex-1" disabled={busy} onClick={onClose}>Keep account</Button>
              <Button variant="care" size="care" className="btn btn-danger flex-1" disabled={busy || code.length < 4} onClick={() => confirm()}>{busy ? "Deleting…" : "Delete permanently"}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
