import { Label, ScrollView, Switch, XStack, YStack } from "tamagui";
import {
  AppSettingType,
  AppSettingTypeToValueType,
  useAppSetting,
} from "../utils/appSettings";
import { UserContext } from "../utils/user";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFixExpoRouter3NavigationTitle } from "../utils/router";
import { useState, useEffect, useContext } from "react";
import { Separator } from "tamagui";
import { StyledText } from "../components/Themed";
import { CollectionSelect } from "../components/CollectionSelect";
import Icons from "./icons";
import * as Location from "expo-location";
import { Linking } from "react-native";

interface AppSettingConfig<T extends AppSettingType> {
  type: T;
  label: string;
  description?: string;
  defaultValue: AppSettingTypeToValueType[T];
  renderPicker: (config: AppSettingConfig<T>) => JSX.Element;
}

const AppSettings: Record<AppSettingType, AppSettingConfig<any>> = {
  [AppSettingType.ShowCameraInTextingView]: {
    type: AppSettingType.ShowCameraInTextingView,
    label: "Show camera in texting view",
    defaultValue: false,
    renderPicker: (
      config: AppSettingConfig<AppSettingType.ShowCameraInTextingView>
    ) => {
      const [value, setValue] = useAppSetting(
        AppSettingType.ShowCameraInTextingView,
        config.defaultValue
      );
      return (
        <Switch
          theme="blue"
          checked={value ?? config.defaultValue}
          defaultChecked={config.defaultValue}
          size="$1"
          onCheckedChange={(value) => {
            setValue(value);
          }}
          native
        >
          <Switch.Thumb />
        </Switch>
      );
    },
  },
  [AppSettingType.PromptsCollection]: {
    type: AppSettingType.PromptsCollection,
    label: "Prompts Collection",
    description:
      "Choose a collection to fill the text prompts that you see in the placeholder when gathering.",
    defaultValue: null,
    renderPicker: (config) => {
      const [value, setValue] = useAppSetting(
        AppSettingType.PromptsCollection,
        config.defaultValue
      );
      return (
        <CollectionSelect
          selectedCollection={value}
          setSelectedCollection={setValue}
          collectionPlaceholder="None"
          triggerProps={{
            width: "100%",
          }}
        ></CollectionSelect>
      );
    },
  },
  [AppSettingType.DefaultCollection]: {
    type: AppSettingType.DefaultCollection,
    label: "Default Collection",
    description:
      "Specify a collection to open to when you first launch the app.",
    defaultValue: null,
    renderPicker: (config) => {
      const [value, setValue] = useAppSetting(
        AppSettingType.DefaultCollection,
        config.defaultValue
      );
      return (
        <CollectionSelect
          selectedCollection={value}
          setSelectedCollection={setValue}
          collectionPlaceholder="All Collections"
          triggerProps={{
            width: "100%",
          }}
        />
      );
    },
  },
  [AppSettingType.LocationEnabled]: {
    type: AppSettingType.LocationEnabled,
    label: "Record Location",
    description:
      "Save location data with your blocks to remember where they were created. You can change this at any time in your device settings.",
    defaultValue: false,
    renderPicker: () => {
      const [permissionStatus, setPermissionStatus] =
        useState<Location.PermissionStatus>();

      useEffect(() => {
        checkPermission();
      }, []);

      const checkPermission = async () => {
        const { status } = await Location.getForegroundPermissionsAsync();
        setPermissionStatus(status);
      };

      const handleToggle = async (newValue: boolean) => {
        if (newValue) {
          const { status: currentStatus } =
            await Location.getForegroundPermissionsAsync();
          if (currentStatus === "denied") {
            await Linking.openSettings();
          } else {
            await Location.requestForegroundPermissionsAsync();
          }
        } else {
          await Linking.openSettings();
        }
        // Re-check permission after action
        checkPermission();
      };

      return (
        <XStack alignItems="center" gap="$3">
          <Switch
            theme="blue"
            checked={permissionStatus === "granted"}
            size="$1"
            onCheckedChange={handleToggle}
            native
          >
            <Switch.Thumb />
          </Switch>
        </XStack>
      );
    },
  },
  [AppSettingType.AutoSyncNewCollectionsToArena]: {
    type: AppSettingType.AutoSyncNewCollectionsToArena,
    label: "Sync new collections to Are.na",
    description:
      "When logged in to Are.na, each collection you create also gets a new private Are.na channel and stays in sync with it. Collections created while offline are linked once you're back online.",
    defaultValue: false,
    renderPicker: (
      config: AppSettingConfig<AppSettingType.AutoSyncNewCollectionsToArena>
    ) => {
      const { arenaAccessToken } = useContext(UserContext);
      const [value, setValue] = useAppSetting(
        AppSettingType.AutoSyncNewCollectionsToArena,
        config.defaultValue
      );
      return (
        <XStack alignItems="center" gap="$2">
          {!arenaAccessToken && (
            <StyledText fontSize="$small" metadata>
              Log in to Are.na
            </StyledText>
          )}
          <Switch
            theme="blue"
            checked={value ?? config.defaultValue}
            defaultChecked={config.defaultValue}
            size="$1"
            onCheckedChange={(value) => {
              setValue(value);
            }}
            native
          >
            <Switch.Thumb />
          </Switch>
        </XStack>
      );
    },
  },
};

export default function Settings() {
  const insets = useSafeAreaInsets();
  useFixExpoRouter3NavigationTitle();
  return (
    <ScrollView
      flex={1}
      paddingBottom={insets.bottom}
      paddingTop="5%"
      paddingHorizontal="5%"
    >
      <YStack backgroundColor="$background" borderRadius="$4" overflow="hidden">
        {Object.entries(AppSettings).map(([type, config], index, array) => {
          return (
            <YStack key={type}>
              <YStack paddingVertical="$3" paddingHorizontal="$5" gap="$2">
                <XStack
                  alignItems="center"
                  justifyContent="space-between"
                  backgroundColor="$background"
                  gap="$3"
                  width="100%"
                >
                  <Label fontSize="$4" color="$color">
                    {config.label}
                  </Label>
                  {config.renderPicker(config)}
                </XStack>
                {config.description && (
                  <StyledText fontSize="$small" metadata textAlign="left">
                    {config.description}
                  </StyledText>
                )}
              </YStack>
              {index < array.length - 1 && <Separator />}
            </YStack>
          );
        })}
      </YStack>
      <YStack marginTop="$4">
        <Icons />
      </YStack>
    </ScrollView>
  );
}
