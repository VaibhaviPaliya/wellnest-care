-- WellNest · Each pharmacy has its own medicine list. Run after 0018. Safe to run again.
--
--  * Every pharmacy starts with WellNest's default list (the medicine_prices table: Metformin, Amlodipine…).
--  * In their Partner page a pharmacy can change the price of a default medicine, mark it "not available",
--    and add medicines they stock. Their changes are stored in pharmacy_medicines and apply only to them.
--  * Customers see and pay the list of the pharmacy they choose. Prices are charged from that list.
--  * Administrators no longer edit medicines (the admin functions from 0018 are removed).

-- 1. Per-pharmacy changes and additions -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pharmacy_medicines (
  pharmacy_id text NOT NULL,
  id text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  dose text NOT NULL DEFAULT '' CHECK (length(dose) <= 60),
  price integer NOT NULL CHECK (price BETWEEN 1 AND 100000),
  active boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 1000,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pharmacy_id, id)
);
ALTER TABLE public.pharmacy_medicines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pharmacy_medicines FROM PUBLIC, anon, authenticated;

-- A pharmacy's full list: the defaults (with its own changes on top) plus what it added.
CREATE OR REPLACE FUNCTION public.pharmacy_menu(_pharmacy text)
RETURNS TABLE (id text, name text, dose text, price integer, active boolean, is_default boolean, sort integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, coalesce(p.name, d.name), coalesce(p.dose, d.dose), coalesce(p.price, d.price), coalesce(p.active, true), true, d.sort
  FROM public.medicine_prices d
  LEFT JOIN public.pharmacy_medicines p ON p.pharmacy_id = _pharmacy AND p.id = d.id
  WHERE d.active
  UNION ALL
  SELECT p.id, p.name, p.dose, p.price, p.active, false, p.sort
  FROM public.pharmacy_medicines p
  WHERE p.pharmacy_id = _pharmacy AND NOT EXISTS (SELECT 1 FROM public.medicine_prices d WHERE d.id = p.id)
$$;

-- The price a pharmacy charges for one medicine, or NULL if it doesn't sell it (or it's marked not available).
CREATE OR REPLACE FUNCTION public.medicine_price(_pharmacy text, _id text)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.price FROM public.pharmacy_menu(_pharmacy) m WHERE m.id = _id AND m.active LIMIT 1
$$;

-- 2. What customers see -----------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.medicine_list();
CREATE OR REPLACE FUNCTION public.medicine_list(_pharmacy text DEFAULT NULL)
RETURNS TABLE (id text, name text, dose text, price integer) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id, m.name, m.dose, m.price
  FROM public.pharmacy_menu(coalesce(_pharmacy, '')) m
  WHERE m.active AND auth.uid() IS NOT NULL
  ORDER BY m.sort, m.name
$$;

