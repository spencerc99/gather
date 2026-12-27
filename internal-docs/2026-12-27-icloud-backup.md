# iCloud backup

Backs up Gather to the user's own iCloud and restores it. It is backup and restore, not live sync between devices. It replaces the approach in PR #42.

## What is stored

Files live in the app's private iCloud container (`iCloud.net.tiny-inter.gather`), hidden from the Files app:

- `GatherBackup/media/…`: one copy of each file in `blobs/`, shared by all backups. Only new files are copied each time.
- `GatherBackup/snapshots/<id>/database.db`: a consistent SQLite copy made with `VACUUM INTO`.
- `GatherBackup/snapshots/<id>/manifest.json`: written last, so an interrupted backup is never listed. Includes the media list, settings, user info, and Are.na cursors from MMKV.

The Are.na token stays in the Keychain and is not backed up.

## Rules

- With daily backup on, one runs when the app is opened and the last is over 24 hours old. A failed attempt waits an hour.
- Each device keeps its 7 newest backups. Media is deleted only when no readable backup needs it, and never while any backup is unreadable.
- Restore replaces the library. Everything is downloaded and checked first, the current library is backed up, and then the app restarts.

## Subscription

- Making backups needs a yearly auto-renewing subscription. Restoring and deleting do not, so a lapsed subscriber keeps access to their data.
- Status comes from StoreKit 2 on the device. Offline, the last known subscription counts until 7 days after its expiry.
- The price shown always comes from the App Store.
- Past contributions are credited toward the first year, rounded up to the next credit product. $36 or more makes the first year free; the rest is not carried over. Every product renews at $36.
- The credit is each product's introductory offer, because App Store prices are fixed and other discounts need a server or codes. Apple allows one introductory offer per person in a group, so the credit cannot be used twice, and switching products in App Store settings gains nothing.
- The contributed total merges the device's own record with App Store history. On iOS 17 and earlier the App Store does not report finished contributions, so after a reinstall they are unknown until a backup with them is restored.
- Development builds have a "Skip in development" button.

## Known limits

- Blocks pushed to Are.na after a backup was taken look unsynced once that backup is restored, so they can be pushed again as duplicates.
- "Backed up" means the files are in the iCloud container. iOS uploads them on its own schedule; the backup screen shows how many are waiting.

## Code

- `utils/icloudBackup.ts`: the rules, with tests in `utils/icloudBackup.test.ts`.
- `utils/icloudBackupRuntime.ts`: SQLite, MMKV, and file access.
- `utils/backupSubscription.ts` and `utils/backupSubscriptionStore.ts`: subscription rules, and StoreKit access.
- `modules/gather-icloud`: the local native module. `react-native-cloud-storage` was not used because 2.x cannot see backups that a new phone has not downloaded yet, and 3.x needs the New Architecture, which Gather has off.

## Release setup

In App Store Connect, create one subscription group with these 1-year auto-renewable subscriptions, all $36 and all at the same level. Each introductory offer lasts 1 year, covers every country, and has no end date. Submit them with the app version.

| Product ID | Introductory offer |
| --- | --- |
| `CLOUD_BACKUP_ANNUAL` | None |
| `CLOUD_BACKUP_ANNUAL_CREDIT_3` | $33, pay up front |
| `CLOUD_BACKUP_ANNUAL_CREDIT_6` | $30, pay up front |
| `CLOUD_BACKUP_ANNUAL_CREDIT_9` | $27, pay up front |
| `CLOUD_BACKUP_ANNUAL_CREDIT_13` | $23, pay up front |
| `CLOUD_BACKUP_ANNUAL_CREDIT_18` | $18, pay up front |
| `CLOUD_BACKUP_ANNUAL_CREDIT_24` | $12, pay up front |
| `CLOUD_BACKUP_ANNUAL_CREDIT_33` | $3, pay up front |
| `CLOUD_BACKUP_ANNUAL_CREDIT_36` | Free |

The app ID needs the iCloud capability and container. Run one interactive `eas build -p ios` while signed in to Apple so EAS can add them and refresh the provisioning profile. Existing non-interactive builds fail signing until then.

## Device checks

1. Open `/dev?sqliteTest=1` and look for "database backup and restore".
2. Back up, delete a block, restore, and confirm the block and its photo return.
3. Delete and reinstall Gather, then choose "Restore from iCloud" on the first intro screen.
