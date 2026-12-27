// ABOUTME: Creates, lists, restores, and prunes Gather backups in a cloud file store.
// ABOUTME: Holds the backup rules with injected storage so they run the same on device and in tests.

export const BackupFormatVersion = 1;
export const BackupsKeptPerDevice = 7;
const BackupRoot = "GatherBackup";
const TransferConcurrency = 4;

export const WorkDatabaseFile = "database.db";
const WorkManifestFile = "manifest.json";
const WorkRestoreDatabaseFile = "restore.db";

export interface BackupFile {
  path: string;
  // -1 when the store cannot report a size.
  size: number;
}

export interface CloudFile extends BackupFile {
  isUploaded: boolean;
}

export interface BackupState {
  strings: Record<string, string>;
  booleans: Record<string, boolean>;
}

export interface BackupCounts {
  blocks: number;
  collections: number;
}

export interface BackupManifest {
  formatVersion: number;
  id: string;
  createdAt: string;
  deviceId: string;
  deviceName: string;
  appVersion: string;
  counts: BackupCounts;
  databaseSize: number;
  media: BackupFile[];
  state: BackupState;
}

export type LocalFolder = "work" | "media";

export interface BackupCloud {
  list(directory: string): Promise<CloudFile[]>;
  upload(
    folder: LocalFolder,
    localPath: string,
    cloudPath: string,
  ): Promise<void>;
  download(
    cloudPath: string,
    folder: LocalFolder,
    localPath: string,
    expectedSize: number,
  ): Promise<void>;
  remove(cloudPath: string): Promise<void>;
}

export interface BackupDevice {
  id: string;
  name: string;
  appVersion: string;
  /** Writes a consistent copy of the live database to the work folder. */
  captureDatabase(): Promise<{ size: number; counts: BackupCounts }>;
  /** Throws unless the work file is an intact Gather database. */
  validateDatabase(workFile: string): Promise<void>;
  /** Replaces the live database contents with the work file's. */
  restoreDatabase(workFile: string): Promise<void>;
  countBlocks(): Promise<number>;
  readState(): BackupState;
  replaceState(state: BackupState): void;
  listMedia(): Promise<BackupFile[]>;
  readWorkFile(name: string): Promise<string>;
  writeWorkFile(name: string, contents: string): Promise<void>;
}

export interface BackupServices {
  cloud: BackupCloud;
  device: BackupDevice;
}

export interface BackupProgress {
  stage: "preparing" | "uploading" | "downloading" | "restoring";
  completed: number;
  total: number;
}
type ProgressHandler = (progress: BackupProgress) => void;

export interface BackupListing {
  backups: BackupManifest[];
  // Backups that exist but could not be read, e.g. while offline.
  unreadableCount: number;
  filesWaitingToUpload: number;
}

export class MissingMediaError extends Error {
  constructor(public readonly missingCount: number) {
    super(`${missingCount} media files could not be downloaded from iCloud`);
    this.name = "MissingMediaError";
  }
}

const mediaPath = (path: string) => `media/${path}`;
const databasePath = (id: string) => `snapshots/${id}/database.db`;
const manifestPath = (id: string) => `snapshots/${id}/manifest.json`;
const inRoot = (path: string) => `${BackupRoot}/${path}`;

export function getBackupSize(backup: BackupManifest): number {
  return backup.media.reduce(
    (total, file) => total + Math.max(file.size, 0),
    backup.databaseSize,
  );
}

function hasSameFile(existing: BackupFile | undefined, wanted: BackupFile) {
  if (!existing) {
    return false;
  }
  return existing.size === wanted.size || existing.size < 0 || wanted.size < 0;
}

async function forEachConcurrently<T>(
  items: T[],
  task: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && nextIndex < items.length) {
      const item = items[nextIndex++];
      try {
        await task(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(TransferConcurrency, items.length) }, worker),
  );
}

