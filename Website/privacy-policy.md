---
layout: default
title: Privacy Policy
description: How the Cloudy apps for Android, iPhone and desktop handle your information.
---

# Privacy Policy

Last updated: December 30, 2026

This privacy policy explains how the **Cloudy** apps for Android (package `io.cloudy.app`), iPhone (bundle ID `io.cloudy.app`) and
desktop computers (macOS, Windows and Linux, `io.cloudy.desktop`) handle your information.
The table below describes the Android app; the [iPhone app](#iphone-app) and [desktop app](#desktop-app) sections list where they differ.
Cloudy is developed by Fahed Alhammadi ("we", "us"). The source code is public at
<https://github.com/Fahed-Alhammadi/Cloudy>.

## In short

- Cloudy is an app for **your own Cloudy server**, which you, your company or someone you trust runs ("self-hosted").
  The app sends your data only to the server address you enter when you sign in.
- **We, the developer, do not run that server and do not receive, collect, store or sell your data.**
- The app contains **no advertising, no analytics and no tracking**. The optional document scanner is provided by Google Play
  services (see below).

## Who is responsible for your data

Your files, photos and account live on the Cloudy server you sign in to. The person or organization that operates that server (the "server operator") decides how that data is stored, backed up and deleted, and is responsible for it. If you have questions about the data on a server, contact its operator. If you run your own server, that is you.

## What the app accesses and why

| Information | When and why | Where it goes |
|---|---|---|
| **Server address, username and password** | When you sign in. The password (and, if you use two-factor authentication, the one-time code) is sent once to your server, which returns a device token. The password is not stored on the phone. If you sign in with a passkey instead, the app opens your server's sign-in page in the system's sign-in sheet; the passkey stays on your device or in your password manager, and only a one-time code comes back to the app. | Your server only |
| **Device token** | Kept so you stay signed in. You can see and revoke it in the app (**More**, then your account) or in Cloudy's web interface (**Settings → Security**). | Stored in the app's private storage on your phone |
| **Device name** (manufacturer and model, e.g. "Samsung SM-S911B") | Sent at sign-in to label the device token, so you can recognize it in the list of signed-in devices. | Your server only |
| **Files and folders** | When you browse, open, upload, download, share, rename, move or delete files, edit text files, or mark files "available offline". Office documents are converted for preview by your server. Until an upload is finished, cancelled or you sign out, the app keeps a note of it on the phone, and a copy of a file you shared to it, so that the upload goes on if Android closes the app. If your server ends the sign-in (for example because the device was removed there), they stay on the phone and the upload goes on after you sign in to the same account again; they are deleted if another account signs in. | Your server; offline copies and temporary previews are stored in the app's private storage. When you use **Send to…**, the file goes to the app you pick (for example WhatsApp or email) |
| **Files you open** | When you open a file in the app's viewer (or in the web app), the app tells your server, so the file shows at the top of **Recent**. The server keeps the last 200 files you opened, only for your own Recent list: other people and the server's administrators do not see it, and it is deleted with the file or your account. *Remove from Recent* and *Clear Recent* also forget those openings (server 2.13 or newer). Sync, offline copies and photo backup do not count as opening a file. | Your server only |
| **Photos and videos** (permission: *Photos and videos*) | Only if you turn on **Photo backup**. The app then reads photos and videos from your gallery and uploads new ones to your server in the background. You can also pick individual photos or videos to upload. | Your server only |
| **Document scans** | Only when you tap **Scan document**. The scanner is Google's ML Kit document scanner, which runs inside Google Play services: it opens the camera in its own screen and processes the pages on your phone. The app itself has no camera permission and receives only the finished PDF, which it uploads to the folder you chose. Google Play services may send diagnostic and usage information about the scanner to Google ([Google's privacy policy](https://policies.google.com/privacy)). | The PDF goes to your server only |
| **App lock** | Only if you turn on **App lock**. Android asks for your fingerprint, face or screen lock; the app only learns whether it succeeded and never sees biometric data. | Stays on your phone |
| **Network state** | To run photo backup and offline sync only on the network you allow (for example Wi-Fi only). | Stays on your phone |

The app does **not** request access to your location, camera, microphone, phone calls, SMS or phone contacts (the document scanner uses the camera through Google Play services, as described above), and it does not collect advertising IDs or device identifiers.

Android asks for the *Photos and videos* permission only when you turn on photo backup; you can change it any time in Android's app settings.

## iPhone app

The iPhone app works like the Android app above, with these differences:

- **Device name:** the iPhone model (for example "iPhone (iPhone17,1)") labels the device token. The phone's own name is not sent.
- **Device token:** stored in the iOS Keychain on this device only. It is not synced to iCloud Keychain or included in backups to other devices.
- **Photos and videos:** when you upload single items you pick them with the system photo picker, so the app only receives the
  items you select. The app reads your photo library only if you turn on **Photo backup** (More → Camera Backup): iOS then asks
  for access to all photos, and the app uploads your photos and videos, as original files, to the folder you chose on your server.
  A backup starts while the app is open, and iOS may finish it after you leave the app or lock the iPhone; they go straight from your iPhone to your server and nowhere else. The app keeps a list of what it has uploaded on the iPhone, so nothing is sent twice: it names photos by the
  identifiers your iPhone gives them and holds no pictures. Turning Photo backup off or signing out stops the uploads; the
  list is removed when another account signs in on this iPhone, when you delete your account in the app, or when you delete
  the app. If you save a file to Photos from the share sheet, iOS asks for permission to *add* to your library.
- **Files:** downloaded copies for preview and sharing are kept in the app's cache, which iOS may clear at any time. Files and folders
  you mark **available offline** are kept in the app's private storage until you remove them, and are left out of iCloud and
  computer backups. Signing out deletes both.
- **Document scans** use Apple's built-in document camera (VisionKit). The camera is used only while you scan; pages are processed on the
  iPhone and only the finished PDF is uploaded to your server. No Google services are used.
- **App lock** uses Face ID, Touch ID or your passcode through iOS. The app only learns whether it succeeded.
- **Share to Cloudy:** the app's share extension appears in other apps' share sheets. The files you choose there are uploaded to your
  server with the same device token as the app, into the folder you pick; the extension reads nothing else. A copy stays on the iPhone only until the upload is finished, cancelled or you sign out (see *Keeping and deleting your information* for the case that your server ends the sign-in).
- **Cloudy in the Files app:** while you are signed in, Cloudy appears under *Locations* in Apple's Files app (and in other apps'
  open and save dialogs). It shows the files on your server using the app's device token. Files you open there are downloaded to
  storage that iOS manages for the Files app and may remove when space is needed; files you save or change there are uploaded to
  your server. Signing out, or turning on App Lock, removes those copies from the iPhone. The Files app
  then still lists Cloudy, but shows no files until you sign in or turn App Lock off.
