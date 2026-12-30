# Changelog: Cloudy server

What changed in each version of the server (the container image `ghcr.io/fahed-alhammadi/cloudy`), newest first.
Read it before you update:

```sh
docker compose pull && docker compose up -d
```

Sections marked **Before you update** need an action from you. The apps (Android, iPhone, desktop) ship through
their stores and the [releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases), each with its own notes.
Newer apps work with older servers and the other way round.

## 2.16.1 (2026-12-30)

A small fix in the web app. Nothing to do before updating.

- A file changed the day before yesterday no longer says "yesterday" in the lists.

## 2.16.0 (2026-12-30)

**A new look, and security and reliability fixes from a review of the whole server.** Update soon, above all when you use
public links. Nothing to do before updating.

The web app has a new look: clear panels on a soft coloured ground, a floating menu with coloured icons, round buttons, in
light and dark. Everything is where it was.

Sharing and access:

- ZIP downloads that break off are cleaned up correctly.
- When you take a share back, or sign a device out, requests that had already begun no longer go through: copying, new
  folders and files, renaming, moving and saving a file check the access again right before the change.
- Removing a public link, turning off its uploads or giving it a new password ends the uploads still running through it.
  Before, they went on to the last byte.
- When links on your server need a password, uploads can no longer be turned on for an older link that has none.
- A change to a link or an account that is refused because of one wrong value no longer saves the other values.
- Two administrators who removed each other at the same moment could leave the server without any administrator.
- A password reset link no longer works once the account has been disabled.

Files and storage:

- The free space to keep (*Administration → Limits*) is now also watched during a long upload, not only at its start.
- Uploads through a public link count toward the owner's quota with what has arrived, no longer with the size that was
  announced.
- A file that is renamed or moved while a new version of it is being saved is updated where it is now. Before, a second
  file with the old name could appear.
- An upload whose data was lost on the server is reported as failed, so the app sends the file again.
- *Keep both* is fast in folders with thousands of files of the same name.
- A folder that would end up more than 250 levels deep in its old place is restored to the top folder.

Sign-in and other fixes:

- *Forgot password* finds your username in upper or lower case, as signing in does.
- Behind two reverse proxies in a row, Cloudy recognises HTTPS correctly.
- At most 20 office documents wait for their preview at a time. More get "The server is busy, try again in a moment".
- New recovery codes always replace the old ones completely.

In the web app:

- Going quickly from one text file to another and back no longer opens two editors, where typed text could be lost.
- Signing in again after the session ended also works with a passkey.
- Photos: a year on the timeline opens without loading everything before it.
- The folder filter keeps its text while files change.
- A link without a password no longer shows its *Password* switch as on.
- Files opened from *Shared › Links* can be edited, and Office documents show their preview.
- *Cancel* works at once while an upload waits to try again, and a folder that could not be made is listed.
- Several files that fail give one message instead of one each.
- A new profile picture no longer discards unsaved changes in the form.
- *Administration*: "Check now", "Load more" and "Save and send test" can no longer get stuck or run twice.
- Invisible characters that can disguise the end of a file name (a program shown as a picture) are now made visible.
- On phones, the file names under *Recent files* on Home are readable again.
- A click is no longer lost when the list changes at that moment.
- On phones, all buttons of the *already exists* question fit on the screen.
- A text file opens at its start, no longer at its end.
- The tiles on a public link's page no longer have a stray "0" above them.

## 2.15.1 (2026-12-29)

**Email addresses that no email can be sent to are refused.** Nothing to do before updating.

