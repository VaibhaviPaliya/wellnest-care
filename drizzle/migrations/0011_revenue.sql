-- WellNest · Batch 6: how WellNest earns (slide "Who pays, and how WellNest earns"). Run after 0010. Safe to run more than once.
--
--  * Families pay a monthly WellNest Care Plan (₹199, 30 days, paid once — no auto-debit). It is required for every booking.
--  * Partners pay a commission on each booking (12% of the price, before the delivery fee), coach packs included.
--  * WellNest keeps the delivery fee on meal (₹30) and medicine (₹20) orders.
--  * Prices are worked out on the server from the catalogue; a booking is accepted only with a matching, unused,
--    server-verified payment. Partner shares go out by Razorpay Route when the partner has a linked account,
--    otherwise they are listed as payouts due for the admin to pay and mark paid.
--  * All rates live in app_settings, so the pilot can change them without new code.

-- 1. Settings ---------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_settings (key text PRIMARY KEY, value numeric NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_settings FROM anon, authenticated;
GRANT SELECT ON public.app_settings TO anon, authenticated;
DROP POLICY IF EXISTS "Anyone can read settings" ON public.app_settings;
CREATE POLICY "Anyone can read settings" ON public.app_settings FOR SELECT USING (true);
INSERT INTO public.app_settings (key, value) VALUES
  ('commission_pct', 12), ('delivery_fee_meal', 30), ('delivery_fee_medicine', 20),
  ('care_plan_price', 199), ('care_plan_days', 30), ('prescription_estimate', 250)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.setting(_key text)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT value FROM public.app_settings WHERE key = _key
$$;

CREATE OR REPLACE FUNCTION public.admin_set_setting(_key text, _value numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only administrators can change rates'; END IF;
  IF _key = 'commission_pct' AND _value NOT BETWEEN 0 AND 30 THEN RAISE EXCEPTION 'Commission must be 0–30%%';
  ELSIF _key IN ('delivery_fee_meal', 'delivery_fee_medicine') AND _value NOT BETWEEN 0 AND 100 THEN RAISE EXCEPTION 'Delivery fee must be ₹0–₹100';
  ELSIF _key = 'care_plan_price' AND _value NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Care Plan price must be ₹1–₹10,000';
  ELSIF _key = 'care_plan_days' AND _value NOT BETWEEN 7 AND 90 THEN RAISE EXCEPTION 'Care Plan length must be 7–90 days';
  ELSIF _key = 'prescription_estimate' AND _value NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Estimate must be ₹1–₹10,000';
  ELSIF _key NOT IN ('commission_pct', 'delivery_fee_meal', 'delivery_fee_medicine', 'care_plan_price', 'care_plan_days', 'prescription_estimate') THEN RAISE EXCEPTION 'Unknown setting';
  END IF;
  UPDATE public.app_settings SET value = round(_value), updated_at = now() WHERE key = _key;
END $$;

-- 2. Medicine price list (the same list the app shows) ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.medicine_prices (id text PRIMARY KEY, name text NOT NULL, price integer NOT NULL CHECK (price > 0));
ALTER TABLE public.medicine_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.medicine_prices FROM anon, authenticated;
GRANT SELECT ON public.medicine_prices TO authenticated;
DROP POLICY IF EXISTS "Signed-in users read medicine prices" ON public.medicine_prices;
CREATE POLICY "Signed-in users read medicine prices" ON public.medicine_prices FOR SELECT TO authenticated USING (true);
INSERT INTO public.medicine_prices (id, name, price) VALUES
  ('m1', 'Metformin', 45), ('m2', 'Amlodipine', 60), ('m3', 'Atorvastatin', 110), ('m4', 'Telmisartan', 95),
  ('m5', 'Aspirin (low dose)', 25), ('m6', 'Glimepiride', 70), ('m7', 'Vitamin D3', 120), ('m8', 'Calcium + D3', 140)
ON CONFLICT (id) DO NOTHING;

-- 3. Care Plan --------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.care_plans (
  id text PRIMARY KEY,
  senior_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  starts timestamptz NOT NULL,
  ends timestamptz NOT NULL CHECK (ends > starts),
  price integer NOT NULL CHECK (price >= 0),
  payment_id text UNIQUE,
  verified boolean NOT NULL DEFAULT false,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS care_plans_senior_idx ON public.care_plans (senior_id, ends);
ALTER TABLE public.care_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.care_plans FROM anon, authenticated;
GRANT SELECT ON public.care_plans TO authenticated;
DROP POLICY IF EXISTS "Senior, family and admins see care plans" ON public.care_plans;
CREATE POLICY "Senior, family and admins see care plans" ON public.care_plans FOR SELECT TO authenticated
  USING (public.can_view_senior(senior_id) OR public.is_admin());

CREATE OR REPLACE FUNCTION public.has_care_plan(_senior uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.care_plans c WHERE c.senior_id = _senior AND c.starts <= now() AND c.ends > now())
$$;

-- Admin: give a senior a free Care Plan (pilot families, testing, goodwill).
CREATE OR REPLACE FUNCTION public.admin_grant_care_plan(_senior uuid, _days integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  start_at timestamptz;
  pid text := 'cp-' || replace(gen_random_uuid()::text, '-', '');
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only administrators can give a Care Plan'; END IF;
  IF _days NOT BETWEEN 1 AND 366 THEN RAISE EXCEPTION 'Choose 1–366 days'; END IF;
  IF NOT public.has_role(_senior, 'senior') THEN RAISE EXCEPTION 'That account is not a senior'; END IF;
  SELECT greatest(now(), coalesce(max(ends), now())) INTO start_at FROM public.care_plans WHERE senior_id = _senior;
  INSERT INTO public.care_plans (id, senior_id, starts, ends, price, verified, granted_by)
  VALUES (pid, _senior, start_at, start_at + make_interval(days => _days), 0, true, auth.uid());
  PERFORM public.notify_senior_circle(_senior, 'WellNest Care Plan active',
    'WellNest has given a free Care Plan until ' || to_char((start_at + make_interval(days => _days)) AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') || '.', NULL);
  RETURN pid;
END $$;

-- 4. Payments ledger (written only by the server after Razorpay confirms the payment) ---------------------------
CREATE TABLE IF NOT EXISTS public.payments (
  id text PRIMARY KEY CHECK (id ~ '^pay_[A-Za-z0-9]+$'),
  order_id text,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  senior_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('booking', 'pack', 'care_plan')),
  amount integer NOT NULL CHECK (amount > 0),
  base integer NOT NULL DEFAULT 0,
  delivery_fee integer NOT NULL DEFAULT 0,
  commission integer NOT NULL DEFAULT 0,
  partner_kind text,
  partner_id text,
  partner_share integer NOT NULL DEFAULT 0,
  routed boolean NOT NULL DEFAULT false,
  payout text NOT NULL DEFAULT 'none' CHECK (payout IN ('none', 'route', 'due', 'paid', 'refund_due', 'refunded')),
  payout_ref text,
  paid_out_at timestamptz,
  booking_id text,
  verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_partner_idx ON public.payments (partner_id, created_at);
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payments FROM anon, authenticated;
GRANT SELECT ON public.payments TO authenticated;
DROP POLICY IF EXISTS "Payer and admins see payments" ON public.payments;
CREATE POLICY "Payer and admins see payments" ON public.payments FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

-- Razorpay orders the server created, so a payment can only be confirmed for what was quoted.
CREATE TABLE IF NOT EXISTS public.payment_orders (
  order_id text PRIMARY KEY, user_id uuid NOT NULL, kind text NOT NULL, amount integer NOT NULL,
  partner_id text, routed boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_orders FROM anon, authenticated;

-- Partners' Razorpay Route linked accounts (acc_…). Admins only; never shown to customers.
CREATE TABLE IF NOT EXISTS public.partner_payout_accounts (
  partner_id text PRIMARY KEY, partner_kind text NOT NULL, route_account text NOT NULL CHECK (route_account ~ '^acc_[A-Za-z0-9]{6,40}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.partner_payout_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.partner_payout_accounts FROM anon, authenticated;
GRANT SELECT ON public.partner_payout_accounts TO authenticated;
DROP POLICY IF EXISTS "Admins see payout accounts" ON public.partner_payout_accounts;
CREATE POLICY "Admins see payout accounts" ON public.partner_payout_accounts FOR SELECT TO authenticated USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.admin_set_route_account(_partner text, _account text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only administrators can set payout accounts'; END IF;
  SELECT c.kind INTO k FROM public.catalog c WHERE c.id = _partner AND c.kind IN ('coach', 'kitchen', 'pharmacy', 'therapist') LIMIT 1;
  IF k IS NULL THEN RAISE EXCEPTION 'Partner not found'; END IF;
  IF coalesce(btrim(_account), '') = '' THEN DELETE FROM public.partner_payout_accounts WHERE partner_id = _partner; RETURN; END IF;
  IF btrim(_account) !~ '^acc_[A-Za-z0-9]{6,40}$' THEN RAISE EXCEPTION 'A Razorpay linked account id looks like acc_XXXXXXXXXXXXXX'; END IF;
  INSERT INTO public.partner_payout_accounts (partner_id, partner_kind, route_account) VALUES (_partner, k, btrim(_account))
  ON CONFLICT (partner_id) DO UPDATE SET route_account = EXCLUDED.route_account, partner_kind = EXCLUDED.partner_kind, updated_at = now();
END $$;

CREATE OR REPLACE FUNCTION public.admin_mark_payout(_ids text[], _ref text, _status text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only administrators can record payouts'; END IF;
  IF _status NOT IN ('paid', 'refunded') THEN RAISE EXCEPTION 'Choose paid or refunded'; END IF;
  IF coalesce(btrim(_ref), '') = '' OR length(_ref) > 60 THEN RAISE EXCEPTION 'Enter the bank / UTR or refund reference'; END IF;
  UPDATE public.payments SET payout = _status, payout_ref = btrim(_ref), paid_out_at = now()
  WHERE id = ANY(_ids) AND ((_status = 'paid' AND payout = 'due') OR (_status = 'refunded' AND payout = 'refund_due'));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- What a partner earned: their bookings and pack sales, WellNest's commission, their share and payout status.
CREATE OR REPLACE FUNCTION public.partner_earnings()
RETURNS TABLE (id text, kind text, booking_id text, created_at timestamptz, amount integer, base integer, commission integer,
               delivery_fee integer, partner_share integer, payout text, payout_ref text, paid_out_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, p.kind, p.booking_id, p.created_at, p.amount, p.base, p.commission, p.delivery_fee, p.partner_share, p.payout, p.payout_ref, p.paid_out_at
  FROM public.payments p
  WHERE p.partner_id IN (SELECT public.my_listing_ids()) AND (p.kind = 'pack' OR p.booking_id IS NOT NULL)
  ORDER BY p.created_at DESC LIMIT 500
$$;

-- 5. Price of a booking, from the catalogue and settings -------------------------------------------------------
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
        SELECT m.price INTO price FROM public.medicine_prices m WHERE m.id = it->>'medicineId';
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

-- 6. Bookings: Care Plan required, catalogue price, matching payment --------------------------------------------
CREATE OR REPLACE FUNCTION public.check_booking()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  partner_kind text;
  partner jsonb;
  senior_pin text;
  service jsonb;
  health jsonb;
  quote jsonb;
  pay public.payments;
  trusted boolean := coalesce(current_setting('wellnest.trusted', true), '') = 'on';
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.senior_id <> OLD.senior_id OR NEW.data->>'partnerId' <> OLD.data->>'partnerId' OR NEW.data->>'when' <> OLD.data->>'when' THEN
      RAISE EXCEPTION 'A booking''s senior, partner and time cannot be changed';
    END IF;
    -- The app may save a copy made before the server added the price breakdown: keep the server's.
    IF OLD.data ? 'money' AND NOT (NEW.data ? 'money') THEN NEW.data := NEW.data || jsonb_build_object('money', OLD.data->'money'); END IF;
    IF NOT trusted AND NOT public.is_admin() THEN
      IF NEW.data->'deliveryId' IS DISTINCT FROM OLD.data->'deliveryId' OR NEW.data->'deliveryName' IS DISTINCT FROM OLD.data->'deliveryName'
         OR NEW.data->'offer' IS DISTINCT FROM OLD.data->'offer' OR NEW.data->'assignedAt' IS DISTINCT FROM OLD.data->'assignedAt'
         OR NEW.data->'tripStartedAt' IS DISTINCT FROM OLD.data->'tripStartedAt' THEN
        RAISE EXCEPTION 'Delivery partners are assigned by WellNest dispatch';
      END IF;
      IF NEW.data->>'status' IS DISTINCT FROM OLD.data->>'status' AND NEW.data->>'status' <> 'cancelled' THEN
        RAISE EXCEPTION 'Only the partner can update this order''s progress';
      END IF;
      IF NEW.data->'amount' IS DISTINCT FROM OLD.data->'amount' OR NEW.data->'money' IS DISTINCT FROM OLD.data->'money'
         OR NEW.data->'upiRef' IS DISTINCT FROM OLD.data->'upiRef' OR NEW.data->'subscriptionId' IS DISTINCT FROM OLD.data->'subscriptionId' THEN
        RAISE EXCEPTION 'A booking''s payment details cannot be changed';
      END IF;
    END IF;
    -- A cancelled paid booking: the partner is not paid for it and the family is owed a refund.
    IF NEW.data->>'status' = 'cancelled' AND OLD.data->>'status' IS DISTINCT FROM 'cancelled' THEN
      UPDATE public.payments SET payout = 'refund_due' WHERE booking_id = NEW.id AND payout IN ('due', 'route');
    END IF;
    -- Reviews: once, after completion, by the senior or their linked family; scores 1–5. Admins may hide one.
    IF NEW.data->'review' IS DISTINCT FROM OLD.data->'review' AND NOT trusted AND NOT public.is_admin() THEN
      IF OLD.data->'review' IS NOT NULL AND jsonb_typeof(OLD.data->'review') = 'object' THEN RAISE EXCEPTION 'This booking has already been reviewed'; END IF;
      IF OLD.data->>'status' <> 'completed' THEN RAISE EXCEPTION 'You can review only after the session or order is completed'; END IF;
      IF NOT public.can_manage_senior(NEW.senior_id) THEN RAISE EXCEPTION 'Only the senior or their family can review this booking'; END IF;
      IF NOT public.valid_review(NEW.data->'review', NEW.data->>'type') THEN RAISE EXCEPTION 'Give each score from 1 to 5 (text up to 500 characters)'; END IF;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.booked_by IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Bookings must be made by the signed-in user'; END IF;
  -- Every booking needs the family's active WellNest Care Plan.
  IF NOT public.has_care_plan(NEW.senior_id) THEN
    RAISE EXCEPTION 'An active WellNest Care Plan is needed to book. Start it from the Home page.';
  END IF;
  partner_kind := CASE NEW.data->>'type' WHEN 'fitness' THEN 'coach' WHEN 'meal' THEN 'kitchen' WHEN 'medicine' THEN 'pharmacy' WHEN 'therapy' THEN 'therapist' END;
  SELECT c.data INTO partner FROM public.catalog c
  WHERE c.kind = partner_kind AND c.id = NEW.data->>'partnerId' AND (c.data->>'verified')::boolean;
  IF partner_kind IS NULL OR partner IS NULL THEN RAISE EXCEPTION 'This partner is not available'; END IF;
  IF NOT (NEW.data->>'type' = 'fitness' AND NEW.data->>'videoUrl' IS NOT NULL) THEN
    SELECT p.pincode INTO senior_pin FROM public.profiles p WHERE p.id = NEW.senior_id;
    IF senior_pin IS NULL THEN RAISE EXCEPTION 'Add the senior''s pincode to their address first'; END IF;
    IF NOT coalesce(partner->'servicePincodes' ? senior_pin, false) THEN
      RAISE EXCEPTION 'This partner does not serve pincode %', senior_pin;
    END IF;
  END IF;
  IF (NEW.data->>'when')::timestamptz <= now() THEN RAISE EXCEPTION 'Please select a future time'; END IF;
  -- Therapy: a real service of this therapist at its listed price, and a doctor's OK for heart, high BP or limited mobility.
  IF NEW.data->>'type' = 'therapy' THEN
    SELECT s INTO service FROM jsonb_array_elements(coalesce(partner->'services', '[]'::jsonb)) s WHERE s->>'id' = NEW.data->>'serviceId' LIMIT 1;
    IF service IS NULL THEN RAISE EXCEPTION 'Choose one of the therapist''s services'; END IF;
    IF coalesce((NEW.data->>'amount')::numeric, -1) <> (service->>'price')::numeric THEN RAISE EXCEPTION 'The price doesn''t match the therapist''s service'; END IF;
    IF NOT (coalesce(partner->'slots', '[]'::jsonb) ? to_char((NEW.data->>'when')::timestamptz AT TIME ZONE 'Asia/Kolkata', 'HH24:MI')) THEN
      RAISE EXCEPTION 'Choose one of the therapist''s time slots';
    END IF;
    SELECT p.health INTO health FROM public.profiles p WHERE p.id = NEW.senior_id;
    IF coalesce(health->'conditions' ? 'heart' OR health->'conditions' ? 'high_bp' OR health->>'mobility' = 'limited', false)
       AND NOT coalesce((NEW.data->>'doctorApproved')::boolean, false) THEN
      RAISE EXCEPTION 'Please confirm a doctor has approved massage for this senior';
    END IF;
    IF NEW.data ? 'subscriptionId' THEN RAISE EXCEPTION 'Pack credits are for coach sessions only'; END IF;
  END IF;
  -- Pack credits: the subscription must belong to this senior, cover this coach, be active with credits left.
  IF NEW.data ? 'subscriptionId' AND coalesce(NEW.data->>'subscriptionId', '') <> '' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.care_items s
      WHERE s.kind = 'subscription' AND s.id = NEW.data->>'subscriptionId' AND s.senior_id = NEW.senior_id
        AND NOT coalesce((s.data->>'cancelled')::boolean, false) AND (s.data->>'remaining')::int > 0
        AND (s.data->>'starts')::timestamptz <= now() AND (s.data->>'ends')::timestamptz > (NEW.data->>'when')::timestamptz
        AND coalesce(s.data->>'coachId', (SELECT p.data->>'coachId' FROM public.catalog p WHERE p.kind = 'plan' AND p.id = s.data->>'planId')) = NEW.data->>'partnerId'
    ) THEN RAISE EXCEPTION 'No valid pack credit for this session'; END IF;
    IF coalesce((NEW.data->>'amount')::numeric, 0) <> 0 THEN RAISE EXCEPTION 'A session paid with a pack credit costs nothing extra'; END IF;
  END IF;
  IF NEW.data->>'type' IN ('fitness', 'therapy') AND EXISTS (
    SELECT 1 FROM public.bookings b WHERE b.data->>'type' = NEW.data->>'type' AND b.data->>'partnerId' = NEW.data->>'partnerId'
      AND (b.data->>'when')::timestamptz = (NEW.data->>'when')::timestamptz AND b.data->>'status' <> 'cancelled'
  ) THEN RAISE EXCEPTION 'This slot has already been booked'; END IF;
  -- Price from the catalogue (never the browser's), and the WellNest payment that covers it, used once.
  quote := public.booking_quote(NEW.data);
  IF coalesce((NEW.data->>'amount')::numeric, -1) <> (quote->>'amount')::numeric THEN
    RAISE EXCEPTION 'The price has changed to ₹% — please review and pay again', quote->>'amount';
  END IF;
  IF (quote->>'amount')::numeric > 0 THEN
    SELECT * INTO pay FROM public.payments p WHERE p.id = NEW.data->>'upiRef' AND p.kind = 'booking' FOR UPDATE;
    IF pay.id IS NULL OR pay.user_id IS DISTINCT FROM auth.uid() OR pay.booking_id IS NOT NULL
       OR pay.amount <> (quote->>'amount')::int OR pay.partner_id IS DISTINCT FROM NEW.data->>'partnerId' THEN
      RAISE EXCEPTION 'We couldn''t match this booking to a WellNest payment. Contact support with your payment reference.';
    END IF;
    UPDATE public.payments SET booking_id = NEW.id, senior_id = NEW.senior_id WHERE id = pay.id;
  END IF;
  NEW.data := NEW.data || jsonb_build_object('money', quote);
  -- Orders from a store with its own riders are dispatched by the server, not assigned by the browser.
  IF NEW.data->>'type' IN ('meal', 'medicine') AND EXISTS (
    SELECT 1 FROM public.catalog d WHERE d.kind = 'delivery' AND d.data->>'ownerPartnerId' = NEW.data->>'partnerId' AND (d.data->>'verified')::boolean
  ) THEN
    NEW.data := NEW.data - 'deliveryId' - 'deliveryName' - 'offer' - 'assignedAt';
  END IF;
  RETURN NEW;
END $$;

-- 7. Customers can no longer create or change pack purchases or Care Plans themselves (server only) ------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_set_setting(text, numeric)', 'public.admin_grant_care_plan(uuid, integer)',
    'public.admin_set_route_account(text, text)', 'public.admin_mark_payout(text[], text, text)', 'public.partner_earnings()',
    'public.booking_quote(jsonb)', 'public.has_care_plan(uuid)', 'public.setting(text)']
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;
