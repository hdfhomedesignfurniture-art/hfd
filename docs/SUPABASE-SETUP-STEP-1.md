# HFD Backend — Supabase Setup (Step 1)

This step adds the initial database schema and storage security policies without changing the existing storefront UI or demo authentication flow.

## Included
- `supabase/migrations/202612010001_initial_hfd_schema.sql`: profiles and customer/employee/admin roles, products, wishlist, orders, order items, AI designs, AI conversations/messages, RLS policies, and storage buckets/policies.
- `supabase/config.example.js`: safe browser-side configuration template (URL + publishable/anon key only).

## Create the Supabase project
1. Open https://supabase.com/ and sign in/create an account.
2. Create a new project named `HFD-Store`.
3. Choose a strong unique database password and save it in your password manager. Do not send it in chat.
4. Select a region close to your primary customers (for Egypt, compare available Europe regions and their latency/pricing).
5. Wait until the project is ready.
6. In the Supabase dashboard, open **SQL Editor → New query**.
7. Paste the complete contents of `supabase/migrations/202612010001_initial_hfd_schema.sql` and run it.
8. Open **Project Settings → API** (or API Keys, depending on dashboard version). Copy the Project URL and the publishable key (or legacy anon/public key). These are intended for browser use. Never copy the `service_role` or secret key into frontend code or chat.

## What to send back
Send only:
- Supabase Project URL
- Supabase publishable key / anon public key

Do not send the database password, service_role key, secret API keys, or customer data.

## Important current limitations
- This migration creates the database schema and storage policies; it does not yet switch the current localStorage demo login/cart/wishlist to Supabase.
- The current Google/Facebook controls are UI-only. OAuth requires configuring Google and Meta providers in Supabase and adding their callback URLs.
- The initial migration does not import the existing 71-item JavaScript product catalogue. Product import and frontend wiring are the next implementation step after project configuration is confirmed.
- Payments are not enabled. Do not collect card numbers/CVV in this project; connect a compliant payment gateway separately when needed.

## First administrator
After the first user registers through Supabase Auth, find that user's UUID under Authentication → Users. In SQL Editor, run:

```sql
update public.profiles
set role = 'admin'
where id = 'PASTE_FIRST_ADMIN_USER_UUID_HERE';
```

Only the project owner should perform this operation. New signups always receive the `customer` role.
