# The apps

Every app connects to a Cloudy server: yours, or one someone you trust runs. There is no sign-up. You sign in with the
server's address (for example `https://cloud.example.com`), your username and your password, or with a passkey. The apps
talk to that server and nothing else, apart from the stores and GitHub for updates.

| App | Get it | Needs |
| --- | --- | --- |
| Web | Built into every server: open its address in a browser | A current browser |
| Android | [Google Play](https://play.google.com/store/apps/details?id=io.cloudy.app&hl=en) | Android 8 or newer, phones and tablets |
| iPhone | Beta: [join on TestFlight](https://testflight.apple.com/join/X1M6sYZm) (install Apple's TestFlight app first) | iOS 17 or newer |
| Mac | [Releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest): `.dmg`, one for Intel and Apple silicon, signed and notarized by Apple | macOS 14 Sonoma or newer |
| Windows | [Releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest): `.exe` installer | 64-bit Windows 10 or 11 |
| Linux | [Releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest): `.AppImage` or `.deb`, for x64 and ARM64 | A desktop with a system tray |

## Android and iPhone

Both phone apps have five tabs:

- **Home:** camera backup, transfers and the server at a glance, then recent files (also the ones you open) and
  favorites. *Remove from Recent* and *Clear Recent* never touch the files (server 2.13 or newer).
- **Files:** browse, preview and share files, send them to other apps, a list or a grid.
- **Photos:** every picture and video in your account by the date it was taken (server 2.6 or newer).
- **Shared:** what is shared with you, by you, and through links.
- **More:** your account, offline files, camera backup, transfers, deleted files, storage, app lock, appearance and the
  server connection.

What else they do:

- Receive files from any app's share sheet (*Share to Cloudy*).
- Upload whole folders with everything inside them. Android: *+ › Upload folder*. iPhone: share a folder to Cloudy, for
  example from the Files app. A name that is already taken becomes "Name (2)".
- Scan paper documents to PDF, edit text files, keep files and folders offline.
- Back up new photos and videos by themselves, on Wi-Fi only if you like. On the iPhone, photos upload while Cloudy is
  open.
- Lock the app with Face ID, a fingerprint or the device code.
- On the iPhone, Cloudy also shows up in Apple's Files app. While the app lock is on, it stays closed there and says why.

The phone apps ask for a permission (camera, photos, local network, notifications) only when you start the feature that
needs it.

## Mac, Windows and Linux

One app for every computer, built with Tauri on one sync engine written in Rust, so syncing works the same everywhere.
The download is about 15 MB on a Mac and 6 MB on Windows.

Cloudy lives in the menu bar (Mac) or the system tray (Windows, Linux). Click its icon for the status, recent activity
and the main actions; double-click it for the window with the overview, folders, transfers, activity, conflicts and
settings. GNOME and some other Linux desktops show a short menu instead.

- Pick which folders to sync, also subfolders one by one. Changes go up and down within seconds.
- Renames and moves are not transferred again. Edits in two places keep both copies. Deletions go to the trash.
- Several accounts at once, each in its own folder (`~/Cloudy/<username>`).
- Badges in Finder, File Explorer and Linux file managers (GNOME Files, Nemo, Caja, Dolphin) show what is synced, still
  syncing, or could not be synced.
- Transfers you can cancel and retry, conflicts you settle with one choice, speed limits and your own ignore rules.

The Windows installer is not code-signed yet. Windows may show "Unknown publisher" the first time: choose *More info*,
then *Run anyway*. If the computer has no Microsoft Edge WebView2 yet, the installer downloads it from Microsoft.

## Updates

- **Android and iPhone** update through Google Play and the App Store ([TestFlight](https://testflight.apple.com/join/X1M6sYZm)
  for the beta).
- **The desktop app** checks GitHub once a day for a new version and downloads it in the background; choose *Restart to
  update* in the menu. *Settings → Check for updates* checks right away, and the switch below it turns the daily check
  off.

Every desktop update is checked before it is installed: each package must carry Cloudy's Ed25519 signature (Tauri's
updater), and the Mac app is also signed with Cloudy's Apple Developer ID and notarized. A changed or swapped download is
refused. The app reads a fixed file from the newest GitHub release, never GitHub's API.

## More about each app

For developers: [Android](../../android/README.md), [iPhone](../../ios/README.md) and [desktop](../../desktop/README.md)
have their own notes on building and on how they work inside.
