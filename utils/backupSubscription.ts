// ABOUTME: Decides whether someone's yearly iCloud backup subscription is active.
// ABOUTME: Trusts the App Store when reachable and the last known answer when it is not.

export const BackupProductId = "CLOUD_BACKUP_ANNUAL";
export const BackupContributorProductId = "CLOUD_BACKUP_ANNUAL_DISCOUNT";
const BackupProductIds = [BackupProductId, BackupContributorProductId];

/**
 * Contributions made from this moment on don't earn the contributor price.
 * Set it to the day the first version with paid backup is released.
 */
export const ContributorPriceCutoff = new Date("2027-02-01T00:00:00Z");

// Renewals can go unseen while offline, so a subscriber keeps backing up a
// little past the last expiry date the App Store reported.
const OfflineGraceMs = 7 * 24 * 60 * 60 * 1000;

export interface BackupSubscription {
  productId: string;
  expiresAt: number | null;
}

export interface BackupOffer {
  productId: string;
  localizedPrice: string;
}

export interface SubscriptionStore {
  getOffers(productIds: string[]): Promise<BackupOffer[]>;
  /** When each contribution the App Store still reports was made. */
  getContributionDates(): Promise<Date[]>;
  /** Subscriptions Apple currently honors, including billing grace periods. */
  getActiveSubscriptions(productIds: string[]): Promise<BackupSubscription[]>;
  /** Resolves to null when the person cancels. */
  purchase(productId: string): Promise<BackupSubscription | null>;
  /** Asks the App Store for purchases made on other devices. */
  sync(): Promise<void>;
}

export async function getBackupOffer(
  store: SubscriptionStore,
  recordedContributionDates: Date[],
): Promise<BackupOffer> {
  // Contributions recorded on this device are lost when Gather is reinstalled.
  const contributionDates = [
    ...recordedContributionDates,
    ...(await store.getContributionDates()),
  ];
  const isContributor = contributionDates.some(
    (date) => date < ContributorPriceCutoff,
  );
  const productId = isContributor
    ? BackupContributorProductId
    : BackupProductId;
  const offer = (await store.getOffers(BackupProductIds)).find(
    (candidate) => candidate.productId === productId,
  );
  if (!offer) {
    throw new Error("The backup subscription isn't available right now");
  }
  return offer;
}

/**
 * Resolves to the current subscription, or null without one. Falls back to the
 * last known subscription when the App Store cannot be reached.
 */
export async function checkSubscription(
  store: SubscriptionStore,
  lastKnown: BackupSubscription | null,
  now: Date,
): Promise<BackupSubscription | null> {
  try {
    const active = await store.getActiveSubscriptions(BackupProductIds);
    return active[0] ?? null;
  } catch (error) {
    console.warn("Could not check the backup subscription", error);
    const isRecent =
      lastKnown !== null &&
      (lastKnown.expiresAt === null ||
        now.getTime() < lastKnown.expiresAt + OfflineGraceMs);
    return isRecent ? lastKnown : null;
  }
}
