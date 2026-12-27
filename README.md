<h1 align="center">
  <a href="https://fahed-alhammadi.github.io/Cloudy/"><img src="docs/assets/header.png" alt="Cloudy: your files and photos, on your own server. The web app with an Android phone and an iPhone in front of it." width="100%"></a>
</h1>

<p align="center">
  <b>A cloud you host yourself.</b><br>
  Your files and photos on your own server, with apps for the web, your phone and your computer.
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/github/package-json/v/Fahed-Alhammadi/Cloudy?filename=server%2Fpackage.json&label=server&color=2563EB" alt="Server version"></a>
  <a href="https://github.com/Fahed-Alhammadi/Cloudy/releases/latest"><img src="https://img.shields.io/github/v/release/Fahed-Alhammadi/Cloudy?label=desktop&color=2563EB" alt="Latest desktop app release"></a>
  <a href="https://github.com/Fahed-Alhammadi/Cloudy/actions/workflows/server.yml"><img src="https://github.com/Fahed-Alhammadi/Cloudy/actions/workflows/server.yml/badge.svg?branch=main" alt="Server tests"></a>
  <a href="docs/guides/apps.md"><img src="https://img.shields.io/badge/apps-web%20%7C%20Android%20%7C%20iPhone%20%7C%20Mac%20%7C%20Windows%20%7C%20Linux-0B1120" alt="Apps for the web, Android, iPhone, Mac, Windows and Linux"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0B1120" alt="MIT License"></a>
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="https://fahed-alhammadi.github.io/Cloudy/">Website</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="CHANGELOG.md">What's new</a> ·
  <a href="SUPPORT.md">Get help</a>
</p>

---

Your photos, documents and shared folders usually sit on someone else's servers, and you pay every month for the space.
Cloudy puts them on a machine you own: a home server, a NAS or a rented one. You start one container, and the web app,
the phone apps and the desktop app keep every device up to date within seconds. Nobody else sees your files, and there is
nothing to pay.

## Contents

