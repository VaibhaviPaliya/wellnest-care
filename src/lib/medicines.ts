import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { seedMedicines } from "./seed";
import type { Medicine } from "./rx";

/**
 * The medicine list customers see. In Cloud it comes from the medicine_prices table (switched-on medicines,
 * edited in Admin → Medicines) — the same table prices are charged from. Without Cloud: the built-in sample list.
 */
export function useMedicines(cloud: boolean): { medicines: Medicine[]; loading: boolean } {
  const [medicines, setMedicines] = useState<Medicine[]>(cloud ? [] : seedMedicines);
  const [loading, setLoading] = useState(cloud);
  useEffect(() => {
    if (!cloud) { setMedicines(seedMedicines); setLoading(false); return; }
    let live = true;
    // medicine_list() is added by migration 0018; it isn't in the generated types yet.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any).rpc("medicine_list").then(({ data, error }: { data: Medicine[] | null; error: unknown }) => {
      if (!live) return;
      setMedicines(!error && Array.isArray(data) ? data.map((m) => ({ id: m.id, name: m.name, dose: m.dose ?? "", price: Number(m.price) })) : seedMedicines);
      setLoading(false);
    });
    return () => { live = false; };
  }, [cloud]);
  return { medicines, loading };
}