export async function createBackup(
  { cloud, device }: BackupServices,
  {
    now = new Date(),
    onProgress,
    keepAllBackups = false,
  }: {
    now?: Date;
    onProgress?: ProgressHandler;
    keepAllBackups?: boolean;
  } = {},
): Promise<BackupManifest> {
  onProgress?.({ stage: "preparing", completed: 0, total: 0 });
  // State is read before the database so the saved Are.na cursors are never
  // ahead of the saved blocks. Older cursors only re-pull items; newer ones
  // would skip them.
  const state = device.readState();
  const database = await device.captureDatabase();
  // Media is listed after the database so every file the copy refers to is in.
  const media = await device.listMedia();

  const existing = new Map(
    (await cloud.list(BackupRoot)).map((file) => [file.path, file]),
  );
  const mediaToUpload = media.filter(
    (file) => !hasSameFile(existing.get(mediaPath(file.path)), file),
  );

  let completed = 0;
  const total = mediaToUpload.length;
  onProgress?.({ stage: "uploading", completed, total });
  await forEachConcurrently(mediaToUpload, async (file) => {
    await cloud.upload("media", file.path, inRoot(mediaPath(file.path)));
    completed += 1;
    onProgress?.({ stage: "uploading", completed, total });
  });

  const manifest: BackupManifest = {
    formatVersion: BackupFormatVersion,
    id: `${now.toISOString().replace(/[:.]/g, "-")}_${device.id.slice(0, 8)}`,
    createdAt: now.toISOString(),
    deviceId: device.id,
    deviceName: device.name,
    appVersion: device.appVersion,
    counts: database.counts,
    databaseSize: database.size,
    media,
    state,
  };
  await cloud.upload(
    "work",
    WorkDatabaseFile,
    inRoot(databasePath(manifest.id)),
  );
  // The manifest goes last: a backup only counts once its manifest exists.
  await device.writeWorkFile(WorkManifestFile, JSON.stringify(manifest));
  await cloud.upload(
    "work",
    WorkManifestFile,
    inRoot(manifestPath(manifest.id)),
  );

  if (!keepAllBackups) {
    try {
      await pruneBackups({ cloud, device });
    } catch (error) {
      // The new backup is already safe, and the next one prunes again.
      console.warn("Could not remove old iCloud backups", error);
    }
  }
  return manifest;
}

export async function listBackups({
  cloud,
  device,
}: BackupServices): Promise<BackupListing> {
  const files = await cloud.list(BackupRoot);
  const paths = new Set(files.map((file) => file.path));
  const backups: BackupManifest[] = [];
  let unreadableCount = 0;

  for (const file of files) {
    const id = file.path.match(/^snapshots\/([^/]+)\/manifest\.json$/)?.[1];
    if (!id) {
      continue;
    }
    try {
      const workFile = `listed-${id}.json`;
      await cloud.download(inRoot(file.path), "work", workFile, file.size);
      const manifest = JSON.parse(
        await device.readWorkFile(workFile),
      ) as BackupManifest;
      if (manifest.id !== id || !paths.has(databasePath(id))) {
        throw new Error(`Backup ${id} is incomplete`);
      }
      backups.push(manifest);
    } catch (error) {
      console.warn(`Could not read iCloud backup ${id}`, error);
      unreadableCount += 1;
    }
  }

  backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    backups,
    unreadableCount,
    filesWaitingToUpload: files.filter((file) => !file.isUploaded).length,
  };
}

async function pruneBackups(services: BackupServices): Promise<void> {
  const { backups } = await listBackups(services);
  const expired = backups
    .filter((backup) => backup.deviceId === services.device.id)
    .slice(BackupsKeptPerDevice);
  await deleteBackups(
    services,
    expired.map((backup) => backup.id),
  );
}

