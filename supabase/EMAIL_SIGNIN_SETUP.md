# Email-link sign-in setup

1. Apply migrations 001–009 in order (only run unapplied migrations). For this change, run 202611180009_email_roster.sql. Then run the entire supabase/tests/email_roster.sql separately. Tests roll back their fixtures.
2. In Supabase Authentication settings, ensure the Email provider and new user signups are enabled. Verification still does not grant app membership.
3. Keep Supabase's default **Confirm signup** and **Magic Link** email templates. The app now uses their confirmation/sign-in links, not numeric code entry. No template customization is required.
4. Set Site URL to `http://localhost:4317/` and add that exact URL to the redirect allow list under Authentication → URL Configuration. This was saved in the current project dashboard. Add the deployed app's exact origin before production. Supabase's default sender has recipient/rate restrictions; custom SMTP may still be needed for the full roster. Switching to links does not remove those restrictions.
5. Add approved emails with trusted SQL, after obtaining the actual roster:

```sql
insert into house_private.email_roster(email)
values ('approved-person@gatech.edu')
on conflict(email) do nothing;
```

Replace the example before running it. The roster accepts exact lowercase @gatech.edu addresses only; aliases must match the email used at verification. Do not put real membership rosters in the public GitHub repo. No roster has been imported automatically.

6. Restart `npm run dev` or rebuild the frontend, request a link, open it in the intended browser profile, and check the assigned role. Test an approved new user, an unapproved verified user, an expired/invalid link, and the existing admin password option. Live delivery and SQL tests have not been run automatically.

The claim RPC reads auth.users.email and email_confirmed_at using auth.uid(), never a supplied email or editable metadata. Roster matches create member roles only. Existing manually assigned memberships/admin roles remain intact. An email can be claimed by one user ID. Clients cannot list or modify the roster.

Removing a roster email alone does not revoke an already-linked house_members row: revoke access explicitly by deleting that membership row too. Email changes do not automatically transfer membership; revoke/reapprove the account as needed. Full roster import/revocation administration is a later feature.

## Temporary member test account

Migration `202611220010_test_member_email.sql` allows and approves exactly `vaishnavidc8@gmail.com`; the frontend validator has the same exact-address exception. Apply 009, then 010, then correction migration 011. Migration 010 contains the original typo; 011 removes it and approves the corrected address. Run `supabase/tests/test_member_email.sql` separately to verify other Gmail/lookalike addresses are blocked by the roster constraint. The normal email-code verification and member-only claim process are unchanged. SMTP delivery configuration still applies. This exception does not grant admin permissions and does not broaden access to all Gmail accounts.

Before launch, remove the frontend exception and remove this test account's roster entry AND its linked house_members entry via a reviewed cleanup migration, then restore the GT-only constraint. Removing just the roster entry does not revoke an already-linked member.

## Link flow

The official Supabase client processes the returned Auth session in the URL. The app then verifies identity with Auth and claims membership from the roster. Signup and subsequent sign-in share the same email form. Link expiry/rate-limit errors should prompt a fresh request. Use the newest email, and open it in the browser profile intended for that account; do not open a member link in the admin profile unless you intend to switch that profile's account. Never share or commit the link URL. Link delivery and clicking through to the correct member role still require manual testing.

## Current flow: password signup and sign-in

This section supersedes the earlier passwordless email-link instructions. New accounts use Create account with email/password confirmation, then confirm their email using the default Supabase confirmation email. Subsequent sign-ins use email/password without sending another email. Keep Confirm email enabled in the Email provider settings. Existing passwordless accounts use Set / reset password to receive a recovery link and privately choose a password. We do not set passwords through SQL or source code.

Apply migration 012 after 009–011 to explicitly approve the verified Auth account vchakka3@gatech.edu as admin. The claim RPC derives that email from auth.users, not form input or metadata. Other new accounts still require roster approval and receive member roles only. Existing manually assigned memberships are preserved. No user password is stored in application tables or local storage by app code.

Confirmation and reset emails still count against Supabase sending limits. Test new signup, mismatched passwords, confirmation, later password sign-in, recovery for the Gmail test account, and rejected unapproved membership. The local build/unit tests do not establish successful email delivery or applied SQL permissions.

## Signup profile

Apply `202612020016_signup_profiles.sql` before deploying the signup form. The Auth insert trigger saves signup details in `house_private.signup_profiles` and removes the submitted profile from Auth metadata. Run a new signup with a GT username address, verify its private profile row, and confirm that the confirmation link and roster check still work.
