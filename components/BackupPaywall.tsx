// ABOUTME: Offers the yearly iCloud backup subscription at the App Store's local price.
// ABOUTME: Shows contributors their lower price and lets past subscribers recover a purchase.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "react-native";
import { Spinner, YStack } from "tamagui";
import { BackupContributorProductId } from "../utils/backupSubscription";
import { logError } from "../utils/errors";
import {
  getErrorMessage,
  getOffer,
  restoreSubscription,
  skipSubscriptionInDevelopment,
  subscribe,
} from "../utils/icloudBackupRuntime";
import { ExternalLinkText, StyledButton, StyledText } from "./Themed";

const TermsUrl =
  "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/";
const PrivacyUrl = "https://gather.directory/privacy";

export function BackupPaywall() {
  const [isPurchasing, setIsPurchasing] = useState(false);
  const {
    data: offer,
    error,
    refetch,
  } = useQuery({
    queryKey: ["backupOffer"],
    queryFn: getOffer,
    retry: false,
  });

  async function run(failureTitle: string, action: () => Promise<void>) {
    setIsPurchasing(true);
    try {
      await action();
    } catch (err) {
      logError(err);
      Alert.alert(failureTitle, getErrorMessage(err));
    } finally {
      setIsPurchasing(false);
    }
  }

  const handleSubscribe = () =>
    run("Couldn't subscribe", async () => {
      if (offer) {
        await subscribe(offer);
      }
    });

  const handleRestorePurchase = () =>
    run("Couldn't check your purchases", async () => {
      if (!(await restoreSubscription())) {
        Alert.alert("No active backup subscription found");
        // Syncing can turn up a past contribution, which lowers the price.
        await refetch();
      }
    });

  return (
    <YStack
      backgroundColor="$background"
      borderRadius="$4"
      paddingVertical="$3"
      paddingHorizontal="$5"
      gap="$3"
    >
      <StyledText bold>Gather iCloud Backup, yearly</StyledText>
      <StyledText>
        Saves your blocks, collections, photos, and settings to your own iCloud
        every day you open Gather. Your support keeps Gather going.
      </StyledText>
      {offer && (
        <StyledText fontSize="$6" bold>
          {offer.localizedPrice} / year
        </StyledText>
      )}
      {offer?.productId === BackupContributorProductId && (
        <StyledText metadata>
          This is half off, every year, because you supported Gather early on.
          Thank you!
        </StyledText>
      )}
      {error && (
        <StyledText color="$red10" onPress={() => void refetch()}>
          {getErrorMessage(error)}. Tap to try again.
        </StyledText>
      )}
      <StyledButton
        onPress={handleSubscribe}
        disabled={!offer || isPurchasing}
        icon={isPurchasing ? <Spinner size="small" /> : undefined}
      >
        Subscribe
      </StyledButton>
      <StyledButton
        theme="gray"
        size="$small"
        onPress={handleRestorePurchase}
        disabled={isPurchasing}
      >
        Restore Purchase
      </StyledButton>
      {__DEV__ && (
        <StyledButton
          theme="orange"
          size="$small"
          onPress={skipSubscriptionInDevelopment}
        >
          Skip in development
        </StyledButton>
      )}
      <StyledText fontSize="$small" metadata>
        Renews every year until you cancel in your App Store settings. You can
        always restore or delete existing backups without a subscription.
      </StyledText>
      <StyledText fontSize="$small" metadata>
        <ExternalLinkText href={TermsUrl}>Terms of Use</ExternalLinkText> and{" "}
        <ExternalLinkText href={PrivacyUrl}>Privacy Policy</ExternalLinkText>
      </StyledText>
    </YStack>
  );
}
