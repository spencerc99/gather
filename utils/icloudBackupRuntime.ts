// ABOUTME: Connects backup rules to iCloud, SQLite, MMKV, and the media folder on this device.
// ABOUTME: Runs one backup operation at a time and publishes its progress to React.
import { reloadAppAsync } from "expo";
import * as Application from "expo-application";
import { randomUUID } from "expo-crypto";
import * as FileSystem from "expo-file-system";
import * as SQLite from "expo-sqlite";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { GatherICloud } from "../modules/gather-icloud";
import {
  ArenaBackgroundChangesKey,
  ArenaBackgroundStatusKey,
  ArenaPullLeaseKey,
} from "./arenaPullRuntime";
import { PHOTOS_FOLDER } from "./blobs";
import { ErrorStorageKey, logError } from "./errors";
import {
  BackupCloud,
  BackupDevice,
  BackupListing,
  BackupManifest,
  BackupProgress,
  BackupServices,
  LocalFolder,
  WorkDatabaseFile,
  createBackup,
  deleteBackups,
  isAutoBackupDue,
  listBackups,
  restoreBackup,
} from "./icloudBackup";
import {
  BackupOffer,
  BackupSubscription,
  ContributionAmount,
  checkSubscription,
  getBackupOffer,
  getContributedTotal,
} from "./backupSubscription";
import { subscriptionStore } from "./backupSubscriptionStore";
import { LastTabKey } from "./lastTab";
import { CACHED_LOCATION_KEY, LOCATION_PERMISSION_KEY } from "./location";
import {
  ContributionsKey,
  LatestExportKey,
  getItem,
  setItem,
  storage,
} from "./mmkv";

const BackupStatusKey = "icloudBackupStatus";
const BackupDeviceIdKey = "icloudBackupDeviceId";
const BackupSubscriptionKey = "icloudBackupSubscription";
const DatabaseName = "db.db";
const DatabaseBusyTimeoutMs = 5000;

// MMKV does not record value types, so boolean keys have to be named.
const BooleanStateKeys = ["seenIntro", "hasMigratedAmpersandEscape"];
// Facts about this device or this run, which would be wrong anywhere else.
const DeviceOnlyStateKeys = new Set([
  BackupStatusKey,
  BackupDeviceIdKey,
  BackupSubscriptionKey,
  ArenaPullLeaseKey,
  ArenaBackgroundChangesKey,
  ArenaBackgroundStatusKey,
  LastTabKey,
  ErrorStorageKey,
  LatestExportKey,
  LOCATION_PERMISSION_KEY,
  CACHED_LOCATION_KEY,
]);

export interface BackupStatus {
  enabled: boolean;
  lastBackupAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
}

export interface BackupActivity {
  status: BackupStatus;
  subscription: BackupSubscription | null;
  progress: BackupProgress | null;
}

const InitialStatus: BackupStatus = {
  enabled: false,
  lastBackupAt: null,
  lastAttemptAt: null,
  lastError: null,
};

let activity: BackupActivity = {
  status: { ...InitialStatus, ...getItem<BackupStatus>(BackupStatusKey) },
  subscription: getItem<BackupSubscription>(BackupSubscriptionKey),
  progress: null,
};
const listeners = new Set<() => void>();

function publish(update: Partial<BackupActivity>): void {
  activity = { ...activity, ...update };
  listeners.forEach((listener) => listener());
}

function updateStatus(update: Partial<BackupStatus>): void {
  const status = { ...activity.status, ...update };
  setItem(BackupStatusKey, status);
  publish({ status });
}

export function useBackupActivity(): BackupActivity {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => activity,
    () => activity,
  );
}

export function setAutoBackupEnabled(enabled: boolean): void {
  updateStatus({ enabled, lastAttemptAt: null, lastError: null });
}

function setSubscription(subscription: BackupSubscription | null): void {
  setItem(BackupSubscriptionKey, subscription);
  publish({ subscription });
}

const DevelopmentProductId = "development";

/** Lets development builds back up without App Store products. */
export function skipSubscriptionInDevelopment(): void {
  if (__DEV__) {
    setSubscription({ productId: DevelopmentProductId, expiresAt: null });
  }
}

export async function refreshSubscription(): Promise<boolean> {
  const lastKnown = activity.subscription;
  if (__DEV__ && lastKnown?.productId === DevelopmentProductId) {
    return true;
  }
  setSubscription(
    await checkSubscription(subscriptionStore, lastKnown, new Date()),
  );
  return activity.subscription !== null;
}

export async function getOffer(): Promise<BackupOffer> {
  const contributed = getContributedTotal(
    getItem<ContributionAmount[]>(ContributionsKey) ?? [],
    await subscriptionStore.getContributions(),
  );
  return getBackupOffer(subscriptionStore, contributed);
}

/** Buys the subscription and turns on daily backup. Resolves to false if cancelled. */
export async function subscribe(offer: BackupOffer): Promise<boolean> {
  const subscription = await subscriptionStore.purchase(offer.productId);
  if (!subscription) {
    return false;
  }
  setSubscription(subscription);
  setAutoBackupEnabled(true);
  return true;
}

