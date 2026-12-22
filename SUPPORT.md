# Getting help

Cloudy is made by one person. A question with the right details gets a good answer much sooner.

## Look here first

| What you see | Try this |
| --- | --- |
| You do not know the admin password after the first start | `docker logs cloudy \| grep "admin password"` shows the one Cloudy made. It is only used on the first start; later, change it under *Settings → Security*. |
| The container stops at start with "not writable" | The files folder must belong to `PUID:PGID` from `.env`. The log names the uid:gid; `sudo chown` the folder to it. See [Installing](docs/guides/install.md#storing-files-on-nfs-or-another-disk). |
| An app cannot reach the server | Open the same address in the phone's or computer's browser. From outside your home network the server needs HTTPS through a [reverse proxy](docs/guides/install.md#behind-a-reverse-proxy-https). |
| Uploads stop at 1 MB or 8 MB behind nginx | The proxy limits the request size. Set `client_max_body_size 0;` and `proxy_request_buffering off;` ([example](docs/guides/install.md#behind-a-reverse-proxy-https)). |
| Lists do not update by themselves behind a proxy | The proxy holds back the live updates. Turn its buffering off (`proxy_buffering off;` in nginx). |
| *Sign in with a passkey* does not work | Passkeys need HTTPS, a server name (not an IP address) and server 2.7 or newer. Add the passkey on the web first (*Settings → Security*). |
| Password reset emails do not arrive | Set up email under *Administration → Email* and use *Save and send test*. Links need `PUBLIC_URL`, or save the email settings from the address people use. |
| Opening a Word or Excel file shows an error | Previews need LibreOffice, which is inside the Docker image. A server run without Docker has none unless you install it. |
| Windows says "Unknown publisher" when installing the desktop app | The installer is not code-signed yet. Choose *More info*, then *Run anyway*. |
| A file in the sync folder has a red badge | The server refused it, often because of the name (a space at the end, or a name used twice). The desktop app's *Activity* page says why. |

The [documentation](docs/README.md) has the rest, and the [support page](https://fahed-alhammadi.github.io/Cloudy/support.html)
covers signing in, updating and deleting your account.

## Ask

- **A question or a problem:** [open an issue](https://github.com/Fahed-Alhammadi/Cloudy/issues/new/choose). Look through
  the [existing ones](https://github.com/Fahed-Alhammadi/Cloudy/issues?q=is%3Aissue) first, also the closed ones. Say
  which app and version you use (shown in the app's *About* screen) and what you expected to happen.
- **A security problem:** [report it privately](https://github.com/Fahed-Alhammadi/Cloudy/security/advisories/new).

Please leave out passwords, tokens, server addresses and personal files.

Only the newest version of each part is supported: the [server image](CHANGELOG.md), the
[desktop app](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest) and the store versions of the phone apps. If
yours is older, update first: the problem may be gone.
