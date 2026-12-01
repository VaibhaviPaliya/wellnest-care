/**
 * Mobile OTP by SMS (server only). Providers, in order of preference:
 *
 *  0. Fast2SMS, two ways (setting fast2sms_api_key, plus fast2sms_otp_id for Smart OTP):
 *     a) Smart OTP (when fast2sms_otp_id is set) — Fast2SMS makes, sends (WhatsApp or DLT SMS template) and checks
 *        the code. About ₹0.25 each.
 *     b) Quick SMS (route=q, no DLT) — WellNest makes the 6-digit code, keeps only a keyed hash of it in the
 *        server-only otp_codes table (migration 0014), and Fast2SMS texts it. Works straight away but costs more.
 *     (Fast2SMS's old "route=otp" was discontinued.)
 *  1. Message Central VerifyNow — sends a 6-digit code on Message Central's pre-approved Indian template
 *     (sender UTOMOB, DLT handled by them) and checks it. Settings: customer ID + password (+ signup email).
 *  2. Twilio Verify — account SID, Verify service SID, and an API key (or auth token).
 *  There is no demo or shared code: without an SMS provider, no code works (sign-in fails closed).
 *
 * Settings come from environment secrets (FAST2SMS_API_KEY, MESSAGECENTRAL_*, TWILIO_*) or from the locked
 * app_secrets table (rows fast2sms_* / messagecentral_* / twilio_*), which only the server can read.
 */

type Provider =
  | { kind: "fast2sms"; apiKey: string; otpId?: string }
  | { kind: "messagecentral"; customerId: string; password: string; email?: string }
  | { kind: "twilio"; accountSid: string; serviceSid: string; user: string; pass: string };

export type SendResult = { mode: "sms"; ref?: string; resendAfter: number };

const env = (k: string) => (typeof process !== "undefined" ? process.env[k]?.trim() : undefined) || undefined;
let cached: { at: number; p: Provider | null } | null = null;
// One shared import of the server-only database client (a burst of requests waits on the same one).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let adminP: Promise<any> | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getAdmin = (): Promise<any> => (adminP ??= import("@/integrations/supabase/client.server").then((m) => m.supabaseAdmin).catch((e) => { adminP = null; throw e; }));

async function secretRows(): Promise<Map<string, string> | null> {
  try {
    const supabaseAdmin = await getAdmin();
    // app_secrets is deliberately absent from the generated (browser) types.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabaseAdmin as any).from("app_secrets").select("name,value").or("name.like.twilio_%,name.like.messagecentral_%,name.like.fast2sms_%");
    if (error) return null;
    return new Map(((data ?? []) as { name: string; value: string }[]).map((r) => [r.name, String(r.value).trim()]));
  } catch { return null; }
}

let inflight: Promise<Provider | null> | null = null;
/**
 * The SMS provider to use. A burst of requests shares one settings lookup, and a failed lookup is not remembered
 * (so one database hiccup can't switch SMS off for everyone for a minute).
 */
export async function smsProvider(): Promise<Provider | null> {
  if (cached && Date.now() - cached.at < 60_000) return cached.p;
  inflight ??= lookupProvider().finally(() => { inflight = null; });
  return inflight;
}
async function lookupProvider(): Promise<Provider | null> {
  const fetched = await secretRows();
  const rows = fetched ?? new Map<string, string>();
  const get = (envKey: string, row: string) => env(envKey) || rows.get(row) || undefined;
  let p: Provider | null = null;
  const f2s = get("FAST2SMS_API_KEY", "fast2sms_api_key");
  if (f2s) p = { kind: "fast2sms", apiKey: f2s, otpId: get("FAST2SMS_OTP_ID", "fast2sms_otp_id") || undefined };
  const mcId = get("MESSAGECENTRAL_CUSTOMER_ID", "messagecentral_customer_id"), mcPass = get("MESSAGECENTRAL_PASSWORD", "messagecentral_password");
  if (!p && mcId && mcPass) p = { kind: "messagecentral", customerId: mcId, password: mcPass, email: get("MESSAGECENTRAL_EMAIL", "messagecentral_email") };
  if (!p) {
    const accountSid = get("TWILIO_ACCOUNT_SID", "twilio_account_sid"), serviceSid = get("TWILIO_VERIFY_SERVICE_SID", "twilio_verify_service_sid");
    const keySid = get("TWILIO_API_KEY_SID", "twilio_api_key_sid"), keySecret = get("TWILIO_API_KEY_SECRET", "twilio_api_key_secret"), token = get("TWILIO_AUTH_TOKEN", "twilio_auth_token");
    if (accountSid?.startsWith("AC") && serviceSid?.startsWith("VA")) {
      if (keySid?.startsWith("SK") && keySecret) p = { kind: "twilio", accountSid, serviceSid, user: keySid, pass: keySecret };
      else if (token) p = { kind: "twilio", accountSid, serviceSid, user: accountSid, pass: token };
    }
  }
  if (fetched || p) cached = { at: Date.now(), p };
  return p;
}
const NOT_SET_UP = "SMS codes aren't set up yet. Please contact WellNest support.";

