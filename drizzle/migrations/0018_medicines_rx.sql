-- WellNest · Medicine list you can edit, prescription reading, safer prescription files. Run after 0017. Safe to run again.
--
--  1. The medicine list lives in one place: the medicine_prices table. It now has a strength/pack ("dose"), an
--     on/off switch and an order. The app shows this list, and prices are charged from it.
--     Administrators edit it in Admin -> Medicines (admin_upsert_medicine). A medicine is switched off, not deleted,
--     so old orders keep their names.
--  2. medicine_list(): what customers see (switched-on medicines only).
--  3. rx_reads: a limit on how often one person can have a prescription read by the AI (10 an hour, 30 a day).
--  4. Booking size and prescription file checks (JPG, PNG or PDF only, about 1.5 MB at most).

-- 1. Medicine list ----------------------------------------------------------------------------------------------
ALTER TABLE public.medicine_prices ADD COLUMN IF NOT EXISTS dose text NOT NULL DEFAULT '';
ALTER TABLE public.medicine_prices ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
ALTER TABLE public.medicine_prices ADD COLUMN IF NOT EXISTS sort integer NOT NULL DEFAULT 100;
ALTER TABLE public.medicine_prices ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
UPDATE public.medicine_prices m SET dose = v.dose, sort = v.sort FROM (VALUES
  ('m1', '500 mg · 30 tabs', 10), ('m2', '5 mg · 30 tabs', 20), ('m3', '10 mg · 30 tabs', 30), ('m4', '40 mg · 30 tabs', 40),
  ('m5', '75 mg · 30 tabs', 50), ('m6', '1 mg · 30 tabs', 60), ('m7', '60,000 IU · 4 caps', 70), ('m8', '500 mg · 30 tabs', 80)
) AS v(id, dose, sort) WHERE m.id = v.id AND m.dose = '';

CREATE OR REPLACE FUNCTION public.medicine_list()
RETURNS TABLE (id text, name text, dose text, price integer) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id, m.name, m.dose, m.price FROM public.medicine_prices m WHERE m.active AND auth.uid() IS NOT NULL ORDER BY m.sort, m.name
$$;

CREATE OR REPLACE FUNCTION public.admin_medicines()
RETURNS TABLE (id text, name text, dose text, price integer, active boolean, sort integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only administrators can manage medicines'; END IF;
  RETURN QUERY SELECT m.id, m.name, m.dose, m.price, m.active, m.sort FROM public.medicine_prices m ORDER BY m.sort, m.name;
END $$;

-- Add (no _id) or change a medicine. Returns its id.
CREATE OR REPLACE FUNCTION public.admin_upsert_medicine(_id text, _name text, _dose text, _price integer, _active boolean DEFAULT true, _sort integer DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE mid text := nullif(trim(coalesce(_id, '')), '');
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only administrators can manage medicines'; END IF;
  IF length(trim(coalesce(_name, ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Medicine name: 2 to 80 characters'; END IF;
  IF length(coalesce(_dose, '')) > 60 THEN RAISE EXCEPTION 'Strength / pack: up to 60 characters'; END IF;
  IF _price IS NULL OR _price NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'Price: ₹1 to ₹1,00,000'; END IF;
  IF mid IS NULL THEN
    mid := 'm-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
    INSERT INTO public.medicine_prices (id, name, dose, price, active, sort)
    VALUES (mid, trim(_name), trim(coalesce(_dose, '')), _price, coalesce(_active, true), coalesce(_sort, (SELECT coalesce(max(sort), 0) + 10 FROM public.medicine_prices)));
  ELSE
    UPDATE public.medicine_prices SET name = trim(_name), dose = trim(coalesce(_dose, '')), price = _price,
      active = coalesce(_active, active), sort = coalesce(_sort, sort), updated_at = now() WHERE id = mid;
    IF NOT FOUND THEN RAISE EXCEPTION 'This medicine no longer exists'; END IF;
  END IF;
  RETURN mid;
END $$;

-- Prices are charged only for switched-on medicines.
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
        SELECT m.price INTO price FROM public.medicine_prices m WHERE m.id = it->>'medicineId' AND m.active;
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

-- 3. AI prescription reading limit ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rx_reads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rx_reads_user_idx ON public.rx_reads (user_id, at);
ALTER TABLE public.rx_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rx_reads FROM PUBLIC, anon, authenticated;

-- Records one read and returns NULL, or returns 'hour' / 'day' when the limit is reached. Atomic per user.
CREATE OR REPLACE FUNCTION public.rx_read_take(_user uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('rx:' || _user::text));
  IF (SELECT count(*) FROM public.rx_reads WHERE user_id = _user AND at > now() - interval '1 hour') >= 10 THEN RETURN 'hour'; END IF;
  IF (SELECT count(*) FROM public.rx_reads WHERE user_id = _user AND at > now() - interval '1 day') >= 30 THEN RETURN 'day'; END IF;
  INSERT INTO public.rx_reads (user_id) VALUES (_user);
  DELETE FROM public.rx_reads WHERE at < now() - interval '2 days';
  RETURN NULL;
END $$;

-- 4. Booking size and prescription file checks ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_booking_files()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.data->'prescriptionData' IS NOT DISTINCT FROM OLD.data->'prescriptionData' AND octet_length(NEW.data::text) <= octet_length(OLD.data::text) THEN
    RETURN NEW;
  END IF;
  IF NEW.data ? 'prescriptionData' AND NEW.data->>'prescriptionData' IS NOT NULL THEN
    IF NEW.data->>'prescriptionData' !~ '^data:(image/jpeg|image/png|application/pdf);base64,[A-Za-z0-9+/=]+$' THEN
      RAISE EXCEPTION 'The prescription must be a JPG, PNG or PDF file';
    END IF;
    IF octet_length(NEW.data->>'prescriptionData') > 2000000 THEN RAISE EXCEPTION 'The prescription file is too large (1.5 MB at most)'; END IF;
  END IF;
  IF octet_length(NEW.data::text) > 2200000 THEN RAISE EXCEPTION 'This booking is too large'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bookings_files_check ON public.bookings;
CREATE TRIGGER bookings_files_check BEFORE INSERT OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.check_booking_files();

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.medicine_list()', 'public.admin_medicines()', 'public.admin_upsert_medicine(text,text,text,integer,boolean,integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  REVOKE ALL ON FUNCTION public.rx_read_take(uuid) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.rx_read_take(uuid) TO service_role;
  REVOKE ALL ON FUNCTION public.check_booking_files() FROM PUBLIC, anon, authenticated;
END $$;