- [Why Cloudy](#why-cloudy)
- [Quick start](#quick-start)
- [Features](#features)
- [How it works](#how-it-works)
- [Updating](#updating) and [backups](#backup-and-restore)
- [Documentation](#documentation)
- [Screenshots](#screenshots)
- [Development](#development)
- [Security](#security), [support](#support), [contributing](#contributing) and [license](#license)

## Why Cloudy

- **Your server, your data.** One container with the database, the web app and office previews inside. Your files never
  pass through anyone else's servers.
- **Every device.** A web app, native apps for Android and the iPhone, and one sync app for Mac, Windows and Linux. Lists
  update by themselves when something changes anywhere.
- **Photos and files in one place.** Camera backup, offline files, document scanning, previews, versions and sharing
  links, without a second service.
- **Easy to run.** You edit two short files. Settings that may change later are in the web app and apply at once.
- **No ads, no analytics, no tracking.** Free and open source under the MIT License.

<a id="install"></a>

## Quick start

You need Docker with the Compose plugin, on a 64-bit Intel/AMD or ARM machine.

```sh
mkdir cloudy && cd cloudy
curl -fsSLO https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/Fahed-Alhammadi/Cloudy/main/.env.example
```

Open `.env` and choose the administrator's password in `CLOUDY_ADMIN_PASSWORD`. Then:

```sh
docker compose up -d
```

Open `http://YOUR_SERVER:8080` and sign in as `admin`. Then get the apps and sign in with the same address:

<p>
  <a href="https://play.google.com/store/apps/details?id=io.cloudy.app&hl=en"><img src="Website/assets/google-play-badge.png" alt="Get it on Google Play" height="56"></a>
</p>

- **iPhone:** [join the beta on TestFlight](https://testflight.apple.com/join/X1M6sYZm) (install Apple's TestFlight app
  first). The App Store version is on its way.
- **Mac, Windows and Linux:** the [releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest).

> [!IMPORTANT]
> To use Cloudy outside your home network, put it behind HTTPS with a reverse proxy, and set `TRUST_PROXY`. Never publish
> port 8080 to the internet. [Installing the server](docs/guides/install.md) shows nginx, Caddy and Traefik, and explains
> the two files and every setting.

## Features

### Every file, in the browser

<img src="docs/assets/files.png" alt="My files in the web app: folders and files with their size and date, stars on favorites and a share mark on shared folders" width="100%">

- Drag files or whole folders onto the page; uploads carry on after a lost connection
- Previews for pictures, video, audio, PDF and office documents, and a text editor
- Versions, deleted files you can get back, favorites, recent files and search
- A folder or several files as one ZIP

### Your phone, backed up

<img src="docs/assets/phones.png" alt="Three phone screens: Home on Android with backup, transfers and recent files; Photos on the iPhone by day; the iPhone's share sheet with a public link" width="100%">

- Android and iPhone apps with Home, Files, Photos, Shared and More
- Camera backup, on Wi-Fi only if you like, and files kept offline
- *Share to Cloudy* from any app, whole folders too, and a document scanner
- On the iPhone, Cloudy in Apple's Files app; Face ID or fingerprint lock on both

### A folder that stays in sync

<img src="docs/assets/desktop.png" alt="The desktop app: its window with the sync status and the sync folders, and in front of it the menu at the tray icon with recent activity, Open folder, Open on web, Sync now and Pause" width="100%">

- One app for Mac, Windows and Linux: click its icon for the status, recent files and the main actions, double-click it
  for the window
- Pick folders and subfolders; several accounts at once
- Edits made in two places keep both copies; deletions go to the trash
- Badges in Finder, File Explorer and Linux file managers show what is synced

### Share, and stay in charge

<img src="docs/assets/share.png" alt="The share dialog for a folder: add people or groups, who has access, and a public link with a password and an expiry date" width="100%">

- Share with people or groups, read-only or editable
- Public links with a password, an expiry date, and uploads if you allow them
- Passkeys, two-factor codes and one sign-in per device that you can revoke
- Invitations by email, and an administration area with health, users, links and security events

[**See the full list of features**](docs/features.md), with what Cloudy does not do yet.

## How it works

```mermaid
flowchart LR
    web(["Browser"]) --> server
    phones(["Android and iPhone apps"]) --> server
    desktop(["Desktop app"]) --> server
    subgraph container ["One container on your server"]
        server["<b>Cloudy server</b><br>web app, API, live updates"]
        db[("PostgreSQL 17")]
        office["LibreOffice<br>office previews"]
        server --- db
        server --- office
    end
    server --> files[("Your files<br>Docker volume or a folder")]
```

The server keeps the folder tree, shares and versions in its own PostgreSQL database, and the file contents on disk. File
contents are never changed in place: a new version is a new file, so a half-finished upload never damages the old one.
When anything changes, the database tells every open app, and their lists update by themselves.

The apps talk only to your server. The server contacts the internet for two things: your mail server, if you set one up,
and this project's change log on GitHub once a day to say when an update is out (you can switch that off). The desktop
app checks GitHub for its own updates. [The architecture](docs/architecture.md) has the details.

## Updating

Read the [changelog](CHANGELOG.md) and make a backup, then, in the folder with your `docker-compose.yml`:

```sh
docker compose pull && docker compose up -d
```

A section marked **Before you update** needs something from you. The database moves forward by itself. The phone apps
update through their stores, and the desktop app updates itself with signed packages.

## Backup and restore

Back up the database and the files together: a dump with `pg_dump` while Cloudy runs, then a copy of the files volume.
[Backup, restore and going back a version](docs/guides/backup.md) has the commands. Cloudy does not back itself up, so
keep the copy on another disk.

## Documentation

| | |
| --- | --- |
| [Installing the server](docs/guides/install.md) | The two files, HTTPS behind nginx, Caddy or Traefik, settings, Docker secrets, NFS |
| [Backup and restore](docs/guides/backup.md) | A consistent backup, restoring it, and going back a version |
| [People, sign-in and email](docs/guides/accounts.md) | Invitations, two-factor authentication, passkeys, email |
| [The apps](docs/guides/apps.md) | What each app does, what it needs, and how it updates |
| [All features](docs/features.md) · [Architecture](docs/architecture.md) · [Privacy policy](https://fahed-alhammadi.github.io/Cloudy/privacy-policy.html) | For the details |

## Screenshots

<details>
<summary><b>Show more of Cloudy</b></summary>

| | |
| --- | --- |
| ![Photos in the web app, grouped by the day they were taken](docs/assets/photos.png) | ![The administration overview: storage, users, files, uptime, container resources and services](docs/assets/admin.png) |
| ![Home in the web app: quick access to folders, recent files and favorites](screenshots/web/app/01-home.png) | ![My files in the web app in the dark theme](screenshots/web/app/07-files-dark.png) |

</details>

The web app pictures come from server 2.14.0, the iPhone pictures from 1.31, the Android pictures from 1.32 and the
desktop picture from 3.2 on Windows, all with a fictional demo account. More are on the [website](https://fahed-alhammadi.github.io/Cloudy/#screenshots).

## Development

TypeScript on Node.js 26 for the server, plain HTML5 for the web app, Kotlin and Jetpack Compose for Android, SwiftUI for
the iPhone, and Rust with Tauri for the desktop app. To build and run the server from source:

```sh
cp .env.example .env && docker compose -f deploy/docker-compose.yml up -d --build
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup for every part, the checks and a map of the code. Cloudy stands on the
work of others, above all [PostgreSQL](https://www.postgresql.org/), [LibreOffice](https://www.libreoffice.org/),
[libvips](https://www.libvips.org/), [Tauri](https://tauri.app/) and [OkHttp](https://square.github.io/okhttp/).

## Security

Found a weak spot? Please [report it privately](https://github.com/Fahed-Alhammadi/Cloudy/security/advisories/new), not
in an issue. [SECURITY.md](SECURITY.md) says what happens then, what is in scope, and how to run Cloudy safely.

## Support

Questions and problems go to [GitHub Issues](https://github.com/Fahed-Alhammadi/Cloudy/issues). [SUPPORT.md](SUPPORT.md)
has the usual problems and what to try first, which often solves it.

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and please keep to the
[code of conduct](CODE_OF_CONDUCT.md).

## License

Cloudy is free and open source under the [MIT License](LICENSE), and comes without warranty of any kind. The libraries
and fonts it is built with keep their own licenses: the web app and the desktop app list them under *Settings → About*.
Google Play and the Google Play logo are trademarks of Google LLC.

---

© 2026 Fahed Alhammadi. All rights reserved.
