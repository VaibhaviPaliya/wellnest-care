import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store";

type Row = { id: string; name: string; dose: string; price: number; active: boolean; sort: number };
// The 0018 functions aren't in the generated types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (supabase as any).rpc(name, args) as Promise<{ data: unknown; error: { message?: string } | null }>;
const nice = (e: { message?: string } | null) => (/does not exist|schema cache/i.test(e?.message ?? "") ? "This needs the latest Cloud update (run the 0018 SQL)." : e?.message || "Couldn't save.");

/**
 * Admin → Medicines: the list customers choose from, and the prices they are charged. Switching a medicine off
 * hides it from customers (old orders keep its name). Prices change for new orders only.
 */
export function AdminMedicines() {
  const { cloud } = useStore();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [edit, setEdit] = useState<Record<string, Row>>({});
  const [draft, setDraft] = useState({ name: "", dose: "", price: "" });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const { data, error } = await rpc("admin_medicines");
    if (error) { toast.error(nice(error)); setRows([]); return; }
    setRows(((data ?? []) as Row[]).map((r) => ({ ...r, price: Number(r.price) })));
    setEdit({});
  }, []);
  useEffect(() => { if (cloud) void load(); }, [cloud, load]);

  const save = async (r: Row) => {
    setBusy(true);
    const { error } = await rpc("admin_upsert_medicine", { _id: r.id, _name: r.name, _dose: r.dose, _price: Math.round(Number(r.price)), _active: r.active, _sort: r.sort });
    setBusy(false);
    if (error) return toast.error(nice(error));
    toast.success(`${r.name} saved.`);
    void load();
  };
  const add = async () => {
    const price = Math.round(Number(draft.price));
    if (draft.name.trim().length < 2 || !(price > 0)) return toast.error("Enter a name and a price.");
    setBusy(true);
    const { error } = await rpc("admin_upsert_medicine", { _id: null, _name: draft.name, _dose: draft.dose, _price: price, _active: true });
    setBusy(false);
    if (error) return toast.error(nice(error));
    toast.success(`${draft.name.trim()} added.`);
    setDraft({ name: "", dose: "", price: "" });
    void load();
  };

  if (!cloud) return <div className="surface p-5"><p>Editing the medicine list needs WellNest Cloud. Sign in with your administrator account.</p></div>;
  return (
    <div className="space-y-6">
      <section className="surface p-5">
        <h2 className="text-lg font-bold">Add a medicine</h2>
        <p className="text-muted-foreground">Customers see it straight away under “Select medicines”, and the prescription reader can match it.</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[2fr_2fr_1fr_auto]">
          <input aria-label="Medicine name" className="field" placeholder="Name, e.g. Metformin" maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input aria-label="Strength and pack" className="field" placeholder="Strength · pack, e.g. 500 mg · 30 tabs" maxLength={60} value={draft.dose} onChange={(e) => setDraft({ ...draft, dose: e.target.value })} />
          <input aria-label="Price in rupees" className="field" inputMode="numeric" placeholder="₹ price" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value.replace(/\D/g, "").slice(0, 6) })} />
          <Button variant="care" size="care" className="btn btn-primary" disabled={busy} onClick={() => add()}><Plus className="h-4 w-4" />Add</Button>
        </div>
      </section>
      <section className="surface p-5">
        <h2 className="text-lg font-bold">Medicine list</h2>
        <p className="text-muted-foreground">Change a name, strength or price and press Save. Price changes apply to new orders. Switch a medicine off to hide it.</p>
        {rows === null ? <p className="mt-3 text-muted-foreground">Loading…</p> : rows.length === 0 ? <p className="mt-3 text-muted-foreground">No medicines yet.</p> : (
          <ul className="mt-3 divide-y">
            {rows.map((orig) => {
              const r = edit[orig.id] ?? orig;
              const changed = JSON.stringify(r) !== JSON.stringify(orig);
              const set = (p: Partial<Row>) => setEdit((e) => ({ ...e, [orig.id]: { ...r, ...p } }));
              return (
                <li key={orig.id} className={`grid items-center gap-2 py-3 sm:grid-cols-[2fr_2fr_1fr_auto_auto] ${r.active ? "" : "opacity-60"}`}>
                  <input aria-label={`Name of ${orig.name}`} className="field" maxLength={80} value={r.name} onChange={(e) => set({ name: e.target.value })} />
                  <input aria-label={`Strength and pack of ${orig.name}`} className="field" maxLength={60} value={r.dose} onChange={(e) => set({ dose: e.target.value })} />
                  <input aria-label={`Price of ${orig.name}`} className="field" inputMode="numeric" value={String(r.price)} onChange={(e) => set({ price: Number(e.target.value.replace(/\D/g, "").slice(0, 6)) || 0 })} />
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                    <input type="checkbox" className="h-5 w-5" checked={r.active} onChange={(e) => set({ active: e.target.checked })} />{r.active ? "Shown" : "Hidden"}
                  </label>
                  <Button variant="care" size="care" className="btn btn-outline" disabled={busy || !changed} onClick={() => save(r)}><Save className="h-4 w-4" />Save</Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