export async function restoreSubscription(): Promise<boolean> {
  await subscriptionStore.sync();
  return refreshSubscription();
}

export async function isICloudAvailable(): Promise<boolean> {
  return GatherICloud !== null && (await GatherICloud.isAvailableAsync());
}

function getFolderUri(folder: LocalFolder): string {
  return folder === "media"
    ? `${FileSystem.documentDirectory}${PHOTOS_FOLDER}/`
    : `${FileSystem.cacheDirectory}icloud-backup/`;
}

function uriToPath(uri: string): string {
  return decodeURIComponent(uri.replace(/^file:\/\//, ""));
}

function requireICloud() {
  if (!GatherICloud) {
    throw new Error("iCloud backup needs the iOS app");
  }
  return GatherICloud;
}

const cloud: BackupCloud = {
  list: (directory) => requireICloud().listCloudFilesAsync(directory),
  upload: (folder, localPath, cloudPath) =>
    requireICloud().uploadAsync(getFolderUri(folder), localPath, cloudPath),
  download: (cloudPath, folder, localPath, expectedSize) =>
    requireICloud().downloadAsync(
      cloudPath,
      getFolderUri(folder),
      localPath,
      // Allows for a connection as slow as 100 KB/s.
      60 + Math.max(expectedSize, 0) / 100_000,
    ),
  remove: (cloudPath) => requireICloud().deleteAsync(cloudPath),
};

async function withDatabase<T>(
  name: string,
  directory: string | undefined,
  task: (database: SQLite.SQLiteDatabase) => Promise<T>,
): Promise<T> {
  const database = SQLite.openDatabaseSync(
    name,
    { useNewConnection: true },
    directory,
  );
  try {
    await database.execAsync(`PRAGMA busy_timeout = ${DatabaseBusyTimeoutMs};`);
    return await task(database);
  } finally {
    await database.closeAsync();
  }
}

/** Identifies the rows of a library closely enough to tell two copies apart. */
function getDatabaseFingerprint(database: SQLite.SQLiteDatabase) {
  return database
    .getFirstAsync<Record<string, unknown>>(
      `SELECT
         (SELECT COUNT(*) FROM blocks) AS blocks,
         (SELECT TOTAL(id) FROM blocks) AS block_ids,
         (SELECT MAX(updated_timestamp) FROM blocks) AS blocks_updated,
         (SELECT COUNT(*) FROM collections) AS collections,
         (SELECT TOTAL(id) FROM collections) AS collection_ids,
         (SELECT MAX(updated_timestamp) FROM collections) AS collections_updated,
         (SELECT COUNT(*) FROM connections) AS connections,
         (SELECT TOTAL(block_id * collection_id) FROM connections) AS connection_ids;`,
    )
    .then((row) => JSON.stringify(row));
}

/** Copies an open database, including uncheckpointed writes, to a new file. */
export async function copyDatabaseToFile(
  database: SQLite.SQLiteDatabase,
  uri: string,
): Promise<void> {
  // VACUUM INTO refuses to overwrite an existing file.
  await FileSystem.deleteAsync(uri, { idempotent: true });
  await database.runAsync("VACUUM INTO ?;", [uriToPath(uri)]);
}

/** Overwrites the contents of one open database with another's. */
export async function replaceDatabaseContents(
  source: SQLite.SQLiteDatabase,
  destination: SQLite.SQLiteDatabase,
): Promise<void> {
  await SQLite.backupDatabaseAsync({
    sourceDatabase: source,
    sourceDatabaseName: "main",
    destDatabase: destination,
    destDatabaseName: "main",
  });
  // SQLite's backup API reports success even if a lock kept it from copying.
  const [expected, actual] = await Promise.all([
    getDatabaseFingerprint(source),
    getDatabaseFingerprint(destination),
  ]);
  if (expected !== actual) {
    throw new Error("Gather's database was busy. Please try again.");
  }
}

function getDeviceId(): string {
  const existing = storage.getString(BackupDeviceIdKey);
  if (existing) {
    return existing;
  }
  const id = randomUUID();
  storage.set(BackupDeviceIdKey, id);
  return id;
}

function createDevice(): BackupDevice {
  const workFolder = getFolderUri("work");
  return {
    id: getDeviceId(),
    name: Platform.OS === "ios" && Platform.isPad ? "iPad" : "iPhone",
    appVersion: Application.nativeApplicationVersion ?? "unknown",

    async captureDatabase() {
      const uri = `${workFolder}${WorkDatabaseFile}`;
      await withDatabase(DatabaseName, undefined, (database) =>
        copyDatabaseToFile(database, uri),
      );
      const counts = await withDatabase(
        WorkDatabaseFile,
        uriToPath(workFolder),
        (database) =>
          database.getFirstAsync<{ blocks: number; collections: number }>(
            `SELECT
               (SELECT COUNT(*) FROM blocks WHERE deletion_timestamp IS NULL) AS blocks,
               (SELECT COUNT(*) FROM collections) AS collections;`,
          ),
      );
      const info = await FileSystem.getInfoAsync(uri);
      if (!counts || !info.exists) {
        throw new Error("Could not copy the database for backup");
      }
      return { size: info.size, counts };
    },

    async validateDatabase(workFile) {
      await withDatabase(workFile, uriToPath(workFolder), async (database) => {
        const check = await database.getFirstAsync<{ quick_check: string }>(
          "PRAGMA quick_check;",
        );
        if (check?.quick_check !== "ok") {
          throw new Error("This backup's database is damaged");
        }
        // Throws if any of Gather's tables are missing.
        await getDatabaseFingerprint(database);
      });
    },

    async restoreDatabase(workFile) {
      await withDatabase(workFile, uriToPath(workFolder), (source) =>
        withDatabase(DatabaseName, undefined, (live) =>
          replaceDatabaseContents(source, live),
        ),
      );
    },

    async countBlocks() {
      const row = await withDatabase(DatabaseName, undefined, (database) =>
        database.getFirstAsync<{ count: number }>(
          "SELECT COUNT(*) AS count FROM blocks;",
        ),
      );
      return row?.count ?? 0;
    },

    readState() {
      const strings: Record<string, string> = {};
      const booleans: Record<string, boolean> = {};
      for (const key of storage.getAllKeys()) {
        if (DeviceOnlyStateKeys.has(key)) {
          continue;
        }
        if (BooleanStateKeys.includes(key)) {
          booleans[key] = storage.getBoolean(key) ?? false;
          continue;
        }
        const value = storage.getString(key);
        if (value !== undefined) {
          strings[key] = value;
        }
      }
      return { strings, booleans };
    },

    replaceState({ strings, booleans }) {
      for (const key of storage.getAllKeys()) {
        if (!DeviceOnlyStateKeys.has(key)) {
          storage.delete(key);
        }
      }
      for (const [key, value] of Object.entries({ ...strings, ...booleans })) {
        storage.set(key, value);
      }
    },

    listMedia: () => requireICloud().listLocalFilesAsync(getFolderUri("media")),
    readWorkFile: (name) =>
      FileSystem.readAsStringAsync(`${workFolder}${name}`),
    writeWorkFile: (name, contents) =>
      FileSystem.writeAsStringAsync(`${workFolder}${name}`, contents),
  };
}

let lastOperation: Promise<unknown> = Promise.resolve();
let operationsInFlight = 0;

/** Backup operations share the work folder, so each waits for the one before. */
function runExclusively<T>(
  task: (services: BackupServices) => Promise<T>,
): Promise<T> {
  operationsInFlight += 1;
  const operation = lastOperation
    .then(() => runOperation(task))
    .finally(() => {
      operationsInFlight -= 1;
    });
  lastOperation = operation.catch(() => {});
  return operation;
}

async function runOperation<T>(
  task: (services: BackupServices) => Promise<T>,
): Promise<T> {
  const workFolder = getFolderUri("work");
  try {
    if (!(await isICloudAvailable())) {
      throw new Error(
        "iCloud isn't available. Check that you're signed in to iCloud and that iCloud Drive is on for Gather in Settings.",
      );
    }
    await FileSystem.deleteAsync(workFolder, { idempotent: true });
    await FileSystem.makeDirectoryAsync(workFolder, { intermediates: true });
    return await task({ cloud, device: createDevice() });
  } finally {
    publish({ progress: null });
    await FileSystem.deleteAsync(workFolder, { idempotent: true }).catch(
      logError,
    );
  }
}

const onProgress = (progress: BackupProgress) => publish({ progress });

export async function backUpNow(): Promise<void> {
  // Only making backups needs a subscription. Restoring and deleting stay open
  // so a lapsed subscription never locks people out of their own data.
  if (!(await refreshSubscription())) {
    throw new Error("Your iCloud backup subscription isn't active");
  }
  await runExclusively(async (services) => {
    updateStatus({ lastAttemptAt: new Date().toISOString() });
    try {
      const backup = await createBackup(services, { onProgress });
      updateStatus({ lastBackupAt: backup.createdAt, lastError: null });
    } catch (error) {
      updateStatus({ lastError: getErrorMessage(error) });
      throw error;
    }
  });
}

export async function backUpIfDue(): Promise<void> {
  if (operationsInFlight > 0 || !isAutoBackupDue(activity.status, new Date())) {
    return;
  }
  if (!(await refreshSubscription())) {
    // Waits for the retry interval before asking the App Store again.
    updateStatus({ lastAttemptAt: new Date().toISOString() });
    return;
  }
  await backUpNow();
}

export function getBackups(): Promise<BackupListing> {
  return runExclusively(listBackups);
}

export function removeBackup(id: string): Promise<void> {
  return runExclusively((services) => deleteBackups(services, [id]));
}

/** Restores a backup, then restarts the app so every screen reads the new data. */
export async function restoreAndReload(
  backup: BackupManifest,
  allowMissingMedia: boolean,
): Promise<void> {
  await runExclusively((services) =>
    restoreBackup(services, backup, { allowMissingMedia, onProgress }),
  );
  // Restoring on a new phone should not quietly end automatic backups.
  setAutoBackupEnabled(true);
  await reloadAppAsync("Restored an iCloud backup");
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
