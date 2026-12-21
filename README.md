<p align="center"><img src="Website/logo.svg" alt="" width="88"></p>

<h1 align="center">Cloudy</h1>

<p align="center">A cloud you host yourself.<br>Your files and photos on your own server, with apps for your phone and your computer.</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/github/package-json/v/Fahed-Alhammadi/Cloudy?filename=server%2Fpackage.json&label=server&color=0A55C4" alt="Server version"></a>
  <a href="https://github.com/Fahed-Alhammadi/Cloudy/releases/latest"><img src="https://img.shields.io/github/v/release/Fahed-Alhammadi/Cloudy?label=desktop&color=0A55C4" alt="Latest desktop app release"></a>
  <a href="https://testflight.apple.com/join/X1M6sYZm"><img src="https://img.shields.io/badge/TestFlight-iPhone%20beta-0A55C4" alt="Join the iPhone beta on TestFlight"></a>
  <a href="https://github.com/Fahed-Alhammadi/Cloudy/actions/workflows/server.yml"><img src="https://github.com/Fahed-Alhammadi/Cloudy/actions/workflows/server.yml/badge.svg?branch=main" alt="Server tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-062B66" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://play.google.com/store/apps/details?id=io.cloudy.app&hl=en"><img src="Website/assets/google-play-badge.png" alt="Get it on Google Play" height="80"></a>
</p>

