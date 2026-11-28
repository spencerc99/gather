// ABOUTME: Defines Gather's user-facing app settings and persists them in MMKV.
// ABOUTME: Lives outside app/ so non-UI modules (e.g. the database layer) can read settings.
import { useCallback, useEffect, useState } from "react";
import { getItem, setItem } from "./mmkv";

const AppSettingPrefix = "appSetting_";
export enum AppSettingType {
  ShowCameraInTextingView = "ShowCameraInTextingView",
  PromptsCollection = "PromptsCollection", // for a collection of text prompts that replace the default ones
  DefaultCollection = "DefaultCollection", // for the default collection to open
  LocationEnabled = "LocationEnabled",
  AutoSyncNewCollectionsToArena = "AutoSyncNewCollectionsToArena", // create + link an Are.na channel for each new collection
}

export interface AppSettingTypeToValueType {
  [AppSettingType.ShowCameraInTextingView]: boolean;
  [AppSettingType.PromptsCollection]: string | null;
  [AppSettingType.DefaultCollection]: string | null;
  [AppSettingType.LocationEnabled]: boolean;
  [AppSettingType.AutoSyncNewCollectionsToArena]: boolean;
}

export function getAppSetting<T extends AppSettingType>(
  type: T,
): AppSettingTypeToValueType[T] | null {
  const key = AppSettingPrefix + type;
  return getItem<AppSettingTypeToValueType[T]>(key);
}

export function setAppSetting<T extends AppSettingType>(
  type: T,
  value: AppSettingTypeToValueType[T],
) {
  const key = AppSettingPrefix + type;
  return setItem(key, value);
}

export function useAppSetting<T extends AppSettingType>(
  type: T,
  initialValue: AppSettingTypeToValueType[T],
) {
  const [value, setValue] = useState(initialValue);
  useEffect(() => {
    const data = getAppSetting(type);
    if (data !== null) {
      setValue(data);
    }
  }, [type]);
  const setAndPersistValue = useCallback(
    (newValue: AppSettingTypeToValueType[T]) => {
      setValue(newValue);
      setAppSetting(type, newValue);
    },
    [type],
  );
  return [value, setAndPersistValue] as const;
}
