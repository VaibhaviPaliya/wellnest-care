-- WellNest · SMS codes sent through Fast2SMS. Run after 0013. Safe to run more than once.
--
-- Fast2SMS only delivers the text, so WellNest makes each 6-digit code itself. Only a keyed hash of the code is
-- stored (never the code), with a 10-minute expiry, at most 5 tries, and one use. Server-only: no access rules,
-- so signed-in users and visitors can't read or write it at all.

CREATE TABLE IF NOT EXISTS public.otp_codes (
  id uuid PRIMARY KEY,
  phone text NOT NULL CHECK (phone ~ '^[6-9][0-9]{9}$'),
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_codes_phone_idx ON public.otp_codes (phone, created_at);
ALTER TABLE public.otp_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otp_codes FROM anon, authenticated;

-- Old codes are useless after they expire; keep the table small.
DELETE FROM public.otp_codes WHERE created_at < now() - interval '2 days';
