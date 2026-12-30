# Android app

The Android app is the ControlARR web app inside a native shell ([Capacitor](https://capacitorjs.com)). It adds what a browser tab can't do:

- **notifications** for VPN down, IP leak, qBittorrent detached, service down and imports
- a **home-screen widget**: VPN state, public IP country, ↓/↑ speed, active downloads
- **Share → ControlARR** for magnet links, `.torrent` files and IMDb / TMDB / TVDB links
- **haptics**, and an optional **app lock** (fingerprint, face or screen lock)

The app talks only to your own ControlARR server (`http://<server address>:8455`): at home directly, and away from home through whatever VPN you use to reach your home network. There is no cloud service in between.

Source: `apps/mobile` (Capacitor project, native code in `apps/mobile/android`) and `apps/web/src/features/android.tsx` + `apps/web/src/lib/native.ts`.

## Install

The app is not in an app store. Build the APK yourself (see [Build it yourself](#build-it-yourself)), then:

1. Copy the `.apk` to the phone, or download it there.
2. Open it. The first time, Android asks you to allow **Install unknown apps** for your browser or file manager. Allow it, then install.

Updating: install the newer APK over the old one. Android only allows that when both are signed with the same key. A debug build and a release build are signed differently, so switching between them means uninstalling first; the app then asks for the server address and the password again.

Requirements: Android 7.0 (API 24) or newer.

## Connect and sign in

On first start the app asks for the **server address**, with `http://192.168.1.10:8455` as an example. Enter the address you'd type in a browser, tap **Test**, then **Save & connect**. The test explains problems in plain words:

| Message | Fix |
|---|---|
| Can't reach … | The phone isn't on the same network as the server and no VPN to it is connected, or the address or port is wrong. |
| … refused this phone's network | Add the network to `CONTROLARR_ALLOWED_NETWORKS` on the server. Through a VPN the request may arrive from the VPN gateway's address rather than the phone's. |
| … does not accept this host name | Use the IP address, or add the name to `CONTROLARR_ALLOWED_HOSTS`. |
| … isn't ControlARR | Something else answers on that port (wrong IP or port). |

Then the app asks for the **password**, the same one as in the browser. It is sent to the server once; what the app keeps is a session token. The token is valid until the app has not been used for 180 days, until you sign the phone out under **Settings → Sign-in** (from any device), or until the password is reset on the server. If the login is turned off on the server, the app skips this step.

**Away from home:** connect the phone to your home network with your VPN first. If the VPN makes the server reachable at its usual address, nothing changes in the app.

To change the address later: **More → Android app → Server**. Saving a new address signs the app out, clears cached data from the old server and restarts the app's interface.

How it talks to the server: requests go through Android's own HTTP stack (Capacitor's `CapacitorHttp`), not the WebView, so there is no CORS and no `Origin` header, and each request carries the session token in an `Authorization` header. Plain `http://` is allowed on purpose, because a ControlARR server on a home network usually has no TLS. Posters are loaded by the WebView as ordinary images, which cannot send that header; for those the app adds a second, weaker token to the address that the server accepts only for reading pictures.

## Notifications

On Android 13+ the app asks for permission after you connect. If you said no, **More → Android app → Notifications → Allow**, or Android Settings → Apps → ControlARR → Notifications.

What you get (toggles in **More → Android app → Notifications**):

- **Alerts:** VPN down, IP leak, qBittorrent detached, service down, plus any other warning or error event.
- **Imports:** a movie, episode or album was imported.

The per-event rules in **Settings → Notifications** (the same ones Telegram uses) apply too: turn a rule off there and the phone stays quiet for it as well.

When they arrive:

- **App open:** the app asks the server for new events every 30 seconds.
- **App closed:** an Android background job (WorkManager) checks every **15 minutes**, Android's minimum. Android may delay it further in battery saver or Doze. Turn it off with **Check in the background**.
- Each event is notified once: the app and the background job share a "last notified" marker. The first check after connecting only sets the marker; it doesn't replay old events.

**Telegram stays the instant channel.** The server posts to Telegram the moment something happens; the phone app is a convenience on top, not a replacement. Real push to the phone would need Firebase (a cloud service), which ControlARR deliberately doesn't use.

Notification titles carry words and symbols (`⛔ DOWN`, `⚠️ WARNING`, `✅`), never colour alone. Tapping one opens **Activity**.

## Home-screen widget

Long-press the home screen → **Widgets** → **ControlARR status**. It shows:

- VPN state as **icon shape + words**: shield with a check and "VPN connected", or a warning triangle and "VPN DOWN" / "IP LEAK" / "qBittorrent DETACHED", or a circle with "?" when Gluetun can't be reached
- public IP country and address
- total ↓ / ↑ speed and the number of active downloads
- when it was last updated

It refreshes every 15 minutes, when you leave the app, and when you tap ↻. Tap anywhere else to open the app. When the server cannot be reached it keeps showing the last known values, marked "Server unreachable". After the phone was signed out it shows "Open ControlARR to sign in" instead of old data.

The widget and the background check are native code. They read the server address and the session token that the app saved and make their own requests.

## Share to ControlARR

From any app, **Share → ControlARR** (or open a magnet link or `.torrent` file and pick ControlARR):

| Shared | What happens |
|---|---|
| `magnet:` link, link to a `.torrent` file | Add to qBittorrent: pick the instance (if you have several), category, paused or not. |
| `.torrent` file | Same; the file is uploaded through the server. |
| IMDb title (`imdb.com/title/tt…`) | Choose Radarr (movie) or Sonarr (series); opens **Add** with `imdb:tt…` filled in. |
| TMDB movie / TV page | Opens **Add** in Radarr / Sonarr with `tmdb:<id>`. |
| TVDB series page | Opens **Add** in Sonarr with `tvdb:<id>` (or the series name). |
| MusicBrainz artist | Opens **Add** in Lidarr with `lidarr:<mbid>`. |
| Any other text | Offers a library search with it (and "add as torrent URL" for links). |

Sonarr's support for `imdb:` / `tmdb:` lookups depends on its version; if nothing is found, search by name.

## App lock

**More → Android app → Security → App lock** asks for your fingerprint, face or screen lock when you open ControlARR, and again after it was in the background for more than a minute. It needs a screen lock on the phone. It is separate from the server's password login: the lock protects the app on this phone, the login protects the server.

## Build it yourself

You need Node 22, pnpm (version from `package.json`), JDK 21 and the Android SDK (platform 36), e.g. via Android Studio.

```bash
pnpm install
pnpm mobile:sync                     # builds apps/web and copies it into the Android project
cd apps/mobile/android
./gradlew assembleDebug              # → app/build/outputs/apk/debug/app-debug.apk
```

Or open `apps/mobile/android` in Android Studio (`pnpm --filter @controlarr/mobile exec cap open android`).

Notes for developers:

- The web code is bundled into the APK; after changing `apps/web`, run `pnpm mobile:sync` again.
- `apps/mobile/android` is committed. `cap sync` regenerates only `capacitor.settings.gradle`, `app/capacitor.build.gradle` and the ignored folders (`assets/public`, `capacitor-cordova-android-plugins`).
- Settings shared between the web code and the native code live in the `CapacitorStorage` SharedPreferences (written by `@capacitor/preferences`): `controlarr-server`, `controlarr-token`, `controlarr-bg`, `controlarr-notify-alerts`, `controlarr-notify-imports`, `controlarr-notified-ts`, `controlarr-biometric`. Android's cloud backup is switched off for the app (`allowBackup="false"`) so the token stays on the phone.
- Native code (Java, `app/src/main/java/app/launchcontrolarr`): `ControlArrPlugin` (share intents → web app, scheduling), `SyncWorker` + `BackgroundWork` (WorkManager), `EventNotifier`, `StatusWidget` + `WidgetUpdater`, `Gateway` (HTTP, session token and settings). The application ID `app.launchcontrolarr` is kept from earlier versions so that existing installs update in place.
- Capacitor 8 is used on purpose: Capacitor 9's CLI needs Node 24 (this repo targets Node 22), and the biometric plugin supports Capacitor 8.

## Signing release builds

CI always builds a debug APK. It also builds a **signed release APK** when these four repository secrets exist: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.

1. Create a keystore once (keep it and the passwords safe: losing it means users must uninstall to update):

   ```bash
   keytool -genkeypair -v -keystore controlarr-release.jks -alias controlarr \
     -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=ControlARR"
   ```

2. Add the secrets (GitHub → Settings → Secrets and variables → Actions, or with the GitHub CLI):

   ```bash
   gh secret set ANDROID_KEYSTORE_BASE64 < <(base64 -w0 controlarr-release.jks)
   gh secret set ANDROID_KEYSTORE_PASSWORD   # the store password
   gh secret set ANDROID_KEY_ALIAS --body controlarr
   gh secret set ANDROID_KEY_PASSWORD        # the key password (same as the store password if you didn't set one)
   ```

3. Run **Actions → Android APK → Run workflow** and tick "Also build the signed release APK". The workflow only ever starts by hand. The artifact `controlarr-release-apk` appears next to the debug one.

The version name is the app version (`APP_VERSION` in `apps/gateway/src/version.ts`) and the version code is the CI run number, so newer builds always install over older ones. Files are named `controlarr-<version>-b<run>.apk`.

To sign a local build, set the same values as environment variables (`ANDROID_KEYSTORE_FILE` = path to the `.jks`, plus `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) and run `./gradlew assembleRelease`. Keystores (`*.jks`, `*.keystore`) are git-ignored.

## Limitations

- Background notifications can be up to 15 minutes late (longer in Doze). Telegram is the real-time channel.
- No iOS build.
- The app needs to reach the server directly, at home or over a VPN. It is not meant to go through a public address.
