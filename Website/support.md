---
layout: default
title: Support
description: Help with the Cloudy server and the apps for Android, iPhone, Mac, Windows and Linux.
---

# Support

Help with the Cloudy server and the apps.

## Signing in

The apps connect to a Cloudy server that you, your company or someone you trust runs. There is no sign-up: the
server's admin creates your account, or sends you an invitation link where you choose your own username and
password (the link works once, for 7 days). Enter the server's address (for example `https://cloud.example.com`), your
username and your password. If you added a passkey on the web (*Settings → Security*), you can tap *Sign in with a
passkey* instead: the app opens your server's sign-in page, you confirm with the passkey there and the app is signed in.
This needs HTTPS and server 2.7 or newer. If you don't have a server yet, the [install guide](https://github.com/Fahed-Alhammadi/Cloudy/blob/main/docs/guides/install.md)
sets one up in a few minutes.

If the app can't reach your server:

- Check that the address opens in your phone's or computer's browser.
- From outside your home network, the server needs HTTPS through a reverse proxy
  ([how to set it up](https://github.com/Fahed-Alhammadi/Cloudy/blob/main/docs/guides/install.md#behind-a-reverse-proxy-https)).

Forgot your password? Use *Forgot password* on the web sign-in page if your server sends email, or ask the server's admin
to reset it.

## Updating

- **Android and iPhone:** updated by Google Play and the App Store (TestFlight during the iPhone beta).
  To test the iPhone app, install Apple's [TestFlight](https://apps.apple.com/app/testflight/id899247664) app,
  then open the [beta link](https://testflight.apple.com/join/X1M6sYZm) on your iPhone.
- **Mac, Windows and Linux:** the app checks for new versions once a day and downloads them by itself; choose
  *Restart to update* in the menu to install one.
  *Settings → Check for updates* checks right away, and the switch below it turns the daily check off.
  A Linux AppImage older than 3.2.2 cannot update itself: download the newest one once from the
  [releases page](https://github.com/Fahed-Alhammadi/Cloudy/releases/latest).
- **Server:** run `docker compose pull && docker compose up -d`. Read [what changed](https://github.com/Fahed-Alhammadi/Cloudy/blob/main/CHANGELOG.md)
  first: some versions ask you to change a setting.

## Clearing Recent

Recent lists the files you opened, added or changed lately. To take files off it without deleting them:

- **Web:** in *Recent* or on *Home*, open a file's menu and choose *Remove from Recent* (select several files to remove
  them together). *Clear Recent* at the top of the Recent page empties it.
- **iPhone:** swipe a file in Recent and tap *Remove*, or choose *Remove from Recent* in its menu. *Clear Recent* is in the
  Recent page's menu.
- **Android:** choose *Remove from Recent* in a file's menu, or select several files. *Clear Recent* is in the Recent
  page's menu.
- **Mac, Windows and Linux:** the desktop app's *Activity* page has *Clear activity*, and *Remove from list* in each
  entry's menu. This also empties *Recent activity* in the menu at Cloudy's icon.

The files themselves stay where they are, on your devices and on the server. A file shows up in Recent again when it is
opened, added or changed later. *Delete* is still in each file's menu, and moves the file itself to Deleted files. The
phone apps and the web need server 2.13 or newer for this.

## Deleting your account

In the web app open *Settings → Delete account*, or in the phone apps open *More*, tap your account at the top and tap *Delete account* (versions before iPhone 1.25 and Android 1.26: tap your profile picture and open your account at the top of Settings), then confirm with your password. This
deletes your files and shares from the server. Details are in the
[privacy policy](https://fahed-alhammadi.github.io/Cloudy/privacy-policy.html#deleting-your-account).

## Reporting a problem

Many problems have a quick answer in the [list of usual problems](https://github.com/Fahed-Alhammadi/Cloudy/blob/main/SUPPORT.md) and the
[documentation](https://github.com/Fahed-Alhammadi/Cloudy/blob/main/docs/README.md). Report bugs and ask questions in [GitHub Issues](https://github.com/Fahed-Alhammadi/Cloudy/issues). Say which app and
version you use (shown in the app's settings) and what you expected to happen. Please don't include passwords, server
addresses or personal files.

For anything you'd rather not post publicly, email [alhammadi.team@gmail.com](mailto:alhammadi.team@gmail.com).
