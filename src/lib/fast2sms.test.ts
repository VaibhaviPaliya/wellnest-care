import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// In-memory stand-in for the server-only tables used by the Fast2SMS route.
const secrets: { name: string; value: string }[] = [];
let codes: Record<string, Record<string, unknown>> = {};
const table = (name: string) => {
  if (name === "app_secrets") return { select: () => ({ or: async () => ({ data: secrets }) }) };
  if (name === "otp_codes") return {
    insert: async (row: Record<string, unknown>) => { codes[String(row["id"])] = { attempts: 0, used_at: null, ...row }; return { error: null }; },
    select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: codes[id] ?? null }) }) }),
    update: (v: Record<string, unknown>) => ({ eq: async (_c: string, id: string) => { Object.assign(codes[id], v); return { error: null }; } }),
  };
  // otp_requests (rate limits): pretend the table isn't there, so limits are skipped in this unit test.
  return { select: () => ({ eq: () => ({ gte: async () => ({ count: null, error: { message: "missing" } }) }) }) };
};
// The 0016 database functions, as the database runs them: each call is one atomic step.
let rpcOn = false;
let requests: string[] = [];
const tick = () => new Promise((r) => setTimeout(r, Math.random() * 5));
const rpc = async (name: string, a: Record<string, unknown>) => {
  await tick(); // calls arrive interleaved, like real network requests
  if (!rpcOn) return { data: null, error: { message: "function does not exist" } };
  if (name === "otp_take") {
    if (requests.filter((p) => p === a["_phone"]).length >= 3) return { data: "phone_15m", error: null };
    requests.push(String(a["_phone"])); return { data: null, error: null };
  }
  const c = codes[String(a["_id"])];
  if (name === "otp_try") {
    if (!c || c["phone"] !== a["_phone"]) return { data: { error: "missing" }, error: null };
    if (c["used_at"]) return { data: { error: "used" }, error: null };
    if (Number(c["attempts"]) >= Number(a["_max"])) return { data: { error: "tries" }, error: null };
    c["attempts"] = Number(c["attempts"]) + 1; return { data: { hash: c["code_hash"] }, error: null };
  }
  if (name === "otp_use") { if (!c || c["used_at"]) return { data: false, error: null }; c["used_at"] = "now"; return { data: true, error: null }; }
  return { data: null, error: { message: "unknown" } };
};
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: (n: string) => table(n), rpc: (n: string, a: Record<string, unknown>) => rpc(n, a) } }));

const load = async () => { vi.resetModules(); await import("@/integrations/supabase/client.server"); return import("./otp.server"); };

