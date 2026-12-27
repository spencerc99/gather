// ABOUTME: Starts the daily iCloud backup while Gather is open.
// ABOUTME: Waits for the app to settle first so launch and tab switches stay smooth.
import { useEffect } from "react";
import { useIsAppActive } from "../appActivity";
import { logError } from "../errors";
import { backUpIfDue } from "../icloudBackupRuntime";

const SettleDelayMs = 10 * 1000;

export function useICloudAutoBackup(): void {
  const isAppActive = useIsAppActive();

  useEffect(() => {
    if (!isAppActive) {
      return;
    }
    const timer = setTimeout(() => {
      backUpIfDue().catch(logError);
    }, SettleDelayMs);
    return () => clearTimeout(timer);
  }, [isAppActive]);
}
