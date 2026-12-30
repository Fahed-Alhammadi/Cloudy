Screenshots shown on the GitHub Pages site (`Website/index.html`). The main README's pictures are in `docs/assets/`,
made by `tests/screenshots/readme.mjs` from these and from the web app captures in `screenshots/web/app/`
(`tests/screenshots/web.mjs`, against a throwaway server filled by `ios/appstore/seed.py`). Only what the site or README
shows is kept here (committed). Everything for the stores, including the raw captures, lives in the git-ignored
`Store/` folder at the repository root:

```
Store/
├── Apple Store/     raw/ (simulator captures), iphone-6.9/, iphone-6.3/, creative/, app-icon/, preview-video/, _previous/
└── Google Play/     raw/{phone,tablet-7-inch,tablet-10-inch,desktop,xr}/, phone-screenshots/, 7-inch-tablet-screenshots/,
                     10-inch-tablet-screenshots/, desktop-screenshots/, android-xr-screenshots/, feature-graphic/
```

The render scripts (`ios/appstore/render.py`, `android/playstore/render.py`) write the store images into `Store/` and
refresh the copies here at the same time, so after new captures one run updates both.

```
Website/screenshots/
├── feature-graphic.png   the site's og:image (copy of the Google Play feature graphic)
├── android/
│   ├── phone/            1080×2400 PNG captures (made smaller by slim.sh), Pixel 7 emulator, API 35 (site gallery + hero; all ten)
│   ├── tablet-7-inch/    1200×1920 PNG captures (same) (files, grid, more, dark)
│   └── framed/           540×960 JPEG copies of the Play phone set (site's Android band + README)
├── ios/                  iPhone, 460×1000 JPEG (scaled from Store/Apple Store/raw/)
└── desktop/              Cloudy's own Mac/Windows/Linux app: desktop.png (Overview), menu.png (the menu at the tray
                          icon) and settings.png (Settings → Sync)
```

## Taking the Android captures

Save them in `Store/Google Play/raw/<form>/`, where every form uses the same file names (app 1.34, tabs Home · Files ·
Photos · Shared · More): `home.png` (Home tab), `files.png` (Files tab, list), `grid.png` (the Photos folder as a grid),
`photos.png` (Photos tab), `sharing.png` (the sharing sheet of the Travel folder: ⋮ → Share), `shared.png` (Shared tab,
With you), `preview.png` (Weekly planning.md in the text editor), `backup.png` (More → Camera backup, switched on),
`more.png` (More tab), `dark.png` (Home in the dark theme). The Play slides use eight of them; `photos.png` and
`more.png` are for the website only (see `android/playstore/README.md`). Forms: `phone/` (1080×2400, Pixel 7, API 35),
`tablet-7-inch/` (1200×1920), `tablet-10-inch/` (2560×1600, landscape), `foldable/` (unfolded 2076×2152 + `outer-home.png`
1080×2424), all four taken on one phone emulator with `wm size` (all retaken 2026-12-30 from app 1.34, the glass look, on a
throwaway Pixel 7 emulator on the Linux test VM). `desktop/` (2560×1440 JPEG, "desktop_medium" + android-desktop
image API 34, 3840×2160 scaled, the app in a resized window: `adb shell am task resize <task> 560 200 3280 1880`) and `xr/`
(2048×2048 JPEG, "xr_headset_device" + google-xr image API 34: the headset view) are still from app version 1.19
(Files · Recent · Shared · More) and `render.py` skips them until retaken with the names above. Then run
`python3 -I android/playstore/render.py`, and make the website's copies smaller (the soft colours of the glass look double
the size of a PNG): `tests/screenshots/slim.sh Website/screenshots/android/*/*.png Website/screenshots/feature-graphic.png`.

How they are taken: demo account from `ios/appstore/seed.py` (its quota shows as 50 GB in the app), the debug build
(`io.cloudy.app.debug`, `./gradlew assembleDebug`), signed in with the password as `http://cloud.local`: `adb root` + a
bind-mounted hosts file (`127.0.0.1 cloud.local` pushed to `/data/local/tmp/hosts`, `chcon u:object_r:system_file:s0`,
`mount --bind` over `/system/etc/hosts`) + `adb reverse tcp:80 tcp:<server port>`. SystemUI demo mode for the status bar
(clock 09:41, full Wi-Fi with `-e fully true`, `-e mobile hide`, full battery, no notifications). The app was driven with
`uiautomator dump` + `input tap` on the labels it finds (a small scratch script, not in the repo).

