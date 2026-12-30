# Cloudy for iPhone

A native iPhone app (Swift, SwiftUI) for your Cloudy server. It needs iOS 17 or newer and has no third-party dependencies.

**Features:**
- Browse, search, sort, upload (photos/videos with the system picker, any file from Files) and download files.
- Preview images, video, audio, PDF and office documents with Quick Look; edit text files.
- Rename, move, copy, delete and favorite files, and use the trash.
- Share by public link (password, expiry date, uploads for folders) or with people and groups. Manage what you shared.
- Scan documents to PDF (VisionKit, real iPhone only, not the simulator); you name the scan before it uploads.
- Send files to other apps or Save to Files with the share sheet.
- Available offline: "Make available offline" in a file's or folder's menu keeps a copy on the iPhone (a folder with
  everything in it). Such files open without a connection, a kept folder can be browsed (read-only, with a line saying so),
  and the copies follow the server: after choosing, when the app is opened (at most every 15 minutes, not on mobile data
  or in Low Data Mode) and now and then in the background. More → Available Offline lists them with the space they use.
  Signing out removes the copies.
- Transfers (More → Transfers, or the Transfers card on Home): the app's uploads and downloads (opening a file),
  active, waiting, failed and the last 100 done (kept on the iPhone, cleared on sign-out), plus Camera Backup and
  Available offline while they run. Uploads and downloads can be cancelled; failed ones retried (an upload while
  the app still holds its copy). Uploads made from the share sheet run in the share extension and are not listed.
- Photo backup (More → Camera Backup): uploads the photos and videos of the iPhone, as originals under their own
  names, to a folder on the server ("Camera Uploads", or one you choose). Switches: Include videos, Only on Wi-Fi.
  Turning it on asks iOS for the photo library (all photos are needed), then whether to upload what is already
  there or only what is added from now on. It runs when switched on, on "Back up now" and when the app is opened.
  A run under way goes on without the app: when Cloudy leaves the screen or the iPhone is locked, up to 500 photos are
  handed to iOS (`BackgroundUploads`), which sends them and wakes the app for the next lot. What the app hands over while
  it is closed, iOS sends when it sees fit; opened again, the app sends it itself. "Check Server Again" looks which uploaded
  photos the folder no longer has. A file picked by hand is kept in
  `Application Support/BackgroundUploads` from the start, so the next
  start goes on with it if the app ends meanwhile; what the share sheet had not sent when iOS ended it, the app sends
  (`ShareLeftovers`). When the server ends the sign-in (the device was removed, the password reset), these files wait: the
  sign-in screen says how many, and they go on once the same person signs in to the same server again. They are deleted when
  the person signs out, deletes the account, or someone else signs in. PhotoKit's background upload extension (iOS 1.24 to 1.30) was removed on
  2026-12-22, because iOS validates its uploads against one address fixed in the app (`BackgroundUploadURLBase`) and
  every user has their own server. A file the server already has
  is never stored twice. Signing out switches backup off; the list of what was uploaded stays on the iPhone until
  another account signs in (so signing in again does not send the library once more).
  Backed up: the original of each photo and video, and a Live Photo's video. Not backed up: edited versions (the
  original is), the RAW half of a RAW + JPEG pair, burst frames that were not picked, and photos in the Hidden
  album when iOS keeps them from apps. A file once uploaded is not uploaded again when it is deleted or moved on
  the server (the upload folder can be tidied). Known limit: the app does not notice when a server was restored
  from an older backup; deleting the app and installing it again starts its list afresh, and files the server
  still has are then not stored twice.
- Cloudy in Apple's Files app: a location under *Locations* (and in every app's open/save dialog). While signed out or
  with App Lock on it is still listed, but shows no files: Cloudy's own page there says why (`CloudyFilesUI`).
- What a person can't do with a file or on this device or server stays listed, dimmed, with the reason (App Review 2.5.19:
  nothing hidden). Keep it that way for new features: never `if supported { row }`.
- Tabs: Home (the app opens there: Camera Backup and server state, the latest files and the favorites, each with
  "See All", and the search field), Files, Photos (every picture and video in the account by the day it was taken,
  newest first), Shared (with me / by me) and More (account card, Camera Backup, Available Offline, Deleted Files,
  Storage, App Lock, Appearance (System / Light / Dark), Server Connection, About Cloudy). The account card and the
  profile picture on Home open the Account page (password, devices, sign out, delete account).
