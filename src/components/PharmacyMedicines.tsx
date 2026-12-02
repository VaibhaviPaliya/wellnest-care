import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store";

type Row = { id: string; name: string; dose: string; price: number; active: boolean; is_default: boolean; sort: number };
// The 0019 functions aren't in the generated types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (supabase as any).rpc(name, args) as Promise<{ data: unknown; error: { message?: string } | null }>;
const nice = (e: { message?: string } | null) => (/does not exist|schema cache/i.test(e?.message ?? "") ? "This needs the latest Cloud update (run the 0019 SQL)." : e?.message || "Couldn't save.");

/**
 * Partner page → Your medicines. A pharmacy starts with WellNest's default list; it can change prices, mark what
 * it doesn't stock as not available, and add medicines it has. Customers who choose this pharmacy see this list,
 * and the prescription reader matches against it.
 */
export function PharmacyMedicines() {
  const { cloud } = useStore();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [edit, setEdit] = useState<Record<string, Row>>({});
  const [draft, setDraft] = useState({ name: "", dose: "", price: "" });
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const load = useCallback(async () => {
    const { data, error } = await rpc("my_pharmacy_medicines");
    if (error) { toast.error(nice(error)); setRows([]); return; }
    setRows(((data ?? []) as Row[]).map((r) => ({ ...r, price: Number(r.price) })));
    setEdit({});
  }, []);
  useEffect(() => { if (cloud) void load(); }, [cloud, load]);

  const save = async (r: Row) => {
    setBusy(true);
    const { error } = await rpc("partner_upsert_medicine", { _id: r.id, _name: r.name, _dose: r.dose, _price: Math.round(Number(r.price)), _active: r.active });
    setBusy(false);
    if (error) return toast.error(nice(error));
    toast.success(`${r.name} saved.`);
    void load();
  };
  const reset = async (r: Row) => {
    setBusy(true);
    const { error } = await rpc("partner_reset_medicine", { _id: r.id });
    setBusy(false);
    if (error) return toast.error(nice(error));
    toast.success(`${r.name} is back to WellNest's default.`);
    void load();
  };
  const add = async () => {
    const price = Math.round(Number(draft.price));
    if (draft.name.trim().length < 2 || !(price > 0)) return toast.error("Enter a name and a price.");
    setBusy(true);
    const { error } = await rpc("partner_upsert_medicine", { _id: null, _name: draft.name, _dose: draft.dose, _price: price, _active: true });
    setBusy(false);
    if (error) return toast.error(nice(error));
    toast.success(`${draft.name.trim()} added to your list.`);
    setDraft({ name: "", dose: "", price: "" });
    void load();
  };

  if (!cloud) return null;
  const shown = (rows ?? []).filter((r) => !query.trim() || `${r.name} ${r.dose}`.toLowerCase().includes(query.trim().toLowerCase()));
  const available = (rows ?? []).filter((r) => r.active).length;
  return (
    <section className="surface mt-6 p-5">
      <h2 className="text-lg font-bold">Your medicines</h2>
      <p className="text-muted-foreground">Customers who choose your pharmacy can order these. You start with WellNest’s standard list: change prices, untick what you don’t stock, and add what you have. {rows ? `${available} available.` : ""}</p>

      <div className="mt-4 rounded-xl border p-3">
        <p className="font-bold">Add a medicine you stock</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-[2fr_2fr_1fr_auto]">
          <input aria-label="Medicine name" className="field" placeholder="Name, e.g. Pantoprazole" maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input aria-label="Strength and pack" className="field" placeholder="Strength · pack, e.g. 40 mg · 15 tabs" maxLength={60} value={draft.dose} onChange={(e) => setDraft({ ...draft, dose: e.target.value })} />
          <input aria-label="Price in rupees" className="field" inputMode="numeric" placeholder="₹ price" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value.replace(/\D/g, "").slice(0, 6) })} />
          <Button variant="care" size="care" className="btn btn-primary" disabled={busy} onClick={() => add()}><Plus className="h-4 w-4" />Add</Button>
        </div>
      </div>

      {rows && rows.length > 8 && <input aria-label="Search your medicines" className="field mt-4" placeholder="Search your medicines" value={query} onChange={(e) => setQuery(e.target.value)} />}
      {rows === null ? <p className="mt-3 text-muted-foreground">Loading…</p> : shown.length === 0 ? <p className="mt-3 text-muted-foreground">No medicines match.</p> : (
        <ul className="mt-3 divide-y">
          {shown.map((orig) => {
            const r = edit[orig.id] ?? orig;
            const changed = r.name !== orig.name || r.dose !== orig.dose || r.price !== orig.price || r.active !== orig.active;
            const set = (p: Partial<Row>) => setEdit((e) => ({ ...e, [orig.id]: { ...r, ...p } }));
            return (
              <li key={orig.id} className={`py-3 ${r.active ? "" : "opacity-60"}`}>
                <div className="grid items-center gap-2 sm:grid-cols-[2fr_2fr_1fr_auto_auto]">
                  <input aria-label={`Name of ${orig.name}`} className="field" maxLength={80} value={r.name} onChange={(e) => set({ name: e.target.value })} />
                  <input aria-label={`Strength and pack of ${orig.name}`} className="field" maxLength={60} value={r.dose} onChange={(e) => set({ dose: e.target.value })} />
                  <input aria-label={`Price of ${orig.name}`} className="field" inputMode="numeric" value={String(r.price)} onChange={(e) => set({ price: Number(e.target.value.replace(/\D/g, "").slice(0, 6)) || 0 })} />
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                    <input type="checkbox" className="h-5 w-5" checked={r.active} onChange={(e) => set({ active: e.target.checked })} />{r.active ? "Available" : "Not available"}
                  </label>
                  <Button variant="care" size="care" className="btn btn-outline" disabled={busy || !changed} onClick={() => save(r)}><Save className="h-4 w-4" />Save</Button>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {orig.is_default ? "From WellNest’s standard list" : "Added by you"}
                  {orig.is_default && <> · <button type="button" className="inline-flex items-center gap-1 font-semibold text-primary underline" disabled={busy} onClick={() => void reset(orig)}><RotateCcw className="h-3 w-3" />Reset to standard</button></>}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
