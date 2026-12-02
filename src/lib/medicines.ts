import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { seedMedicines } from "./seed";
import type { Medicine } from "./rx";

/**
 * The medicine list of one pharmacy (or WellNest's default list when none is chosen). In Cloud it comes from
 * medicine_list(pharmacy): the defaults with that pharmacy's own prices and "not available" marks, plus the
 * medicines it added — the same list prices are charged from. Without Cloud: the built-in sample list.
 */
export function useMedicines(cloud: boolean, pharmacyId?: string): { medicines: Medicine[]; loading: boolean } {
  const [medicines, setMedicines] = useState<Medicine[]>(cloud ? [] : seedMedicines);
  const [loading, setLoading] = useState(cloud);
  useEffect(() => {
    if (!cloud) { setMedicines(seedMedicines); setLoading(false); return; }
    let live = true;
    setLoading(true);
    // medicine_list(_pharmacy) comes from migration 0019 (0018 had it without a pharmacy); not in the generated types.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = supabase as any;
    void db.rpc("medicine_list", { _pharmacy: pharmacyId || null })
      .then((r: { data: Medicine[] | null; error: unknown }) => (r.error ? db.rpc("medicine_list") : r))
      .then(({ data, error }: { data: Medicine[] | null; error: unknown }) => {
      if (!live) return;
      setMedicines(!error && Array.isArray(data) ? data.map((m) => ({ id: m.id, name: m.name, dose: m.dose ?? "", price: Number(m.price) })) : seedMedicines);
      setLoading(false);
    });
    return () => { live = false; };
  }, [cloud, pharmacyId]);
  return { medicines, loading };
}
