-- WellNest · Security fixes, round 2 (Lovable security scan, 7 findings). Run after 0014. Safe to run more than once.
--
--  1+2. Shared phone sign-in: the old demo accounts (demo_kamala, demo_harbhajan, demo_arjun, demo_admin, with
--       well-known numbers) are removed, and the app no longer has any demo code (see otp.server.ts).
--  3.   "Award themselves money": pack credits can no longer be changed by customers at all — the server uses one
--       when a credit booking is made and returns it only when that booking is cancelled. A no-show report no
--       longer refunds automatically: it is a dispute the admin decides (refund the family, or pay the partner).
--  4.   is_family_of() answers only for people involved, so nobody can probe who is linked to whom.
--  6.   close_overdue_bookings() only touches bookings the caller is part of.
--  (5 and 7 are fixed in the app: no browser-set payment amounts, no unchecked payment helpers.)

-- 1+2. Remove the shared demo accounts (their bookings, alerts and links go with them) --------------------------
DO $$
DECLARE
  demo uuid[];
  others integer;
BEGIN
  SELECT array_agg(p.id) INTO demo FROM public.profiles p
  WHERE p.username IN ('demo_kamala', 'demo_harbhajan', 'demo_arjun', 'demo_admin');
  IF demo IS NULL THEN RETURN; END IF;
  -- Keep demo_admin only if it is the sole administrator (so nobody is locked out); it loses its well-known number.
  SELECT count(*) INTO others FROM public.user_roles r WHERE r.role::text = 'admin' AND NOT (r.user_id = ANY (demo));
  IF others = 0 THEN
    UPDATE public.profiles SET phone = NULL WHERE username = 'demo_admin';
    demo := array_remove(demo, (SELECT id FROM public.profiles WHERE username = 'demo_admin'));
    RAISE NOTICE 'demo_admin kept because it is the only admin. Make your own account admin, then run this file again.';
  END IF;
  DELETE FROM public.bookings WHERE senior_id = ANY (demo) OR booked_by = ANY (demo);
  DELETE FROM auth.users WHERE id = ANY (demo);
  DELETE FROM public.catalog WHERE kind = 'meta' AND id = 'demo_seeded';
END $$;

-- 3. Pack credits only change on the server ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_subscription()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NEW.kind <> 'subscription' OR coalesce(current_setting('wellnest.trusted', true), '') = 'on' OR public.is_admin() THEN
    RETURN NEW;
  END IF;
  -- Customers may only cancel a pack. Anything else they send (credits, dates, coach) is ignored.
  NEW.data := OLD.data || CASE WHEN coalesce((NEW.data->>'cancelled')::boolean, false) THEN '{"cancelled": true}'::jsonb ELSE '{}'::jsonb END;
  NEW.senior_id := OLD.senior_id;
  NEW.kind := OLD.kind;
  RETURN NEW;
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
    -- The credit is used here, by the server, together with the booking.
    PERFORM public.trust_this_update();
    UPDATE public.care_items SET data = data || jsonb_build_object('remaining', (data->>'remaining')::int - 1)
    WHERE kind = 'subscription' AND id = NEW.data->>'subscriptionId';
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

-- No-show reports are disputes for the admin, not automatic refunds.
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_payout_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_payout_check
  CHECK (payout IN ('none', 'route', 'due', 'paid', 'refund_due', 'refunded', 'disputed'));
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS payout_before_dispute text;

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
  UPDATE public.payments SET payout_before_dispute = payout, payout = 'disputed' WHERE booking_id = _booking AND payout IN ('due', 'route');
END $$;

-- Admin decides a no-show report: refund the family (and return a pack credit) or pay the partner after all.
CREATE OR REPLACE FUNCTION public.admin_resolve_no_show(_booking text, _refund boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b record;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only administrators can decide a no-show report'; END IF;
  SELECT * INTO b FROM public.bookings WHERE id = _booking FOR UPDATE;
  IF NOT FOUND OR NOT (b.data ? 'noShowReportedAt') THEN RAISE EXCEPTION 'No report on this booking'; END IF;
  IF b.data ? 'noShowDecision' THEN RAISE EXCEPTION 'Already decided'; END IF;
  PERFORM public.trust_this_update();
  UPDATE public.bookings SET data = data || jsonb_build_object('noShowDecision', CASE WHEN _refund THEN 'refund' ELSE 'partner_paid' END, 'noShowDecidedAt', now())
  WHERE id = _booking;
  UPDATE public.payments SET payout = CASE WHEN _refund THEN 'refund_due' ELSE coalesce(payout_before_dispute, 'due') END
  WHERE booking_id = _booking AND payout = 'disputed';
  IF _refund AND coalesce(b.data->>'subscriptionId', '') <> '' THEN
    UPDATE public.care_items SET data = data || jsonb_build_object('remaining', least((data->>'remaining')::int + 1, (data->>'sessions')::int))
    WHERE kind = 'subscription' AND id = b.data->>'subscriptionId';
  END IF;
  PERFORM public.notify_senior_circle(b.senior_id,
    CASE WHEN _refund THEN 'Refund approved: ' ELSE 'No-show report closed: ' END || coalesce(b.data->>'title', 'session'),
    CASE WHEN _refund THEN 'WellNest will refund this session' || CASE WHEN coalesce(b.data->>'subscriptionId', '') <> '' THEN ' and has returned the pack credit.' ELSE '.' END
         ELSE 'WellNest checked with the partner and found the session took place, so no refund is due. Contact support if this is wrong.' END, NULL);
END $$;

-- 4. Family links can't be probed --------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_family_of(_user uuid, _senior uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.family_links l WHERE l.family_id = _user AND l.senior_id = _senior)
     AND (auth.uid() = _user OR auth.uid() = _senior OR public.can_view_senior(_senior) OR public.is_admin())
$$;

-- 6. Overdue sessions: only the caller's own --------------------------------------------------------------------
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
      -- only bookings the caller is part of: their own or their senior's, their own listing's, or (admins) all
      AND (public.is_admin() OR public.can_view_senior(senior_id) OR data->>'partnerId' IN (SELECT public.my_listing_ids()))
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
  WHERE data->>'type' IN ('fitness', 'therapy') AND data->>'status' = 'in_progress' AND (data->>'when')::timestamptz < now() - interval '4 hours'
    AND (public.is_admin() OR public.can_view_senior(senior_id) OR data->>'partnerId' IN (SELECT public.my_listing_ids()));
  RETURN n;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.report_no_show(text)', 'public.admin_resolve_no_show(text, boolean)', 'public.close_overdue_bookings()', 'public.is_family_of(uuid, uuid)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  REVOKE EXECUTE ON FUNCTION public.guard_subscription() FROM PUBLIC, anon, authenticated;
  REVOKE EXECUTE ON FUNCTION public.check_booking() FROM PUBLIC, anon, authenticated;
END $$;
