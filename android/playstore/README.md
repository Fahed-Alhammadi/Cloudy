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
| `raw/{phone,tablet-7-inch,tablet-10-inch,desktop,xr,foldable}/` | *Not for Play.* The plain emulator captures (sources) | | 10 each (foldable 7) |

Every set tells the same story (app 1.34, tabs Home · Files · Photos · Shared · More; captions in `SCREENS` in
`render.py`):

| # | Capture | Headline | Subline |
|---|---|---|---|
| 01 | `home` | Your own cloud, in your pocket | Recent files, favorites and backup at a glance |
| 02 | `files` | All your files, in folders you know | Sort, search and browse what is on your server |
| 03 | `grid` | See your photos at a glance | Browse any folder as a grid of pictures |
| 04 | `backup` | New photos back up by themselves | Straight to your server, on Wi‑Fi only if you like |
| 05 | `sharing` | Share with people or with a link | Passwords and expiry dates keep links private |
| 06 | `shared` | See what is shared, in one place | Files shared with you, by you, and your links |
| 07 | `preview` | Jot it down, wherever you are | Open and edit text and Markdown files |
| 08 | `dark` | Easy on the eyes at night | Light, dark, or the same as your phone |

Two more captures are taken for the website only: `photos` (the Photos tab: every picture in the account by date; it
shows one picture per day with the demo account, so the Photos folder grid makes the better slide) and `more` (the More
tab). The phone, 7-inch, 10-inch and foldable sets were retaken on 2026-12-30 with app 1.34, the glass look (the earlier
ones are in `Store/Google Play/_previous/2026-12-30-before-glass/`). The desktop and Android XR sets still show the app of version
1.19 (Files · Recent · Shared · More) and lack `home` and `backup`, so `render.py` skips them until they are retaken.

The foldable set has 7 images in three shapes, as Play asks: unfolded screen at 1:1 (Photos grid, Shared, Dark theme)
and 4:3 (Files, Sharing, Editor), outer screen at 10:16 (Home). Captures in `raw/foldable/`: unfolded 2076 × 2152
(`wm size 2076x2152`, `wm density 390`, the Pixel 9 Pro Fold inner screen) and `outer-home.png` 1080 × 2424
(`wm size 1080x2424`, `wm density 420`), taken on the phone emulator.

`render.py` also refreshes the website's copies in `Website/screenshots/` (committed): `android/framed/*.jpg`
(540 × 960, the site's Android band + README), `feature-graphic.png` (the site's og:image), `android/phone/*.png` and
the four `android/tablet-7-inch/` captures the site's gallery shows (files, grid, more, dark). Copies whose slide or
capture is gone are deleted by the same run, so `git status` shows what the pages have to follow.

To make them again after the app changes: retake the captures into `Store/Google Play/raw/` (see
`Website/screenshots/README.md`), then run

```sh
python3 -I android/playstore/render.py                         # every set
python3 -I android/playstore/render.py phone tablet-7-inch     # only some sets (the feature graphic and website copies always)
```
