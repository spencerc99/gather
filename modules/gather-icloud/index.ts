// ABOUTME: Types the native module that reads and writes Gather's private iCloud container.
// ABOUTME: Resolves to null where the native code is absent, such as web and tests.
import { requireOptionalNativeModule } from "expo";

export interface NativeCloudFile {
  path: string;
  // -1 when iCloud does not report a size.
  size: number;
  isUploaded: boolean;
}

export interface GatherICloudNativeModule {
  isAvailableAsync(): Promise<boolean>;
  // Paths are relative to `directory`, and files not yet on this device are included.
  listCloudFilesAsync(directory: string): Promise<NativeCloudFile[]>;
  listLocalFilesAsync(
    directoryUri: string,
  ): Promise<Array<{ path: string; size: number }>>;
  // Resolves once the file is in the container; iOS uploads it afterwards.
  uploadAsync(
    localDirectoryUri: string,
    localPath: string,
    cloudPath: string,
  ): Promise<void>;
  downloadAsync(
    cloudPath: string,
    localDirectoryUri: string,
    localPath: string,
    timeoutSeconds: number,
  ): Promise<void>;
  deleteAsync(cloudPath: string): Promise<void>;
}

export const GatherICloud =
  requireOptionalNativeModule<GatherICloudNativeModule>("GatherICloud");
