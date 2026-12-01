import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** One row of the admin's user list. Phone and email are shown to administrators only. */
export type AdminUserRow = {
  id: string; name: string; username?: string; phone?: string; email?: string; city?: string;
  roles: string[]; listings: string[]; createdAt?: string; lastSignIn?: string; isMe: boolean;
};
export type AuditRow = { id: number; at: string; adminLabel: string; targetLabel: string; targetRole?: string; reason?: string; details: Record<string, number> };

const PHONE_EMAIL = /@phone\.wellnest\.app$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mask = (p: string) => `+91 ${p.slice(0, 2)}xxxxx${p.slice(-3)}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mustBeAdmin(context: { supabase: any; userId: string }) {
  const { data, error } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (error || !data) throw new Error("Only administrators can manage users.");
}

/** Every account with its role(s), contact details and any partner listings it owns. Administrators only. */
export const listUsersForAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminUserRow[]> => {
    await mustBeAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: profiles }, { data: roles }, { data: listings }] = await Promise.all([
      supabaseAdmin.from("profiles").select("id,name,username,phone,city,created_at"),
      supabaseAdmin.from("user_roles").select("user_id,role"),
      supabaseAdmin.from("catalog").select("kind,id,data").in("kind", ["pharmacy", "kitchen", "coach", "therapist"]),
    ]);
    const auth = new Map<string, { email?: string; created_at?: string; last_sign_in_at?: string }>();
    for (let page = 1; page <= 20; page++) {
      const { data } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 1000 });
      for (const u of data?.users ?? []) auth.set(u.id, u);
      if ((data?.users?.length ?? 0) < 1000) break;
    }
    const roleOf = new Map<string, string[]>();
    for (const r of roles ?? []) roleOf.set(r.user_id, [...(roleOf.get(r.user_id) ?? []), String(r.role)]);
    const owned = new Map<string, string[]>();
    for (const l of listings ?? []) {
      const d = (l.data ?? {}) as { ownerId?: string; name?: string };
      if (d.ownerId) owned.set(d.ownerId, [...(owned.get(d.ownerId) ?? []), `${d.name ?? l.id} (${l.kind})`]);
    }
    const ids = new Set([...(profiles ?? []).map((p) => p.id), ...auth.keys()]);
    const byId = new Map((profiles ?? []).map((p) => [p.id, p]));
    return [...ids].map((id) => {
      const p = byId.get(id); const a = auth.get(id);
      const email = a?.email && !PHONE_EMAIL.test(a.email) ? a.email : undefined;
      return {
        id, name: p?.name || p?.username || email || "Unfinished sign-up", username: p?.username ?? undefined,
        phone: p?.phone ?? undefined, email, city: p?.city ?? undefined,
        roles: roleOf.get(id) ?? [], listings: owned.get(id) ?? [],
        createdAt: p?.created_at ?? a?.created_at, lastSignIn: a?.last_sign_in_at, isMe: id === context.userId,
      };
    }).sort((x, y) => String(y.createdAt ?? "").localeCompare(String(x.createdAt ?? "")));
  });

/** Step 1 of deleting a user: a one-time code goes to the administrator's own mobile (or email). */
export const sendAdminDeleteCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await mustBeAdmin(context);
    const { contactOf } = await import("./account.server");
    const c = await contactOf(context.userId);
    if (c.phone) {
      const { startPhoneVerification } = await import("./otp.server");
      const r = await startPhoneVerification(c.phone, "admin_delete");
      return { via: r.mode as "sms" | "email", to: mask(c.phone), ref: r.ref, resendAfter: r.resendAfter };
    }
    const { error } = await context.supabase.auth.signInWithOtp({ email: c.email!, options: { shouldCreateUser: false } });
    if (error) throw new Error("Could not send the approval code. Please try again in a minute.");
    return { via: "email" as const, to: c.email ?? "", ref: undefined, resendAfter: 60 };
  });

/**
 * Step 2: checks the administrator's code on the server, removes the person's data (open orders cancelled and
 * refunded, listings, riders…), records it in the audit log, then deletes the sign-in. One code, one deletion.
 */
export const adminDeleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: { userId: string; code: string; ref?: string; reason: string }) => ({
    userId: String(i?.userId ?? ""),
    code: String(i?.code ?? "").replace(/\D/g, "").slice(0, 10),
    ref: i?.ref ? String(i.ref).slice(0, 200) : undefined,
    reason: String(i?.reason ?? "").trim().slice(0, 300),
  }))
  .handler(async ({ data, context }) => {
    await mustBeAdmin(context);
    if (!UUID.test(data.userId)) throw new Error("Choose a user to delete.");
    if (data.userId === context.userId) throw new Error("You can't delete your own account here. Ask another administrator.");
    if (data.reason.length < 3) throw new Error("Please write why this account is being deleted.");
    const { contactOf } = await import("./account.server");
    const c = await contactOf(context.userId);
    let ok = false;
    if (c.phone) {
      const { checkPhoneCode } = await import("./otp.server");
      ok = await checkPhoneCode(c.phone, data.code, data.ref);
    } else {
      ok = !(await context.supabase.auth.verifyOtp({ email: c.email!, token: data.code, type: "email" })).error;
    }
    if (!ok) throw new Error("That approval code is not correct or has expired.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: summary, error } = await (supabaseAdmin as any).rpc("admin_delete_user_data", { _admin: context.userId, _target: data.userId, _reason: data.reason });
    if (error) {
      if (/does not exist|schema cache/i.test(error.message ?? "")) throw new Error("User deletion needs the latest Cloud update (run the 0017 SQL).");
      throw new Error(error.message || "Could not delete this account.");
    }
    const { error: authErr } = await supabaseAdmin.auth.admin.deleteUser(data.userId);
    if (authErr && !/not found/i.test(authErr.message)) throw new Error("Their data was removed, but the sign-in couldn't be deleted. Please try again.");
    return { ok: true, summary: (summary ?? {}) as Record<string, number> };
  });

/** The last 50 deletions, newest first. Administrators only (the table's own rules also enforce this). */
export const listAdminAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AuditRow[]> => {
    await mustBeAdmin(context);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (context.supabase as any).from("admin_audit").select("*").order("at", { ascending: false }).limit(50);
    if (error) return [];
    return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      id: Number(r["id"]), at: String(r["at"]), adminLabel: String(r["admin_label"] ?? ""), targetLabel: String(r["target_label"] ?? ""),
      targetRole: r["target_role"] ? String(r["target_role"]) : undefined, reason: r["reason"] ? String(r["reason"]) : undefined,
      details: (r["details"] ?? {}) as Record<string, number>,
    }));
  });
