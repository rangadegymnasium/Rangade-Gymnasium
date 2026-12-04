# Releasing the apps

One version number is used for web, Android and iOS: the `version` in the root `package.json` (plain `X.Y.Z`). `npm run version:native` copies it into `android/version.properties` and the iOS project; versionCode / CFBundleVersion = `X*1000000 + Y*1000 + Z`, so every store upload needs a higher version.

The web app deploys from `main` on Vercel (see [deployment.md](deployment.md)). This page covers the Android APK on GitHub Releases, Google Play and the App Store.

## Cut a release (Android APK on GitHub)

```sh
git switch main && git pull
npm version patch --no-git-tag-version   # or minor / major; edits package.json + package-lock.json
npm run version:native                   # updates android/version.properties and the iOS build settings
git commit -am "Release v$(node -p "require('./package.json').version")"
git push
git tag "v$(node -p "require('./package.json').version")"
git push origin "v$(node -p "require('./package.json').version")"
```

Pushing a `vX.Y.Z` tag runs [`.github/workflows/release.yml`](../.github/workflows/release.yml). It:

1. checks the tag matches `package.json` (fails otherwise),
2. builds the production web app, runs `npm run version:native` and `npx cap sync android`,
3. builds a **release-signed** APK when the four signing secrets below exist, otherwise a **preview (debug-signed)** APK (the release title says so),
4. checks the APK signature, writes `rangade-gymnasium.apk.sha256`,
5. creates or updates the GitHub Release for the tag and uploads `rangade-gymnasium.apk` and the checksum, marked as the latest release.

The asset name never changes, so the README button and this link always give the newest APK:

```
https://github.com/rangadegymnasium/Rangade-Gymnasium/releases/latest/download/rangade-gymnasium.apk
```

The same link can be entered in the app under **Admin > Settings > Website & apps > Android APK download** so the landing page shows a download button.

To rebuild an existing tag (for example after adding the signing secrets): **Actions > Release > Run workflow**, enter the tag (e.g. `v1.0.0`). The assets on that release are replaced.

Preview (debug-signed) builds are for testing only: each one is signed with a throwaway key, so testers must uninstall the previous build before installing the next, and a release-signed build cannot update a preview build either.

## Forced updates

Every build publishes `/version.json` (`{"version": "<package.json version>", "build": "<commit>"}`), read by [`app/update-gate.tsx`](../apps/web/src/app/update-gate.tsx):

- **Web / installed PWA:** when the live `build` differs from the one running, the app shows a blocking **Update required → Update now** screen and reloads into the new deploy.
- **Android app:** when the live `version` is newer than the installed app **and** `releases/download/vX.Y.Z/rangade-gymnasium.apk` already exists, the app is blocked with **Update required → Download update** (the member installs the new APK over the old one; data lives on the server). Until the tag's release workflow has uploaded the APK, nobody is blocked — so bumping `package.json` and deploying the web app first is safe.
- **iOS:** not blocked (no App Store / TestFlight channel yet).

Only release-signed APKs can update each other in place; keep the same signing key for every release.

## Release signing key (once)

Create the upload key on the owner's computer (JDK 17+ provides `keytool`). Use a strong password and keep the store and key password the same unless you have a reason not to:

```sh
keytool -genkeypair -v -keystore rangade-upload.jks -alias rangade-upload \
  -keyalg RSA -keysize 4096 -validity 10000
```

Add it to the repository as four GitHub Actions secrets (values are read from the terminal, not typed on the command line, so they stay out of shell history):

```sh
base64 -i rangade-upload.jks | gh secret set RG_KEYSTORE_BASE64 -R rangadegymnasium/Rangade-Gymnasium
gh secret set RG_KEYSTORE_PASSWORD -R rangadegymnasium/Rangade-Gymnasium   # paste the keystore password
gh secret set RG_KEY_ALIAS -R rangadegymnasium/Rangade-Gymnasium           # rangade-upload
gh secret set RG_KEY_PASSWORD -R rangadegymnasium/Rangade-Gymnasium        # paste the key password
```

(On Linux use `base64 -w0 rangade-upload.jks`.) The workflow decodes the keystore into a temporary file on the runner, passes it to Gradle through `RG_KEYSTORE_FILE` and deletes it after the build; secrets are never printed.

For local release builds copy `android/keystore.properties.example` to `android/keystore.properties` (gitignored) and fill it in. Never commit the `.jks` or the properties file.

### Back up the keystore

**If the keystore or its passwords are lost, installed apps can no longer be updated**: Android only accepts an update signed with the same key. For a Play listing enrolled in Play App Signing the upload key can be reset through Play support, but a side-loaded APK user base cannot be moved without everyone uninstalling. Keep:

- the `.jks` file and both passwords in the owner's password manager,
- an offline copy (encrypted USB drive) stored separately,
- a note of the alias and the certificate SHA-256 (`keytool -list -v -keystore rangade-upload.jks`).

## Google Play

1. Create a Google Play Console developer account (one-time fee) in the gym's name and complete identity verification.
2. Create the app with package name `com.rangadegymnasium.app`. Fill in the store listing, content rating, target audience, data safety form (account data, payment records, health declaration; encrypted in transit; deletion on request) and the privacy policy URL.
3. Enrol in **Play App Signing** (default). Google keeps the app signing key; the key above becomes the upload key.
4. Build the bundle Play needs: `npm run android:release` produces a signed `android/app/build/outputs/bundle/release/app-release.aab` (uses `android/keystore.properties` or the `RG_*` environment variables).
5. Upload it to **Internal testing** first, test on real devices (sign-in, PDF share, back button, offline banner), then promote to Production. New personal developer accounts may first need a closed test with testers before Production access.
6. Once listed, enter the Play Store URL as **Google Play listing** under **Admin > Settings > Website & apps** so the landing page prefers Google Play, and update the README button.

Note: with Play App Signing, Play installs are signed by Google's key and GitHub APK installs by the upload key, so a phone cannot switch between the two without uninstalling.

## Apple App Store / TestFlight

Not automated: it needs an Apple Developer Program membership and a Mac with Xcode. Until then iPhone/iPad users install the web app (Safari > Share > Add to Home Screen). Owner decision D-01 covers iOS timing.

1. Join the Apple Developer Program as the gym (organisation enrolment needs a D-U-N-S number) or as an individual.
2. In App Store Connect create the app with bundle ID `com.rangadegymnasium.app`.
3. On the Mac: `npm ci && npm run ios:sync`, then `npx cap open ios`. In Xcode select the team under Signing & Capabilities (automatic signing).
4. Product > Archive, then Distribute App > App Store Connect > Upload.
5. In App Store Connect add the build to **TestFlight** (internal testers first), then fill in the listing, privacy nutrition labels and review notes (include a demo staff/member login for the reviewer) and submit for review.
6. Once live, enter it as **App Store listing** under **Admin > Settings > Website & apps** (a TestFlight public link can go in **iPhone beta (TestFlight)** before that) and update the README.
