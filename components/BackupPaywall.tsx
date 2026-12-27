// ABOUTME: Offers the yearly iCloud backup subscription at the App Store's local price.
// ABOUTME: Credits past contributions toward the first year and lets past subscribers recover a purchase.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "react-native";
import { Spinner, YStack } from "tamagui";
import { BackupOffer } from "../utils/backupSubscription";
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

function getPriceText({ yearlyPrice, firstYear }: BackupOffer): string {
  if (!firstYear) {
    return `${yearlyPrice} / year`;
  }
  const firstYearText = firstYear.isFree
    ? "First year free"
    : `${firstYear.price} for the first year`;
  return `${firstYearText}, then ${yearlyPrice} / year`;
}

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
        // Syncing can turn up past contributions, which change the price.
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
          {getPriceText(offer)}
        </StyledText>
      )}
      {offer?.firstYear && (
        <StyledText metadata>
          Your past contributions are credited toward your first year. Thank you
          for your support!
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
