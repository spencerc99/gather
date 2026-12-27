// ABOUTME: Verifies that iCloud backups restore completely, prune safely, and never replace a library early.
// ABOUTME: Runs the real backup rules against in-memory cloud and device storage shared between devices.
import { describe, expect, it } from "@jest/globals";
import {
  BackupCloud,
  BackupDevice,
  BackupState,
  BackupsKeptPerDevice,
  LocalFolder,
  MissingMediaError,
  createBackup,
  deleteBackups,
  isAutoBackupDue,
  listBackups,
  restoreBackup,
} from "./icloudBackup";

class MemoryDevice implements BackupDevice {
  name = "iPhone";
  appVersion = "1.0.0";
  blocks: string[] = [];
  state: BackupState = { strings: {}, booleans: {} };
  folders: Record<LocalFolder, Map<string, string>> = {
    work: new Map(),
    media: new Map(),
  };

  constructor(public id: string) {}

  async captureDatabase() {
    const contents = JSON.stringify(this.blocks);
    this.folders.work.set("database.db", contents);
    return {
      size: contents.length,
      counts: { blocks: this.blocks.length, collections: 0 },
    };
  }
  async validateDatabase(workFile: string) {
    JSON.parse(await this.readWorkFile(workFile));
  }
  async restoreDatabase(workFile: string) {
    this.blocks = JSON.parse(await this.readWorkFile(workFile));
  }
  async countBlocks() {
    return this.blocks.length;
  }
  readState() {
    return structuredClone(this.state);
  }
  replaceState(state: BackupState) {
    this.state = structuredClone(state);
  }
  async listMedia() {
    return [...this.folders.media].map(([path, contents]) => ({
      path,
      size: contents.length,
    }));
  }
  async readWorkFile(name: string) {
    const contents = this.folders.work.get(name);
    if (contents === undefined) throw new Error(`No work file ${name}`);
    return contents;
  }
  async writeWorkFile(name: string, contents: string) {
    this.folders.work.set(name, contents);
  }
}

class MemoryICloud {
  files = new Map<string, string>();
  uploads: string[] = [];
  failDownloadsOf: string | null = null;
  failUploadsOf: string | null = null;

  connect(device: MemoryDevice): BackupCloud {
    return {
      list: async (directory) =>
        [...this.files]
          .filter(([path]) => path.startsWith(`${directory}/`))
          .map(([path, contents]) => ({
            path: path.slice(directory.length + 1),
            size: contents.length,
            isUploaded: true,
          })),
      upload: async (folder, localPath, cloudPath) => {
        if (this.failUploadsOf && cloudPath.includes(this.failUploadsOf)) {
          throw new Error("upload failed");
        }
        this.files.set(cloudPath, device.folders[folder].get(localPath)!);
        this.uploads.push(cloudPath);
      },
      download: async (cloudPath, folder, localPath) => {
        const contents = this.files.get(cloudPath);
        if (
          contents === undefined ||
          (this.failDownloadsOf && cloudPath.includes(this.failDownloadsOf))
        ) {
          throw new Error("download failed");
        }
        device.folders[folder].set(localPath, contents);
      },
      remove: async (cloudPath) => {
        this.files.delete(cloudPath);
      },
    };
  }

  mediaPaths() {
    return [...this.files.keys()].filter((path) => path.includes("/media/"));
  }
}

function setUp(id = "device-a", icloud = new MemoryICloud()) {
  const device = new MemoryDevice(id);
  return {
    icloud,
    device,
    services: { cloud: icloud.connect(device), device },
  };
}

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

function fillLibrary(device: MemoryDevice) {
  device.blocks = ["note", "photo"];
  device.folders.media.set("a.jpg", "aaa");
  device.folders.media.set("nested/b.jpg", "bbbb");
  device.state = {
    strings: { user: '{"id":"me"}', "123": '{"cursor":1}' },
    booleans: { seenIntro: true },
  };
}