- Live updates: changes from other devices show up immediately.
- App lock (Face ID / Touch ID / passcode; "Share to Cloudy" asks for it too), Devices (revoke sign-ins). The app is in English.

Sign-in works like on Android: the password (plus a two-factor code if needed) is exchanged for a device token stored in
the Keychain. Each iPhone appears on the web under *Settings → Security → Signed-in devices*.

**Sign In with a Passkey** (server 2.7+, `appPasskeys` in `/api/auth/options`): iOS lets an app use passkeys itself only
for addresses in its Associated Domains, which a self-hosted server can't be. So the app opens the server's own
`/app-signin` page in the system sign-in sheet (`ASWebAuthenticationSession`, ephemeral: no cookies, no "wants to use …
to sign in" question), the person signs in there with the passkey, and the page hands back a one-time code through
`io.cloudy.app://signin?code=…&state=…`. The code is bound to a PKCE challenge (S256) the app made, and the app swaps it
with `POST /api/auth/code` for the same device token a password sign-in gets (`Data/PasskeySignIn.swift`). An answer
whose `state` isn't the one this sign-in made is never used. Release builds need an `https://` address (passkeys only
work there); Debug builds also allow `http://` for a test server.

## Build and run

You need Xcode 27 or newer and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).
The Xcode project is generated from `project.yml` and is not committed.

```sh
ios/build.sh test           # unit tests (CloudyTests/) on "Test iPhone"; SIMULATOR='id=…' for another
ios/build.sh                # generate Cloudy.xcodeproj + simulator build (checks it compiles)
open ios/Cloudy.xcodeproj   # run on a simulator or your iPhone from Xcode
```

To run on a real iPhone, pick your team in Xcode → target *Cloudy* → *Signing & Capabilities* (or set
`DEVELOPMENT_TEAM` in `project.yml`).

**Local servers:** App Transport Security allows plain `http://` only for local-network addresses (IP addresses and
`.local` names), e.g. `http://192.168.1.10:8080`. Any other server needs `https://` with a valid certificate.

**Simulator shortcuts (Debug builds only):** skip the login screen and choose the first tab (0 Home, 1 Files, 2 Photos,
3 Shared, 4 More; without it the app opens on Home, or on Files when `CLOUDY_OPEN` opens a folder).
`SIMCTL_CHILD_CLOUDY_APPEARANCE=light|dark|system` overrides the More → Appearance setting for that launch:

```sh
SIMCTL_CHILD_CLOUDY_SERVER=http://localhost:8080 SIMCTL_CHILD_CLOUDY_TOKEN=<device token> SIMCTL_CHILD_CLOUDY_TAB=1 \
  xcrun simctl launch booted io.cloudy.app
```

Settings are the More tab: `SIMCTL_CHILD_CLOUDY_SCRIPT='1:settings'` opens it and `'1:route:account'` its Account page
(the profile picture on Home opens Account too; see the steps below).
A Keychain that refuses to store the sign-in (as on a locked iPhone): `SIMCTL_CHILD_CLOUDY_KEYCHAIN_FAIL=1`. Signing in
then shows an error and leaves the account that was there as it was.

