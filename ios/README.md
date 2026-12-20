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
  On iOS 27 and later, with a server that takes a file in one request (`uploadFile` in `/api/me`), iOS also uploads
  while Cloudy is closed, photos and videos of any size; what iOS fails to send (for example a long video through a
  reverse proxy that limits request sizes) is uploaded in chunks when the app is open. A file the server already has
  is never stored twice. Signing out switches backup off; the list of what was uploaded stays on the iPhone until
  another account signs in (so signing in again does not send the library once more).
  Backed up: the original of each photo and video, and a Live Photo's video. Not backed up: edited versions (the
  original is), the RAW half of a RAW + JPEG pair, burst frames that were not picked, and photos in the Hidden
  album when iOS keeps them from apps. A file once uploaded is not uploaded again when it is deleted or moved on
  the server (the upload folder can be tidied). Known limit: the app does not notice when a server was restored
  from an older backup; deleting the app and installing it again starts its list afresh, and files the server
  still has are then not stored twice.
- Cloudy in Apple's Files app: a location under *Locations* (and in every app's open/save dialog) while signed in
  and the app lock is off.
- Tabs: Home (the app opens there: Camera Backup and server state, the latest files and the favorites, each with
  "See All", and the search field), Files, Photos (every picture and video in the account by the day it was taken,
  newest first), Shared (with me / by me) and More (account card, Camera Backup, Available Offline, Deleted Files,
  Storage, App Lock, Appearance (System / Light / Dark), Server Connection, About Cloudy). The account card and the
  profile picture on Home open the Account page (password, devices, sign out, delete account).
- Live updates: changes from other devices show up immediately.
- App lock (Face ID / Touch ID / passcode; "Share to Cloudy" asks for it too), Devices (revoke sign-ins). The app is in English.

Sign-in works like on Android: the password (plus a two-factor code if needed) is exchanged for a device token stored in
the Keychain. Each iPhone appears on the web under *Settings → Devices*.

**Sign In with a Passkey** (server 2.7+, `appPasskeys` in `/api/auth/options`): iOS lets an app use passkeys itself only
for addresses in its Associated Domains, which a self-hosted server can't be. So the app opens the server's own
`/app-signin` page in the system sign-in sheet (`ASWebAuthenticationSession`, ephemeral: no cookies, no "wants to use …
to sign in" question), the person signs in there with the passkey, and the page hands back a one-time code through
`io.cloudy.app://signin?code=…&state=…`. The code is bound to a PKCE challenge (S256) the app made, and the app swaps it
with `POST /api/auth/code` for the same device token a password sign-in gets (`Data/PasskeySignIn.swift`). An answer
whose `state` isn't the one this sign-in made is never used. Release builds need an `https://` address (passkeys only
work there); Debug builds also allow `http://` for a test server.

## Build and run

You need Xcode 16 or newer and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).
The Xcode project is generated from `project.yml` and is not committed.

