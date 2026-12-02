import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseRxReply, rxPrompt, type Medicine, type RxReading } from "./rx";

const FILE = /^data:(image\/jpeg|image\/png|application\/pdf);base64,[A-Za-z0-9+/=]+$/;
// Models tried in order (the first one the gateway accepts is used). Override with app_secrets "rx_model".
const MODELS = ["google/gemini-3.7-flash", "google/gemini-2.5-flash", "openai/gpt-5.5"];
const GATEWAY = "https://ai.gateway.lovable.dev/v1/chat/completions";

/**
 * Reads a prescription photo or PDF with Lovable AI and matches it to WellNest's medicine list.
 * The file is sent to the AI gateway only for reading and isn't stored by this function.
 */
export const readPrescription = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: { file: string; pharmacyId?: string }) => {
    const file = String(i?.file ?? "");
    const pharmacyId = /^[A-Za-z0-9_-]{1,60}$/.test(String(i?.pharmacyId ?? "")) ? String(i.pharmacyId) : undefined;
    if (!FILE.test(file)) throw new Error("Choose a JPG, PNG or PDF prescription.");
    if (file.length > 2_000_000) throw new Error("This file is too large to read. Please use a photo under 1.5 MB.");
    return { file, pharmacyId };
  })
  .handler(async ({ data, context }): Promise<RxReading & { medicines: Medicine[] }> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const admin = supabaseAdmin as any;

    // Limit: 10 reads an hour and 30 a day per person (0018). Older Cloud without it: no limit.
    const take = await admin.rpc("rx_read_take", { _user: context.userId });
    if (!take.error && take.data) throw new Error(take.data === "day" ? "You've had many prescriptions read today. Please try again tomorrow, or choose medicines yourself." : "Too many prescriptions read in the last hour. Please try again later, or choose medicines yourself.");

    const env = (k: string) => (typeof process !== "undefined" ? process.env[k]?.trim() : undefined) || undefined;
    const secrets = new Map<string, string>(((await admin.from("app_secrets").select("name,value").in("name", ["lovable_api_key", "rx_model"])).data ?? []).map((r: { name: string; value: string }) => [r.name, String(r.value).trim()]));
    const key = env("LOVABLE_API_KEY") || secrets.get("lovable_api_key");
    if (!key) throw new Error("Prescription reading isn't switched on yet. Please choose your medicines from the list, or send the prescription and the pharmacist will add them.");

    // The chosen pharmacy's list (0019), read as the signed-in user; older Cloud: the default list.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const userDb = context.supabase as any;
    let listed = await userDb.rpc("medicine_list", { _pharmacy: data.pharmacyId ?? null });
    if (listed.error) listed = await admin.from("medicine_prices").select("*").order("name");
    const medicines: Medicine[] = ((listed.data ?? []) as Record<string, unknown>[])
      .filter((r) => r["active"] !== false)
      .map((r) => ({ id: String(r["id"]), name: String(r["name"]), dose: String(r["dose"] ?? ""), price: Number(r["price"]) }));

    const isPdf = data.file.startsWith("data:application/pdf");
    const filePart = isPdf
      ? { type: "file", file: { filename: "prescription.pdf", file_data: data.file } }
      : { type: "image_url", image_url: { url: data.file } };
    const models = [secrets.get("rx_model"), ...MODELS].filter(Boolean) as string[];
    let lastStatus = 0;
    for (const model of models) {
      const res = await fetch(GATEWAY, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            { role: "system", content: rxPrompt(medicines) },
            { role: "user", content: [{ type: "text", text: "Read this prescription." }, filePart] },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      }).catch(() => null);
      if (!res) { lastStatus = 504; continue; }
      lastStatus = res.status;
      if (res.status === 429) throw new Error("The prescription reader is busy. Please try again in a minute.");
      if (res.status === 402) throw new Error("Prescription reading is paused (AI credits used up). Please choose your medicines from the list for now.");
      if (!res.ok) continue; // e.g. this model isn't available: try the next one
      const body = (await res.json().catch(() => ({}))) as { choices?: { message?: { content?: unknown } }[] };
      const content = body.choices?.[0]?.message?.content;
      const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c: { text?: string }) => c?.text ?? "").join("") : "";
      const reading = parseRxReply(text, medicines);
      if (!reading.isPrescription) throw new Error("This doesn't look like a doctor's prescription. Please upload a photo of the prescription.");
      return { ...reading, medicines };
    }
    if (isPdf && lastStatus === 400) throw new Error("This PDF couldn't be read. Please upload a photo (JPG or PNG) of the prescription instead.");
    throw new Error("The prescription couldn't be read right now. You can still send it; the pharmacist will add the medicines.");
  });