<p align="center">iPhone: <a href="https://testflight.apple.com/join/X1M6sYZm">join the beta on TestFlight</a> (install Apple's TestFlight app first).</p>

<p align="center">
  <a href="https://fahed-alhammadi.github.io/Cloudy/">Website</a> ·
  <a href="#install">Install</a> ·
  <a href="CHANGELOG.md">What's new</a> ·
  <a href="Website/ARCHITECTURE.md">How it works</a> ·
  <a href="https://fahed-alhammadi.github.io/Cloudy/support.html">Support</a>
</p>

<p align="center"><img src="Website/screenshots/overview.png" alt="The Cloudy desktop app, the Android app and the iPhone app showing the same files." width="860"></p>

## Why Cloudy

- **Your server, your data.** One container with the database, the web app and office previews inside. Your files
  never pass through anyone else's servers.
- **Every device.** Web app, Android, iPhone, and a sync app for Mac, Windows and Linux. Changes show up everywhere
  within seconds.
- **Everything for your files.** Photo backup, offline files, document scanning, previews and sharing links, in one
  place.
- **No ads, no analytics, no tracking.** Free and open source under the MIT License.

## Apps

| App | What it does | Get it |
|---|---|---|
| Web | Files, sharing, administration | Built into every server |
| Android (phones and tablets) | Home, Files, Photos, Shared and More; whole-folder upload, transfers, offline files, camera backup, document scanner | <a href="https://play.google.com/store/apps/details?id=io.cloudy.app&hl=en"><img src="Website/assets/google-play-badge.png" alt="Get it on Google Play" height="54"></a> |
| iPhone | Home, Files, Photos, Shared and More; file viewer, transfers, offline files, camera backup, Cloudy in Apple's Files app, "Share to Cloudy" from any app (files and whole folders), document scanner, Face ID lock | Beta: [join on TestFlight](https://testflight.apple.com/join/X1M6sYZm) (App Store soon) |
| Mac, Windows, Linux | Keeps a folder on your computer in sync with your files | [Releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest) |

### Android app

<p align="center">
  <img src="Website/screenshots/android/framed/01-home.jpg" alt="Home: recent files, favorites and backup at a glance" width="190">
  <img src="Website/screenshots/android/framed/04-backup.jpg" alt="Automatic camera backup" width="190">
  <img src="Website/screenshots/android/framed/05-sharing.jpg" alt="Sharing with people or a link" width="190">
  <img src="Website/screenshots/android/framed/07-preview.jpg" alt="Preview and edit files" width="190">
</p>

<p align="center"><a href="https://play.google.com/store/apps/details?id=io.cloudy.app&hl=en"><img src="Website/assets/google-play-badge.png" alt="Get it on Google Play" height="70"></a></p>

Install Cloudy from [Google Play](https://play.google.com/store/apps/details?id=io.cloudy.app&hl=en), then sign in
with your server's address, your username and your password, or with a passkey (see [Passkeys](#passkeys)). It runs on Android 8 or newer, on phones and tablets.

### Desktop app

One app for every computer, built with Tauri on one sync engine written in Rust, so syncing works the same everywhere:

| | Built with | Download | Needs |
|---|---|---|---|
| Mac | Tauri | `.dmg`, one for Intel and Apple silicon, signed and notarized by Apple | macOS 14 Sonoma or later |
| Windows | Tauri | `.exe` installer | 64-bit Windows 10 or 11 |
| Linux | Tauri | `.AppImage` or `.deb`, for x64 and ARM64 | a desktop with a system tray |

Get it from the [releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest). The download is about
15 MB on a Mac and 6 MB on Windows. Cloudy lives in the menu bar (Mac) or the system tray (Windows, Linux) and opens a
window for the overview, folders, transfers, activity, conflicts and settings. It updates itself (see
[Updates](#updates)). The Windows installer isn't code-signed yet: Windows may show "Unknown publisher" the first time;
choose "More info" → "Run anyway". If the computer has no Microsoft Edge WebView2 yet, the installer downloads it
from Microsoft.

**Coming from 3.0 on a Mac?** Version 3.1 replaced the Mac app (SwiftUI) with the same Tauri app Windows and Linux
use. A Mac on 3.0.x doesn't update itself to it: quit Cloudy, delete it, and install the newest `.dmg`. Your sign-in,
settings and sync folder stay, and the new app picks them up.

**Coming from version 2.x?** Versions up to 2.2 can't update themselves to 3.0: quit Cloudy, delete it, install 3.0
and sign in again. Your sync folder (`~/Cloudy/<username>`) is kept: the first sync compares the files and downloads
nothing twice.

<p align="center">
  <img src="Website/screenshots/desktop/desktop.png" alt="The Cloudy desktop app's Overview: sync status, synced files, local size, the server, and the synced folders" height="300">
  <img src="Website/screenshots/desktop/settings.png" alt="Settings in the Cloudy desktop app: upload and download speed limits, and ignore rules" height="300">
</p>

More about each app: [Android](android/README.md) · [iPhone](ios/README.md) · [Desktop](desktop/README.md).

## Features

- **Files:** a list or a grid with thumbnails of photos (HEIC too) and PDFs, sorted by name, date or size.
  Drag files or whole folders from your computer onto the page or onto a folder: a strip at the top names where
  they go. Resumable uploads, previews for images, video, audio and PDF, a text editor, versions, trash, favorites,
  recent files (the ones you open, add or change; take one off Recent or clear it, the files stay where they are), search (accents ignored, folders shared with you included), and download a folder or several items
  as one ZIP.
- **Sharing:** with users or groups, read-only or editable; public links with a password, an expiry date, and
  optional upload into the shared folder.
- **Desktop sync:** pick which folders to sync; changes go up and down within seconds; renames and moves aren't
  transferred again; edits in two places keep both copies; deletions go to the trash. Several accounts at once, each
  in its own folder (`~/Cloudy/<username>`). Badges in Finder, File Explorer and Linux file managers (GNOME Files,
  Nemo, Caja, Dolphin) show what is synced, still syncing or could not be synced. A window shows the overview,
  transfers (cancel, retry), activity (clear it or remove one entry; your files stay) and conflicts (keep both, this computer's or the server's), lets you turn
  subfolders off one by one, limit upload and download speed and add your own ignore rules. It runs in the menu bar
  (status and recent files) or the system tray (on Windows a small panel above the tray icon).
- **Phone apps:** five tabs: Home (camera backup, transfers and the server at a glance, recent files, including the ones you
  open, and favorites; "Remove from Recent" or "Clear Recent" never touches the files, server 2.13+), Files, Photos (every picture by date, server 2.6+), Shared (with you, by you, links) and More. Browse,
  preview and share files, send them to other apps and receive files from any app's share sheet ("Share to Cloudy"),
  upload whole folders with everything inside them (Android: + › Upload folder; iPhone: share a folder to Cloudy, for
  example from the Files app; a name that is already taken becomes "Name (2)"),
  scan documents to PDF, text editing, a Transfers screen, light or dark, app lock, offline files and automatic
  photo backup (on the iPhone, photos upload while Cloudy is closed from iOS 27; before that, when you open it). On
  the iPhone, Cloudy also appears in Apple's Files app. Sign in with a password or a passkey (server 2.7+).
- **Live updates:** file lists in the browser, the phone apps and the desktop app update by themselves when files
  change anywhere (another device, a share).
- **Office documents:** Word, Excel, PowerPoint and OpenDocument files can be viewed (read-only) in the browser
  and the apps. The built-in LibreOffice turns them into PDF, inside the same container.
- **Security:** passkey sign-in, two-factor authentication (authenticator-app codes + recovery codes), an app
  password per device that you can revoke, and brute-force protection.
- **Email:** password reset by email, invitations, share notifications and security notices through your SMTP
  server.
- **People:** invite people by email or link (they choose their own username and password), profile pictures,
  groups.
- **Web app:** a Home page with your folders, recent files and favorites; Photos, every picture and video by the
  date it was taken; light, dark or system appearance; an uploads panel you can pause, resume and retry from.
- **Administration** (administrators only, in the left sidebar): an overview of the server's health, users and
  invitations, groups, storage, every public link, signed-in devices, security events (with a CSV export), email,
  background jobs, logs, updates and settings. Administrators can turn public links off, require a password or an
  expiry date on links, and require two-step verification.

## Install

You need Docker with the Compose plugin, on a 64-bit Intel/AMD or ARM machine (the image is built for `linux/amd64`
and `linux/arm64`; it is about 1.3 GB, mostly LibreOffice for the document previews). Three steps:

```sh
# 1. Get the two files
mkdir cloudy && cd cloudy
curl -fsSLO https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/.env.example

# 2. Choose the admin password
nano .env

# 3. Start
docker compose up -d
```

Open http://localhost:8080 (or `http://<server-ip>:8080`) and sign in with `CLOUDY_ADMIN_USERNAME` and
`CLOUDY_ADMIN_PASSWORD` from `.env`.

The two files are all you edit:

- **[`.env`](.env.example)**: who Cloudy runs as (`PUID`/`PGID`, the owner of the files it writes) and the first
  administrator. The optional settings below them are commented out, one line each.
- **[`docker-compose.yml`](docker-compose.yml)**: the port, and where your files and the database live. The
  lines you might change have a comment. By default both are Docker volumes; a host folder works too, e.g.
  `/mnt/cloudy:/data`.

Days in the trash, versions kept per file and how long a sign-in lasts are under *Administration → Settings* in
the web app, and apply at once.

The admin account is created on the first start only; change its password later under *Settings → Security*.
*Administration* is in the left sidebar (administrators only). If you leave
`CLOUDY_ADMIN_PASSWORD` empty or keep the example, a random password is generated on first start. Read it with
`docker logs cloudy | grep "admin password"`.

The container starts as root only to give its folders to `PUID:PGID`. It then runs everything as that user with
no capabilities left (`cap_drop: [ALL]`, `no-new-privileges`). Changing `PUID` later on an existing install needs one
manual step; the log names the command.

**Just trying it out?** One command, no files needed:

```sh
docker run -d --name cloudy -p 8080:8080 \
  -v cloudy-data:/data -v cloudy-db:/var/lib/cloudy/db \
  ghcr.io/fahed-alhammadi/cloudy:latest
docker logs cloudy | grep "admin password"
```

The image contains Cloudy and its own PostgreSQL 17. The database is reachable only inside the container
(no network port, no password to manage). Set `DATABASE_URL` to use an external PostgreSQL instead.

**Build from source instead** (development or your own changes), from a clone of this repository:

```sh
cp .env.example .env    # then set the admin password
docker compose -f deploy/docker-compose.yml up -d --build
```

Both compose files use the same project name and volumes, so switching between them keeps your data.

## Production

Cloudy serves plain HTTP on port 8080. Put it behind your reverse proxy for TLS, and set `TRUST_PROXY` in `.env`
to the proxy's address or range, e.g. `TRUST_PROXY=172.16.0.0/12` for a proxy in another container or on the
Docker host. Use the narrowest range that holds your proxy. Cloudy then reads the visitor's address and HTTPS from the
forwarded headers, but only on connections from those addresses. `TRUST_PROXY=true` (the old setting) believes those
headers from any client, so use it only when nothing but the proxy can reach the port. Either way, don't publish the
port to the internet. The proxy must:
- forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`;
- allow unlimited request bodies and long timeouts (uploads arrive in 8 MB chunks; downloads stream);

If the proxy runs on the same host, publish the port only there: `"127.0.0.1:8080:8080"` in `docker-compose.yml`.

Example nginx location:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    client_max_body_size 0;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

Caddy needs no more than this (it forwards the three headers, streams uploads and downloads and has no size
limit by default):

```caddy
cloud.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Traefik, as labels on the `cloudy` service (the entry point and certificate resolver names are your own):

```yaml
    labels:
      - traefik.enable=true
      - traefik.http.routers.cloudy.rule=Host(`cloud.example.com`)
      - traefik.http.routers.cloudy.entrypoints=websecure
      - traefik.http.routers.cloudy.tls.certresolver=letsencrypt
      - traefik.http.services.cloudy.loadbalancer.server.port=8080
```

With any of them, `TRUST_PROXY` is the address Cloudy sees the proxy come from: for a proxy on the Docker host or in
another container that is the Docker network (for example `TRUST_PROXY=172.16.0.0/12`).

### Backup, restore and going back a version

**Back up** the database (the `db-data` volume, or your folder) and your files (`app-data`) together. For a
consistent database dump
while Cloudy runs:

```sh
docker exec -u node cloudy pg_dump -h /run/cloudy -U cloudy cloudy > cloudy.sql
```

(Use your `PUID` instead of `node` if you changed it, e.g. `-u 1001`.) Take the dump first and copy the files
right after it, at a quiet time: a file uploaded in between is then in the copy but not in the dump, which only
costs disk space. The other order leaves the database pointing at files the copy does not have. (Something deleted
for good in between, such as an emptied trash, is missing from the copy either way; for a copy that matches exactly,
stop Cloudy first.)

**Restore** the files into the `app-data` volume (or your folder), start Cloudy, then replace its database with
the dump and restart:

```sh
docker compose up -d
docker exec -u node cloudy psql -h /run/cloudy -U cloudy -d postgres -c 'DROP DATABASE cloudy WITH (FORCE)' -c 'CREATE DATABASE cloudy'
docker exec -i -u node cloudy psql -h /run/cloudy -U cloudy -d cloudy -1 -q -o /dev/null < cloudy.sql
docker compose restart
```

If you copied both volumes while Cloudy was stopped instead, put both back and start it: nothing else is needed.

Once a day Cloudy moves stored files that its database does not know into `leftover/` in the files volume and deletes
them 30 days later (they are what a crash can leave behind). After restoring an older dump, the files uploaded since
then are such files: if you then want a newer dump after all, move them back from `leftover/` into `blobs/<first
two characters of the name>/` before loading it.

**Going back a version.** The database only moves forward: a newer server may add to it, and an older one is not
tested against that. To go back, set the version in `docker-compose.yml`
(`image: ghcr.io/fahed-alhammadi/cloudy:2.8.0` instead of `:latest`) and restore the backup you made before the
update. That is the reason to take one before every update.

### Storing files on NFS or another disk

Your files live wherever the `/data` line in `docker-compose.yml` points. That folder holds uploads in
progress, versions and trash too, so everything moves together. To use an NFS share:

1. Mount the share on the host, e.g. `/mnt/cloudy` (add it to `/etc/fstab` so it mounts before Docker
   starts).
2. Make it writable by the user Cloudy runs as: `sudo chown 1000:1000 /mnt/cloudy`, or set `PUID`/`PGID` in
   `.env` to the NFS export's owner.
3. In `docker-compose.yml`, change the files line to `- /mnt/cloudy:/data`. Keep the database line on a local
   disk; databases on NFS risk corruption.
4. Run `docker compose up -d`.

If the folder isn't writable, the app refuses to start and logs exactly which uid:gid needs access.
Moving an existing install: stop the stack, copy the contents of the old storage (for the default volume:
`docker run --rm -v cloudy_app-data:/from -v /mnt/cloudy:/to alpine cp -a /from/. /to/`), change the line,
and start again.

### Moving to the short compose and .env files (server 1.17)

Older `docker-compose.yml` and `.env` files keep working, so this is optional. Switch in the **same folder**: the
project name and volume names are unchanged, so Cloudy finds your data. Keep the old files to copy from:

```sh
mv docker-compose.yml docker-compose.yml.old && mv .env .env.old
curl -fsSLO https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/.env.example
```

Then carry over what you had changed, in either old file:

| Old setting | New place |
|---|---|
| `APP_PORT=9000`, `APP_BIND=127.0.0.1` | ports line in `docker-compose.yml`: `"127.0.0.1:9000:8080"` |
| `DATA_PATH=/mnt/cloudy` | files line in `docker-compose.yml`: `/mnt/cloudy:/data` |
| `DB_PATH=/srv/cloudy-db` | database line in `docker-compose.yml`: `/srv/cloudy-db:/var/lib/cloudy/db` |
| `APP_USER=1000:1000` | `PUID=1000` and `PGID=1000` in `.env` |
| `ADMIN_USER`, `ADMIN_PASSWORD` | `CLOUDY_ADMIN_USERNAME`, `CLOUDY_ADMIN_PASSWORD` in `.env` (used on the first start only) |
| `TRUST_PROXY`, `PUBLIC_URL`, `DATABASE_URL` | same names in `.env` |
| `TRASH_RETENTION_DAYS`, `MAX_VERSIONS`, `SESSION_DAYS` | *Administration → Settings* (server 1.17 copies your values there on its first start) |

Then run `docker compose up -d`. If `.env` still sets a custom `DATA_PATH` or `DB_PATH`, Cloudy stops with a
message instead of starting on empty storage.

## Updates

**Server.** `docker-compose.yml` runs `ghcr.io/fahed-alhammadi/cloudy:latest`. To update to the newest
release, run this in the folder with your `docker-compose.yml`:

```sh
docker compose pull && docker compose up -d
```

The database schema migrates itself at startup. Your data stays in the volumes. What changed in each server
version, and anything you need to do before updating, is in [CHANGELOG.md](CHANGELOG.md). *Administration → Updates*
says when a newer version is out: the server reads this project's public change log from GitHub once a day (no
account or file information is sent; switch it off under *Administration → Settings*). It never updates itself.

**Apps.** Android and iPhone update through Google Play and the App Store ([TestFlight](https://testflight.apple.com/join/X1M6sYZm) for the beta). The desktop app
checks GitHub once a day for a new version and downloads it in the background; choose *Restart to update* in the menu
(*Settings → Check for updates* checks right away; the switch below it turns the daily check off). Every update is
checked before it is installed: each package must carry Cloudy's Ed25519 signature (Tauri's updater), and the Mac app
is also signed with Cloudy's Apple Developer ID and notarized. A changed or swapped download is refused. The app reads
a fixed file from the newest GitHub release, never GitHub's API.

## Two-factor authentication

Each user can turn it on under *Settings → Security → Two-factor authentication*:
1. Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password…).
2. Confirm with a code.
3. Save the 10 recovery codes shown.

From then on, the web app and the apps ask for a code after the password. A recovery code can be used
once instead, if the phone is lost.

An administrator can reset 2FA for a user under *Administration → Users* (the user's ⋯ menu). Under
*Administration → Security* an administrator can require it for administrators or for everyone: those without it
are asked to set it up on the web at their next sign-in, and the apps sign in once it is set up.

## Office documents

Opening a `.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`, `.rtf` (or older `.doc`/`.xls`/`.ppt`) file shows a
read-only preview in the browser and in the apps. The built-in LibreOffice converts the document to PDF the
first time it's opened (usually a second or two) and keeps the result until the file changes. To change a
document, download it and upload the new version — Cloudy keeps the old one under *Versions*.

Text files (`.txt`, `.md`, `.csv`, …) can be edited directly in the browser and the phone apps.

## Email

Set up an SMTP server under *Administration → Email* (server, port, encryption, login, sender) and use
*Save and send test* to check it. Cloudy then:
- shows **Forgot password?** on the login page (web and Android): the user enters their username or email and
  gets a one-time link, valid 60 minutes, to choose a new password. The answer never reveals whether an account
  exists, and requests are rate-limited. A reset signs the account out everywhere;
- sends invitations (see [Inviting people](#inviting-people));
- emails users when a file or folder is shared with them (each user can turn this off under *Settings → Account*);
- sends a security notice when a password is changed.

Emails go to the address in each user's profile. Leave the SMTP server empty to turn email off. The SMTP password
is stored in the database and never shown again in the web UI.

Links in emails point at `PUBLIC_URL`, or, when that isn't set, at the address you were using when you saved the
email settings (never at whatever address a request came in on). Set one of them, or password reset emails are
not sent.

## Inviting people

Under *Administration → Users*, **Invite someone** asks for an email address (and, optionally, a name, a quota and
groups). With email set up, Cloudy sends the person a link; without it, you get the link to send yourself (it is
also shown after sending, to copy). The link works once and for 7 days: the person picks their own username and
password and is signed in straight away. Pending invitations are listed above the users, where you can send them
again, make a new link (the old one stops working) or withdraw them.

Invited accounts are never administrators; make someone an administrator later with *Edit…* in the user's ⋯ menu. **New user**
still creates an account with a username and password you choose.

## Passkeys

Users add a passkey under *Settings → Security* (confirming with their password). After that they can sign in to
the web app with *Sign in with a passkey*, or by picking the passkey from the username field's autofill. No
username, password or two-factor code is needed: the passkey itself requires the device's PIN or biometrics.

- Passkeys need HTTPS (or `http://localhost`) and only work on the address they were created on. If your
  proxy doesn't forward the original `Host`, set `PUBLIC_URL` (e.g. `https://cloud.example.com`).
- The phone apps (Android 1.27+, iPhone 1.26+, server 2.7+) have *Sign in with a passkey* too. Phones let apps use
  passkeys only for addresses built into the app, so the app opens your server's sign-in page in the system's
  sign-in sheet; you confirm with the passkey there and the app is signed in. This needs HTTPS and a server name (not
  an IP address).
- The password still works, unless *Require two-step verification* is on and the passkey is the account's second
  step (see below).
- When *Administration → Security → Require two-step verification* is on, a passkey counts as two-step sign-in, like
  an authenticator app. An account whose only second step is a passkey then signs in with the passkey, not the
  password alone.
- An administrator can remove all of a user's passkeys with *Edit…* in the user's ⋯ menu under *Administration → Users*.

## Configuration

| Setting | Where | Default | Purpose |
|---|---|---|---|
| `PUID` / `PGID` | `.env` | `1000` / `1000` | User and group Cloudy runs as (owner of the files it writes) |
| `CLOUDY_ADMIN_USERNAME` / `CLOUDY_ADMIN_PASSWORD` | `.env` | `admin` / generated | First administrator, created on the first start |
| `TRUST_PROXY` | `.env` | off | Your reverse proxy's addresses or CIDR ranges; enables real client IPs and HTTPS-only cookies (`true` believes any client) |
| `PUBLIC_URL` | `.env` | from each request | Address people open Cloudy at; passkeys and links in emails use it |
| `DATABASE_URL` | `.env` | built-in | External PostgreSQL instead of the built-in one |
| Port | `docker-compose.yml` | `8080` | `"127.0.0.1:8080:8080"` behind a reverse proxy on the same host |
| Files | `docker-compose.yml` | `app-data` volume | A host folder works too, e.g. `/mnt/cloudy:/data` (NFS is fine) |
| Database | `docker-compose.yml` | `db-data` volume | Keep it on a local disk |
| Days in the trash, versions per file, sign-in length | *Administration → Settings* | `30` / `20` / `14` | Applied at once, no restart |

Names from older `.env` files still work; see [Moving to the short compose and .env files](#moving-to-the-short-compose-and-env-files-server-117).

**Docker secrets.** `CLOUDY_ADMIN_USERNAME`, `CLOUDY_ADMIN_PASSWORD` and `DATABASE_URL` can also be read from a
file: add `_FILE` to the name and give the file's path (server 2.4+). The file must be readable by `PUID:PGID` (or
by everyone); a final line break is ignored. Setting both forms of one name, or a file Cloudy can't read, stops the
container with a message saying which.

```yaml
services:
  cloudy:
    # ... as in docker-compose.yml, plus:
    environment:
      CLOUDY_ADMIN_PASSWORD_FILE: /run/secrets/cloudy_admin_password
    secrets: [cloudy_admin_password]
secrets:
  cloudy_admin_password:
    file: ./secrets/admin_password.txt
```

## Development

| Task | Command |
|---|---|
| Type-check the server | `cd server && npm install && npm run typecheck` |
| Server unit tests | `cd server && npm test` (fails when it finds no tests) |
| End-to-end tests (stack running) | `python3 tests/e2e.py http://localhost:8080 admin '<admin password>'` |
| Container smoke test (PUID, capabilities, restart, stop) | `tests/docker_smoke.sh cloudy:local` |
| Android debug build | `cd android && ./gradlew assembleDebug` (JDK 17+, Android SDK 37) |
| iOS simulator build | `ios/build.sh` (Xcode 27, `brew install xcodegen`) |
| Desktop app | `cd desktop && cargo run -p cloudy-desktop`; the Mac app with its Finder extension: `desktop/app/macos/build.sh` (tests and packages: [desktop/README.md](desktop/README.md)) |

**Running the server without Docker** (for development; the Docker image is the supported way to run it). You
need Node.js 26 or later and PostgreSQL 17, then:

```sh
cd server && npm ci
PORT=8080 DATA_DIR=/path/to/data DATABASE_URL=postgres://user:password@localhost:5432/cloudy \
  CLOUDY_ADMIN_USERNAME=admin CLOUDY_ADMIN_PASSWORD='<a long password>' node src/server.ts
```

What the image adds, and what you miss without it:

- **Office previews** need LibreOffice (`soffice` on the `PATH`, or set `SOFFICE_PATH`). Without it, opening a Word, Excel or PowerPoint
  file shows an error instead of a preview.
- **Thumbnails** need libvips (`/usr/bin/vipsthumbnail`, or set `VIPSTHUMBNAIL_PATH`). Without it, the apps show file icons or the full pictures.
- **Windows:** creating symlinks needs Developer Mode or an administrator account. Cloudy falls back to a hard link
  or a copy, so previews still work. Some desktop sync tests need symlinks and are skipped without them.

See [Website/ARCHITECTURE.md](Website/ARCHITECTURE.md) for how Cloudy works inside.

## Project layout

```
server/              server (Node.js/TypeScript) + HTML5 web app (server/public) → Docker image (CHANGELOG.md)
android/             native Android app (Kotlin, Jetpack Compose) → Google Play
ios/                 native iPhone app (Swift, SwiftUI) → App Store
desktop/             desktop sync app (Rust core, Tauri on Mac, Windows and Linux) → GitHub releases
deploy/              docker-compose.yml that builds the image from source
Website/             website (screenshots), privacy policy, architecture notes
tests/               end-to-end API tests, container smoke test, web app checks
scripts/             versions and release helpers
.github/workflows/   one workflow per product (test and build; a tag such as ios-X.Y.Z publishes)
```

## Support

Questions and bug reports: [GitHub Issues](https://github.com/Fahed-Alhammadi/Cloudy/issues). Please don't include
passwords, server addresses or personal files. More help: [support page](https://fahed-alhammadi.github.io/Cloudy/support.html).

Found a security problem? Please report it privately, not as an issue: see [SECURITY.md](SECURITY.md).

## License

Cloudy is released under the [MIT License](LICENSE). © 2026 Fahed Alhammadi

The website uses the [IBM Plex](https://github.com/IBM/plex) fonts, licensed under the
[SIL Open Font License 1.1](https://openfontlicense.org). Dependencies keep their own licenses (see the
`package-lock.json` files and the apps' build files).

Google Play and the Google Play logo are trademarks of Google LLC.

© 2026 Fahed Alhammadi. All rights reserved.
