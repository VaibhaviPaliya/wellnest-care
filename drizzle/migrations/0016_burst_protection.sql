-- WellNest · Hyper-request (burst / double-tap) protection. Run after 0015. Safe to run more than once.
--
-- What happens when the same request arrives many times at once (double taps, a flaky network retrying, or
-- someone flooding the server on purpose):
--  1. Coach/therapist slots: only one booking per slot, even for simultaneous requests (per-slot lock).
--  2. Pack credits: the last credit can be used once; the check and the use are one statement.
--  3. Sessions need at least 30 minutes' notice on the server (the app only offers slots an hour or more ahead).
--  4. SMS codes: rate limits are checked and recorded under a per-number lock, so a burst of requests can't send
--     more texts than the limit; each guess at a code uses up one of its 5 tries atomically, and a code works once.
--  5. Care Plans: recorded once per payment, and back-to-back plans for one senior stack correctly.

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
      -- A pack credit comes back only here, when its booking is really cancelled (customers can't edit credits).
      IF coalesce(OLD.data->>'subscriptionId', '') <> '' THEN
        PERFORM public.trust_this_update();
        UPDATE public.care_items SET data = data || jsonb_build_object('remaining', least((data->>'remaining')::int + 1, (data->>'sessions')::int))
        WHERE kind = 'subscription' AND id = OLD.data->>'subscriptionId';
      END IF;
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
  -- Coaches and therapists need notice: the app offers slots at least an hour ahead (30 minutes of slack here).
  IF NEW.data->>'type' IN ('fitness', 'therapy') AND (NEW.data->>'when')::timestamptz < now() + interval '30 minutes' THEN
    RAISE EXCEPTION 'Please choose a time at least an hour from now';
  END IF;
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
    IF coalesce((NEW.data->>'amount')::numeric, 0) <> 0 THEN RAISE EXCEPTION 'A session paid with a pack credit costs nothing extra'; END IF;
    -- The credit is checked and used in ONE statement, so two bookings sent at the same moment can't both take
    -- the last credit (the second one re-checks "remaining > 0" after the first has committed, and fails).
    PERFORM public.trust_this_update();
    UPDATE public.care_items s SET data = s.data || jsonb_build_object('remaining', (s.data->>'remaining')::int - 1)
    WHERE s.kind = 'subscription' AND s.id = NEW.data->>'subscriptionId' AND s.senior_id = NEW.senior_id
      AND NOT coalesce((s.data->>'cancelled')::boolean, false) AND (s.data->>'remaining')::int > 0
      AND (s.data->>'starts')::timestamptz <= now() AND (s.data->>'ends')::timestamptz > (NEW.data->>'when')::timestamptz
      AND coalesce(s.data->>'coachId', (SELECT p.data->>'coachId' FROM public.catalog p WHERE p.kind = 'plan' AND p.id = s.data->>'planId')) = NEW.data->>'partnerId';
    IF NOT FOUND THEN RAISE EXCEPTION 'No valid pack credit for this session'; END IF;
  END IF;
  -- One booking per coach/therapist slot, even when several arrive at the same moment: each waits for the slot's
  -- lock, then sees the others' committed bookings.
  IF NEW.data->>'type' IN ('fitness', 'therapy') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('slot|' || (NEW.data->>'type') || '|' || (NEW.data->>'partnerId') || '|' ||
      extract(epoch FROM (NEW.data->>'when')::timestamptz)::bigint, 0));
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

-- 4. SMS codes ----------------------------------------------------------------------------------------------------
-- Rate limit: returns NULL when a code may be sent (and records the request), otherwise which limit was hit.
CREATE OR REPLACE FUNCTION public.otp_take(_phone text, _ip text, _purpose text DEFAULT 'sign_in')
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('otp|' || _phone, 0));
  IF _ip IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('otp-ip|' || _ip, 0)); END IF;
  IF (SELECT count(*) FROM public.otp_requests WHERE phone = _phone AND at > now() - interval '15 minutes') >= 3 THEN RETURN 'phone_15m'; END IF;
  IF (SELECT count(*) FROM public.otp_requests WHERE phone = _phone AND at > now() - interval '1 day') >= 10 THEN RETURN 'phone_day'; END IF;
  IF _ip IS NOT NULL AND (SELECT count(*) FROM public.otp_requests WHERE ip = _ip AND at > now() - interval '1 hour') >= 20 THEN RETURN 'ip_hour'; END IF;
  INSERT INTO public.otp_requests (phone, ip, purpose) VALUES (_phone, _ip, coalesce(_purpose, 'sign_in'));
  RETURN NULL;
END $$;

-- One guess at a code: uses up a try first (atomically), then hands back the stored hash to compare.
-- Returns {"hash": …} or {"error": "missing" | "used" | "expired" | "tries"}.
CREATE OR REPLACE FUNCTION public.otp_try(_id uuid, _phone text, _max integer DEFAULT 5)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.otp_codes;
BEGIN
  UPDATE public.otp_codes SET attempts = attempts + 1
  WHERE id = _id AND phone = _phone AND used_at IS NULL AND expires_at > now() AND attempts < _max
  RETURNING * INTO c;
  IF FOUND THEN RETURN jsonb_build_object('hash', c.code_hash); END IF;
  SELECT * INTO c FROM public.otp_codes WHERE id = _id AND phone = _phone;
  RETURN jsonb_build_object('error', CASE WHEN c.id IS NULL THEN 'missing' WHEN c.used_at IS NOT NULL THEN 'used'
    WHEN c.expires_at <= now() THEN 'expired' ELSE 'tries' END);
END $$;

-- Marks a code used. Only the first caller gets true, so one code can't sign in twice.
CREATE OR REPLACE FUNCTION public.otp_use(_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.otp_codes SET used_at = now() WHERE id = _id AND used_at IS NULL;
  RETURN FOUND;
END $$;

-- 5. Care Plans ---------------------------------------------------------------------------------------------------
-- Called by the server after a verified payment. The same payment twice returns the same plan; two different
-- payments at once for one senior stack one after the other.
CREATE OR REPLACE FUNCTION public.record_care_plan(_senior uuid, _payment text, _price integer, _verified boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p public.care_plans;
  start_at timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('care-plan|' || _senior, 0));
  SELECT * INTO p FROM public.care_plans WHERE payment_id = _payment;
  IF FOUND THEN RETURN jsonb_build_object('id', p.id, 'starts', p.starts, 'ends', p.ends, 'created', false); END IF;
  SELECT greatest(now(), coalesce(max(ends), now())) INTO start_at FROM public.care_plans WHERE senior_id = _senior;
  INSERT INTO public.care_plans (id, senior_id, starts, ends, price, payment_id, verified)
  VALUES ('cp-' || replace(gen_random_uuid()::text, '-', ''), _senior, start_at,
          start_at + make_interval(days => coalesce(public.setting('care_plan_days'), 30)::int), _price, _payment, _verified)
  RETURNING * INTO p;
  RETURN jsonb_build_object('id', p.id, 'starts', p.starts, 'ends', p.ends, 'created', true);
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.otp_take(text, text, text)', 'public.otp_try(uuid, text, integer)', 'public.otp_use(uuid)',
                           'public.record_care_plan(uuid, text, integer, boolean)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
