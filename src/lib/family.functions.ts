import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Family linking (security fix): a family member can link to a senior only with a code sent by SMS to the
 * senior's own phone, checked here on the server. Linking gives access to the senior's bookings and health
 * profile, so knowing their mobile number is not enough.
 */
const mobile = (v: unknown) => {
  const p = String(v ?? "").replace(/\D/g, "");
  if (!/^[6-9]\d{9}$/.test(p)) throw new Error("Enter a valid 10-digit Indian mobile number.");
  return p;
};

async function findSenior(familyId: string, phone: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: roles } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", familyId);
  if (!(roles ?? []).some((r) => String(r.role) === "family")) throw new Error("Only family accounts can link a senior.");
  const { data: people } = await supabaseAdmin.from("profiles").select("id").eq("phone", phone);
  for (const p of people ?? []) {
    const { data: r } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", p.id);
    if ((r ?? []).some((x) => String(x.role) === "senior")) {
      const { data: link } = await supabaseAdmin.from("family_links").select("senior_id").eq("family_id", familyId).eq("senior_id", p.id).maybeSingle();
      if (link) throw new Error("Already linked.");
      return p.id as string;
    }
  }
  throw new Error("No senior account found with that number.");
}

/** Step 1: texts a code to the senior's phone. The senior reads it out to the family member. */
export const sendLinkCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: { phone: string }) => ({ phone: mobile(i?.phone) }))
  .handler(async ({ data, context }) => {
    await findSenior(context.userId, data.phone);
    const { startPhoneVerification } = await import("./otp.server");
    return await startPhoneVerification(data.phone, "family_link");
  });

/** Step 2: checks the code and links the accounts; the senior is alerted. */
export const linkSeniorWithCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: { phone: string; code: string; ref?: string }) => ({ phone: mobile(i?.phone), code: String(i?.code ?? "").replace(/\D/g, "").slice(0, 10), ref: i?.ref ? String(i.ref).slice(0, 200) : undefined }))
  .handler(async ({ data, context }) => {
    const seniorId = await findSenior(context.userId, data.phone);
    const { checkPhoneCode } = await import("./otp.server");
    if (!(await checkPhoneCode(data.phone, data.code, data.ref))) throw new Error("That code is not correct or has expired. Ask them to read out the newest code.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("family_links").insert({ family_id: context.userId, senior_id: seniorId });
    if (error) throw new Error("Couldn't link the accounts. Please try again.");
    const { data: me } = await supabaseAdmin.from("profiles").select("name").eq("id", context.userId).maybeSingle();
    await supabaseAdmin.from("notices").insert({ id: `n-${crypto.randomUUID().replace(/-/g, "")}`, user_id: seniorId, senior_id: seniorId,
      data: { title: "Family member linked", body: `${me?.name ?? "A family member"} can now see your bookings and receive alerts. Not you? Remove them in Profile.`, at: new Date().toISOString(), read: false } });
    return { seniorId };
  });