describe("iCloud backup", () => {
  it("restores the whole library on a new device", async () => {
    const old = setUp("old-phone");
    fillLibrary(old.device);
    await createBackup(old.services, { now: day(1) });

    const fresh = setUp("new-phone", old.icloud);
    const { backups } = await listBackups(fresh.services);
    expect(backups).toHaveLength(1);
    const result = await restoreBackup(fresh.services, backups[0]);

    expect(result.missingMediaCount).toBe(0);
    expect(fresh.device.blocks).toEqual(old.device.blocks);
    expect(fresh.device.folders.media).toEqual(old.device.folders.media);
    expect(fresh.device.state).toEqual(old.device.state);
    // An empty library is not worth backing up before it is replaced.
    expect((await listBackups(fresh.services)).backups).toHaveLength(1);
  });

  it("uploads only media that iCloud does not have yet", async () => {
    const { icloud, device, services } = setUp();
    fillLibrary(device);
    await createBackup(services, { now: day(1) });
    device.folders.media.set("c.jpg", "c");
    icloud.uploads = [];

    await createBackup(services, { now: day(2) });

    expect(icloud.uploads.filter((path) => path.includes("/media/"))).toEqual([
      "GatherBackup/media/c.jpg",
    ]);
  });

  it("does not list a backup that was interrupted", async () => {
    const { icloud, device, services } = setUp();
    fillLibrary(device);
    icloud.failUploadsOf = "manifest.json";

    await expect(createBackup(services)).rejects.toThrow("upload failed");

    expect((await listBackups(services)).backups).toEqual([]);
  });

  it("keeps the newest backups per device and only the media they need", async () => {
    const { icloud, device, services } = setUp("device-a");
    const other = setUp("device-b", icloud);
    other.device.blocks = ["other"];
    other.device.folders.media.set("shared.jpg", "s");
    await createBackup(other.services, { now: day(1) });

    device.blocks = ["one"];
    device.folders.media.set("shared.jpg", "s");
    device.folders.media.set("old.jpg", "o");
    await createBackup(services, { now: day(2) });
    device.folders.media.clear();
    for (let n = 0; n < BackupsKeptPerDevice; n += 1) {
      await createBackup(services, { now: day(3 + n) });
    }

    const { backups } = await listBackups(services);
    expect(backups.filter((b) => b.deviceId === "device-a")).toHaveLength(
      BackupsKeptPerDevice,
    );
    expect(backups.filter((b) => b.deviceId === "device-b")).toHaveLength(1);
    expect(icloud.mediaPaths()).toEqual(["GatherBackup/media/shared.jpg"]);
  });

  it("keeps all media when another backup cannot be read", async () => {
    const { icloud, device, services } = setUp();
    fillLibrary(device);
    const first = await createBackup(services, { now: day(1) });
    const second = await createBackup(services, { now: day(2) });
    icloud.failDownloadsOf = second.id;

    await deleteBackups(services, [first.id]);

    expect(
      icloud.files.has(`GatherBackup/snapshots/${first.id}/manifest.json`),
    ).toBe(false);
    expect(icloud.mediaPaths()).toHaveLength(2);
  });

  it("backs up the current library before replacing it", async () => {
    const { device, services } = setUp();
    fillLibrary(device);
    const original = await createBackup(services, { now: day(1) });
    device.blocks = ["newer"];

    await restoreBackup(services, original, { now: day(2) });
    expect(device.blocks).toEqual(["note", "photo"]);

    const { backups } = await listBackups(services);
    await restoreBackup(services, backups[0], { now: day(3) });
    expect(device.blocks).toEqual(["newer"]);
  });

  it("changes nothing when the safety backup fails", async () => {
    const { icloud, device, services } = setUp();
    fillLibrary(device);
    const original = await createBackup(services, { now: day(1) });
    device.blocks = ["newer"];
    icloud.failUploadsOf = "database.db";

    await expect(restoreBackup(services, original)).rejects.toThrow(
      "upload failed",
    );
    expect(device.blocks).toEqual(["newer"]);
  });

  it("asks before restoring without unavailable media", async () => {
    const old = setUp("old-phone");
    fillLibrary(old.device);
    const backup = await createBackup(old.services, { now: day(1) });
    old.icloud.failDownloadsOf = "a.jpg";
    const fresh = setUp("new-phone", old.icloud);

    await expect(restoreBackup(fresh.services, backup)).rejects.toEqual(
      new MissingMediaError(1),
    );
    expect(fresh.device.blocks).toEqual([]);

    const result = await restoreBackup(fresh.services, backup, {
      allowMissingMedia: true,
    });
    expect(result.missingMediaCount).toBe(1);
    expect(fresh.device.blocks).toEqual(["note", "photo"]);
    expect([...fresh.device.folders.media.keys()]).toEqual(["nested/b.jpg"]);
  });

  it("refuses backups from a newer format", async () => {
    const { device, services } = setUp();
    fillLibrary(device);
    const backup = await createBackup(services);

    await expect(
      restoreBackup(services, { ...backup, formatVersion: 99 }),
    ).rejects.toThrow("newer version of Gather");
  });
});

describe("isAutoBackupDue", () => {
  const now = new Date("2026-01-10T12:00:00Z");
  const base = { enabled: true, lastBackupAt: null, lastAttemptAt: null };

  it("runs daily, waits an hour after a failed attempt, and respects the switch", () => {
    expect(isAutoBackupDue(base, now)).toBe(true);
    expect(isAutoBackupDue({ ...base, enabled: false }, now)).toBe(false);
    expect(
      isAutoBackupDue({ ...base, lastBackupAt: "2026-01-10T00:00:00Z" }, now),
    ).toBe(false);
    expect(
      isAutoBackupDue({ ...base, lastBackupAt: "2026-01-09T11:00:00Z" }, now),
    ).toBe(true);
    expect(
      isAutoBackupDue({ ...base, lastAttemptAt: "2026-01-10T11:30:00Z" }, now),
    ).toBe(false);
  });
});