- **Local network:** iOS may ask to allow access to devices on your local network. This is only used to reach a Cloudy server at a local address.
- **Permissions:** iOS asks for each permission only when you use the feature that needs it: local network when you sign in to a server
  at a local address, camera when you scan a document, photos when you turn on photo backup or save a picture to your library, Face ID
  when you turn on the app lock. Each one is optional and can be changed later in the iOS Settings app. To show the local-network dialog the app briefly announces
  and looks for a Bonjour service named `_cloudy._tcp` on your network; nothing is sent to your server or anyone else.
- The app contains no advertising, analytics or tracking, and does not use Apple's advertising identifier. Apple's privacy policy applies
  to the App Store.

## Desktop app

The desktop app (macOS, Windows, Linux) only syncs files; it has no photo backup or scanner. Where it differs:

- **Files:** it keeps a folder you choose on your computer in sync with your files on your server: new and changed files are uploaded,
  changes on the server are downloaded, and deletions on either side are repeated on the other (to the server's trash or your
  computer's trash). It reads only that folder, and only the server folders you leave selected are copied to your computer.
- **Device name:** your computer's name (for example "Desktop (my-laptop)") labels the device token on your server.
- **Device token:** stored in your operating system's password store (the Keychain on macOS, Credential Manager on Windows,
  the Secret Service on Linux), not in a file. If that store refuses it, the token is kept only in memory until Cloudy
  quits. Signing out revokes it on the server. On a Linux
  computer without a keyring, the token is kept only in memory until Cloudy quits, unless you tick "Stay signed in after
  Cloudy quits" when signing in: then it is stored with the settings (readable only by your user account) without encryption.
- **Sync badges in the file manager:** a small add-on that comes with the app (Finder on macOS, File Explorer on Windows,
  GNOME Files, Nemo, Caja and Dolphin on Linux) shows whether items in your sync folders are synced. It asks only the
  Cloudy app on the same computer (a connection that never leaves your computer) and sends nothing anywhere else. You can
  turn it off in Cloudy's Settings (on macOS also in System Settings). On Windows it is off until you turn it on.
