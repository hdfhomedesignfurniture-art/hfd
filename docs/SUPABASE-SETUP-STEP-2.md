# HFD Supabase Setup — Step 2

The HFD Supabase project URL and browser-safe publishable key have been added to `supabase/config.js`.

## Important
- The publishable key is intended for browser use. Never put a Supabase secret key, legacy `service_role` key, database password, or OpenAI API key in this file.
- Do not enable real customer sign-up or expose customer data until the SQL migration has been applied and RLS policies have been verified.
- This step does not claim that the live Supabase database has been created or modified. The project owner must apply the migration in the Supabase SQL Editor.

## Apply the database schema
1. Open the Supabase dashboard for project `hcvlcrfunwcifcxhclvn`.
2. Open **SQL Editor** and choose **New query**.
3. Open `supabase/migrations/202612010001_initial_hfd_schema.sql` from this project.
4. Copy the entire SQL file into the SQL Editor and run it.
5. Confirm the query completes successfully. If Supabase reports an error, stop and share the exact error text (hide any secrets); do not repeatedly run modified SQL blindly.
6. In **Table Editor**, verify that these tables exist: `profiles`, `products`, `wishlist_items`, `orders`, `order_items`, `ai_designs`, `ai_conversations`, and `ai_messages`.
7. In **Storage**, verify that buckets `hfd-ai-private` and `hfd-product-media` exist.

## After the migration
Reply that the migration completed, or share a screenshot of the success message and Table Editor. Then the next implementation step is to wire the existing login/register UI to Supabase Auth, test account creation and sign-in, and configure OAuth providers separately.