- **Camera backup** (`backup.png`): switching it on starts a backup run at once, which makes a "Camera Uploads" folder on
  the server and writes "Last backup: Today … Uploaded 0 new item(s)". To show the page as a new user sees it, turn the
  emulator's Wi-Fi off first (`adb shell svc wifi disable`; the app still reaches the server through `adb reverse`, and
  "Only on Wi-Fi" holds the run back), grant the media permissions (`pm grant io.cloudy.app.debug
  android.permission.READ_MEDIA_IMAGES` / `READ_MEDIA_VIDEO`), switch it on, answer "Only new ones", capture ("Last
  backup: Never"), switch it off again, then `svc wifi enable`. If a run got through anyway, delete "Camera Uploads"
  through the API and remove it from the trash.
- **Dark** (`dark.png`): `adb shell cmd uimode night yes` (the app's Appearance stays on System default), `night no` after.
- **Tablets and the foldable** on the phone emulator: `wm size 1200x1920` + `wm density 320` (7-inch);
  `wm size 1600x2560` + `wm density 320` + `wm user-rotation lock 1` (10-inch, landscape); `wm size 2076x2152` +
  `wm density 390` (unfolded foldable); `wm size 1080x2424` + `wm density 420` (outer screen). Afterwards
  `wm size reset; wm density reset; wm user-rotation lock 0`. The wider sizes show the navigation rail on the left. Send
  the rotation lock again a few seconds after `wm size`, which can undo it. For the 10-inch set first switch off the Pixel's
  camera hole, or a strip on the left stays empty: `cmd overlay disable com.android.internal.emulation.pixel_7` and
  `com.android.systemui.emulation.pixel_7`. Wait until Home says "Connected" before a capture.
  `files.png` of that set is taken with `wm density 288`, so that all nine rows stand above the + button.
- A `wm size` change resets demo mode and brings a second (mobile) signal icon back: exit demo mode, enter it again and
  send `network -e mobile hide` before the next capture.
- Undo on the server afterwards: sign out in the app (revokes its device token); the test server keeps no other trace
  except its sign-in log.

On desktop and XR the hosts trick also works (`adb root` is allowed); on XR use the app's own back arrow. The desktop and
XR images are big (4 and 8 GB): install with `sdkmanager "system-images;android-34;android-desktop;arm64-v8a"
"system-images;android-34;google-xr;arm64-v8a"` and uninstall again afterwards. On XR the system starts in dark mode
(`cmd uimode night no`), Back closes the panel (use the app's own back arrow) and the short panel needs the file actions
sheet dragged up to reach "Share".

## Others

- **iOS** (`ios/*.jpg`): made by `ios/appstore/render.py` from `Store/Apple Store/raw/` (`sips -Z 1000 -s format jpeg`).
  How to take the captures: `ios/appstore/README.md`.
- **Desktop** (`desktop/desktop.png` = Overview, `desktop/menu.png` = the menu at the tray icon, `desktop/settings.png` =
  Settings → Sync): taken on the Windows test VM by `desktop/app/scripts/windows-screenshots.mjs` (it installs the release, signs in to a server
  filled by `ios/appstore/seed.py`, switches to the light theme, captures 1100×760 at 2× through the WebView, then
  uninstalls the app and removes its data and saved sign-in). How to run it: `desktop/app/README.md`. The present ones
  (2026-12-30) show 3.3.0 before its release: a copy of that script started `cloudy.exe` built from the source with
  `--features tauri/custom-protocol`, and waited for "Synced files 37", or the Overview still shows the first sync. Then
  `tests/screenshots/slim.sh Website/screenshots/desktop/*.png`.
- **README pictures** (`docs/assets/`): run `node tests/screenshots/readme.mjs` after any of the captures above or the
  web app captures change, then
  `tests/screenshots/slim.sh docs/assets/*.png screenshots/web/app/*.png`. It draws the header and cuts the pictures to what they show.