export async function deleteBackups(
  services: BackupServices,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  const { cloud } = services;
  const { backups, unreadableCount } = await listBackups(services);
  const deleted = backups.filter((backup) => ids.includes(backup.id));
  const kept = backups.filter((backup) => !ids.includes(backup.id));

  for (const { id } of deleted) {
    await cloud.remove(inRoot(manifestPath(id)));
    await cloud.remove(inRoot(databasePath(id)));
  }

  // An unreadable backup may still need any of these files, so leave them all.
  if (unreadableCount > 0) {
    return;
  }
  const keptMedia = new Set(
    kept.flatMap((backup) => backup.media.map((file) => file.path)),
  );
  const orphanedMedia = new Set(
    deleted
      .flatMap((backup) => backup.media.map((file) => file.path))
      .filter((path) => !keptMedia.has(path)),
  );
  await forEachConcurrently([...orphanedMedia], (path) =>
    cloud.remove(inRoot(mediaPath(path))),
  );
}

/**
 * Replaces this device's library with a backup. Nothing on the device is
 * replaced until everything has been downloaded and checked, and the current
 * library is backed up first so a restore can be reversed.
 */
export async function restoreBackup(
  services: BackupServices,
  backup: BackupManifest,
  {
    allowMissingMedia = false,
    now = new Date(),
    onProgress,
  }: {
    allowMissingMedia?: boolean;
    now?: Date;
    onProgress?: ProgressHandler;
  } = {},
): Promise<{ missingMediaCount: number }> {
  const { cloud, device } = services;
  if (backup.formatVersion > BackupFormatVersion) {
    throw new Error(
      "This backup was made by a newer version of Gather. Update the app and try again.",
    );
  }

  const localMedia = new Map(
    (await device.listMedia()).map((file) => [file.path, file]),
  );
  const mediaToDownload = backup.media.filter(
    (file) => !hasSameFile(localMedia.get(file.path), file),
  );
  const total = mediaToDownload.length + 1;
  let completed = 0;
  onProgress?.({ stage: "downloading", completed, total });

  await cloud.download(
    inRoot(databasePath(backup.id)),
    "work",
    WorkRestoreDatabaseFile,
    backup.databaseSize,
  );
  await device.validateDatabase(WorkRestoreDatabaseFile);
  completed += 1;
  onProgress?.({ stage: "downloading", completed, total });

  const cloudPaths = new Set(
    (await cloud.list(BackupRoot)).map((file) => file.path),
  );
  let missingMediaCount = 0;
  await forEachConcurrently(mediaToDownload, async (file) => {
    const cloudPath = mediaPath(file.path);
    try {
      if (!cloudPaths.has(cloudPath)) {
        throw new Error(`${cloudPath} is not in iCloud`);
      }
      await cloud.download(inRoot(cloudPath), "media", file.path, file.size);
    } catch (error) {
      console.warn(`Could not restore ${file.path}`, error);
      missingMediaCount += 1;
    }
    completed += 1;
    onProgress?.({ stage: "downloading", completed, total });
  });
  if (missingMediaCount > 0 && !allowMissingMedia) {
    throw new MissingMediaError(missingMediaCount);
  }

  if ((await device.countBlocks()) > 0) {
    // Pruning here could delete the very backup being restored.
    await createBackup(services, { now, onProgress, keepAllBackups: true });
  }

  onProgress?.({ stage: "restoring", completed: 0, total: 0 });
  await device.restoreDatabase(WorkRestoreDatabaseFile);
  device.replaceState(backup.state);
  return { missingMediaCount };
}

const AutoBackupIntervalMs = 24 * 60 * 60 * 1000;
const AutoBackupRetryMs = 60 * 60 * 1000;

export function isAutoBackupDue(
  {
    enabled,
    lastBackupAt,
    lastAttemptAt,
  }: {
    enabled: boolean;
    lastBackupAt: string | null;
    lastAttemptAt: string | null;
  },
  now: Date,
): boolean {
  if (!enabled) {
    return false;
  }
  const elapsedSince = (date: string | null) =>
    date ? now.getTime() - new Date(date).getTime() : Infinity;
  return (
    elapsedSince(lastBackupAt) >= AutoBackupIntervalMs &&
    elapsedSince(lastAttemptAt) >= AutoBackupRetryMs
  );
}
