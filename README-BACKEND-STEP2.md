# HFD Backend — Step 2

Supabase browser configuration has been populated in `supabase/config.js` using the project's URL and publishable key supplied by the project owner.

Next required action: apply `supabase/migrations/202612010001_initial_hfd_schema.sql` in the Supabase Dashboard SQL Editor. Follow `docs/SUPABASE-SETUP-STEP-2.md`.

The existing storefront UI and demo login behavior remain unchanged in this step. Real Supabase Auth wiring follows only after the schema and RLS policies are confirmed active.
