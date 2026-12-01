-- WellNest · Admin user list and user deletion (with OTP, done by the server). Run after 0016. Safe to run again.
--
--  1. admin_audit: a permanent record of every account an administrator deletes (who, whom, when, what was removed).
--     Admins can read it; nobody can change or delete it from the app.
--  2. Payment records are kept when a user is deleted (financial records must be retained), with the person's
--     link removed, instead of being deleted with the account.
--  3. admin_delete_user_data(): run by the server only, after it has checked the admin's OTP. It cancels the
--     person's open orders (and marks paid ones for refund), removes their partner listings, dishes, plans and
--     delivery riders (moving open deliveries to another rider), clears their SMS code records and writes the audit
--     row. The server then deletes the sign-in itself, which removes the rest of their data (profile, health,
--     bookings as a senior, family links, alerts).

-- 1. Audit trail ------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  admin_id uuid,
  admin_label text NOT NULL,
  action text NOT NULL,
  target_id uuid,
  target_label text NOT NULL,
  target_role text,
  reason text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE public.admin_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_audit TO authenticated;
GRANT ALL ON public.admin_audit TO service_role;
DROP POLICY IF EXISTS "Admins read the audit log" ON public.admin_audit;
CREATE POLICY "Admins read the audit log" ON public.admin_audit FOR SELECT TO authenticated USING (public.is_admin());

