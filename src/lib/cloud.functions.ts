import { createServerFn } from "@tanstack/react-start";
import { phoneEmail, isPhoneEmail } from "./cloud";

/**
 * Mobile sign-in. The SMS code is checked on the server by the SMS provider (otp.server.ts); there is no demo or
 * shared code. Every phone user is a real Lovable Cloud account, so their data is protected by row-level security.
 * Finds or creates the account for that number and returns a one-time sign-in token the browser exchanges for a session.
 */
export const phoneCodeSignIn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; code: string; ref?: string }) => {
    if (!input || !/^\d{10}$/.test(String(input.phone))) throw new Error("Please enter a 10-digit mobile number.");
    if (!/^[6-9]\d{9}$/.test(String(input.phone))) throw new Error("Please enter a valid Indian mobile number.");
    if (!/^\d{6}$/.test(String(input.code))) throw new Error("Enter the 6-digit code.");
    return { phone: String(input.phone), code: String(input.code), ref: input.ref ? String(input.ref).slice(0, 200) : undefined };
  })
  .handler(async ({ data }) => {
    const { checkPhoneCode } = await import("./otp.server");
    if (!(await checkPhoneCode(data.phone, data.code, data.ref))) throw new Error("That code is not correct or has expired. Request a new one if needed.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const email = phoneEmail(data.phone);
    const { data: existing } = await supabaseAdmin.from("profiles").select("id").eq("phone", data.phone).maybeSingle();
    let isNew = false;
    if (existing) {
      const { data: u } = await supabaseAdmin.auth.admin.getUserById(existing.id);
      // A number saved on an email account must not open that account by SMS.
      if (!u.user?.email || !isPhoneEmail(u.user.email)) throw new Error("This number belongs to an email account. Please sign in with email.");
    } else {
      const { data: created, error } = await supabaseAdmin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { phone: data.phone } });
      if (error || !created.user) throw new Error("Could not create your account. Please try again.");
      await supabaseAdmin.from("profiles").upsert({ id: created.user.id, phone: data.phone });
      isNew = true;
    }
    const { data: link, error } = await supabaseAdmin.auth.admin.generateLink({ type: "magiclink", email });
    if (error || !link.properties?.hashed_token) throw new Error("Could not sign you in. Please try again.");
    return { tokenHash: link.properties.hashed_token, isNew };
  });
