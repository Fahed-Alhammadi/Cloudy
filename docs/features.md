# Everything Cloudy does

The full list, grouped by what it is for. The [README](../README.md) has the short version, and
[the apps guide](guides/apps.md) says what each app does.

## Files

- A list or a grid with thumbnails of photos (HEIC too) and PDFs, sorted by name, date or size.
- Drag files or whole folders from your computer onto the page or onto a folder: a strip at the top names where they go.
  A name that is taken asks: replace, keep both or skip.
- Uploads that carry on after a lost connection, and that you can pause, resume and retry from the uploads panel.
  Many small files go up together in one request.
- Previews for pictures, video, audio and PDF. Text files (`.txt`, `.md`, `.csv`, …) can be edited in the browser and the
  phone apps.
- Versions of every file, deleted files kept in the trash for a set number of days, favorites.
- Recent files: the ones you open, add or change. Take one off Recent, or clear it, and the files stay where they are.
- Search that ignores accents and includes folders shared with you.
- Download a folder, or several items, as one ZIP.
- Live updates: file lists in the browser, the phone apps and the desktop app update by themselves when files change
  anywhere (another device, a share).

## Office documents

Opening a `.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods`, `.odp`, `.rtf` (or older `.doc`, `.xls`, `.ppt`) file shows a
read-only preview in the browser and in the apps. The built-in LibreOffice turns the document into a PDF the first time
it is opened (usually a second or two), inside the same container, and keeps the result until the file changes. To change
a document, download it and upload the new version: Cloudy keeps the old one under *Versions*.

## Photos

- Photos in the web app and the phone apps: every picture and video by the date it was taken, filtered by kind.
- Camera backup from Android and the iPhone, on Wi-Fi only if you like. On the iPhone, a
  backup starts when Cloudy is opened and continues after it is closed or the iPhone is locked.
- *Check server again* finds backed-up photos that are missing on the server, for example after it was set up anew, and
  uploads them again.

## Sharing

- With people or groups, read-only or editable. People can get an email when something is shared with them.
- Public links with a password, an expiry date, and uploads into the shared folder if you allow them.
- Shared lists what is shared with you, by you, and through links.

## On your phone

- Android and iPhone apps with five tabs: Home, Files, Photos, Shared and More.
- *Share to Cloudy* from any app, and whole-folder uploads. An upload goes on when the phone closed the app in between.
- Document scanner to PDF, offline files and folders, a Transfers screen, light or dark, app lock.
- On the iPhone, Cloudy in Apple's Files app.
- Sign in with a password or a passkey (server 2.7 or newer).

## On your computer

- One desktop app for Mac, Windows and Linux that keeps a folder in sync both ways.
- Pick folders and subfolders; several accounts at once, each in its own folder.
- Renames and moves are not sent again, edits in two places keep both copies, deletions go to the trash.
- Badges in Finder, File Explorer, GNOME Files, Nemo, Caja and Dolphin.
- Overview, transfers (cancel, retry), activity (clear it or remove one entry; your files stay) and conflicts (keep
  both, this computer's or the server's).
- Upload and download speed limits, your own ignore rules, a panel at the menu bar or tray
  icon with status, recent activity and the main actions; a double click opens the window (GNOME shows a short
  menu instead).
- Updates itself, with signed packages.

## People and security

- Invitations by email or link: people choose their own username and password.
- Profile pictures and groups.
- Passkeys, two-factor codes from an authenticator app with recovery codes, and one sign-in per device that you can
  revoke.
- Repeated wrong passwords are slowed down per address and per account.
- Password reset by email, share notifications and security notices through your own mail server.
- Delete your own account, and everything in it, from the web or the apps.

## Administration

In the web app's left sidebar, for administrators only:

- An overview of the server's health: storage, users, files, the container's CPU and memory, and its services.
- Users and invitations, groups, storage per person, every public link, signed-in devices.
- Security events with a CSV export, email settings, background jobs you can run now, logs, updates and settings.
- Rules: turn public links off, require a password or an expiry date on links, require two-step verification.

## Known limits

- ZIP downloads have no ZIP64 support, so they must stay under 4 GB and 65,535 entries.
- No server-side encryption, external storage or full-text search yet.
- The desktop app syncs your own files (not "shared with me") and downloads every selected file: there are no online-only
  placeholders yet.
- Office documents are view-only.
