# Google Play graphics

This folder holds the tool (`render.py`). The images live in the git-ignored **`Store/Google Play/`** at the repository
root. Each folder there matches one field of **Play Console → Grow users → Store presence → Main store listing**.
Upload the files in their numbered order. All of them are made by `render.py` from the raw emulator captures in
`Store/Google Play/raw/`.

| Folder in `Store/Google Play/` | Play Console field | Size | Files |
|---|---|---|---|
| `feature-graphic/` | Feature graphic | 1024 × 500 PNG | 1 |
| `phone-screenshots/` | Phone screenshots | 1080 × 1920 PNG (9:16) | 8 |
| `7-inch-tablet-screenshots/` | 7-inch tablet screenshots | 1920 × 1080 PNG (16:9) | 8 |
| `10-inch-tablet-screenshots/` | 10-inch tablet screenshots | 1920 × 1080 PNG (16:9) | 8 |
| `desktop-screenshots/` | Desktop screenshots (Desktop assets) | 1920 × 1080 PNG (16:9) | 8 |
| `android-xr-screenshots/` | Android XR screenshots | 3840 × 2160 PNG (16:9) | 8 |
| `foldable-screenshots/` | Phone assets → Foldable screenshots (Play Console only, not in the Play API) | 1:1 2160 × 2160, 4:3 2880 × 2160, 10:16 1350 × 2160 PNG | 7 |
| `raw/{phone,tablet-7-inch,tablet-10-inch,desktop,xr,foldable}/` | *Not for Play.* The plain emulator captures (sources) | | 9 each |

Every set tells the same story: 01 Files · 02 Photos grid · 03 Photo backup · 04 Sharing · 05 Favorites · 06 Shared ·
07 Editor · 08 Dark theme. The desktop and Android XR sets still show the four-tab app (05 Recent): their captures were
not retaken for the Files · Favorites · Shared layout, and `render.py` skips a set that lacks a capture.

The foldable set (2026-12-06) has 7 images in three shapes, as Play asks: unfolded screen at 1:1 (Photos, Shared, Dark
theme) and 4:3 (Files, Sharing, Editor), outer screen at 10:16 (Favorites). Captures in `raw/foldable/`: unfolded
2076 × 2152 (`wm size 2076x2152`, `wm density 390`, the Pixel 9 Pro Fold inner screen) and `outer-favorites.png`
1080 × 2424 (`wm size 1080x2424`, `wm density 420`), taken on the phone emulator.

`render.py` also refreshes the website's copies in `Website/screenshots/` (committed): `android/framed/*.jpg`
(540 × 960, the site's Android band + README), `feature-graphic.png` (the site's og:image), `android/phone/*.png` and
the four `android/tablet-7-inch/` captures the site's gallery shows.

To make them again after the app changes: retake the captures into `Store/Google Play/raw/` (see
`Website/screenshots/README.md`), then run

```sh
python3 -I android/playstore/render.py                         # every set
python3 -I android/playstore/render.py phone tablet-7-inch     # only some sets (the feature graphic and website copies always)
```
