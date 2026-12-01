# Row-level security checks

48 checks that the Cloud tables only let each person see and change what they should
(senior, linked family, unlinked family, another senior, admin, signed-out).

Run against a throwaway local PostgreSQL 16 (not the live project):

```sh
createdb wellnest_rls_test
psql -d wellnest_rls_test -f drizzle/tests/supabase_stub.sql      # minimal Supabase auth + roles
psql -d wellnest_rls_test -f drizzle/migrations/0000_profiles_and_roles.sql
psql -d wellnest_rls_test -f drizzle/migrations/0001_care_data_in_cloud.sql
psql -d wellnest_rls_test -f drizzle/migrations/0003_partners_and_pincodes.sql
psql -d wellnest_rls_test -f drizzle/migrations/0004_riders_dispatch_tracking.sql
psql -d wellnest_rls_test -f drizzle/migrations/0005_phone_verification.sql
psql -d wellnest_rls_test -f drizzle/migrations/0006_coach_plans.sql
PGDATABASE=wellnest_rls_test node drizzle/tests/rls.test.mjs
PGDATABASE=wellnest_rls_test node drizzle/tests/partners.test.mjs   # 34 partner + pincode checks
PGDATABASE=wellnest_rls_test node drizzle/tests/riders.test.mjs     # 67 rider, Aadhaar, dispatch + tracking checks
PGDATABASE=wellnest_rls_test node drizzle/tests/phone.test.mjs      # 7 verified-mobile + secrets checks (after 0005)
```

Batch suites (run after their migration): plans.test.mjs (0006), reviews.test.mjs (0007), packs.test.mjs (0008), therapists.test.mjs (0009), alerts.test.mjs (0010), revenue.test.mjs (0011), missed.test.mjs (0012), security.test.mjs (0013), round2.test.mjs (0015). Older suites use _prep.mjs so they also pass once 0011 is installed
