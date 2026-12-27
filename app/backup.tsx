// ABOUTME: Lets people back up Gather to their own iCloud and restore an earlier backup.
// ABOUTME: Shows automatic backup status, live progress, and every backup in the account.
import dayjs from "dayjs";
import { useCallback, useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Label,
  ScrollView,
  Separator,
  Spinner,
  Switch,
  XStack,
  YStack,
} from "tamagui";
import { BackupPaywall } from "../components/BackupPaywall";
import { Icon, StyledButton, StyledText } from "../components/Themed";
import { logError } from "../utils/errors";
import {
  BackupListing,
  BackupManifest,
  BackupProgress,
  MissingMediaError,
  getBackupSize,
} from "../utils/icloudBackup";
import {
  backUpNow,
  getBackups,
  getErrorMessage,
  refreshSubscription,
  removeBackup,
  restoreAndReload,
  setAutoBackupEnabled,
  useBackupActivity,
} from "../utils/icloudBackupRuntime";
import { useFixExpoRouter3NavigationTitle } from "../utils/router";

const ManageSubscriptionsUrl = "https://apps.apple.com/account/subscriptions";

function formatDate(date: string) {
  return dayjs(date).format("MMM D, YYYY h:mm A");
}

function formatSize(bytes: number) {
  const megabytes = bytes / 1_000_000;
  return megabytes < 1000
    ? `${megabytes.toFixed(1)} MB`
    : `${(megabytes / 1000).toFixed(1)} GB`;
}

function getProgressText({ stage, completed, total }: BackupProgress) {
  switch (stage) {
    case "preparing":
      return "Preparing backup…";
    case "uploading":
      return total > 0
        ? `Backing up ${completed} of ${total} new files…`
        : "Backing up…";
    case "downloading":
      return `Downloading ${completed} of ${total} files…`;
    case "restoring":
      return "Restoring…";
  }
}

