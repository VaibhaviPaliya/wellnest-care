/**
 * Reading a prescription: the shared (browser + server) part. The server asks an AI model to read the photo and
 * match what is written to WellNest's medicine list; this file checks and cleans what comes back, so nothing the
 * model says can add a medicine that isn't on the list, change a price or order silly quantities.
 */
export type Medicine = { id: string; name: string; dose: string; price: number };

export type RxLine = {
  /** What the prescription says, as written (e.g. "Tab Glycomet 500mg 1-0-1 x 30 days"). */
  written: string;
  /** The matching medicine on WellNest's list, if there is one. */
  medicineId: string | null;
  /** Packs to add to the cart (1–10). */
  qty: number;
  /** How to take it, if written (e.g. "1-0-1 after food"). */
  instructions?: string;
};
export type RxReading = {
  isPrescription: boolean;
  readable: boolean;
  doctor?: string;
  date?: string;
  lines: RxLine[];
  warnings: string[];
};

const clean = (s: unknown, max = 160) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");
const norm = (s: string) =>
  s.toLowerCase()
    .replace(/\b(tab|tabs|tablet|tablets|cap|caps|capsule|capsules|syp|syrup|inj|injection|t\.|c\.)\b/g, " ")
    .replace(/\bvit\.?(?=\s|$)/g, "vitamin").replace(/\bca\.?(?=\s|$)/g, "calcium")
    .replace(/[^a-z0-9+ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Best match on the list for a written name, by name (not by brand guesses). Used when the model gives no id. */
export function matchMedicine(written: string, list: Medicine[]): Medicine | null {
  const w = norm(written);
  if (!w) return null;
  let best: { m: Medicine; score: number } | null = null;
  for (const m of list) {
    const n = norm(m.name);
    if (!n) continue;
    const words = n.split(" ").filter((x) => x.length > 2 && !/^\d/.test(x));
    const has = (x: string) => new RegExp(`\\b${x.replace(/[+]/g, "\\+")}\\b`).test(w);
    // Whole name, every word, or (lower score) the main ingredient = the first word of the name.
    const hit = w.includes(n) ? 3 : words.length && words.every(has) ? 2 : words[0] && words[0].length >= 4 && has(words[0]) ? 1 : 0;
    if (!hit) continue;
    // Prefer a match whose strength (e.g. "500") also appears in what was written.
    const strength = (m.dose.match(/\d[\d,]*/)?.[0] ?? "").replace(/,/g, "");
    const score = hit + (strength && w.replace(/,/g, "").includes(strength) ? 1 : 0);
    if (!best || score > best.score) best = { m, score };
  }
  return best?.m ?? null;
}

/** The model's reply (JSON, possibly wrapped in ``` fences or extra words) → a safe, checked reading. */
export function parseRxReply(text: string, list: Medicine[]): RxReading {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The prescription couldn't be read. Please try a clearer photo.");
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(text.slice(start, end + 1)); } catch { throw new Error("The prescription couldn't be read. Please try a clearer photo."); }
  const ids = new Map(list.map((m) => [m.id, m]));
  const items = Array.isArray(raw["items"]) ? (raw["items"] as Record<string, unknown>[]).slice(0, 25) : [];
  const lines: RxLine[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const written = clean(it["written"]) || clean(it["name"]);
    if (!written) continue;
    const given = typeof it["medicineId"] === "string" ? ids.get(it["medicineId"]) : undefined;
    const m = given ?? matchMedicine(written, list);
    const q = Math.round(Number(it["qty"]));
    const qty = Number.isFinite(q) ? Math.min(10, Math.max(1, q)) : 1;
    // The same medicine twice: keep one line with the larger quantity.
    if (m && seen.has(m.id)) {
      const prev = lines.find((l) => l.medicineId === m.id);
      if (prev) prev.qty = Math.max(prev.qty, qty);
      continue;
    }
    if (m) seen.add(m.id);
    lines.push({ written, medicineId: m?.id ?? null, qty, instructions: clean(it["instructions"], 80) || undefined });
  }
  return {
    isPrescription: raw["isPrescription"] !== false,
    readable: raw["readable"] !== false && lines.length > 0,
    doctor: clean(raw["doctor"], 80) || undefined,
    date: clean(raw["date"], 30) || undefined,
    lines,
    warnings: (Array.isArray(raw["warnings"]) ? raw["warnings"] : []).map((w) => clean(w, 160)).filter(Boolean).slice(0, 5),
  };
}

/** The instruction given to the model. The medicine list is included so it can match names to our ids. */
export function rxPrompt(list: Medicine[]): string {
  return [
    "You read Indian doctors' prescriptions (printed or handwritten) for a medicine delivery app.",
    "List every medicine prescribed. Brand names are common: if a brand clearly contains one of the medicines on the",
    "list below (same active ingredient and, where written, same strength), use that medicine's id. Otherwise use null.",
    "Never guess an id when unsure. qty = number of packs needed for the written duration, assuming the pack size in",
    "the list (default 1, at most 10). Ignore tests, diet advice and doctor details except name and date.",
    'Reply with JSON only, exactly: {"isPrescription": boolean, "readable": boolean, "doctor": string|null, "date": string|null,',
    '"items": [{"written": string, "medicineId": string|null, "qty": number, "instructions": string|null}], "warnings": [string]}',
    "Use warnings for things the pharmacist must check (illegible words, missing strength, controlled drugs).",
    "",
    "Medicine list (id | name | strength and pack):",
    ...list.map((m) => `${m.id} | ${m.name} | ${m.dose}`),
  ].join("\n");
}