- The library that sends email is updated (nodemailer 11). It no longer sends to a few malformed addresses, such as one that
  starts with a dot or contains `[`, `]` or `\`. Cloudy now refuses them when they are entered. An account that already has
  one can still be used, but gets no email until its address is changed.
- Every release is now started and tested as the exact image you download, on Intel and ARM, before it gets its version tag.

## 2.15.0 (2026-12-27)

**Groups can be renamed, and several favorites removed at once.** Nothing to do before updating.

- *Administration → Groups → Rename…* gives a group another name. Its members, what is shared with it and open
  invitations stay as they are.
- Select several files and choose *Remove from favorites* to take all their stars away.
- Every update is now tested from the published version to the new one before it is released, with files, versions,
  shares, groups and sign-ins.

**Documentation moved into `docs/`.**

- The install guide, HTTPS behind a reverse proxy, settings and Docker secrets are in
  [docs/guides/install.md](docs/guides/install.md), backups in [docs/guides/backup.md](docs/guides/backup.md), and
  invitations, two-factor sign-in, passkeys and email in [docs/guides/accounts.md](docs/guides/accounts.md).

## 2.14.0 (2026-12-20)

**File names and types: nothing renames your files any more.** Nothing to do before updating with Docker.

- Downloads are sent as plain bytes, so no browser changes a name to match a type ("nginx.conf" stays "nginx.conf").
- Names with an apostrophe and accented letters download correctly in Chrome ("L'été.jpg" came out as "L'_t_.jpg").
- ".ts" files are videos (camera and TV recordings), and ".3gp", ".mts", ".m2ts", ".avi", ".mpg", ".wmv" and ".jfif"
  now have a type, so they show in Photos and the type filters. Existing files get the new type once, at the first start.
- "(2)" goes in the right place: never inside a folder name ("Photos 2024.06 (2)"), and before ".tar.gz".
- ZIP downloads: times are right in every time zone, a stored file that can't be read is left out instead of ending the
  whole download, and names that differ only in case get "(2)" in every folder.
- Web: the viewer checks for each file whether you may edit it; an upload whose folder can't be read stops instead of
  replacing same-named files without asking.
- Web: "New text file" adds ".txt" only when the name has no real extension ("Notes." becomes "Notes.txt"), the same
  rule as the apps.

## 2.13.0 (2026-12-20)

**Remove a file from Recent without deleting it.** Nothing to do before updating with Docker.

- New "Remove from Recent" in a Recent file's menu and for several selected files, and "Clear Recent" on the Recent
  page. Only your Recent changes: the files stay where they are. A file shows up in Recent again when it is opened,
  added or changed later. Before, the only way to get a file off Recent was Delete, which moved the file itself to the
  trash.
- Your other devices and tabs update their Recent at once.
- API: `DELETE /api/recent/:id` and `DELETE /api/recent`; `/api/me` says `recentRemove: true`. The new phone apps show
  the actions only on servers that have them.

## 2.12.0 (2026-12-20)

**Recent stays the same on all your devices.** Nothing to do before updating with Docker.

- Opening a file on one device now moves it to the top of Recent on your other devices and browser tabs right
  away. Before, they showed the old order until something else changed or the page was reloaded. The event has its
  own name (`recent`), so older apps and desktop syncs ignore it.
- The web app's Home and Recent reload when that happens.
- The new Android 1.31 and iPhone 1.29 apps ask the server before opening or sending a copy kept on the phone. A
  file deleted on another device can no longer be opened, sent or shared from an old Recent, Favorites or Links
  list: the app says it was deleted and the list reloads.

## 2.11.0 (2026-12-18)

**Fixes from a full review of the server and web app.** Nothing to do before updating with Docker, unless a script
of yours removes passkeys (see the first point).

- Removing a passkey in Settings now asks for your password, as adding one does. Scripts that call
  `DELETE /api/me/passkeys/<id>` must send `{"password": "…"}`.
- An upload refused when its last part arrived (its folder was deleted, access was taken away, the quota was full)
  now keeps saying so for a day. Before, asking about it again answered "not found", which the apps read as "stored",
  so a file could show as uploaded although it never was. The same for an upload that arrived in full but could not
  be stored within a day.
- "Delete permanently" on a folder in Deleted files no longer also deletes items that were deleted from that folder
  on their own before it. They stay in Deleted files and come back in your top folder when restored.
- Upload links can make at most 1,000 new folders in 15 minutes and 10,000 in all.
- Fixes: a batch upload into a folder deleted for good at that moment failed as a whole (500); the password-reset
  limit of three emails an hour per account could be reset by many requests; `Range: bytes=-` was answered 416
  instead of sending the file; live updates missed during a lost database connection are now caught up (open
  pages and apps reload once); the hourly jobs wait for a job started with "Run now".
- Home (`/api/home`): each item also carries `fromOthers` (true for someone else's file or folder).
- Web app: choosing every row of a filtered folder and downloading them sent the whole folder's ZIP; it now sends
  only the rows shown. Also fixed: a held Delete key sent the same delete several times; a text file saved while
  moving on to the next file in the viewer could update the wrong entry; Home's "Location" of a file shared on its
  own led to your own files; Home now shows the share mark on your own files that are shared, as other lists do;
  a lost answer to the last part of a replaced file could show "Uploaded" for the old file; quick filter changes in
  Administration → Security events and Logs could show the wrong filter's lines; a folder dropped on a public
  upload page that could not be read now says so.

## 2.10.0 (2026-12-18)

**Node 26 and library updates.** Nothing to do before updating with Docker.

- The image now runs on Node 26, the current long-term-support line (Node 24 before). PostgreSQL stays 17, so
  your data needs nothing.
- Running the server without Docker now needs Node 26 or later.
- Updated libraries: the email library (nodemailer 10.6.7) and the TypeScript checker. Nothing else changes for users
  or administrators.

## 2.9.1 (2026-12-16)

**Office previews without symlinks.** Nothing to do before updating.

- Office previews also work where the server may not create symlinks (Windows without developer mode): the
  file is linked or copied into the conversion folder instead.
- Development: `npm test` lists the test files itself and fails when it finds none (on Windows it used to run 0
  tests and pass).

## 2.9.0 (2026-12-14)

**About Cloudy in the web app.** Nothing to do before updating.

- *Settings → About* is new: the version (click it to copy), help, feedback, the website, the source code, what's new,
  the privacy policy, and the software license and third-party licenses, readable without leaving the app.
- The server now serves `.txt` files as plain text (the license files under `/legal/`).

## 2.8.1 (2026-12-08)

**Library updates only.** Nothing to do before updating.

- The email library (nodemailer) is updated to 10.6.3. Nothing else changes for users or administrators.

## 2.8.0 (2026-12-08)

**Recent shows the files you open.** Nothing to do before updating.

- *Recent* (web, iPhone and Android, and the Recent part of Home) lists the files you **open** as well as the ones you
  add or change, newest first. Files someone shared with you count too, while they are still shared with you.
- The web viewer and the phone apps' viewers tell the server when a person opens a file (`POST /api/nodes/:id/opened`,
  iPhone 1.27 and Android 1.28; older apps just don't). Downloads by the desktop sync app, offline copies and photo
  backup are not counted, so they never fill Recent.
- The server remembers the last 200 files each person opened (new table `file_opens`), only for that person's own
  Recent: administrators don't see it, and it goes with the file or the account. `GET /api/recent` and `/api/home`
  give each file a `recentAt`, the time the list is ordered by.

## 2.7.0 (2026-12-08)

**Passkeys in the phone apps, and passkeys count as two-step sign-in.** Nothing to do before updating. One thing to
know:

- When *Administration → Security → Require two-step verification* is on, a **passkey now counts** as well as an
  authenticator app. An account whose only second step is a passkey then has to sign in **with the passkey**: its
  password alone is refused, on the web and in the apps (the apps show "Sign in with your passkey"). Accounts with an
  authenticator app sign in as before.

Sign-in:
- The two-step setup page offers *Add a passkey instead*. An administrator with only a passkey may turn the rule on,
  and *Administration → Security* counts passkeys among the people who use two-step sign-in.
- New page `/app-signin` for the phone apps' *Sign in with a passkey* (Android 1.27, iPhone 1.26): the app opens it
  in the system's sign-in sheet, you confirm with the passkey on your server's own address, and the app gets a
  one-time code it swaps for its device token (`POST /api/auth/code`, PKCE). It needs HTTPS and a server name, like
  passkeys on the web. Behind a reverse proxy nothing changes: the page is served like the rest of the web app.
- A password reset by email no longer removes the passkeys of an account whose passkey is its two-step sign-in
  while the rule is on (the mailbox alone must not get past two-step). Elsewhere a reset still removes them.

Administration:
- *Remove passkeys* on a user now asks for your own password, like the other sensitive changes. Scripts that send
  `removePasskeys` must also send `adminPassword`.

## 2.6.0 (2026-12-07)

**A redesigned web app and a full Administration area.** Nothing to do before updating. Two things to know:

- The server now looks for a new version **once a day** by downloading this project's public `CHANGELOG.md` from
  GitHub (`raw.githubusercontent.com`). The result shows under *Administration → Updates*. No account, file or
  server information is sent, and the server never updates itself. To turn it off, use *Administration → Settings*.
- The first time someone opens **Photos**, the server reads the date taken from each of their pictures and videos
  (EXIF, video headers). It reads them in the background, and the page fills in as it goes. With a large library,
  expect some disk reading the first time.

Web app:
- New look: the Inter font, new colours and file icons, and a Light / Dark / System setting under *Settings →
  Account*. The sidebar has Home, My files, Recent, Favorites, Shared, Photos and Deleted files.
- New pages:
  - **Home:** your folders, recent files and favorites.
  - **Photos:** every picture and video, by the date it was taken.
  - **Shared → Links:** every link you made.
- Search keeps its type, date and location filters on screen, and says clearly when nothing matches.
- Deleted files shows how many days are left for each item, and where it came from.
- Settings → Security now holds the signed-in devices.
- The share dialog has People and Link tabs: link password, expiry and label, and several links per item.
- The file viewer follows the theme and has Share, Download and more actions in its top bar.
- Public link pages are new: a preview for pictures, PDFs, video, audio and text. An expired link says when it ran
  out.
- Uploads:
  - The ring in the top bar opens the uploads panel.
  - The panel shows speed and time left.
  - Uploads can be paused and resumed, one file or all.
  - A failed file can be sent again with **Retry**.

Administration (administrators only, now in the left sidebar):
- Pages:
  - Overview: health, storage, users, services, recent activity.
  - Users and invitations, Groups, Storage.
  - Sharing: every public link on the server, which you can remove.
  - Devices.
  - Security: sign-in events with a CSV export.
  - Email.
  - Jobs: run one now.
  - Backup: a guide.
  - Logs: the server's recent lines, with secrets removed.
  - Updates, Settings.
- *Administration → Limits* is now part of *Administration → Settings*. Old links to it still work.
- **Allow public links** (Sharing): off hides "Create link" for everyone, and existing links stop working. Nothing
  is deleted: they work again when it is back on.
- **Require a password** or **an expiry date** for new links (Sharing).
- **Require two-step verification** for administrators or for everyone (Security). People without it are asked to
  set it up on the web at their next sign-in. The apps then sign in as usual. Apps that are already signed in keep
  working.
- Security events (sign-ins, failed sign-ins, admin changes) are kept for 90 days.

API (all additions; older apps are not affected):
- `GET /api/home`, `GET /api/photos`, `/api/admin/*`.
- `/api/me` adds `twoStepRequired` and `sharing`.
- Search results add `ownerName`.
- Outgoing shares add `node.location`.
- A link that has expired answers 404 with `expired` and `expiredAt`.
- `POST /api/shares` accepts `notify: false`, which sends no email.

## 2.5.0 (2026-12-06)

**Photo backup from the iPhone while the app is closed.** A new way to upload one file in one request, which the
iPhone app (1.24 and later, on iOS 27) hands to iOS so photos and videos are sent in the background. Nothing to do
before updating.

- New: `PUT /api/nodes/<folder>/files/<name>` stores the request's body as a file in that folder. It is safe to send
  twice: a file with the same content under that name (or under the second name given as `?alt=`) is not stored
  again, and an existing file is never replaced (another name is taken instead). `/api/me` announces it as
  `uploadFile`.
- Behind a reverse proxy that limits request sizes (nginx `client_max_body_size`, for example), videos larger than
  the limit are refused in the background; the iPhone app then uploads them in pieces the next time it is opened.
  Raise the limit if you want long videos to go up in the background too.
- Web app, Android app and desktop app: no change.

## 2.4.1 (2026-12-05)

**A calmer web app.** A design pass over the web app; nothing to do before updating, and nothing changes in what it
does.

- Spacing, control heights and icon sizes are consistent across pages; menu, buttons, tabs and labels use the
  regular weight, bold is kept for headings and the open folder.
- The sign-in page shows a plain night sky with a few stars instead of colour washes.
- In the dark theme the page and panels are close to neutral grey instead of blue.
- In grid view file tiles are plain; the file type's colour stays on its icon.
- Empty folders and pages show a quieter icon.

## 2.4.0 (2026-12-04)

**Docker secrets.** The first administrator's name and password and `DATABASE_URL` can now be read from a file: add
`_FILE` to the name and give the file's path, for example `CLOUDY_ADMIN_PASSWORD_FILE=/run/secrets/cloudy_admin_password`
(see "Docker secrets" in the README). This replaces wrapper scripts that loaded a secret into the variable before
starting the image.

- Works for `CLOUDY_ADMIN_USERNAME`, `CLOUDY_ADMIN_PASSWORD` (and the older `ADMIN_USER`, `ADMIN_PASSWORD`) and
  `DATABASE_URL`. A line break at the end of the file is ignored.
- The file must be readable by `PUID:PGID` (or by everyone). A file Cloudy can't read, or both `NAME` and `NAME_FILE`
  set, stops the container with a message saying which.
- With `DATABASE_URL_FILE` the built-in PostgreSQL is not started, as with `DATABASE_URL`.
- Nothing changes for installs that don't use `_FILE` names.

## 2.3.1 (2026-12-01)

Maintenance release: no change in behaviour. The image is rebuilt on the current Node 24 and Debian 13 base images
with updated dependencies.

## 2.3.0 (2026-11-30)

**Many small files upload much faster.** Folders with thousands of small files used to take minutes: every file was
sent and stored on its own. The server now takes up to 500 small files (7.5 MB) in one request and stores them in one
step. Measured with 14,000 files of 11 KB over a 40 ms connection: the desktop app went from about 4 minutes to
42 seconds, dropping the folder on the web page from about 26 minutes to 35 seconds.

- Used by the web app (also for dropped folders, which are now created several at a time), the desktop app from 1.9.0,
  the Android app from 1.23.0 and the iPhone app from 1.21.0. Older apps keep uploading file by file and work as
  before.
- Each file is still stored or refused on its own (a folder of that name, the storage quota, a read-only share).
- The web app shows one progress line and only the failed files when more than 200 files are dropped.
- Behind a reverse proxy: these requests are no bigger than today's 8 MB upload chunks, so no setting needs changing.
- A new table `upload_batches` (created automatically) remembers each batch's answer for a day, so a batch sent again
  after a lost connection is not stored twice.

## 2.2.1 (2026-11-30)

- **Delete moves files to the trash straight away**, without asking "Move … to the trash?" first: from the file
  menu, the selection bar and the Delete key. The message that follows says where the files went (for your own
  files, *Show* opens the trash). Deleted files can still be restored from the trash; deleting from there and
  emptying the trash still ask. The Android and iPhone apps do the same from their next versions.

## 2.2.0 (2026-11-28)

The rest of the fixes from the full review: administration changes are confirmed with your password, two new
limits, and a server that stays reachable when the database or the disk is under pressure.

**Before you update**

- **Unused devices are signed out after 90 days.** A phone or computer whose app has not talked to the server for
  90 days is signed out within an hour of the update, and has to sign in again. Change the number, or set 0 for
  never, under *Administration → Limits → Days until an unused device is signed out*, right after updating.
- **The server keeps 1 GB of its storage free.** Uploads that would use the last 1,024 MB are refused with "Not
  enough space on the server". If your storage has less than that free, uploads stop until you free space or lower
  *Administration → Limits → Free space to keep (MB)* (0 switches it off).
- **Scripts that use the administration API** must send your own password as `adminPassword` for the requests
  listed below, including `DELETE /api/admin/users/<name>` (as a JSON body). An Administration page that was open
  during the update needs a reload.
- A two-factor setup that was started but not finished (QR code shown, no code entered yet) has to be started again.

**Administration**

- Making someone an administrator, setting someone's password or email address, resetting their two-factor
  authentication, deleting a user and saving the email (SMTP) settings now ask for your own password. A browser left
  signed in is no longer enough to take over or delete accounts. Ten wrong passwords pause these changes for 15
  minutes.
- Two new limits (see above): free space to keep, and days until an unused device is signed out.

**Security**

- Search no longer lists files that were shared by an account that is now disabled.
- A public upload link takes at most 20 uploads at the same time.
- Share notification emails and two-factor setup attempts are rate-limited; a started two-factor setup expires
  after 15 minutes.
- With `PUBLIC_URL` set to an https address, the server tells browsers to always use HTTPS (HSTS).

**Reliability**

- When the database is busy, requests are answered "The server is busy, try again in a moment" (503) after a
  short wait instead of hanging; one slow change no longer holds up everyone.
- A full disk is answered "Not enough space on the server" (507) instead of a server error.
- Once a day the server looks for stored files that no file or version uses any more (left behind by a crash or
  an interrupted delete), moves them into `leftover/` in the files volume and deletes them 30 days later. Nothing
  is moved when more than half of the stored files look unused (a sign of a wrong or restored database). See
  "Backup, restore and going back a version" in the README.
- The server stops more gently: `docker compose` now waits 30 seconds for running uploads (in the new
  `docker-compose.yml`; older files keep working).
- Fewer database writes: a signed-in app's "last used" time is written at most every five minutes.
- A picture or PDF whose preview failed only once (a busy moment) gets its preview on the next try.

**Web app**

- Files in the grid always show their checkbox and menu button, not only under the mouse.
- Text fields have a clearly visible outline in the light and the dark theme.
- "Can't reach the server" with a *Try again* button while the server restarts, instead of the sign-in form.
- Shift-click selects a range of files. Back closes an open dialog.
- A tab left in the background stops listening for changes and catches up when you return to it.

## 2.1.4 (2026-11-28)

Fixes from a full review: two ways an upload or a save could be lost, and three security fixes. Nothing to do
before you update.

- A save can no longer lose the new content when the server fails to remove an old version of the file
  afterwards (a permission or network-storage error). Before, the file could be left without content.
- An upload whose last part arrived just as the server stopped is no longer lost. The server stores it at the
  next start, or the app finishes it when it asks again. Before, the apps could count such a file as uploaded
  although it was not stored.
- An upload that a signed-in person started can only be continued, checked or cancelled by that person. Before,
  a phone or computer that had been signed out (by a password change, under *Devices*, or because the account was
  disabled) could still finish an upload it had started and replace a file. Uploads through a public link work as
  before, and so do all released apps.
- Wrong passwords sent by strangers no longer keep you out of your own account. A browser that signed in to the
  account before, and a signed-in person re-typing the password for a sensitive change, are counted on their own.
  For this, signing in with a browser sets one more cookie, `cloudy_device` (kept for a year; it only says that
  this browser signed in to this account before). A device that never signed in can still be held up for 15
  minutes while someone is guessing the password; passkeys and signed-in apps are not affected.
- A request with a very long `Accept-Encoding` header could keep the server busy without signing in. Fixed.

## 2.1.3 (2026-11-26)

Fixes from a security review. Nothing to do before you update.

- Changing your own password now also signs out your other devices (the phone and desktop apps), not only other
  web browsers. The device you change it from stays signed in. Before, a lost phone or laptop stayed signed in.
- When an administrator disables an account, the files it shared with other people and groups are no longer
  available to them (its public links already stopped working). They come back if the account is enabled again.
- A public link to a single file can no longer be switched to "can edit" afterwards; only folder links take uploads.
- Sign-in no longer cares about upper and lower case in the username: "Sarah" signs in as `sarah`.
- File and folder names are limited to 255 bytes, what computers and phones can store (about 127 letters outside
  A–Z). Before, longer names were accepted but could not be synced to a computer or saved on a phone. Existing
  names are not changed.

## 2.1.2 (2026-11-21)

Maintenance release. Nothing to do before you update.

- Updated the server's libraries to their latest versions, including the email library (nodemailer 10.6.0).

## 2.1.1 (2026-11-18)

A small fix in the web app. Nothing to do before you update.

- Logging out now goes back to the sign-in page at `/`. Before, the address bar kept the page you were on (for example
  `/files`). When a session expires, the address is still kept, so signing in again brings you back to that page.

## 2.1.0 (2026-11-17)

WebDAV is gone: Cloudy's own apps and the web app are the way in. Nothing to do before you update, unless you use a
WebDAV app.

**Before you update**

- If you open Cloudy in Finder, Windows Explorer, rclone or Cyberduck over WebDAV (`/dav/files/<username>/`), that
  stops working. Use the desktop sync app or the web app instead.

**Removed**

- WebDAV (`/dav/*`), signing in with a username and password over HTTP Basic, and creating app passwords by hand
  (`POST /api/me/app-passwords`). The `fast-xml-parser` library is no longer needed.

**Changed**

- *Settings → Apps & devices* is now *Settings → Devices*: the Android, iPhone and desktop apps signed in to your
  account, each with *Sign out*. Signing out of the apps and resetting a password still sign devices out as before.

## 2.0.0 (2026-11-17)

Cloudy is now about files: calendars, contacts and the translations are gone.

**Before you update**

- **Export your calendars and contacts first** if you still need them (from the 1.20 web app, or with a CalDAV /
  CardDAV app such as Thunderbird or DAVx⁵). 2.0 deletes them from the database on its first start, and there is no
  way back.
- Phones and computers that sync calendars or contacts with Cloudy over CalDAV or CardDAV stop syncing; remove those
  accounts from them.
- Update the apps too: Android 1.20, iPhone 1.18 and desktop 1.4 match this server. Older apps still work for files,
  but their Calendar and Contacts screens show errors.

**Removed**

- Calendars and contacts: the web pages, `/api/calendars`, `/api/addressbooks`, contacts import and export, CalDAV
  and CardDAV under `/dav/calendars/` and `/dav/addressbooks/`, and the `/.well-known/caldav` and `/.well-known/carddav`
  redirects. The database tables `calendars`, `calendar_objects`, `addressbooks`, `cards` and `dav_changes` are
  dropped.
- Languages: the web app and the emails are in English only. The Language setting (web and apps) and the account's
  `language` field are gone.

**Unchanged**

- WebDAV for files (`/dav/files/<username>/`) for Finder, Windows Explorer, rclone and Cyberduck, with app passwords.
- The account's time zone, used for share links that expire at the end of a day.
- File names in any language, including right-to-left scripts, still show correctly.

## 1.20.1 (2026-11-15)

A fix for the web app's new look. Nothing to do before you update.

- The checkboxes in front of files and folders (Files, Recent, Favorites, shared items, search results and Deleted
  files) are always shown again, with a clearer outline that also stands out in the dark theme. 1.20.0 showed them
  only while the mouse was over a row, so they were easy to miss.

## 1.20.0 (2026-11-15)

A new look for the web app, profile pictures, and invitations. Nothing to do before you update.

**New look**

- The web app now looks like the Cloudy website: the navigation sits on the night-sky blue of the logo, the page
  itself is quiet and white, and text is set in IBM Plex (IBM Plex Sans Arabic for Arabic). The fonts are served by
  your server; the web app still makes no requests anywhere else.
- File types have the same colours as in the Android and iPhone apps; documents, spreadsheets and presentations
  each get their own icon.
- **Settings** has tabs: *Account* (profile picture, name, email, language, time zone, storage, delete account),
  *Security* (password, passkeys, two-factor) and *Apps & devices* (WebDAV/CalDAV addresses, app passwords).
- **Administration** moved from the sidebar into the menu under your picture (top right). The menu shows your name
  and username (which opens Settings), *Administration* for administrators only, and *Log out*. Administration has
  tabs too: *Users*, *Groups*, *Email*, *Limits*. Anyone else who opens `/admin` is told the page is for
  administrators; the server refuses their requests as before.
- Press `/` anywhere to jump to the search box.

**Profile pictures**

- Everyone can add a profile picture under *Settings → Account*. The browser crops the middle of the picture to a
  square and makes it small (at most 512 px) before sending it. The server also removes what a picture says about the
  photo (place, camera, comments) before storing it, whichever app sends it: everyone signed in can see it.
- Pictures show in the top bar, in Administration, next to the people a file is shared with, and under
  *Shared with you*. Administrators can remove someone's picture under *Administration → Edit user*.

**Invitations**

- Administrators can invite people instead of choosing a username and password for them: *Administration →
  Users → Invite someone*. With email set up, the person gets an email with a link; without email, you get the link
  to send yourself. The link works once and for 7 days; the person chooses their own username and password and is
  signed in straight away.
- Invited accounts are never administrators; give the role later under *Edit user* if you want. Pending invitations
  are listed above the users, where you can send them again, make a new link or withdraw them.
- New usernames (invited or created by you) start with a letter or a digit, and can't be another account's email
  address. Existing accounts keep their names.

## 1.19.1 (2026-11-15)

A fix for invitations in the calendar. Nothing to do before you update.

- **Invitations to one meeting of a series** (synced into Cloudy by a phone's or computer's calendar app): 1.19.0
  showed them, but saving a change to one failed with "Not an event". Each such meeting now has its own address, so
  editing or deleting it changes that meeting only, also from the apps as they are. A repeat can't be set on one
  (it belongs to a series kept elsewhere); the editor says so.
- The apps that came with this release (Android 1.18.0, iPhone 1.17.0) use the server's thumbnails in their grid view,
  send the phone's time zone with new events and link end dates, and check link passwords (at least 4 characters)
  before sending them. Older app versions keep working with this server.

## 1.19.0 (2026-11-15)

A new Files page in the web app, thumbnails, time zones in the calendar, and the rest of the fixes from the full
review. Nothing to do before you update. Good to know:

- The image is about 140 MB larger (libvips, which makes the thumbnails).
- On the first start, file names are converted once to one Unicode form, and the type of files renamed in older
  versions is corrected (see *Server* below). On a large server this takes a little while before the web app answers.
- With your own PostgreSQL (`DATABASE_URL`), search ignores accents only if Cloudy may add PostgreSQL's `unaccent`
  extension (a trusted extension: the database owner may). Otherwise search works as before and the log says why.

**The Files page**

- **Dragging files in from your computer** (files or whole folders): a strip at the top names the folder they will
  go to: the folder on screen, or the folder under the pointer, which lights up. A drop anywhere in the window
  counts; one that missed the list used to open the file in the browser tab instead. Pages that take no files
  (Recent, Calendar…) say so.
- **Moving by dragging:** items dragged onto a folder, or onto a folder in the path above the list, move there. The
  message names the folder and offers *Undo*.
- **Same names:** when files with the same names are already there, you are asked once for all of them:
  *Replace*, *Keep both* or *Skip*. *Keep both* also works when a folder has the file's name.
- **List or grid, and sorting** by name, date modified or size (numbers in natural order: 2 before 10), from the
  toolbar or the column headings. Both are remembered.
- **Thumbnails** of photos (JPEG, PNG, GIF, WebP, HEIC, AVIF, TIFF) and of the first page of PDFs in the grid,
  also on public links. They are made the first time they are shown, kept in the data volume (`cache/thumbs`) and
  removed after 60 days unused.
- Big folders open at once: the rest of the list is drawn as you scroll (Ctrl+F / ⌘F draws it all, so the browser's
  find sees every name). Back returns to where you were in a folder, and so do your own changes (a rename, a star).
- In the list: Shift-click selects a range, Ctrl-click (⌘-click on a Mac) adds one item, Ctrl+A (⌘A) selects
  everything, Delete moves to the trash, F2 renames, Escape clears the selection. The list is one stop for the Tab
  key (it was three per row): the arrow keys move along it, and Shift+F10 or the menu key opens a row's actions.
- The toolbar stays in view while you scroll. Phones get one "+" button for uploading and creating.
- The upload panel folds into its header, counts the files, has *Cancel all*, and uploads empty folders too. An
  upload that ends no longer clears the items you ticked meanwhile.
- Search finds names whatever their accents (é = e) and also looks inside folders shared with you. It shows up to
  200 results and says when there are more. Search results and Recent have *Show in folder*.
- Public links: grid, thumbnails and sorting; on upload links files can be dropped anywhere on the page.
- In a folder shared with you, the sidebar marks *Shared with you*. A change to the share reaches the open folder at
  once (it becomes editable or read-only), and when the share is taken away the page says so.
- Deleting in someone else's folder says that the items go to the owner's trash, where only the owner can restore
  them (the message pointed to your own trash, where they never appear).
- A refused name says why (a slash, more than 255 characters, "." or "..", control characters).
- On phones, the date (and in Search the location, in *Shared with you* the owner) shows under each name, since
  those columns do not fit.
- The storage line in the sidebar follows changes; it was read once, at sign-in.
- Logging out while files are uploading asks first, then stops them (the upload panel stayed on the sign-in page).
- An unknown address shows "Page not found" instead of your files.

**Viewer and text editor**

- Saving a text file that someone changed after you opened it asks before overwriting their version.
- Back closes the viewer (it left the folder). Unsaved text asks before closing, also when the tab is closed.
- When your sign-in expires while you edit, you sign in again in a dialog and keep the text.
- Files that are not UTF-8 text open read-only (saving would have damaged them). A byte order mark and Windows line
  endings are kept when saving.
- The title shows "3 of 10". Videos and audio no longer start playing by themselves. A video or picture this browser
  cannot play (AVI, MKV, some phone videos) says so and offers the download.

**Calendar**

- New *Settings → Time zone* (set from your browser when you first sign in). Events made or changed in the web app keep
  their time zone, so a weekly 9:00 meeting stays at 9:00 after a daylight-saving change; they were stored in UTC.
  Changing an event keeps the times you did not touch exactly as your phone or calendar app wrote them (editing a
  series made on a phone moved it before).
- The week starts on the day usual for your language and region. *New event* starts in the month on screen.
  An event that runs past midnight shows when it ends on the next day ("– 02:00") instead of its start time again.
  A calendar that could not be loaded says so.
- An invitation to one occurrence of someone else's repeating event (stored without the series) now shows up.

**Contacts**

- Saving a contact in the web app keeps the details the form does not show (more phone and email types, labels,
  groups, other addresses, departments…). They were removed. A display name you chose ("Mom", "Dr. Anna Maria
  Meier") stays too; it was rebuilt from the first and last name at every save, also from the phone apps.
- Contacts with only a phone number or an email address can be saved.
- Importing: Outlook CSV files in German, French and Spanish, phonetic name columns ignored, folded lines in vCard
  2.1, and contacts with only a name are no longer imported twice when the same file is imported again.
- The editor asks before unsaved changes are left behind (another contact, another address book, an import, another
  page, closing the tab); on phones, *All contacts* goes back to the list.

**Sharing**

- Public links can have a label (who you sent it to, for example), shown in *Shared by you*.
- Link passwords need at least 4 characters.
- A link's expiry date now lasts until the end of that day in your time zone. It ended at midnight UTC, up to a
  day early.
- You can share with someone by their display name as well as their user name. The share dialog and *Shared by
  you* name people by their display name.

**Accessibility, phones and tablets**

- Stronger contrast for grey text, touch targets of at least 40 px, focus moves to the page after you navigate,
  and the search field shows a focus ring.
- Dates and the first day of the week follow your region: English in Britain shows 15/11/2026 and weeks starting on
  Monday (the US form was used everywhere).
- *Administration* fits a phone: *Edit* and *Delete* stay in view, Email and Groups are left out there.
- Tablets in portrait (768 px wide and more) get the sidebar instead of the phone layout.
- *Settings → Password* asks for the new password twice and can show it. Changing the language on the sign-in page
  keeps what you typed. *Sign in with a passkey* is hidden on plain IP addresses, where passkeys cannot work. When
  email is off, the *Forgot password?* page says to ask an administrator.

**WebDAV** (programs that sync or mount Cloudy)

- Programs that save by writing a temporary file and renaming it over the original (many editors, Office on a
  mapped drive) no longer replace the item: its shares, public links and favorite stay, and the old content becomes
  a version. The links stopped working before.
- `If-Match` and `If-None-Match` are honoured for uploads, deletes, moves and copies (412 when the file changed).
- `PROPFIND` with `Depth: infinity` is refused the standard way (403, `propfind-finite-depth`), and the program
  then lists folder by folder. It got one level, as if every subfolder were empty.

**Server** (for app and script developers)

- File names are stored in one Unicode form (NFC), so "é" typed on a Mac and on Windows is the same name. On the
  first start, existing names are converted once; an item whose converted name is already taken in its folder gets a
  free one, such as "Café (2).txt" (WebDAV programs could not tell the two apart). Renames and copies now update a file's type (`mime`); files renamed before get theirs on that start.
- `GET /api/nodes/:id/thumb` and `GET /api/public/:token/nodes/:id/thumb` (WebP; add `?v=<etag>` to cache it for
  good). `GET /api/me` has `thumbnails` (whether this server makes them) and `timezone`; `PATCH /api/me` takes
  `timezone`.
- Uploads accept `onConflict: "rename"` (keep both). `PUT /api/nodes/:id/content` honours `If-Match` (412).
- JSON answers and the web app's files are compressed (gzip or Brotli) when the client accepts it.
- Copying a folder takes a few database statements per folder level instead of several per item: 900 files copy
  in a quarter of a second.
- Creating a group with a name that exists answers 409 instead of an error.
- Folders can be nested at most 250 levels deep (creating, moving or copying deeper is refused): every change walks
  a folder's parents, and no computer could sync such a tree.
- Share lists (`GET /api/nodes/:id/shares`, `/api/shares/outgoing`) have `shareWithName`, the person's display name.
- Calendars and address books no longer advertise `COPY` and `MOVE` in `Allow` (they refused them).

## 1.18.1 (2026-11-15)

Security and reliability fixes from a full review of the server and the web app. **Update soon**: one of them lets
anyone who can reach the server stop it. Nothing to do before you update.

**Security and availability**

- A malformed request could stop the server, without signing in. It now gets an error answer.
- The limit on wrong passwords (10 per address, 30 per account in 15 minutes) could be outrun by sending many
  guesses at the same moment. Each guess now counts as it starts. The same applies to two-factor codes, link
  passwords and WebDAV/CalDAV/CardDAV sign-ins.
- A calendar or contacts app still holding an old password no longer locks the household out: its repeated failures
  count once, not once per sync. Confirming your password in Settings no longer counts failures from such apps.
- Some crafted inputs (a contacts import, an email address, a calendar object) could keep the server busy for
  minutes or longer, so nobody else was served. They are handled at once now.
- Copying a big folder no longer makes other people wait: copies of files are made instantly (hard links; the
  storage folder is one filesystem) instead of byte by byte while holding the folder lock.
- A request body that stops arriving is cut off after a minute. An upload chunk interrupted this way (a phone
  leaving the Wi-Fi) no longer stays "in progress" until a restart, so the retry works.
- Uploaded files are flushed to disk before they are listed. An upload resumed after a power cut continues from
  what actually reached the disk.
- Public links of a disabled account stop working while the account is disabled.
- A password reset by email now also removes the account's passkeys, as it already did its sessions and app
  passwords (whoever had the password could have added one). An administrator's reset leaves them, as before; the
  dialog's "Remove all passkeys" does that.
- People with a read-only share no longer see a file's older versions (which could hold what the owner removed
  before sharing it).
- Downloaded `.js`, `.css`, `.html`, `.svg` and `.xml` files are sent as plain files. Opening and previewing them
  works as before.
- LibreOffice (office previews) no longer receives the server's settings, such as the admin password and the
  database address, and does not load images linked from documents.
- Requests from a reverse proxy while `TRUST_PROXY` is not set are noted once in the log, with what to set.

**Fixes**

- *Move or copy* shows the folder path again (it showed `[object HTMLButtonElement]`), so you can go back up. It
  opens in the item's own folder, and inside a folder shared with you it offers your own files too.
- The selection bar stays in view below the top bar when you scroll, and no longer shows the word "false".
- Messages ("Saved", errors) are visible while the viewer or the editor is open. A failed save looked like a
  successful one.
- *Copy* (share links, WebDAV addresses) works on plain `http://` addresses other than `localhost`.
- Word, Excel and PowerPoint files on public links no longer open as unreadable text.
- Restoring an item whose name was taken meanwhile works (it failed with "Internal server error"); it comes back
  as `name (2)`, and the message says where it went.
- An upload whose last answer was lost on the network is no longer reported as failed (the file was stored).
- Live updates start again by themselves after the server or the proxy was briefly unavailable, and a folder that
  keeps changing (another device uploading many files) now refreshes while it changes.
- Arabic: phone numbers, email addresses, WebDAV addresses and codes read left to right; calendar entries are cut
  at the end of the title, not the start.
- Each page has its own tab title (it was "Files – Cloudy" everywhere).
- A storage quota of 0 means unlimited, as an empty field does. Accounts saved with 0 before could not upload
  anything although every screen said "no quota"; they become unlimited when you update (if you set 0 through the
  API to stop an account from uploading, disable the account instead).
- `PUBLIC_URL` without `http://` or `https://` in front is ignored, with a note in the log saying how to write it
  (passkeys, the email settings and password changes failed with it).
- Requests with invalid input (an empty JSON body, an over-long id, an unknown group for a new user) get a clear
  error instead of "Internal server error"; a failing hourly cleanup step no longer stops the others.

## 1.18.0 (2026-11-14)

Web app improvements. Nothing to do before you update.

- **Clean addresses, no `#`.** The web app's pages now have plain addresses: `https://cloud.example.com/`,
  `/files/12`, `/recent`, `/search?q=report`, `/settings`… instead of `/#/files/12`. Back, Forward and reload work
  as before, and a page can be opened in a new tab. Public links open their folders at `/s/<token>/<id>`. Old
  bookmarks and links with `#/…` still work and switch to the new address. Behind a reverse proxy there is nothing
  to change, as long as it passes every path to Cloudy (the usual setup).
- **Several items as one ZIP.** Selecting files and folders and choosing *Download* now gives one ZIP, named after
  their folder, instead of one download per item. Selecting everything in a folder downloads that folder's ZIP.
  Items with the same name from different folders (search results, favorites) are all kept, as `name (2)`.
- **Select in Deleted files.** Tick some items (or click their rows) and restore or delete only those, instead of
  one at a time or emptying the whole trash.
- Password reset emails link to `/reset#…`: the code after `#` never reaches the server or a proxy's access log,
  and the address bar shows just `/reset` once the page is open. Links in reset emails sent before the update
  still work.

## 1.17.0 (2026-11-14)

Shorter setup files and a hardened container. Your current `docker-compose.yml` and `.env` keep working: nothing
to do before you update. If you later switch to the new files, rename the old ones first and copy your changes
over (see the README link below): a new `docker-compose.yml` doesn't read `DATA_PATH`, `DB_PATH` or `APP_PORT`.

- **Two short files.** `docker-compose.yml` now has only the lines you might change (port, where your files and the
  database live). `.env` has who Cloudy runs as and the first administrator:
  `PUID`, `PGID`, `CLOUDY_ADMIN_USERNAME`, `CLOUDY_ADMIN_PASSWORD`. To switch, follow
  [Moving to the short compose and .env files](docs/guides/install.md#moving-to-the-short-compose-and-env-files-server-117).
  The old names (`APP_USER`, `ADMIN_USER`, `ADMIN_PASSWORD`) still work.
- **Hardened container.** The new `docker-compose.yml` drops every capability except `CHOWN`, `SETUID` and
  `SETGID` and sets `no-new-privileges`. The container uses them only at startup to give its folders to
  `PUID:PGID`, then runs everything as that user with no capabilities left, under `tini` as process 1. If they
  are missing, it stops with a message saying which line to add.
- **Limits in the web app.** Days in the trash, versions kept per file and how long a browser sign-in lasts are
  now under *Administration → Limits* and apply at once, without a restart. On its first start, 1.17 copies your
  `TRASH_RETENTION_DAYS`, `MAX_VERSIONS` and `SESSION_DAYS` values there (values outside 0–3650 days, 0–1000
  versions or 1–365 days are brought to the nearest end and logged). After that, change them in the web app: the
  variables no longer have an effect. Lowering a limit asks for confirmation, because it deletes older data.
- **`TRUST_PROXY` accepts addresses and CIDR ranges**, e.g. `TRUST_PROXY=172.16.0.0/12`. Forwarded headers then
  count only on connections from those addresses. `true` keeps working as before: it believes those headers from
  any client, so use it only when nothing but the proxy can reach the port.
- **The example admin password is never used.** If `CLOUDY_ADMIN_PASSWORD` is empty or still the example from
  `.env.example`, the first start generates a random password and prints it to the log.

## 1.16.2 (2026-11-11)

Security hardening in the web app, no changes to the API or the data.

- Moving files by drag and drop only accepts drags that started in Cloudy: something dragged in from another web page
  can no longer make the web app send a request to a different address on your server.
- Folder links (`#/files/<id>`) only accept numeric ids.

## 1.16.1 (2026-11-11)

Maintenance release, no changes to the API or the data.

- Updated server libraries: `pg` 8.23, `nodemailer` 10.4, `fast-xml-parser` 5.12.

## 1.16.0 (2026-11-09)

Faster syncing for the desktop app.

- Files now carry a SHA-256 of their content (`sha256` in the file JSON of folder listings, `GET /api/nodes/:id` and
  the other file lists; folders have none). It is computed while a file is uploaded, so uploads are not slower. Files
  stored by older versions are hashed in the background after the update, one at a time, so for a while after the
  first start some files show no hash yet (`null`); on large servers this can take a while and reads every file once.
- The answer to the last chunk of an upload now contains the whole file entry (etag, modified time, hash…), the same
  as a folder listing, so apps no longer need to ask for it again. Upload links still answer with name and size only.
- Older apps keep working: both are additions.

## 1.15.1 (2026-11-09)

- Removed `GET /api/diagnostics`. Only the Android app's Connection check used it, and that check is gone from
  Android 1.15. On older Android versions, the check now shows "Server too old for the full check"; everything
  else works as before.

## 1.15.0 (2026-11-06)

- No changes to the server (release process test). There is no 1.14.0.

## 1.13.0 (2026-11-04)

Security and bug fixes from a full review.

- Creating an app password, setting up two-factor sign-in and changing your email now ask for your password.
- Resetting a password (by email or by an admin) also signs out every app password of that account.
- When an account is deleted, the shares it made are removed too.
- Sign-in rate limits now also count per account and per IPv6 network, including WebDAV clients and share-link
  passwords. A correct app password is never blocked, so an old client with a wrong password can't lock out good ones.
- Upload links never overwrite a file that is already there.
- Calendar events with endless repeat rules can no longer stall the server.
- Web app: many fixes and better keyboard and screen-reader support.

## 1.12.0 (2026-11-03)

- People can delete their own account: web app → Settings, or in the Android and iPhone apps (More → Delete account).
  It removes everything, including trash, versions, shares and calendar/contact data. The last active admin can't
  delete themselves.

## 1.11.2 (2026-11-03)

- No changes to the server (release process test).

## 1.11.1 (2026-11-02)

- Many changes at the same time (uploads, renames, moves, deletes from several clients) no longer fail with
  errors; folder sizes stay correct.
- Stopping the container is faster and clean: live-update connections close and running requests finish.
- A database connection that drops no longer stops the server.
- Downloads: an aborted ZIP download no longer leaks open files; `If-Range` is supported.
- Unfinished uploads are removed one day after their last part arrived.
- File names that start or end with a space are now refused instead of being changed silently
  (some WebDAV clients kept re-uploading them).

## 1.11.0 (2026-11-02)

Security fixes and a new look.

**Before you update:** password-reset and share emails now use `PUBLIC_URL` for their links (or the address you
used when you saved the email settings), never the address of the incoming request. Set `PUBLIC_URL` in `.env`, or
open Admin → Email once from your public address and save.

- Sign-in cookies are marked `Secure` when `PUBLIC_URL` starts with `https://`.
- Brute-force limits per account, also for changing your password, turning off two-factor sign-in and adding passkeys.
- Changing your password signs out your other sessions.
- Uploads check your quota before they start, also over WebDAV.
- Office previews run with memory limits, and macros and links in documents are turned off.
- Fixed a path problem in cancelling uploads.
- New app icon and a refreshed web app.

## 1.10.3 (2026-10-27)

- Mounting Cloudy in the macOS Finder (Connect to Server, WebDAV) takes a moment instead of 90 seconds.

## 1.10.2 (2026-10-25)

- Parallel uploads into the same folder no longer get stuck (found with the new desktop app).

## 1.10.1 (2026-10-25)

- Web app: select several files at once (long-press on touch screens, right-click or ⋯ → Select) and move, copy,
  download, favorite or delete them together.

Older versions: see the [git history](https://github.com/Fahed-Alhammadi/Cloudy/commits/main/server).