export default function BackupScreen() {
  const insets = useSafeAreaInsets();
  const { status, subscription, progress } = useBackupActivity();
  const [listing, setListing] = useState<BackupListing | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  useFixExpoRouter3NavigationTitle();

  const isBusy = isWorking || progress !== null;

  const refresh = useCallback(async () => {
    setIsWorking(true);
    setListError(null);
    try {
      setListing(await getBackups());
    } catch (error) {
      setListError(getErrorMessage(error));
    } finally {
      setIsWorking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    refreshSubscription().catch(logError);
  }, [refresh]);

  async function run(failureTitle: string, action: () => Promise<void>) {
    setIsWorking(true);
    try {
      await action();
    } catch (error) {
      logError(error);
      Alert.alert(failureTitle, getErrorMessage(error));
    } finally {
      setIsWorking(false);
    }
    await refresh();
  }

  const handleBackUp = () => run("Backup failed", backUpNow);

  async function restore(backup: BackupManifest, allowMissingMedia: boolean) {
    setIsWorking(true);
    try {
      await restoreAndReload(backup, allowMissingMedia);
    } catch (error) {
      if (error instanceof MissingMediaError) {
        Alert.alert(
          "Some files aren't available",
          `${error.missingCount} photos or files couldn't be downloaded from iCloud. Your library hasn't been changed. You can try again later, or restore without them.`,
          [
            { text: "Not now", style: "cancel" },
            {
              text: "Restore without them",
              onPress: () => void restore(backup, true),
            },
          ],
        );
        return;
      }
      logError(error);
      Alert.alert("Restore failed", getErrorMessage(error));
    } finally {
      setIsWorking(false);
    }
  }

  function confirmRestore(backup: BackupManifest) {
    Alert.alert(
      "Restore this backup?",
      `Everything in Gather on this device will be replaced with the backup from ${formatDate(
        backup.createdAt,
      )}. Your current library is backed up first. Items you synced to Are.na after this backup may be added there again.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Restore",
          style: "destructive",
          onPress: () => void restore(backup, false),
        },
      ],
    );
  }

  function confirmDelete(backup: BackupManifest) {
    Alert.alert(
      "Delete this backup?",
      `The backup from ${formatDate(
        backup.createdAt,
      )} will be removed from iCloud on all your devices.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () =>
            void run("Couldn't delete backup", () => removeBackup(backup.id)),
        },
      ],
    );
  }

  return (
    <ScrollView
      contentContainerStyle={{
        padding: "5%",
        paddingBottom: insets.bottom + 20,
      }}
    >
      <YStack gap="$4">
        {!subscription && <BackupPaywall />}
        {subscription && (
          <YStack
            backgroundColor="$background"
            borderRadius="$4"
            paddingVertical="$3"
            paddingHorizontal="$5"
            gap="$2"
          >
            <XStack alignItems="center" justifyContent="space-between" gap="$3">
              <Label fontSize="$4" color="$color">
                Back up every day
              </Label>
              <Switch
                theme="blue"
                checked={status.enabled}
                size="$1"
                onCheckedChange={setAutoBackupEnabled}
                native
              >
                <Switch.Thumb />
              </Switch>
            </XStack>
            <StyledText fontSize="$small" metadata>
              Saves your blocks, collections, photos, and settings to your own
              iCloud when you open Gather. Your Are.na login isn't included, so
              you'll need to log in again on a new phone.
            </StyledText>
            <StyledText fontSize="$small" metadata>
              {status.lastBackupAt
                ? `Last backup: ${formatDate(status.lastBackupAt)}`
                : "No backup from this device yet"}
            </StyledText>
            {Boolean(listing?.filesWaitingToUpload) && (
              <StyledText fontSize="$small" metadata>
                iOS is still uploading {listing?.filesWaitingToUpload} files.
              </StyledText>
            )}
            {status.lastError && (
              <StyledText fontSize="$small" color="$red10">
                Last attempt failed: {status.lastError}
              </StyledText>
            )}
            <StyledText
              fontSize="$small"
              link
              onPress={() => void Linking.openURL(ManageSubscriptionsUrl)}
            >
              Manage subscription
            </StyledText>
          </YStack>
        )}

        {(subscription || progress) && (
          <StyledButton
            onPress={handleBackUp}
            disabled={isBusy || !subscription}
            icon={
              isBusy ? <Spinner size="small" /> : <Icon name="cloud-upload" />
            }
          >
            {progress ? getProgressText(progress) : "Back Up Now"}
          </StyledButton>
        )}

        <YStack gap="$2">
          <XStack alignItems="center" justifyContent="space-between">
            <StyledText bold>Backups</StyledText>
            <StyledButton
              size="$small"
              theme="gray"
              onPress={refresh}
              disabled={isBusy}
            >
              Refresh
            </StyledButton>
          </XStack>
          {listError && <StyledText color="$red10">{listError}</StyledText>}
          {listing && listing.backups.length === 0 && (
            <StyledText metadata>
              No backups found. On a new phone, iCloud can take a few minutes to
              show them.
            </StyledText>
          )}
          {Boolean(listing?.unreadableCount) && (
            <StyledText metadata>
              {listing?.unreadableCount} backups couldn't be read. Check your
              connection and refresh.
            </StyledText>
          )}
          {listing?.backups.map((backup, index) => (
            <YStack key={backup.id} gap="$2">
              {index > 0 && <Separator />}
              <XStack alignItems="center" gap="$2">
                <YStack flex={1}>
                  <StyledText>{formatDate(backup.createdAt)}</StyledText>
                  <StyledText fontSize="$small" metadata>
                    {backup.deviceName}, {backup.counts.blocks} blocks in{" "}
                    {backup.counts.collections} collections,{" "}
                    {formatSize(getBackupSize(backup))}
                  </StyledText>
                </YStack>
                <StyledButton
                  size="$small"
                  onPress={() => confirmRestore(backup)}
                  disabled={isBusy}
                >
                  Restore
                </StyledButton>
                <StyledButton
                  size="$small"
                  theme="red"
                  onPress={() => confirmDelete(backup)}
                  disabled={isBusy}
                  icon={<Icon name="trash" />}
                  accessibilityLabel={`Delete backup from ${formatDate(
                    backup.createdAt,
                  )}`}
                />
              </XStack>
            </YStack>
          ))}
        </YStack>
      </YStack>
    </ScrollView>
  );
}