- **Updates:** see below. There is no advertising, analytics or tracking.

## App updates

The Android and iPhone apps are updated by Google Play and the App Store; they do not check for or download updates themselves. Google's and Apple's privacy policies apply to their stores.

The desktop app checks for a new version once a day (and when you click *Check for updates*) by reading the newest Cloudy
release on GitHub, and downloads new versions from GitHub. You can switch the daily check off in the app's Settings. These requests carry no account or file information; like any website,
GitHub sees your IP address and the app's name and version ([GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement)).

The Cloudy server looks for a new version once a day by downloading the project's public change log
from GitHub, so its administrator can see in Administration → Updates whether one is available. The request carries no
account, file or server information; GitHub sees the server's IP address. The administrator can switch it off in
Administration → Settings. The server never updates itself.

## Sharing of information

We do not sell, rent or share your information with anyone, and we do not have access to it. The apps send data only to:

- the Cloudy server you sign in to (see above);
- Google Play services, only when you use the document scanner (see above);
- GitHub, only for the desktop app's and the server's update checks and the desktop app's downloads (see [App updates](#app-updates)).

When you share a file or a link, the information goes only to the people or apps you choose.

Your server operator may set up email so the server can send messages such as password reset links or "a file was shared with you" notices. Those emails are sent by your server, using the email address in your Cloudy profile, through the mail service the operator chooses.

## Security

- The app talks to your server over the address you enter. **Use an `https://` address**: the connection is then encrypted in transit (TLS). Plain `http://` is only meant for servers on a private home or office network.
- The device token and offline files are kept in the app's private storage, which other apps cannot read. The app opts out of Android cloud backup, so this data is not copied to a backup service.
- Your server stores passwords only as one-way hashes, and supports two-factor authentication and passkeys.

## Keeping and deleting your information

- **On your phone:** signing out removes the device token and revokes it on the server, and deletes uploads that are still waiting. If your server ends the sign-in instead (for example because the device was removed there), uploads that are still waiting stay on the phone with their copies. They go on after you sign in to the same account on the same server, and are deleted if another account signs in or you delete your account in the app. Uninstalling the app (or, on Android, *Settings → Apps → Cloudy → Clear storage*) deletes everything the app stored on the phone, including offline copies. On an iPhone, iOS may keep the device token in its Keychain after the app is deleted: the app never uses it again and removes it when it is installed and opened again. To revoke it on the server too, sign out before deleting the app, or revoke the device under *Signed-in devices*.
- **On your server:** you can delete your own files in the app or the web interface. Deleted files go to the trash first, and the server deletes them permanently after a retention period that the operator sets (30 days by default).

### Deleting your account

You can delete your Cloudy account and all its data yourself, at any time:

- **Android app:** open *More*, tap your account at the top, tap *Delete account* and confirm with your password (older versions: tap your profile picture and open your account at the top of Settings).
  (Older versions: *More → Delete account*.)
- **iPhone app:** open *More*, tap your account at the top, tap *Delete account* and confirm with your password (older versions: tap your profile picture and open your account at the top of Settings).
  (Older versions: *More → Delete account*.)
- **Web:** sign in to your server in a browser, open *Settings → Delete account* and confirm with your password.

This permanently deletes, on your server, your account and everything in it: your files (including the trash and
older versions), shares and public links, and signed-in devices. Nothing is kept,
and it can't be undone. Files and links that others shared with you stay with their owners. The app also removes what it
kept on your phone (offline copies, cached previews) and signs you out.

If you can no longer sign in, ask your server operator: they can delete your account under *Administration → Users*.
Server backups the operator makes are outside the app's control; ask them how long they keep backups.
The only administrator of a server can't delete their own account until another user is made an administrator.

## Children

Cloudy is not directed at children under 13 and we do not knowingly collect information from children. Accounts are created and managed by the server operator.

## Changes to this policy

If this policy changes, we will update this page and the "Last updated" date above. Significant changes will also be mentioned in the app's release notes.

## Contact

Questions about this policy or the app:

- Email: [alhammadi.team@gmail.com](mailto:alhammadi.team@gmail.com)
- GitHub: <https://github.com/Fahed-Alhammadi/Cloudy/issues>

For questions about the data stored on a particular Cloudy server, contact that server's operator.
