# Cloudy for Android

A native Android app (Kotlin, Jetpack Compose) for your Cloudy server. Requires Android 8.0 or newer.

**Features:**
- Browse, search, upload and download files, including photos and videos from the device. Other apps can share
  files to Cloudy.
- Preview images, video, audio, PDF and text; open other files with any installed app.
- Rename, move, copy, delete and favorite files, and use the trash.
- An upload is noted on the phone until the server has the file (`KeptUploads`): it goes on when Android ended the app, by
  itself (`UploadWorker`) or at the next start. Files shared from other apps are copied until then. When the server ends the
  sign-in (the device was revoked), waiting uploads stay and go on after the same user signs in to the same server; they are
  deleted when you log out yourself or another account signs in.
- Share by public link (with optional password) or with people and groups.
- Keep files and folders **available offline**. They're downloaded and refreshed when they change.
- **Photo backup:** new camera-roll photos and videos upload to a folder (default `Camera Uploads`), Wi-Fi only
  if you choose.
- Three tabs: **Files** (where the app opens), **Favorites** (your starred files and folders) and **Shared** (with
  you / by you). Settings and your account open from your profile picture.
- **Document scanner** to PDF, grid view, search filters, app lock, a list of signed-in devices.
- Installed and updated through Google Play.

## Sign-in

Enter the server address, username and password, plus a code from your authenticator app if the account
uses two-factor authentication (the field appears when needed). The password is exchanged for a device token stored in
app-private storage. Each device appears on the web under *Settings → Security*; revoke it there to sign
a lost phone out.

**Sign in with a passkey** (server 2.7+): the app opens the server's own `/app-signin` page in a Custom Tab, you use
your passkey there, and the page hands the app a one-time code through `io.cloudy.app://signin` (`data/PasskeySignIn.kt`).
The code is bound to a PKCE challenge only this app knows, and is swapped for the same device token as a password
sign-in. Passkeys need an `https://` address with a name (not an IP address); debug builds also allow `http://` for testing.

On a local network, use the server's IP and port, e.g. `http://192.168.1.10:8080`. Plain HTTP is allowed so this
works. Use HTTPS in production, and turn off plain HTTP in `res/xml/network_security_config.xml`.

## Build

You need JDK 17+ (e.g. `brew install openjdk@21`) and the Android SDK (platform 37) with
`sdk.dir` in `android/local.properties` or `ANDROID_HOME`.

```sh
android/build-apk.sh        # → dist/: Google Play bundle (.aab) + .apk for adb testing
cd android && ./gradlew assembleDebug   # debug build (io.cloudy.app.debug, installs next to the Play version)
```

## Code map

| Path | What it does |
|---|---|
| `data/Api.kt` | JSON API client (OkHttp, bearer token) |
| `data/Session.kt` | Server address, token and user |
| `data/Offline.kt` | Pinned files and cached folder listings |
| `work/Workers.kt` | Background jobs: photo backup, offline sync |
| `ui/theme/CloudyTokens.kt`, `ui/Theme.kt`, `ui/Glass.kt` | Colours, Material roles, and the glass look: the still ground, panels, bars, buttons |
| `ui/*Screen.kt` | Compose screens |
