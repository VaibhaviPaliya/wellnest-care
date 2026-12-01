-- WellNest · Batch 7: sessions that never happened are marked "Not attended". Run after 0011. Safe to run more than once.
--
--  * A coach or therapist session still "Confirmed" 1 hour after its start time becomes "missed" (shown as
--    "Not attended"), and the senior and family are told. A session left "Session started" for 4 hours is closed
--    as completed. close_overdue_bookings() does this; the app calls it whenever bookings are loaded.
--  * If the coach or therapist did hold the session, they can mark it done within 24 hours.
--  * If the coach or therapist didn't come, the family can report it within 7 days: the payment is then marked
--    "refund due" for the admin (pack credits are returned).
--  * Customers can cancel only orders that haven't started, up to 2 hours before (a completed or missed booking
--    can no longer be "cancelled" to claim a refund).

CREATE OR REPLACE FUNCTION public.close_overdue_bookings()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  b record;
  n integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN RETURN 0; END IF;
  PERFORM public.trust_this_update();
  FOR b IN
    SELECT id, senior_id, data FROM public.bookings
    WHERE data->>'type' IN ('fitness', 'therapy') AND data->>'status' = 'confirmed' AND (data->>'when')::timestamptz < now() - interval '1 hour'
    ORDER BY (data->>'when')::timestamptz LIMIT 200
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.bookings SET data = data || jsonb_build_object('status', 'missed', 'missedAt', now()) WHERE id = b.id;
    PERFORM public.notify_senior_circle(b.senior_id, 'Session not attended: ' || coalesce(b.data->>'title', 'session'),
      coalesce(b.data->>'partnerName', 'The partner') || ' · ' || to_char((b.data->>'when')::timestamptz AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM')
      || ' · it was never started. If they didn''t come, report it under Bookings within 7 days for a refund.',
      jsonb_build_object('kind', CASE b.data->>'type' WHEN 'therapy' THEN 'therapist' ELSE 'coach' END, 'id', b.data->>'partnerId', 'name', b.data->>'partnerName'));
    n := n + 1;
  END LOOP;
  UPDATE public.bookings SET data = data || jsonb_build_object('status', 'completed', 'autoCompleted', true)
  WHERE data->>'type' IN ('fitness', 'therapy') AND data->>'status' = 'in_progress' AND (data->>'when')::timestamptz < now() - interval '4 hours';
  RETURN n;
END $$;

-- The family says the coach or therapist didn't come: refund due on the payment, pack credit returned.
CREATE OR REPLACE FUNCTION public.report_no_show(_booking text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b record;
BEGIN
  SELECT * INTO b FROM public.bookings WHERE id = _booking FOR UPDATE;
  IF NOT FOUND OR NOT public.can_manage_senior(b.senior_id) THEN RAISE EXCEPTION 'Only the senior or their family can report this'; END IF;
  IF b.data->>'status' <> 'missed' THEN RAISE EXCEPTION 'Only a session marked "not attended" can be reported'; END IF;
  IF b.data ? 'noShowReportedAt' THEN RAISE EXCEPTION 'Already reported'; END IF;
  IF (b.data->>'when')::timestamptz < now() - interval '7 days' THEN RAISE EXCEPTION 'Reports close 7 days after the session'; END IF;
  PERFORM public.trust_this_update();
  UPDATE public.bookings SET data = data || jsonb_build_object('noShowReportedAt', now(), 'noShowBy', auth.uid()) WHERE id = _booking;
  UPDATE public.payments SET payout = 'refund_due' WHERE booking_id = _booking AND payout IN ('due', 'route');
  IF coalesce(b.data->>'subscriptionId', '') <> '' THEN
    UPDATE public.care_items SET data = data || jsonb_build_object('remaining', least((data->>'remaining')::int + 1, (data->>'sessions')::int))
    WHERE kind = 'subscription' AND id = b.data->>'subscriptionId';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.partner_update_status(_booking text, _status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  b record;
  cur text;
  t text;
BEGIN
  SELECT * INTO b FROM public.bookings WHERE id = _booking FOR UPDATE;
  IF NOT FOUND OR public.owner_of_partner(b.data->>'partnerId') IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Not your order'; END IF;
  cur := b.data->>'status'; t := b.data->>'type';
  IF NOT ((t = 'medicine' AND cur = 'pending_review' AND _status = 'confirmed')
       OR (t = 'meal' AND cur = 'confirmed' AND _status = 'in_progress')
       OR (t = 'fitness' AND cur = 'confirmed' AND _status = 'in_progress')
       OR (t = 'fitness' AND cur = 'in_progress' AND _status = 'completed')
       OR (t = 'therapy' AND cur = 'confirmed' AND _status = 'in_progress')
       OR (t = 'therapy' AND cur = 'in_progress' AND _status = 'completed')
       -- Marked "not attended" by mistake: the coach or therapist confirms it took place, within a day and only if the family hasn't reported a no-show.
       OR (t IN ('fitness', 'therapy') AND cur = 'missed' AND _status = 'completed'
           AND (b.data->>'when')::timestamptz > now() - interval '24 hours' AND NOT (b.data ? 'noShowReportedAt'))) THEN
    RAISE EXCEPTION 'That step isn''t allowed now';
  END IF;
  PERFORM public.trust_this_update();
  UPDATE public.bookings SET data = data || jsonb_build_object('status', _status) WHERE id = _booking;
  -- Tell the senior and family when a coach or therapist arrives (or an online class starts) and when it is done.
  IF t IN ('fitness', 'therapy') THEN
    PERFORM public.notify_senior_circle(b.senior_id,
      CASE WHEN _status = 'in_progress' AND b.data->>'videoUrl' IS NULL THEN coalesce(b.data->>'partnerName', 'Your partner') || ' has arrived'
           WHEN _status = 'in_progress' THEN 'Class started: ' || coalesce(b.data->>'title', 'online class')
           ELSE 'Session completed: ' || coalesce(b.data->>'title', 'session') END,
      CASE WHEN _status = 'in_progress' AND b.data->>'videoUrl' IS NULL THEN coalesce(b.data->>'title', 'Session') || ' is starting now at home.'
           WHEN _status = 'in_progress' THEN 'Join from Bookings.'
           ELSE coalesce(b.data->>'partnerName', 'The partner') || ' marked the session as done. You can leave a review under Bookings.' END,
      jsonb_build_object('kind', CASE t WHEN 'therapy' THEN 'therapist' ELSE 'coach' END, 'id', b.data->>'partnerId', 'name', b.data->>'partnerName'));
  END IF;
END $$;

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

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.close_overdue_bookings()', 'public.report_no_show(text)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;
