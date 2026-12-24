# HFD Social Authentication — Step 3 (Frontend)

This step adds the branded social sign-in interface to the existing `login.html` and `register.html` pages.

## Included
- Google and Facebook buttons below the existing email/password forms.
- An `OR CONTINUE WITH` divider.
- Responsive HFD-styled controls with provider marks.
- Accessible button labels and keyboard focus styles.
- A transparent notice when a visitor clicks a provider button: OAuth is not active until Step 4 is implemented and provider credentials are configured.

## Important
This is the frontend stage only. No OAuth login is claimed or simulated. The existing demo email/password behavior remains unchanged in this step. Step 4 will add the Supabase client integration and secure OAuth flow; provider sign-in will remain unavailable until Supabase, Google, and Meta are configured.