-- 3. The pharmacy's own screen ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_pharmacy_id()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id FROM public.catalog c WHERE c.kind = 'pharmacy' AND auth.uid() IS NOT NULL AND c.data->>'ownerId' = auth.uid()::text LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.my_pharmacy_medicines()
RETURNS TABLE (id text, name text, dose text, price integer, active boolean, is_default boolean, sort integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE ph text := public.my_pharmacy_id();
BEGIN
  IF ph IS NULL THEN RAISE EXCEPTION 'Only a pharmacy can manage its medicines'; END IF;
  RETURN QUERY SELECT * FROM public.pharmacy_menu(ph) m ORDER BY m.sort, m.name;
END $$;

-- Change a medicine on the pharmacy's list (a default one or its own), or add one (no _id). Returns its id.
CREATE OR REPLACE FUNCTION public.partner_upsert_medicine(_id text, _name text, _dose text, _price integer, _active boolean DEFAULT true)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  ph text := public.my_pharmacy_id();
  mid text := nullif(trim(coalesce(_id, '')), '');
BEGIN
  IF ph IS NULL THEN RAISE EXCEPTION 'Only a pharmacy can manage its medicines'; END IF;
  IF length(trim(coalesce(_name, ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Medicine name: 2 to 80 characters'; END IF;
  IF length(coalesce(_dose, '')) > 60 THEN RAISE EXCEPTION 'Strength / pack: up to 60 characters'; END IF;
  IF _price IS NULL OR _price NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'Price: ₹1 to ₹1,00,000'; END IF;
  IF mid IS NULL THEN
    IF (SELECT count(*) FROM public.pharmacy_medicines WHERE pharmacy_id = ph) >= 500 THEN RAISE EXCEPTION 'A pharmacy can list up to 500 medicines'; END IF;
    mid := 'pm-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  ELSIF NOT EXISTS (SELECT 1 FROM public.medicine_prices WHERE id = mid AND active)
        AND NOT EXISTS (SELECT 1 FROM public.pharmacy_medicines WHERE pharmacy_id = ph AND id = mid) THEN
    RAISE EXCEPTION 'This medicine isn''t on your list';
  END IF;
  INSERT INTO public.pharmacy_medicines AS p (pharmacy_id, id, name, dose, price, active, sort)
  VALUES (ph, mid, trim(_name), trim(coalesce(_dose, '')), _price, coalesce(_active, true),
          coalesce((SELECT sort FROM public.medicine_prices WHERE id = mid), 1000))
  ON CONFLICT (pharmacy_id, id) DO UPDATE
    SET name = EXCLUDED.name, dose = EXCLUDED.dose, price = EXCLUDED.price, active = EXCLUDED.active, updated_at = now();
  RETURN mid;
END $$;

-- Undo a pharmacy's change to a default medicine (back to WellNest's default name, strength and price).
CREATE OR REPLACE FUNCTION public.partner_reset_medicine(_id text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ph text := public.my_pharmacy_id();
BEGIN
  IF ph IS NULL THEN RAISE EXCEPTION 'Only a pharmacy can manage its medicines'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.medicine_prices WHERE id = _id) THEN RAISE EXCEPTION 'Only default medicines can be reset; switch your own off instead'; END IF;
  DELETE FROM public.pharmacy_medicines WHERE pharmacy_id = ph AND id = _id;
END $$;

-- A pharmacy's list goes when the pharmacy listing is removed.
CREATE OR REPLACE FUNCTION public.drop_pharmacy_medicines()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.kind = 'pharmacy' THEN DELETE FROM public.pharmacy_medicines WHERE pharmacy_id = OLD.id; END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS catalog_drop_pharmacy_medicines ON public.catalog;
CREATE TRIGGER catalog_drop_pharmacy_medicines AFTER DELETE ON public.catalog FOR EACH ROW EXECUTE FUNCTION public.drop_pharmacy_medicines();

-- 4. Prices come from the chosen pharmacy's list ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.booking_quote(_data jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t text := _data->>'type';
  pk text;
  partner jsonb;
  base numeric := 0;
  fee numeric := 0;
  pct numeric := coalesce(public.setting('commission_pct'), 12);
  it jsonb;
  d jsonb;
  price numeric;
  qty integer;
  commission numeric;
BEGIN
  pk := CASE t WHEN 'fitness' THEN 'coach' WHEN 'meal' THEN 'kitchen' WHEN 'medicine' THEN 'pharmacy' WHEN 'therapy' THEN 'therapist' END;
  SELECT c.data INTO partner FROM public.catalog c WHERE c.kind = pk AND c.id = _data->>'partnerId' AND coalesce((c.data->>'verified')::boolean, false);
  IF pk IS NULL OR partner IS NULL THEN RAISE EXCEPTION 'This partner is not available'; END IF;
  IF t = 'fitness' THEN
    base := CASE WHEN coalesce(_data->>'subscriptionId', '') <> '' THEN 0 ELSE coalesce((partner->>'price')::numeric, 0) END;
  ELSIF t = 'therapy' THEN
    SELECT (s->>'price')::numeric INTO base FROM jsonb_array_elements(coalesce(partner->'services', '[]'::jsonb)) s WHERE s->>'id' = _data->>'serviceId' LIMIT 1;
    IF base IS NULL THEN RAISE EXCEPTION 'Choose one of the therapist''s services'; END IF;
  ELSIF t = 'meal' THEN
    IF jsonb_typeof(_data->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(_data->'items') NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'Your order is empty'; END IF;
    FOR it IN SELECT * FROM jsonb_array_elements(_data->'items') LOOP
      SELECT c.data INTO d FROM public.catalog c WHERE c.kind = 'dish' AND c.id = it->>'dishId' AND c.data->>'kitchenId' = _data->>'partnerId';
      qty := CASE WHEN coalesce(it->>'qty', '') ~ '^[0-9]{1,2}$' THEN (it->>'qty')::int END;
      IF d IS NULL OR qty IS NULL OR qty NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'A dish in your order is no longer on this kitchen''s menu'; END IF;
      base := base + (d->>'price')::numeric * qty;
    END LOOP;
    fee := coalesce(public.setting('delivery_fee_meal'), 30);
  ELSIF t = 'medicine' THEN
    IF coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(_data->'items') = 'array' THEN _data->'items' END), 0) = 0 THEN
      IF coalesce(_data->>'prescription', '') = '' THEN RAISE EXCEPTION 'Choose medicines or upload a prescription'; END IF;
      base := coalesce(public.setting('prescription_estimate'), 250);
    ELSE
      FOR it IN SELECT * FROM jsonb_array_elements(_data->'items') LOOP
        price := public.medicine_price(_data->>'partnerId', it->>'medicineId');
        qty := CASE WHEN coalesce(it->>'qty', '') ~ '^[0-9]{1,2}$' THEN (it->>'qty')::int END;
        IF price IS NULL OR qty IS NULL OR qty NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'A medicine in your order is not available'; END IF;
        base := base + price * qty;
      END LOOP;
    END IF;
    fee := coalesce(public.setting('delivery_fee_medicine'), 20);
  ELSE
    RAISE EXCEPTION 'Unknown booking type';
  END IF;
  commission := round(base * pct / 100);
  RETURN jsonb_build_object('amount', base + fee, 'base', base, 'deliveryFee', fee, 'commission', commission,
                            'commissionPct', pct, 'partnerShare', base - commission);
END $$;

-- 5. Administrators no longer edit medicines --------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.admin_upsert_medicine(text, text, text, integer, boolean, integer);
DROP FUNCTION IF EXISTS public.admin_medicines();

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.medicine_list(text)', 'public.my_pharmacy_medicines()', 'public.partner_upsert_medicine(text,text,text,integer,boolean)',
                           'public.partner_reset_medicine(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.pharmacy_menu(text)', 'public.medicine_price(text,text)', 'public.my_pharmacy_id()', 'public.drop_pharmacy_medicines()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  -- booking_quote runs as its owner, so it can still use medicine_price.
END $$;