Account deletion without tapping: add `SIMCTL_CHILD_CLOUDY_DELETE_TEST=<password>` (with `CLOUDY_SCRIPT='1:route:account'`) to
open the *Delete account* prompt filled in, or `go:<password>` to submit it (Debug builds only; it really deletes the account).
Password change without typing: `SIMCTL_CHILD_CLOUDY_SCRIPT='1:route:password'` opens *Change password*, and
`SIMCTL_CHILD_CLOUDY_PASSWORD_TEST=[go:]<current>:<new>[:<repeat>]` fills it in (`go:` also submits; it really changes it).
Profile picture without the photo picker (it can't be scripted): `SIMCTL_CHILD_CLOUDY_PICTURE_TEST=<file>` (with
`CLOUDY_SCRIPT='1:route:account'`) opens *New profile picture* with that file from the Mac, `go:<file>` also saves it,
`remove` removes the current picture.
Many uploads without the photo picker: `SIMCTL_CHILD_CLOUDY_UPLOAD_TEST=[single:]<count>x<bytes>[,<count>x<bytes>…]` uploads
generated files into the top folder, where the Files tab (`CLOUDY_TAB=1`) lists them while they upload (each starts with its own name), and logs
`CLOUDY_UPLOAD_TEST done: … s` (read it with `xcrun simctl launch --console-pty …`); `single:` sends each file on its own,
as with a server before 2.3 (small files otherwise go in batches, `POST /api/uploads/batch`);
`SIMCTL_CHILD_CLOUDY_UPLOAD_DISMISS=<n>` cancels the n-th file a second later, `SIMCTL_CHILD_CLOUDY_UPLOAD_NAME=<prefix>`
names the files `<prefix><n>.bin`. `SIMCTL_CHILD_CLOUDY_SHARE_TEST=<n>` opens
the share sheet with n small text files (1 without a number); `=folder` shares a folder "Trip 2026" (subfolders, an
empty folder, a `.env` that goes too and a `.DS_Store` that is left out) plus one loose file.
`=names` shares `nginx.conf` as a file and `server.log` the way some apps do (plain text with its address): both must
arrive under their own names (the system's copy was named `….txt` or after the type).
Login screen without typing: `SIMCTL_CHILD_CLOUDY_LOGIN_TEST=<user>:<password>` fills in the form;
`SIMCTL_CHILD_CLOUDY_PASSKEY_TEST=1` (with `CLOUDY_SERVER` and no token) taps *Sign In with a Passkey* a second after the
sign-in screen appears;
`SIMCTL_CHILD_CLOUDY_PASSWORD_VISIBLE=1` starts password fields shown (eye toggled on).
Available offline: the `CLOUDY_SCRIPT` steps `pin:<name>` and `unpin:<name>` do what the menu does for the item of that
name in the top folder (logged as `CLOUDY pin: …`), and `route:offline` opens More → Available Offline.
`SIMCTL_CHILD_CLOUDY_OFFLINE_INTERVAL=<seconds>` replaces the 15 minutes between refreshes when the app comes to the front,
`SIMCTL_CHILD_CLOUDY_METERED=1` makes the connection count as mobile data (no refresh by itself). The copies are in the app's
`Library/Application Support/Offline/` (`xcrun simctl get_app_container booted io.cloudy.app data`). To look at the app
without a connection, stop the server and launch with the shortcut sign-in: it keeps the profile of the last sign-in.
The step `offline` (Debug only) makes every request fail as "not connected" from then on (`API.debugOffline`) and
reloads the folder on screen: Files then shows its offline banner with the saved listing, without stopping the shared server.
Photo backup: `route:backup` opens More → Camera Backup; `backup:switch` taps its switch (the page must be open; iOS
then asks for the photo library) and `backup:ask` shows the "Existing photos" question. Without the page:
`backup:on:all` / `backup:on:new` switch it on with that answer, `backup:now`, `backup:again`, `backup:off`, `backup:videos:on|off`,
`backup:wifi:on|off`, `backup:folder:<name>` (a folder of the top folder). Each run logs `CLOUDY backup: <result>`.
The scripted steps don't ask for the photo library: give or take access with
`xcrun simctl privacy <device> grant|revoke|reset photos io.cloudy.app` (the app must not be running for `reset`), and
add pictures with `xcrun simctl addmedia <device> <files>` (they keep their file names).
`SIMCTL_CHILD_CLOUDY_BACKUP_INTERVAL=<seconds>` replaces the 15 minutes between runs started by opening the app,
`SIMCTL_CHILD_CLOUDY_BACKUP_NO_PUT=1` backs up as with a server without the one-request upload (chunked uploads),
`SIMCTL_CHILD_CLOUDY_BACKUP_SLOW=<seconds>` waits that long before each photo (to look at a run under way), and
`SIMCTL_CHILD_CLOUDY_METERED=1` shows "Waiting for Wi-Fi". The settings and the list of uploaded files are in the App
Group's `Backup/` folder (`settings.json`, `ledger.txt`); an unsigned simulator build has no App Group and keeps them
in the app's `Library/Application Support/Backup/`.
Uploads without the app: `SIMCTL_CHILD_CLOUDY_HANDOVER=<seconds>` replaces the 8 seconds after leaving,
`SIMCTL_CHILD_CLOUDY_UPLOAD_LATE=<seconds>` starts the test uploads only then, and `SIMCTL_CHILD_CLOUDY_BACKUP_LOT=<n>` replaces the
500 photos of a lot. Leave the app with `xcrun simctl launch <device>
com.apple.Preferences`. **Only a signed build is woken by iOS** (below); slow the server down with a proxy to see it.
The background refresh (`BGProcessingTask` `io.cloudy.app.offline`) cannot be tried on a simulator ("BGTaskScheduler is not
available on this platform"); on an iPhone attached to Xcode, pause the app in the background and run
`e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"io.cloudy.app.offline"]`.

**Testing Cloudy in the Files app (simulator):** `./build.sh` builds unsigned, and then iOS has no App Group for the
extension ("Files location add failed"). Build signed to run locally instead:
`xcodebuild -project Cloudy.xcodeproj -scheme Cloudy -configuration Debug -destination 'generic/platform=iOS Simulator'
-derivedDataPath build CODE_SIGN_IDENTITY=- CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO build`. The shortcut sign-in
above is stored like a real one (the extension reads it); `SIMCTL_CHILD_CLOUDY_FILES_RESET=1` removes the location and adds
it again from scratch. iOS asks once to *Turn On* Cloudy in the Files app. Inspect it with
`xcrun simctl spawn booted fileproviderctl dump io.cloudy.app.files` (look for 🛑 = an item iOS can't create, which shows
as "Syncing Paused"), logs with `log show --predicate 'subsystem == "io.cloudy.app"'`. iOS asks the extension again only
when told to: a server change shows up when the Files app opens a folder (at most every 15 s) or when the Cloudy app is open.

**Before deleting a test simulator that ran Cloudy, sign out of Cloudy in it** (More → account card → Sign out, with the simulator booted).
Signing out removes the Files-app location (`FilesDomain.removeAllDomains`). Otherwise the simulator keeps it as a
`data/Library/CloudStorage/<domain>` folder that macOS treats as a dataless cloud placeholder, and macOS refuses to move or
delete that placeholder while the simulator is not running. `xcrun simctl delete` and Xcode's Delete then fail with
"Operation not permitted" (no App Management or Full Disk Access setting helps). The device is left half-deleted ("Unable to
boot deleted device"), so it can no longer be started to sign out; only `sudo rm -rf` of its folder under
`~/Library/Developer/CoreSimulator/Devices/` may remove it then.
Looking at states and motion without tapping (all in `Cloudy/UI/Screenshots.swift`): `SIMCTL_CHILD_CLOUDY_SCRIPT=<seconds>:<step>;…`
plays steps such as `tab:1`, `folder:<id>:<name>` (in Files), `route:favorites` / `route:recent` (Home's "See All" lists),
`settings` (the More tab) and `route:account` (or `trash`, `offline`, `backup`, `about`, `whatsnew`, `license`, `devices`, `password`, `server`,
`appearance`, `applock`, `transfers`: that screen on the More tab), `close` (More back to its first screen), `shared:by` (or `with`,
`links`: the Shared tab's side), `add` (the "+" sheet of the folder on screen), `open:<name>` (opens that file of the top folder
in Cloudy's viewer), `actions` (the viewer's ⋯ sheet), `share:<name>` (the sharing sheet of that item of the top folder),
`search:<text>` (Home's search field), `offline` (see Available offline above), `pop`, `grid`, `sort:date`, `select:3`,
`select:names:<name>|<name>` (those files of the folder ticked), `done`, `download:<name>` (downloads that file of the
top folder as opening it does, so it shows in Transfers; the listing needs the server),
`scroll:<points>` (the list on screen), `landscape`; `CLOUDY_LANDSCAPE=1` starts rotated (the simulator can't be rotated from the command line),
`CLOUDY_LOCK=1` shows the app-lock screen, `CLOUDY_ICONS=1` one row per file type, `CLOUDY_LOGIN_ERROR=<text>` the sign-in
screen with an error, and `CLOUDY_SERVER` without a token fills in the sign-in screen's address.

**App Store screenshots and preview video:** [appstore/README.md](appstore/README.md) (`appstore/seed.py` fills a
throwaway server with the demo account, `appstore/render.py` frames the captures).

## Code map

| Path | What it does |
|---|---|
| `project.yml` | XcodeGen spec (targets, versions, build settings) |
| `Cloudy/Info.plist` | Permissions texts (photo library: read for Photo backup, add for "Save to Photos"), ATS (local networking only), export compliance, the background task's name |
| `Cloudy/Data/API.swift` | JSON API client (URLSession, bearer token, chunked uploads, SSE) |
| `Cloudy/Data/Session.swift` | Server address (App Group), user; `Keychain.swift` = device token (shared keychain group; a read that fails is not a sign-out); `AppLock.swift` = the App lock switch (App Group, read by the share extension) and its Face ID prompt |
| `CloudyShare/` | Share extension "Share to Cloudy" (`io.cloudy.app.share`): files and folders from other apps' share sheets → folder picker → chunked upload with the app's token. A shared folder (Files hands it over as a `public.file-url` only, read with `loadItem` + a coordinated copy) is made on the server under its own name, or "Name (2)" when taken, then its subfolders, then the files (system files such as `.DS_Store` left out) |
| `CloudyFiles/` | File Provider extension (`io.cloudy.app.files`): "Cloudy" in the Files app. Lists folders on demand, downloads when a file is opened, uploads saves; changes from elsewhere arrive through a working-set walk (`Remote.changes`, folder etags in `Index`) that the app triggers on live events and the extension triggers when a folder is opened (≤ every 15 s). Port of the old macOS Cloudy Drive extension |
| `CloudyFilesUI/` | File Provider UI extension (`io.cloudy.app.filesui`): the page iOS shows inside the Files app when `CloudyFiles` answers "not authenticated": App Lock is on, or nobody is signed in. Files stays closed while App Lock is on, also after Face ID: iOS shows its own copies of listed folders and opened files again after a relock, and it refused to give them back (`evictItem`) when tried. |
| `Cloudy/Data/FilesDomain.swift` | The Files location: added while signed in, removed (with its copies) on sign-out; `changed()` asks the extension to check for changes |
| `Cloudy/Data/Live.swift` | Live updates (SSE → `.cloudyChange` notifications; the Files extension is signalled at most every 5 s), download cache (pruned at launch: 14 days unused, 500 MB) |
| `Cloudy/Data/Uploads.swift` | Uploads in progress (with background time; what is left is handed to iOS) |
| `Cloudy/Data/BackgroundUploads.swift` | Uploads iOS goes on with while Cloudy is closed (a background `URLSession`): one safe-to-repeat request per file, the copies and `job.json` in `Application Support/BackgroundUploads/`, answers, retries, sign-out; `LeavingApp` hands over 8 seconds after leaving |
| `Cloudy/Data/Offline.swift` | Available offline: pinned files and folders kept in `Application Support/Offline/` (`files/<id>/<name>`, `dirs/<id>.json` listings, `state.json`), `sync()` brings them up to date and removes what is no longer wanted, `refresh()` decides when; `OfflineRefresh` = the background task; `BackgroundTime` = a few more minutes after the app leaves the screen |
| `Cloudy/Data/Backup.swift` | Photo backup: the switches (`turnOn`, `turnOff`, …), `run()` (one at a time: finds or makes the upload folder, lists it once, exports each waiting original, compares size and SHA-256, uploads with `PUT /api/nodes/<folder>/files/<name>?alt=…` or in chunks; with "Only on Wi-Fi" it stops as soon as the connection is no longer Wi-Fi), `activated()` decides when, `signedOut()` keeps the list of uploads (only another account or deleting the account clears it) |
| `Cloudy/Data/BackupStore.swift` | `BackupSettings` (`settings.json`) and `BackupLedger` (`ledger.txt`, a line per file: done, failed, waiting, claimed) in the App Group, changed under a file lock; `BackupPlan` = which files of a photo are backed up, their names on the server, the upload request and when a failed file is tried again (10 minutes, an hour, then daily) |
| `Cloudy/Data/Connection.swift` | The connection as iOS describes it (`NWPathMonitor`): mobile data / Low Data Mode or not |
| `Cloudy/UI/*.swift` | SwiftUI screens: Main (tabs), Home, Files, Photos, Search, Lists (the Shared tab: With me / By me / Links, Recent/Favorites lists, trash), More (incl. App Lock and Appearance), ServerConnection, AddMenu (the "+" sheet and its upload/scan/new flows), FileActions (menus, opening files), Preview (the viewer: Quick Look under Cloudy's bar, and its ⋯ actions sheet), ShareSheet (people and groups, the link, its password and expiry), Account and Backup (the Camera Backup page); Theme + CloudyTokens = the colours (light, dark, Increase Contrast) and the Appearance setting; Glass = the glass look: the coloured ground, panels and list rows, coloured icon tiles, pill buttons (also in the share and Files extensions; sheets are solid: `solidSurface()`) |
| `Cloudy/Resources/` | Assets (icon), `Localizable.xcstrings` / `InfoPlist.xcstrings` (English texts; `xcodebuild` does not add new keys, the compiler lists them in `build/**/*.stringsdata`), `PrivacyInfo.xcprivacy` |