describe("SMS codes via Fast2SMS", () => {
  let sent: { url: string; body: Record<string, string>; auth: string | null }[] = [];
  let reply: { status: number; body: unknown } = { status: 200, body: { return: true, request_id: "r1", message: ["SMS sent successfully."] } };
  beforeEach(() => {
    sent = []; codes = {}; rpcOn = false; requests = []; secrets.length = 0; secrets.push({ name: "fast2sms_api_key", value: "KEY123" });
    for (const k of ["FAST2SMS_API_KEY", "MESSAGECENTRAL_CUSTOMER_ID", "MESSAGECENTRAL_PASSWORD"]) delete process.env[k];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("texts a 6-digit code and accepts it once", async () => {
    const otp = await load();
    const r = await otp.startPhoneVerification("9876500002");
    expect(r.mode).toBe("sms");
    expect(sent[0].url).toBe("https://www.fast2sms.com/dev/bulkV2");
    expect(sent[0].auth).toBe("KEY123");
    expect(sent[0].body).toMatchObject({ route: "q", numbers: "9876500002" });
    const code = /\b(\d{6})\b/.exec(sent[0].body["message"])![1];
    expect(code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(codes)).not.toContain(code); // only a hash is kept
    expect(await otp.checkPhoneCode("9876500002", code, r.ref)).toBe(true);
    await expect(otp.checkPhoneCode("9876500002", code, r.ref)).rejects.toThrow(/already used/);
  });

  it("refuses wrong codes, other numbers and stops after 5 tries", async () => {
    const otp = await load();
    const r = await otp.startPhoneVerification("9876500002");
    const code = /\b(\d{6})\b/.exec(sent[0].body["message"])![1];
    const wrong = code === "111111" ? "222222" : "111111";
    await expect(otp.checkPhoneCode("9876500003", code, r.ref)).rejects.toThrow(/expired/); // ref is bound to the number
    for (let i = 0; i < 5; i++) expect(await otp.checkPhoneCode("9876500002", wrong, r.ref)).toBe(false);
    await expect(otp.checkPhoneCode("9876500002", code, r.ref)).rejects.toThrow(/Too many attempts/);
  });

  it("uses Smart OTP when an OTP ID is set: Fast2SMS makes and checks the code", async () => {
    secrets.push({ name: "fast2sms_otp_id", value: "OTP42" });
    const otp = await load();
    const r = await otp.startPhoneVerification("9876500002");
    expect(sent[0].url).toBe("https://www.fast2sms.com/dev/otp/send");
    expect(sent[0].body).toMatchObject({ mobile: "9876500002", otp_id: "OTP42" });
    reply = { status: 200, body: { return: true, status_code: 200, message: "OTP verified successfully" } };
    expect(await otp.checkPhoneCode("9876500002", "482913", r.ref)).toBe(true);
    expect(sent[1].url).toBe("https://www.fast2sms.com/dev/otp/verify");
    reply = { status: 400, body: { return: false, status_code: 400, message: "Invalid OTP" } };
    expect(await otp.checkPhoneCode("9876500002", "000000", r.ref)).toBe(false);
    reply = { status: 400, body: { return: false, status_code: 400, message: "Maximum verification attempts reached." } };
    await expect(otp.checkPhoneCode("9876500002", "000000", r.ref)).rejects.toThrow(/Too many attempts/);
    reply = { status: 200, body: { return: true, request_id: "r1", message: ["SMS sent successfully."] } };
  });

  it("explains Fast2SMS errors (e.g. KYC or balance)", async () => {
    reply = { status: 400, body: { return: false, status_code: 999, message: "Complete one transaction of 100 INR before using API route" } };
    const otp = await load();
    await expect(otp.startPhoneVerification("9876500002")).rejects.toThrow(/Fast2SMS: Complete one transaction/);
    reply = { status: 200, body: { return: true, request_id: "r1", message: ["SMS sent successfully."] } };
  });

  describe("hyper-request (burst) protection with the 0016 database functions", () => {
    beforeEach(() => { rpcOn = true; });

    it("20 code requests for one number at the same moment send only 3 texts", async () => {
      const otp = await load();
      const r = await Promise.allSettled(Array.from({ length: 20 }, () => otp.startPhoneVerification("9876500002")));
      console.log(r.map((x) => x.status === "rejected" ? String(x.reason) : "ok").join("\n"));
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(3);
      expect(sent).toHaveLength(3);
      expect(r.find((x) => x.status === "rejected")).toMatchObject({ reason: { message: expect.stringMatching(/wait 15 minutes/) } });
    });

    it("50 wrong guesses at once get only 5 checks, then the code is locked", async () => {
      const otp = await load();
      const r = await otp.startPhoneVerification("9876500002");
      const code = /\b(\d{6})\b/.exec(sent[0].body["message"])![1];
      const wrong = code === "111111" ? "222222" : "111111";
      const res = await Promise.allSettled(Array.from({ length: 50 }, () => otp.checkPhoneCode("9876500002", wrong, r.ref)));
      expect(res.filter((x) => x.status === "fulfilled" && x.value === false)).toHaveLength(5);
      expect(res.filter((x) => x.status === "rejected")).toHaveLength(45);
      await expect(otp.checkPhoneCode("9876500002", code, r.ref)).rejects.toThrow(/Too many attempts/);
    });

    it("the right code sent 10 times at once signs in exactly once", async () => {
      const otp = await load();
      const r = await otp.startPhoneVerification("9876500002");
      const code = /\b(\d{6})\b/.exec(sent[0].body["message"])![1];
      const res = await Promise.allSettled(Array.from({ length: 10 }, () => otp.checkPhoneCode("9876500002", code, r.ref)));
      expect(res.filter((x) => x.status === "fulfilled" && x.value === true)).toHaveLength(1);
    });
  });
});
