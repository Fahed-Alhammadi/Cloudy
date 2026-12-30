# Contributing to Cloudy

Thank you for wanting to help. You do not have to write code for that: a clear bug report, or a word that confused you, is
just as useful.

| You want to | Do this |
| --- | --- |
| report a bug | [Open a bug report](https://github.com/Fahed-Alhammadi/Cloudy/issues/new?template=bug_report.yml) |
| suggest something | [Open a suggestion](https://github.com/Fahed-Alhammadi/Cloudy/issues/new?template=feature_request.yml) |
| report a security problem | [Report it privately](https://github.com/Fahed-Alhammadi/Cloudy/security/advisories/new), never in an issue |
| fix a text or a guide | Send a pull request right away |
| change how Cloudy works | Open an issue first, so that we agree on the way before you spend an evening on it |

## Set up

Cloudy is four products in one repository. You only need the tools of the part you change.

| Part | You need |
| --- | --- |
| Server and web app | Docker with Compose, or Node.js 26 and PostgreSQL 17 |
| Android app | JDK 17 or newer, Android SDK 37 |
| iPhone app | A Mac with Xcode 27 and XcodeGen (`brew install xcodegen`) |
| Desktop app | Rust (stable, through rustup), and on a Mac Xcode 27 for the Finder extension |

The quickest way to a running server is the source build:

```sh
git clone https://github.com/Fahed-Alhammadi/Cloudy.git && cd Cloudy
cp .env.example .env    # then set CLOUDY_ADMIN_PASSWORD
docker compose -f deploy/docker-compose.yml up -d --build
```

Open `http://localhost:8080` and sign in as `admin`.

### The server without Docker

For development only; the Docker image is the supported way to run it. With Node.js 26 and PostgreSQL 17:

```sh
cd server && npm ci
PORT=8080 DATA_DIR=/path/to/data DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/cloudy \
  CLOUDY_ADMIN_USERNAME=admin CLOUDY_ADMIN_PASSWORD='A_LONG_PASSWORD' node src/server.ts
```

What the image adds, and what you miss without it:

- **Office previews** need LibreOffice (`soffice` on the `PATH`, or set `SOFFICE_PATH`). Without it, opening a Word, Excel
  or PowerPoint file shows an error instead of a preview.
- **Thumbnails** need libvips (`/usr/bin/vipsthumbnail`, or set `VIPSTHUMBNAIL_PATH`). Without it, the apps show file
  icons or the full pictures.
- **Windows:** creating symlinks needs Developer Mode or an administrator account. Cloudy falls back to a hard link or a
  copy, so previews still work. Some desktop sync tests need symlinks and are skipped without them.

### The apps

| App | Build |
| --- | --- |
| Android | `cd android && ./gradlew assembleDebug` ([android/README.md](android/README.md)) |
| iPhone | `ios/build.sh` builds for the simulator ([ios/README.md](ios/README.md)) |
| iPhone uploads when the app is left | `tests/ios_uploads.py` (its first lines say how; needs a server and a signed simulator build) |
| Desktop | `cd desktop && cargo run -p cloudy-desktop`; the Mac app with its Finder extension: `desktop/app/macos/build.sh` ([desktop/README.md](desktop/README.md)) |

## Check your change

These are the checks CI runs on every push and pull request.

| Part | Command |
| --- | --- |
| Server types and unit tests | `cd server && npm ci && npm run typecheck && npm test` |
| Browser tests (stack running) | `cd tests/web && npm ci && node run.mjs http://localhost:8080 admin 'ADMIN_PASSWORD'` |
| Passkeys | `node tests/passkeys.mjs http://localhost:8080 admin 'ADMIN_PASSWORD'` |
| End-to-end API tests | `python3 tests/e2e.py http://localhost:8080 admin 'ADMIN_PASSWORD'` |
| Container (PUID, capabilities, restart, stop) | `docker build -t cloudy:local server && tests/docker_smoke.sh cloudy:local` |
| Update from an older version | `tests/upgrade.sh ghcr.io/fahed-alhammadi/cloudy:latest cloudy:local` |
| Android unit tests | `cd android && ./gradlew testDebugUnitTest` |
| iPhone unit tests | `SIMULATOR='name=YOUR_SIMULATOR' ios/build.sh test` |
| Desktop | `cd desktop && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test` (the sync tests need a server: `CLOUDY_TEST_URL`, `CLOUDY_TEST_USER`, `CLOUDY_TEST_PASSWORD`) |
| Android | `cd android && ./gradlew assembleDebug assembleRelease` |
| iPhone | `ios/build.sh` |

Run the browser tests before the end-to-end tests: those send wrong passwords on purpose, and the server then pauses
sign-ins from your address for 15 minutes.

## What a good pull request looks like

- **One thing at a time.** Two small pull requests are easier than one big one.
- **A test that fails without your change**, if the project has tests for that part.
- **Say how you tried it**, not only that the tests pass. For the apps: which device or simulator.
- **A line in [CHANGELOG.md](CHANGELOG.md)** under "Unreleased" when server admins notice the change. The apps have
  their own "What's new" files (`android/whatsnew/`, `ios/whatsnew/`).
- **Old and new keep working together.** Older apps talk to newer servers and the other way round, so the API only
  grows.
- **No secrets**, real addresses or names of real people in code, tests or pictures.

## How Cloudy is made

- **One container.** The server, its own PostgreSQL, the web app and LibreOffice ship together, so a user edits two short
  files and nothing else. Settings that may change later live in *Administration*, not in environment variables.
- **No build step on the web.** The web app is plain HTML5 and JavaScript modules served by the server. Pages build the
  page with `h()` from `ui.js`, never with `innerHTML` from data.
- **TypeScript run directly.** Node.js strips the types, so the server code must stay erasable: no enums, namespaces or
  parameter properties, and imports end in `.ts`.
- **Files never change in place.** File contents are stored once and never rewritten; a new version is a new blob. The
  folder tree, shares and versions live in PostgreSQL, and database triggers send the live updates.
- **Native apps, one sync engine.** Android is Kotlin and Compose, the iPhone app SwiftUI. The desktop app is one Tauri
  app on every system, around one Rust sync engine.

[docs/architecture.md](docs/architecture.md) explains each part in detail.

## Where things are

```
server/              server (Node.js, TypeScript) and the HTML5 web app (server/public), the Docker image
android/             Android app (Kotlin, Jetpack Compose), released to Google Play
ios/                 iPhone app (Swift, SwiftUI), released to the App Store
desktop/             desktop sync app (Rust core, one Tauri app on Mac, Windows and Linux), released on GitHub
deploy/              docker-compose.yml that builds the image from source
docs/                guides, the full list of features, the architecture, and the README pictures
Website/             the website (GitHub Pages), privacy policy and support page
tests/               end-to-end API tests, browser tests, passkey tests, container smoke and update tests, screenshot scripts
scripts/             versions and release helpers
.github/workflows/   one workflow per product: test and build; a tag such as server-X.Y.Z publishes
```

Releases: each product has its own version and tag (`server-X.Y.Z`, `android-X.Y.Z`, `ios-X.Y.Z`, `desktop-X.Y.Z`).
`scripts/version.py status` shows them. A tag releases only a commit that is on `main`. A pull request can be merged when its
last commit has the status **CI passed**: every product it touches was tested; one that changes only texts needs no tests.
GitHub lets a commit onto `main` only with that status, so every change goes through a pull request first.

## License

What you contribute is released under the [MIT License](LICENSE), like the rest of Cloudy.