-- 2. Keep payment records when an account goes ------------------------------------------------------------------
ALTER TABLE public.payments ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_user_id_fkey;
ALTER TABLE public.payments ADD CONSTRAINT payments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- 3. The clean-up -----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_delete_user_data(_admin uuid, _target uuid, _reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  prof public.profiles;
  admin_prof public.profiles;
  target_role text;
  listings text[];
  riders text[];
  b record;
  n_cancelled int := 0;
  n_refunds int := 0;
  n_listings int := 0;
  n_children int := 0;
  n_riders int := 0;
  n_moved int := 0;
  n_packs int := 0;
  summary jsonb;
  mask text;
BEGIN
  IF _admin IS NULL OR _target IS NULL THEN RAISE EXCEPTION 'Missing user'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _admin AND role::text = 'admin') THEN
    RAISE EXCEPTION 'Only administrators can delete accounts';
  END IF;
  IF _admin = _target THEN RAISE EXCEPTION 'You can''t delete your own account here. Ask another administrator.'; END IF;
  SELECT * INTO prof FROM public.profiles WHERE id = _target;
  IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _target) THEN RAISE EXCEPTION 'This account no longer exists'; END IF;
  SELECT * INTO admin_prof FROM public.profiles WHERE id = _admin;
  SELECT string_agg(role::text, ', ' ORDER BY role::text) INTO target_role FROM public.user_roles WHERE user_id = _target;
  PERFORM set_config('wellnest.trusted', 'on', true);

  -- Their partner listings (pharmacy, kitchen, coach, therapist).
  SELECT coalesce(array_agg(id), '{}') INTO listings FROM public.catalog
   WHERE kind IN ('pharmacy', 'kitchen', 'coach', 'therapist') AND data->>'ownerId' = _target::text;

  -- Open orders: those placed with their listings, and those for them as a senior. Cancel, refund what was paid.
  FOR b IN SELECT id, senior_id, data FROM public.bookings
            WHERE (data->>'partnerId' = ANY (listings) OR senior_id = _target)
              AND coalesce(data->>'status', '') NOT IN ('completed', 'cancelled', 'missed') LOOP
    UPDATE public.bookings SET data = data || jsonb_build_object('status', 'cancelled', 'cancelledBy', 'admin', 'cancelledAt', now())
     WHERE id = b.id;
    n_cancelled := n_cancelled + 1;
    WITH r AS (UPDATE public.payments SET payout = 'refund_due' WHERE booking_id = b.id AND payout IN ('due', 'route', 'disputed') RETURNING 1)
    SELECT n_refunds + count(*) INTO n_refunds FROM r;
    IF coalesce(b.data->>'subscriptionId', '') <> '' THEN
      UPDATE public.care_items SET data = data || jsonb_build_object('remaining', least((data->>'remaining')::int + 1, (data->>'sessions')::int))
       WHERE kind = 'subscription' AND id = b.data->>'subscriptionId';
    END IF;
    IF b.senior_id <> _target THEN
      PERFORM public.notify_senior_circle(b.senior_id, 'Cancelled: ' || coalesce(b.data->>'title', 'booking'),
        coalesce(b.data->>'partnerName', 'This partner') || ' is no longer on WellNest, so this booking was cancelled.'
        || CASE WHEN coalesce(b.data->>'subscriptionId', '') <> '' THEN ' Your pack credit has been returned.' ELSE ' Any amount you paid will be refunded.' END, NULL);
    END IF;
  END LOOP;

  -- Session packs with a deleted coach can't be used any more: close them and mark their payment for refund.
  IF cardinality(listings) > 0 THEN
    WITH p AS (
      UPDATE public.care_items s SET data = s.data || '{"cancelled": true}'::jsonb
       WHERE s.kind = 'subscription' AND NOT coalesce((s.data->>'cancelled')::boolean, false)
         AND coalesce(s.data->>'coachId', (SELECT pl.data->>'coachId' FROM public.catalog pl WHERE pl.kind = 'plan' AND pl.id = s.data->>'planId')) = ANY (listings)
       RETURNING s.senior_id)
    SELECT count(*) INTO n_packs FROM p;
    WITH r AS (UPDATE public.payments SET payout = 'refund_due'
                WHERE kind = 'pack' AND partner_id = ANY (listings) AND payout IN ('due', 'route') RETURNING 1)
    SELECT n_refunds + count(*) INTO n_refunds FROM r;
  END IF;

  -- Riders: their own rider record, and riders their store or kitchen added. Open deliveries move to another rider.
  SELECT coalesce(array_agg(delivery_id), '{}') INTO riders FROM public.rider_private
   WHERE owner_user = _target OR rider_user = _target OR owner_partner_id = ANY (listings);
  FOR b IN SELECT id FROM public.bookings
            WHERE data->>'deliveryId' = ANY (riders) AND coalesce(data->>'status', '') NOT IN ('completed', 'cancelled', 'missed') LOOP
    UPDATE public.bookings SET data = data - 'deliveryId' - 'deliveryName' - 'assignedAt' - 'offer' WHERE id = b.id;
    PERFORM public.dispatch_booking(b.id);
    n_moved := n_moved + 1;
  END LOOP;
  DELETE FROM public.rider_private WHERE delivery_id = ANY (riders);
  WITH d AS (DELETE FROM public.catalog WHERE kind = 'delivery' AND id = ANY (riders) RETURNING 1) SELECT count(*) INTO n_riders FROM d;

  -- Listings and what hangs off them (dishes, exercise plans, payout accounts).
  WITH d AS (DELETE FROM public.catalog WHERE (kind = 'dish' AND data->>'kitchenId' = ANY (listings))
                                           OR (kind = 'plan' AND data->>'coachId' = ANY (listings)) RETURNING 1)
  SELECT count(*) INTO n_children FROM d;
  DELETE FROM public.partner_payout_accounts WHERE partner_id = ANY (listings);
  WITH d AS (DELETE FROM public.catalog WHERE kind IN ('pharmacy', 'kitchen', 'coach', 'therapist') AND id = ANY (listings) RETURNING 1)
  SELECT count(*) INTO n_listings FROM d;

  -- SMS code records for their number.
  IF prof.phone IS NOT NULL THEN
    DELETE FROM public.otp_requests WHERE phone = prof.phone;
    DELETE FROM public.otp_codes WHERE phone = prof.phone;
  END IF;

  mask := CASE WHEN prof.phone ~ '^\d{10}$' THEN ' · +91 ' || left(prof.phone, 2) || 'xxxxx' || right(prof.phone, 3) ELSE '' END;
  summary := jsonb_build_object('cancelled_bookings', n_cancelled, 'refunds_marked', n_refunds, 'listings_removed', n_listings,
    'dishes_and_plans_removed', n_children, 'riders_removed', n_riders, 'deliveries_moved', n_moved, 'packs_closed', n_packs);
  INSERT INTO public.admin_audit (admin_id, admin_label, action, target_id, target_label, target_role, reason, details)
  VALUES (_admin, coalesce(nullif(admin_prof.name, ''), admin_prof.username, _admin::text), 'delete_user', _target,
          coalesce(nullif(prof.name, ''), prof.username, 'Unnamed') || coalesce(' (@' || prof.username || ')', '') || mask,
          target_role, nullif(left(trim(coalesce(_reason, '')), 300), ''), summary);
  RETURN summary;
END $$;

REVOKE ALL ON FUNCTION public.admin_delete_user_data(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_user_data(uuid, uuid, text) TO service_role;
