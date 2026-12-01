-- WellNest · Security hardening (findings from a security review). Run after 0012. Safe to run more than once.
--
--  1. Partner listings: customers and other partners no longer receive a partner's licence number, contact mobile,
--     full address, pickup point, account id or reviewer notes. The app reads listings through catalog_for_me(),
--     which removes those fields unless you are the owner or an admin; the table itself is no longer readable
--     by other users.
--  2. Family linking now needs a code sent by SMS to the senior's own phone (checked on the server). Before,
--     anyone with a family account who knew a senior's number could link and see their health data.
--  3. Bookings: customers can only cancel or review; any other field they send is ignored (no swapping the
--     prescription file, links, price or payment after booking).
--  4. Database functions: none can be called by signed-out visitors; trigger and internal functions can't be
--     called directly at all; every function has a fixed search_path.
--  5. No "USING (true)" access rules: rates come from app_rates() when signed in; medicine prices are server-only.
--     SMS code requests are rate-limited (otp_requests, server only).

-- 1. Partner listings ------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.catalog_for_me()
RETURNS TABLE (kind text, id text, ord integer, data jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.kind, c.id, c.ord,
         CASE
           WHEN public.is_admin() OR c.data->>'ownerId' = auth.uid()::text OR c.kind NOT IN ('coach', 'kitchen', 'pharmacy', 'therapist', 'delivery') THEN c.data
           WHEN c.kind = 'delivery' THEN c.data - 'reviewNote'
           ELSE c.data - 'licence' - 'contactPhone' - 'reviewNote' - 'appliedAt' - 'address' - 'pickupLat' - 'pickupLng' - 'ownerId'
         END
  FROM public.catalog c
  WHERE auth.uid() IS NOT NULL AND c.kind <> 'meta' AND (
    public.is_admin()
    OR c.data->>'ownerId' = auth.uid()::text
    OR (c.kind = 'plan' AND NOT coalesce((c.data->>'hidden')::boolean, false))
    OR (c.kind IN ('coach', 'kitchen', 'pharmacy', 'delivery', 'therapist') AND coalesce((c.data->>'verified')::boolean, false))
    OR c.kind NOT IN ('coach', 'kitchen', 'pharmacy', 'delivery', 'plan', 'therapist')
    OR (c.kind = 'delivery' AND (c.data->>'ownerPartnerId' IN (SELECT s.id FROM public.my_store() s) OR c.id IN (SELECT public.my_rider_ids())))
  )
  ORDER BY c.ord
$$;

-- Direct table reads: admins, owners, dishes and plans, and a store's / rider's own delivery rows only.
DROP POLICY IF EXISTS "Read approved partners and own listing" ON public.catalog;
CREATE POLICY "Read approved partners and own listing" ON public.catalog FOR SELECT TO authenticated USING (
  public.is_admin() OR (kind <> 'meta' AND (
    data->>'ownerId' = auth.uid()::text
    OR (kind = 'plan' AND NOT coalesce((data->>'hidden')::boolean, false))
    OR kind NOT IN ('coach', 'kitchen', 'pharmacy', 'delivery', 'plan', 'therapist')
    OR (kind = 'delivery' AND (data->>'ownerPartnerId' IN (SELECT s.id FROM public.my_store() s) OR id IN (SELECT public.my_rider_ids())))
  ))
);

-- 2. Family linking only through the server after an SMS code to the senior ------------------------------------
REVOKE EXECUTE ON FUNCTION public.link_senior(text) FROM PUBLIC, anon, authenticated;

-- 3. Bookings -------------------------------------------------------------------------------------------------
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
    -- Customers can change only two things on a booking: cancel it, and leave a review. Everything else they send
    -- (price, payment, prescription file, links, partner, time…) is ignored and the saved values are kept.
    IF NOT trusted AND NOT public.is_admin() THEN
      NEW.data := OLD.data
        || CASE WHEN NEW.data->>'status' = 'cancelled' THEN '{"status": "cancelled"}'::jsonb ELSE '{}'::jsonb END
        || CASE WHEN NEW.data ? 'review' THEN jsonb_build_object('review', NEW.data->'review') ELSE '{}'::jsonb END;
      NEW.senior_id := OLD.senior_id;
      NEW.booked_by := OLD.booked_by;
    END IF;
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
      -- Customers may cancel only an order that hasn't started, up to 2 hours before its time.
      IF NEW.data->>'status' = 'cancelled' AND OLD.data->>'status' IS DISTINCT FROM 'cancelled'
         AND (OLD.data->>'status' NOT IN ('confirmed', 'pending_review') OR (OLD.data->>'when')::timestamptz < now() + interval '2 hours') THEN
        RAISE EXCEPTION 'This booking can no longer be cancelled';
      END IF;
      IF NEW.data->'noShowReportedAt' IS DISTINCT FROM OLD.data->'noShowReportedAt' OR NEW.data->'missedAt' IS DISTINCT FROM OLD.data->'missedAt' THEN
        RAISE EXCEPTION 'Use the app''s buttons to report a missed session';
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

-- 5. Rates readable when signed in; SMS rate limits ------------------------------------------------------------
-- No table-wide "USING (true)" rules: rates and medicine prices are read only through the server and
-- these functions (Lovable security scan: "access rules let everyone through").
DROP POLICY IF EXISTS "Anyone can read settings" ON public.app_settings;
DROP POLICY IF EXISTS "Signed-in users read settings" ON public.app_settings;
REVOKE ALL ON public.app_settings FROM anon, authenticated;
DROP POLICY IF EXISTS "Signed-in users read medicine prices" ON public.medicine_prices;
REVOKE ALL ON public.medicine_prices FROM anon, authenticated;

-- The rates the app shows (commission, delivery fees, Care Plan price), for signed-in users.
CREATE OR REPLACE FUNCTION public.app_rates()
RETURNS TABLE (key text, value numeric) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.key, s.value FROM public.app_settings s WHERE auth.uid() IS NOT NULL
$$;

CREATE TABLE IF NOT EXISTS public.otp_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  phone text NOT NULL,
  ip text,
  purpose text NOT NULL DEFAULT 'sign_in',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_requests_phone_idx ON public.otp_requests (phone, at);
CREATE INDEX IF NOT EXISTS otp_requests_ip_idx ON public.otp_requests (ip, at);
ALTER TABLE public.otp_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otp_requests FROM anon, authenticated;
DROP POLICY IF EXISTS "Admins read SMS requests" ON public.otp_requests;
CREATE POLICY "Admins read SMS requests" ON public.otp_requests FOR SELECT TO authenticated USING (public.is_admin());
GRANT SELECT ON public.otp_requests TO authenticated;

DROP POLICY IF EXISTS "Admins read payment orders" ON public.payment_orders;
CREATE POLICY "Admins read payment orders" ON public.payment_orders FOR SELECT TO authenticated USING (public.is_admin());
GRANT SELECT ON public.payment_orders TO authenticated;

-- 4. Function privileges and search_path ----------------------------------------------------------------------
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig, p.prorettype = 'trigger'::regtype AS is_trigger,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_ok,
           NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%') AS no_path
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind = 'f'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    BEGIN -- a function we don't own (none expected) is skipped instead of stopping the whole script
      IF f.no_path THEN EXECUTE format('ALTER FUNCTION %s SET search_path = public', f.sig); END IF;
      IF f.is_trigger THEN
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
      ELSE
        IF f.auth_ok THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f.sig);
      END IF;
    EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'Skipped %', f.sig;
    END;
  END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;
GRANT EXECUTE ON FUNCTION public.catalog_for_me(), public.app_rates() TO authenticated;