/**
 * Limits SMS requests so nobody can run up the SMS bill or flood a phone: per number 3 in 15 minutes and 10 a day,
 * per network address 20 an hour. Uses the server-only otp_requests table (migration 0013); skipped before it exists.
 */
export async function rateLimit(phone: string, purpose = "sign_in"): Promise<void> {
  let ip: string | null = null;
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const h = getRequest().headers;
    ip = (h.get("cf-connecting-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "").trim().slice(0, 64) || null;
  } catch { ip = null; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let admin: any;
  // Fail closed: if the server can't reach its database, no code is sent (otherwise the limits could be skipped).
  try { admin = await getAdmin(); } catch { throw new Error("Couldn't send a code right now. Please try again in a minute."); }
  const LIMITS: Record<string, string> = {
    phone_15m: "Too many codes requested for this number. Please wait 15 minutes and try again.",
    phone_day: "Too many codes requested for this number today. Please try again tomorrow.",
    ip_hour: "Too many code requests from your network. Please try again in an hour.",
  };
  // 0016: check and record in one locked step, so a burst of simultaneous requests can't slip past the limit.
  try {
    const { data: hit, error } = await admin.rpc("otp_take", { _phone: phone, _ip: ip, _purpose: purpose });
    if (!error) { if (hit) throw new Error(LIMITS[String(hit)] ?? LIMITS["phone_15m"]); return; }
  } catch (e) { if (e instanceof Error && Object.values(LIMITS).includes(e.message)) throw e; }
  // Older Cloud without 0016: count, then record.
  const since = (ms: number) => new Date(Date.now() - ms).toISOString();
  const count = async (col: "phone" | "ip", value: string, ms: number): Promise<number | null> => {
    try {
      const { count: n, error } = await admin.from("otp_requests").select("id", { count: "exact", head: true }).eq(col, value).gte("at", since(ms));
      return error ? null : (n ?? 0);
    } catch { return null; }
  };
  const recent = await count("phone", phone, 15 * 60_000);
  if (recent === null) return; // table not there yet
  if (recent >= 3) throw new Error("Too many codes requested for this number. Please wait 15 minutes and try again.");
  if (((await count("phone", phone, 86_400_000)) ?? 0) >= 10) throw new Error("Too many codes requested for this number today. Please try again tomorrow.");
  if (ip && ((await count("ip", ip, 3_600_000)) ?? 0) >= 20) throw new Error("Too many code requests from your network. Please try again in an hour.");
  try { await admin.from("otp_requests").insert({ phone, ip, purpose }); } catch { /* best effort */ }
}
/** Kept for callers that only need to know whether real SMS is on. */
export const twilioConfig = smsProvider;

/** Indian mobile numbers: 10 digits starting 6–9. */
export const isIndianMobile = (p: string) => /^[6-9]\d{9}$/.test(p);

// ---------- binding a provider verification ID to the phone (stateless, tamper-proof) ----------

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
async function sign(text: string): Promise<string> {
  // Server-only key. The service-role key never leaves the server, so nobody else can mint a valid reference.
  const secret = env("SUPABASE_SERVICE_ROLE_KEY") || env("OTP_SIGNING_KEY") || "wellnest-dev-only";
  const key = await crypto.subtle.importKey("raw", enc.encode(`otp-ref:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}
export async function makeRef(phone: string, id: string, ttlMs = 10 * 60_000): Promise<string> {
  const exp = Date.now() + ttlMs;
  return `${id}.${exp}.${await sign(`${phone}|${id}|${exp}`)}`;
}
export async function readRef(phone: string, ref: string | undefined): Promise<string | null> {
  const m = /^([A-Za-z0-9_-]{1,64})\.(\d{10,16})\.([a-f0-9]{64})$/.exec(ref ?? "");
  if (!m || Number(m[2]) < Date.now()) return null;
  const expected = await sign(`${phone}|${m[1]}|${m[2]}`);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= expected.charCodeAt(i) ^ m[3].charCodeAt(i);
  return diff === 0 ? m[1] : null;
}

// ---------- Fast2SMS (OTP route) ----------

const F2S_TTL_MS = 10 * 60_000;
const F2S_MAX_TRIES = 5;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function codesTable(): Promise<any> {
  const supabaseAdmin = await getAdmin();
  // otp_codes is server-only and deliberately absent from the browser types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (supabaseAdmin as any).from("otp_codes");
}
const codeHash = (phone: string, id: string, code: string) => sign(`code|${phone}|${id}|${code}`);
const newCode = () => String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));

type F2sBody = { return?: boolean; message?: string | string[]; status_code?: number };
const f2sText = (b: F2sBody) => (Array.isArray(b.message) ? b.message.join(" ") : b.message ?? "").slice(0, 160);
async function f2sPost(p: Extract<Provider, { kind: "fast2sms" }>, path: string, body: Record<string, unknown>): Promise<{ ok: boolean; body: F2sBody }> {
  const res = await fetch(`https://www.fast2sms.com${path}`, {
    method: "POST",
    headers: { authorization: p.apiKey, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const b = (await res.json().catch(() => ({}))) as F2sBody;
  return { ok: res.ok && b.return === true, body: b };
}
const f2sFail = (b: F2sBody) => new Error(`Couldn't send the SMS right now${f2sText(b) ? ` (Fast2SMS: ${f2sText(b)})` : ""}. Please try again later.`);

async function f2sSend(p: Extract<Provider, { kind: "fast2sms" }>, phone: string): Promise<SendResult> {
  if (p.otpId) {
    // Smart OTP: Fast2SMS makes, sends and later checks the code.
    const r = await f2sPost(p, "/dev/otp/send", { mobile: phone, otp_id: p.otpId, otp_length: 6, otp_expiry: 10 });
    if (!r.ok) throw f2sFail(r.body);
    return { mode: "sms", ref: await makeRef(phone, "smart", F2S_TTL_MS), resendAfter: 30 };
  }
  // Quick SMS: our own code, only its hash is stored.
  const id = crypto.randomUUID();
  const code = newCode();
  const { error } = await (await codesTable()).insert({ id, phone, code_hash: await codeHash(phone, id, code), expires_at: new Date(Date.now() + F2S_TTL_MS).toISOString() });
  if (error) throw new Error("SMS codes need the latest Cloud update (run the 0014 SQL).");
  const r = await f2sPost(p, "/dev/bulkV2", { route: "q", message: `${code} is your WellNest sign-in code. It is valid for 10 minutes. Do not share it with anyone.`, numbers: phone, flash: "0" });
  if (!r.ok) throw f2sFail(r.body);
  return { mode: "sms", ref: await makeRef(phone, id, F2S_TTL_MS), resendAfter: 30 };
}

async function f2sCheck(p: Extract<Provider, { kind: "fast2sms" }>, phone: string, code: string, ref?: string): Promise<boolean> {
  const id = await readRef(phone, ref);
  if (!id) throw new Error("This code request has expired. Please request a new code.");
  if (id === "smart") {
    if (!p.otpId) throw new Error("This code request has expired. Please request a new code.");
    const r = await f2sPost(p, "/dev/otp/verify", { mobile: phone, otp: code });
    if (r.ok) return true;
    const why = f2sText(r.body);
    if (/maximum|attempts/i.test(why)) throw new Error("Too many attempts. Please request a new code.");
    if (/expired/i.test(why)) throw new Error("That code has expired. Please request a new one.");
    if (/already verified|no pending/i.test(why) || r.body.status_code === 404) throw new Error("This code was already used. Please request a new one.");
    if (r.body.status_code === 400 || /invalid|wrong|incorrect/i.test(why)) return false;
    throw new Error("Couldn't check the code right now. Please try again.");
  }
  const expected = await codeHash(phone, id, code);
  const same = (stored: string) => {
    let diff = expected.length ^ stored.length;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ stored.charCodeAt(i);
    return diff === 0;
  };
  // 0016: each guess uses up a try atomically before it is checked, and a code is marked used by exactly one
  // request, so 50 guesses sent at once still get only 5 checks and a code can't be used twice.
  const supabaseAdmin = await getAdmin();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rpc = (supabaseAdmin as any).rpc?.bind(supabaseAdmin);
  const tried = rpc ? await rpc("otp_try", { _id: id, _phone: phone, _max: F2S_MAX_TRIES }) : { error: { message: "no rpc" } };
  if (!tried.error && tried.data) {
    const v = tried.data as { hash?: string; error?: string };
    if (v.error === "used") throw new Error("This code was already used. Please request a new one.");
    if (v.error === "expired") throw new Error("That code has expired. Please request a new one.");
    if (v.error === "tries") throw new Error("Too many attempts. Please request a new code.");
    if (!v.hash) throw new Error("This code request has expired. Please request a new code.");
    if (!same(String(v.hash))) return false;
    const won = await rpc("otp_use", { _id: id });
    if (won.error || won.data !== true) throw new Error("This code was already used. Please request a new one.");
    return true;
  }
  // Older Cloud without 0016.
  const table = await codesTable();
  const { data: row } = await table.select("*").eq("id", id).maybeSingle();
  if (!row || row.phone !== phone) throw new Error("This code request has expired. Please request a new code.");
  if (row.used_at) throw new Error("This code was already used. Please request a new one.");
  if (new Date(row.expires_at).getTime() < Date.now()) throw new Error("That code has expired. Please request a new one.");
  if (row.attempts >= F2S_MAX_TRIES) throw new Error("Too many attempts. Please request a new code.");
  if (!same(String(row.code_hash))) { await (await codesTable()).update({ attempts: row.attempts + 1 }).eq("id", id); return false; }
  await (await codesTable()).update({ used_at: new Date().toISOString() }).eq("id", id);
  return true;
}

// ---------- Message Central VerifyNow ----------

const MC = "https://cpaas.messagecentral.com";
const MC_MESSAGES: Record<number, string> = {
  501: "SMS isn't set up correctly (Message Central rejected the customer ID).",
  506: "A code was just sent. Please wait a minute before asking for another.",
  511: "SMS to this country isn't supported.",
  700: "Verification failed. Please request a new code.",
  702: "That code is not correct.",
  703: "This code was already used. Please request a new one.",
  705: "That code has expired. Please request a new one.",
  800: "Too many attempts for this number. Please try again later.",
};
let mcToken: { value: string; at: number } | null = null;

async function mcAuth(p: Extract<Provider, { kind: "messagecentral" }>, fresh = false): Promise<string> {
  if (!fresh && mcToken && Date.now() - mcToken.at < 20 * 60_000) return mcToken.value;
  const q = new URLSearchParams({ customerId: p.customerId, key: btoa(p.password), scope: "NEW", country: "91", ...(p.email ? { email: p.email } : {}) });
  const res = await fetch(`${MC}/auth/v1/authentication/token?${q}`, { headers: { accept: "*/*" }, signal: AbortSignal.timeout(10_000) });
  const body = (await res.json().catch(() => ({}))) as { token?: string; authToken?: string; data?: { authToken?: string; token?: string } };
  const token = body.token ?? body.authToken ?? body.data?.authToken ?? body.data?.token;
  if (!res.ok || !token) throw new Error("SMS isn't set up correctly (Message Central login failed — check the customer ID and password).");
  mcToken = { value: token, at: Date.now() };
  return token;
}

type McBody = { responseCode?: number | string; message?: string; data?: { verificationId?: string | number; verificationStatus?: string; responseCode?: string | number; timeout?: string } };
async function mcCall(p: Extract<Provider, { kind: "messagecentral" }>, method: "GET" | "POST", path: string, q: Record<string, string>): Promise<McBody> {
  const go = async (fresh: boolean) => {
    const res = await fetch(`${MC}${path}?${new URLSearchParams(q)}`, { method, headers: { authToken: await mcAuth(p, fresh), accept: "*/*" }, signal: AbortSignal.timeout(10_000) });
    return { res, body: (await res.json().catch(() => ({}))) as McBody };
  };
  let { res, body } = await go(false);
  if (res.status === 401 || res.status === 403) ({ res, body } = await go(true)); // token expired
  return body;
}
const mcCode = (b: McBody) => Number(b.data?.responseCode ?? b.responseCode ?? 0);

// ---------- Twilio Verify ----------

const TWILIO_MESSAGES: Record<number, string> = {
  60200: "That mobile number doesn't look right.",
  60202: "Too many wrong codes. Request a new one.",
  60203: "Too many codes sent to this number. Please wait 10 minutes and try again.",
  60205: "This number can't receive SMS. Please use another number.",
  60212: "Too many attempts. Please wait a few minutes.",
  60410: "SMS to this number is temporarily blocked. Please try again later or use email.",
  60605: "SMS to this country isn't enabled for WellNest.",
  21608: "This Twilio trial account can only text numbers verified in the Twilio console.",
  20003: "SMS isn't set up correctly (Twilio rejected the credentials).",
  20404: "SMS isn't set up correctly (Verify service not found).",
};
async function twilio(p: Extract<Provider, { kind: "twilio" }>, path: string, form: Record<string, string>) {
  const res = await fetch(`https://verify.twilio.com/v2/Services/${p.serviceSid}/${path}`, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${p.user}:${p.pass}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as { status?: string; code?: number };
  if (!res.ok) {
    if (path === "VerificationCheck" && res.status === 404) return { status: "expired" };
    throw new Error(TWILIO_MESSAGES[body.code ?? 0] ?? "Couldn't send the SMS right now. Please try again in a minute.");
  }
  return body;
}

// ---------- public API ----------

/** Sends a code. `ref` must be passed back with the code (Message Central needs its verification ID). */
export async function startPhoneVerification(phone: string, purpose = "sign_in"): Promise<SendResult> {
  if (!isIndianMobile(phone)) throw new Error("Enter a valid 10-digit Indian mobile number.");
  const p = await smsProvider();
  if (!p) throw new Error(NOT_SET_UP);
  await rateLimit(phone, purpose);
  if (p.kind === "fast2sms") return await f2sSend(p, phone);
  if (p.kind === "twilio") {
    await twilio(p, "Verifications", { To: `+91${phone}`, Channel: "sms", Locale: "en" });
    return { mode: "sms", resendAfter: 30 };
  }
  const body = await mcCall(p, "POST", "/verification/v3/send", { countryCode: "91", customerId: p.customerId, flowType: "SMS", mobileNumber: phone, otpLength: "6" });
  const id = body.data?.verificationId;
  if (mcCode(body) !== 200 || id == null) throw new Error(MC_MESSAGES[mcCode(body)] ?? "Couldn't send the SMS right now. Please try again in a minute.");
  const wait = Math.min(120, Math.max(30, Math.round(Number(body.data?.timeout ?? 60)) || 60));
  return { mode: "sms", ref: await makeRef(phone, String(id)), resendAfter: wait };
}

/** True when the code is right. Wrong codes count towards the provider's attempt limit; clear errors are thrown for limits. */
export async function checkPhoneCode(phone: string, code: string, ref?: string): Promise<boolean> {
  if (!isIndianMobile(phone) || !/^\d{4,10}$/.test(code)) return false;
  const p = await smsProvider();
  if (!p) return false;
  if (p.kind === "fast2sms") return await f2sCheck(p, phone, code, ref);
  if (p.kind === "twilio") return (await twilio(p, "VerificationCheck", { To: `+91${phone}`, Code: code })).status === "approved";
  const id = await readRef(phone, ref);
  if (!id) throw new Error("This code request has expired. Please request a new code.");
  const body = await mcCall(p, "GET", "/verification/v3/validateOtp", { countryCode: "91", mobileNumber: phone, verificationId: id, customerId: p.customerId, code });
  if (body.data?.verificationStatus === "VERIFICATION_COMPLETED" && mcCode(body) === 200) return true;
  const c = mcCode(body);
  if (c === 702 || c === 700) return false;
  throw new Error(MC_MESSAGES[c] ?? "Couldn't check the code right now. Please try again.");
}
