# Sign-in emails (Supabase Auth)

Supabase sends the sign-up, password-reset, sign-in-link, change-email and invitation emails itself. These five files are the 2ACE look for them,
the same as every other 2ACE email (see `layout` in `supabase/functions/_shared/email.ts`).

They are applied by hand in the Supabase Dashboard: **Authentication → Emails → Templates**. Paste each file into the matching template and use this subject:

| Template | File | Subject |
|---|---|---|
| Confirm signup | `confirmation.html` | Confirm your 2ACE account |
| Reset password | `recovery.html` | Reset your 2ACE password |
| Magic link | `magic_link.html` | Your 2ACE sign-in link |
| Change email address | `email_change.html` | Confirm your new email address |
| Invite user | `invite.html` | You have been invited to 2ACE |

The logo is `https://2ace.pl/assets/logo-mail-white.png`. Sender: Authentication → SMTP Settings should use the verified 2ace.pl domain in Resend
(sender name "2ACE"), otherwise Supabase sends from its own address.
