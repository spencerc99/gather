# Cloud iOS releases

iOS builds run on EAS servers and are submitted to TestFlight automatically. A Mac is no longer needed for releases.

## Start a release

- From GitHub: Actions → **Release iOS** → Run workflow (on `main`). The job runs the typecheck and tests, starts the EAS build, and exits. EAS emails when the build and the TestFlight submission finish.
- From a terminal: `npm run release-ios`.

The build number is stored on EAS (`appVersionSource: remote`) and increases on every production build, so `ios.buildNumber` in `app.json` no longer needs bumping. The marketing version still comes from `expo.version` in `app.json`.

The existing `build-ios` and `submit-ios` scripts still build locally on a Mac.

## One-time setup

1. **Expo token.** Create an access token at expo.dev (Account settings → Access tokens) and add it as the `EXPO_TOKEN` repository secret in GitHub (Settings → Secrets and variables → Actions).
2. **Signing credentials on EAS.** Run `eas credentials -p ios` and confirm the distribution certificate and provisioning profiles for `net.tiny-inter.gather` and its share extension are stored on EAS (remote). Local `--local` builds already use these when `credentials.json` isn't present.
3. **App Store Connect API key on EAS.** In `eas credentials -p ios`, choose "App Store Connect: Manage your API Key" and add or create a key. EAS Submit uses it to upload to TestFlight without an Apple ID password or 2FA.
4. **Environment variables.** The app reads `EXPO_PUBLIC_ARENA_CLIENT_ID`, `EXPO_PUBLIC_ARENA_CLIENT_SECRET` and `EXPO_PUBLIC_ARENA_GRAPHQL_KEY` from `.env`, which isn't uploaded to EAS. Push them once: `eas env:push --environment production --path .env` (and `--environment development` for dev-client builds).
5. **Remote build number.** Set the starting point so the next build is higher than the last upload: `eas build:version:set -p ios` and enter the last build number uploaded to App Store Connect.

## Notes

- `eas.json` is now tracked. It holds no secrets; credentials live on EAS. If you had a local untracked `eas.json`, move it aside before pulling.
- The EAS free plan includes a limited number of iOS builds per month in a lower-priority queue.
- CI (`.github/workflows/ci.yml`) runs `npm run check` and bundles the iOS JavaScript on every pull request.
