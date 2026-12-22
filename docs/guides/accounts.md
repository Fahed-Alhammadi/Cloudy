# People, sign-in and email

How people get an account, how they sign in safely, and what Cloudy sends by email. Everything here is set up in the web
app.

- [Inviting people](#inviting-people)
- [Two-factor authentication](#two-factor-authentication)
- [Passkeys](#passkeys)
- [Email](#email)

## Inviting people

There is no sign-up page: an administrator adds people. Under *Administration → Users*, **Invite someone** asks for an
email address (and, if you like, a name, a quota and groups). With email set up, Cloudy sends the person a link; without
it, you get the link to send yourself (it is also shown after sending, to copy).

The link works once and for 7 days: the person picks their own username and password and is signed in straight away.
Pending invitations are listed above the users, where you can send them again, make a new link (the old one stops
working) or withdraw them.

Invited accounts are never administrators; make someone an administrator later with *Edit…* in the user's ⋯ menu.
**New user** still creates an account with a username and password you choose.

## Two-factor authentication

Each user can turn it on under *Settings → Security → Two-factor authentication*:

1. Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password…).
2. Confirm with a code.
3. Save the 10 recovery codes shown.

From then on, the web app and the apps ask for a code after the password. A recovery code can be used once instead, if
the phone is lost.

An administrator can reset two-factor authentication for a user under *Administration → Users* (the user's ⋯ menu).
Under *Administration → Security* an administrator can require it for administrators or for everyone: those without it
are asked to set it up on the web at their next sign-in, and the apps sign in once it is set up.

## Passkeys

Users add a passkey under *Settings → Security* (confirming with their password). After that they can sign in to the
web app with *Sign in with a passkey*, or by picking the passkey from the username field's autofill. No username,
password or two-factor code is needed: the passkey itself asks for the device's PIN or biometrics.

- Passkeys need HTTPS (or `http://localhost`) and only work on the address they were created on. If your proxy does not
  forward the original `Host`, set `PUBLIC_URL` (for example `https://cloud.example.com`).
- The phone apps (Android 1.27 or newer, iPhone 1.26 or newer, server 2.7 or newer) have *Sign in with a passkey* too.
  Phones let apps use passkeys only for addresses built into the app, so the app opens your server's sign-in page in the
  system's sign-in sheet; you confirm with the passkey there and the app is signed in. This needs HTTPS and a server name
  (not an IP address).
- The password still works, unless *Require two-step verification* is on and the passkey is the account's second step
  (see the next point).
- When *Administration → Security → Require two-step verification* is on, a passkey counts as two-step sign-in, like an
  authenticator app. An account whose only second step is a passkey then signs in with the passkey, not the password
  alone.
- An administrator can remove all of a user's passkeys with *Edit…* in the user's ⋯ menu under *Administration → Users*.

## Email

Set up an SMTP server under *Administration → Email* (server, port, encryption, login, sender) and use *Save and send
test* to check it. Cloudy then:

- shows **Forgot password?** on the sign-in page (web and Android): the user enters their username or email and gets a
  one-time link, valid 60 minutes, to choose a new password. The answer never reveals whether an account exists, and
  requests are rate-limited. A reset signs the account out everywhere;
- sends invitations (see [Inviting people](#inviting-people));
- emails users when a file or folder is shared with them (each user can turn this off under *Settings → Account*);
- sends a security notice when a password is changed.

Emails go to the address in each user's profile. Leave the SMTP server empty to turn email off. The SMTP password is
stored in the database and never shown again in the web app.

Links in emails point at `PUBLIC_URL`, or, when that is not set, at the address you were using when you saved the email
settings (never at whatever address a request came in on). Set one of them, or password reset emails are not sent.