```sh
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
generated files into the top folder, where the Files tab (the first screen) lists them while they upload (each starts with its own name), and logs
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
`backup:on:all` / `backup:on:new` switch it on with that answer, `backup:now`, `backup:off`, `backup:videos:on|off`,
`backup:wifi:on|off`, `backup:folder:<name>` (a folder of the top folder). Each run logs `CLOUDY backup: <result>`.
The scripted steps don't ask for the photo library: give or take access with
`xcrun simctl privacy <device> grant|revoke|reset photos io.cloudy.app` (the app must not be running for `reset`), and
add pictures with `xcrun simctl addmedia <device> <files>` (they keep their file names).
`SIMCTL_CHILD_CLOUDY_BACKUP_INTERVAL=<seconds>` replaces the 15 minutes between runs started by opening the app,
`SIMCTL_CHILD_CLOUDY_BACKUP_NO_PUT=1` backs up as with a server without the one-request upload (chunked uploads),
`SIMCTL_CHILD_CLOUDY_BACKUP_SLOW=<seconds>` waits that long before each photo (to look at a run under way), and
`SIMCTL_CHILD_CLOUDY_METERED=1` shows "Waiting for Wi-Fi". The settings and the list of uploaded files are in the App
Group's `Backup/` folder (`settings.json`, `ledger.txt`); an unsigned simulator build has no App Group and keeps them
in the app's `Library/Application Support/Backup/`. The `CloudyBackup` extension (uploads while the app is closed)
cannot be tried on a simulator: iOS refuses to switch it on there, and the page then says that photos are uploaded
while Cloudy is open. It needs an iPhone with iOS 27 and a signed build.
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
`landscape`; `CLOUDY_LANDSCAPE=1` starts rotated (the simulator can't be rotated from the command line),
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
| `CloudyShare/` | Share extension "Share to Cloudy" (`io.cloudy.app.share`): files and folders from other apps' share sheets → folder picker → chunked upload with the app's token. A shared folder (Files hands it over as a `public.file-url` only, read with `loadItem` + a coordinated copy) is made on the server under its own name, or "Name (2)" when taken, then its subfolders, then the files (hidden items left out) |
| `CloudyFiles/` | File Provider extension (`io.cloudy.app.files`): "Cloudy" in the Files app. Lists folders on demand, downloads when a file is opened, uploads saves; changes from elsewhere arrive through a working-set walk (`Remote.changes`, folder etags in `Index`) that the app triggers on live events and the extension triggers when a folder is opened (≤ every 15 s). Port of the old macOS Cloudy Drive extension |
| `Cloudy/Data/FilesDomain.swift` | The Files location: added while signed in, removed (with its copies) on sign-out; `changed()` asks the extension to check for changes |
| `Cloudy/Data/Live.swift` | Live updates (SSE → `.cloudyChange` notifications; the Files extension is signalled at most every 5 s), download cache (pruned at launch: 14 days unused, 500 MB) |
| `Cloudy/Data/Uploads.swift` | Uploads in progress (with background time) |
| `Cloudy/Data/Offline.swift` | Available offline: pinned files and folders kept in `Application Support/Offline/` (`files/<id>/<name>`, `dirs/<id>.json` listings, `state.json`), `sync()` brings them up to date and removes what is no longer wanted, `refresh()` decides when; `OfflineRefresh` = the background task; `BackgroundTime` = a few more minutes after the app leaves the screen |
| `Cloudy/Data/Backup.swift` | Photo backup while the app is open: the switches (`turnOn`, `turnOff`, …), `run()` (one at a time: finds or makes the upload folder, lists it once, exports each waiting original, compares size and SHA-256, uploads with `PUT /api/nodes/<folder>/files/<name>?alt=…` or in chunks; with "Only on Wi-Fi" it stops as soon as the connection is no longer Wi-Fi), `activated()` decides when, `signedOut()` keeps the list of uploads (only another account or deleting the account clears it), `applySystem()` switches the `CloudyBackup` extension on and off (iOS 27) |
| `Cloudy/Data/BackupStore.swift` | Shared with `CloudyBackup`: `BackupSettings` (`settings.json`) and `BackupLedger` (`ledger.txt`, a line per file: done, with the system, failed, for the app, claimed) in the App Group, changed under a file lock; `BackupPlan` = which files of a photo are backed up, their names on the server, the upload request, when a failed file is tried again (10 minutes, an hour, then daily) and which upload jobs belong to the current sign-in |
| `CloudyBackup/` | Background upload extension (`io.cloudy.app.backup`, ExtensionKit, iOS 27+, `PHBackgroundResourceUploadJobExtension`): iOS starts it when photos were added; each pass writes down and acknowledges the jobs that are over (`settle`; a failed file gets a new job later, after 3 tries it is the app's; jobs made for another sign-in are dropped), calls back jobs nobody needs any more (`reconcile`) and hands the system one upload job per waiting file (the same `PUT`, `createJobs`). After a pass in which every job failed it makes no new ones for a while (`pause.txt`: an hour, doubling to a day). It makes no requests itself |
| `Cloudy/Data/Connection.swift` | The connection as iOS describes it (`NWPathMonitor`): mobile data / Low Data Mode or not |
| `Cloudy/UI/*.swift` | SwiftUI screens: Main (tabs), Home, Files, Photos, Search, Lists (the Shared tab: With me / By me / Links, Recent/Favorites lists, trash), More (incl. App Lock and Appearance), ServerConnection, AddMenu (the "+" sheet and its upload/scan/new flows), FileActions (menus, opening files), Preview (the viewer: Quick Look under Cloudy's bar, and its ⋯ actions sheet), ShareSheet (people and groups, the link, its password and expiry), Account and Backup (the Camera Backup page); Theme + CloudyTokens = the redesign's colours (from `Cloudy-redesign/tokens`) and the Appearance setting |
| `Cloudy/Resources/` | Assets (icon), `Localizable.xcstrings` / `InfoPlist.xcstrings` (English texts; `xcodebuild` does not add new keys, the compiler lists them in `build/**/*.stringsdata`), `PrivacyInfo.xcprivacy` |
