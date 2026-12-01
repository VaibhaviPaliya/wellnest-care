// Server-only helpers shared by account deletion (own account) and admin user deletion.
const PHONE_EMAIL = /@phone\.wellnest\.app$/i;
export const mask = (p: string) => `+91 ${p.slice(0, 2)}xxxxx${p.slice(-3)}`;

/** Where the caller's delete-account code goes: their verified mobile (SMS), else their real email. Read on the server. */
export async function contactOf(userId: string): Promise<{ phone: string; email?: undefined } | { email: string; phone?: undefined }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: prof } = await supabaseAdmin.from("profiles").select("phone").eq("id", userId).maybeSingle();
  const phone = String(prof?.phone ?? "");
  if (/^[6-9]\d{9}$/.test(phone)) return { phone };
  const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
  const email = data.user?.email ?? "";
  if (email && !PHONE_EMAIL.test(email)) return { email };
  throw new Error("Add a mobile number to your profile first, so we can send you a code.");
}

