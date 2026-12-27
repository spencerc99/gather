// ABOUTME: Decides whether someone's yearly iCloud backup subscription is active.
// ABOUTME: Trusts the App Store when reachable and the last known answer when it is not.

export const BackupProductId = "CLOUD_BACKUP_ANNUAL";

// App Store prices are fixed, so each credit has its own product whose
// introductory offer takes that many dollars off the first year. All of them
// renew at the full price. The last one covers the whole first year.
const CreditAmounts = [3, 6, 9, 13, 18, 24, 33, 36];
const getCreditProductId = (credit: number) =>
  `${BackupProductId}_CREDIT_${credit}`;

export const BackupProductIds = [
  BackupProductId,
  ...CreditAmounts.map(getCreditProductId),
];

// Renewals can go unseen while offline, so a subscriber keeps backing up a
// little past the last expiry date the App Store reported.
const OfflineGraceMs = 7 * 24 * 60 * 60 * 1000;

export interface BackupSubscription {
  productId: string;
  expiresAt: number | null;
}

export interface BackupOffer {
  productId: string;
  /** What each year costs, apart from a discounted first one. */
  yearlyPrice: string;
  /** Null when the first year costs the same as the others. */
  firstYear: { price: string; isFree: boolean } | null;
}

export interface ContributionAmount {
  price: number;
}

export interface SubscriptionStore {
  /** Leaves out first-year prices this person has already used up. */
  getOffers(productIds: string[]): Promise<BackupOffer[]>;
  /** Past contributions, as far back as the App Store still reports them. */
  getContributions(): Promise<ContributionAmount[]>;
  /** Subscriptions Apple currently honors, including billing grace periods. */
  getActiveSubscriptions(productIds: string[]): Promise<BackupSubscription[]>;
  /** Resolves to null when the person cancels. */
  purchase(productId: string): Promise<BackupSubscription | null>;
  /** Asks the App Store for purchases made on other devices. */
  sync(): Promise<void>;
}

/**
 * Adds up contributions known to this device and to the App Store. Either can
 * miss some, and most are in both, so each amount counts as often as the source
 * that saw it most.
 */
export function getContributedTotal(
  recorded: ContributionAmount[],
  purchased: ContributionAmount[],
): number {
  const countOf = (contributions: ContributionAmount[], price: number) =>
    contributions.filter((contribution) => contribution.price === price).length;
  const prices = new Set(
    [...recorded, ...purchased].map((contribution) => contribution.price),
  );
  return [...prices].reduce(
    (total, price) =>
      total +
      price * Math.max(countOf(recorded, price), countOf(purchased, price)),
    0,
  );
}

/** Rounds up to the next credit, so nobody gets less than they contributed. */
function getProductIdForContributions(contributed: number): string {
  if (contributed <= 0) {
    return BackupProductId;
  }
  const credit =
    CreditAmounts.find((amount) => amount >= contributed) ??
    CreditAmounts[CreditAmounts.length - 1];
  return getCreditProductId(credit);
}

export async function getBackupOffer(
  store: SubscriptionStore,
  contributed: number,
): Promise<BackupOffer> {
  const productId = getProductIdForContributions(contributed);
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
