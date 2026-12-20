# Android pilot build

The Android app opens the configured Yapesa pilot workspace in the phone's
browser. The browser handles sign-in and session storage. The Android build
contains the Yapesa branding and uses the existing package ID
`com.fencher.yapesa`.

The **Pilot builds** workflow assembles a bundled ARM64 and x86-64 APK and
uploads it as `yapesa-android-pilot`. It is internally signed using the existing
Gradle debug signing configuration. Use it on test devices only.

Set the repository Actions variable `YAPESA_PILOT_ORIGIN` to the verified HTTPS
origin of the pilot site before building for testers. A build without it opens
the Android welcome screen and displays that the pilot address is pending. No
secrets go in the build variable. Native financial screens and offline
operation remain open work.

For a local build, install the pinned Node and pnpm versions, JDK 17 and the
Android SDK. From the repository root run `pnpm install --frozen-lockfile` and
`pnpm --filter @yapesa/mobile android` for an emulator or attached device.
The bundled APK build and an install on a phone are distinct checks. Confirm the
launcher icon and screen, browser handoff, test-account sign-in, and return to
Android from the browser before handing it to pilot users.
