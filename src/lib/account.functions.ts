import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const PHONE_EMAIL = /@phone\.wellnest\.app$/i;
const mask = (p: string) => `+91 ${p.slice(0, 2)}xxxxx${p.slice(-3)}`;

/** Where the caller's delete-account code goes: their verified mobile (SMS), else their real email. Read on the server. */
async function contactOf(userId: string): Promise<{ phone: string; email?: undefined } | { email: string; phone?: undefined }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: prof } = await supabaseAdmin.from("profiles").select("phone").eq("id", userId).maybeSingle();
  const phone = String(prof?.phone ?? "");
  if (/^[6-9]\d{9}$/.test(phone)) return { phone };
  const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
  const email = data.user?.email ?? "";
  if (email && !PHONE_EMAIL.test(email)) return { email };
  throw new Error("Add a mobile number to your profile first, so we can send you a code.");
}

/** Step 1 of deleting an account: sends a one-time code by SMS (or email when there's no mobile number). */
export const sendDeleteCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const c = await contactOf(context.userId);
    if (c.phone) {
      const { startPhoneVerification } = await import("./otp.server");
      const r = await startPhoneVerification(c.phone);
      return { via: r.mode, to: mask(c.phone), ref: r.ref, resendAfter: r.resendAfter };
    }
    const { error } = await context.supabase.auth.signInWithOtp({ email: c.email!, options: { shouldCreateUser: false } });
    if (error) throw new Error("Could not send the approval code. Please try again in a minute.");
    return { via: "email" as const, to: c.email ?? "", ref: undefined, resendAfter: 60 };
  });

/**
 * Step 2: checks the code on the server, then deletes the caller's own Cloud sign-in (their data goes with it).
 * Administrators must be removed by another administrator.
 */
export const deleteMyCloudAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: { code: string; ref?: string }) => ({ code: String(i?.code ?? "").replace(/\D/g, "").slice(0, 10), ref: i?.ref ? String(i.ref).slice(0, 200) : undefined }))
  .handler(async ({ data, context }) => {
    const { data: admin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (admin) throw new Error("Administrator accounts must be removed by another administrator.");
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
    const { error } = await supabaseAdmin.auth.admin.deleteUser(context.userId);
    if (error) throw new Error("Could not delete the account.");
    return { ok: true };
  });
