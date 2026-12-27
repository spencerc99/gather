// ABOUTME: Verifies who counts as a backup subscriber, online and offline, and how contributions lower the first year.
// ABOUTME: Uses an in-memory App Store in place of StoreKit.
import { describe, expect, it } from "@jest/globals";
import {
  BackupOffer,
  BackupProductId,
  BackupProductIds,
  BackupSubscription,
  SubscriptionStore,
  checkSubscription,
  getBackupOffer,
  getContributedTotal,
} from "./backupSubscription";

const now = new Date("2027-01-10T00:00:00Z");
const daysFromNow = (days: number) => now.getTime() + days * 86_400_000;
const subscribed = (expiresAt: number): BackupSubscription => ({
  productId: BackupProductId,
  expiresAt,
});

function createStore(
  active: BackupSubscription[] | "offline",
  offerIds = BackupProductIds,
): SubscriptionStore {
  return {
    getOffers: async () =>
      offerIds.map((productId): BackupOffer => ({
        productId,
        yearlyPrice: "$36",
        firstYear: null,
      })),
    getContributions: async () => [],
    getActiveSubscriptions: async () => {
      if (active === "offline") throw new Error("offline");
      return active;
    },
    purchase: async () => null,
    sync: async () => {},
  };
}

describe("checkSubscription", () => {
  it("trusts the App Store over the last known answer", async () => {
    const current = subscribed(daysFromNow(100));
    expect(await checkSubscription(createStore([current]), null, now)).toEqual(
      current,
    );
    expect(await checkSubscription(createStore([]), current, now)).toBeNull();
  });

  it("honors a billing grace period that Apple still reports", async () => {
    const inGrace = subscribed(daysFromNow(-3));
    expect(await checkSubscription(createStore([inGrace]), null, now)).toEqual(
      inGrace,
    );
  });

  it("uses the last known subscription offline until a week after expiry", async () => {
    const store = createStore("offline");
    const recent = subscribed(daysFromNow(-6));
    expect(await checkSubscription(store, recent, now)).toEqual(recent);
    expect(
      await checkSubscription(store, subscribed(daysFromNow(-8)), now),
    ).toBeNull();
    expect(await checkSubscription(store, null, now)).toBeNull();
  });
});

describe("getBackupOffer", () => {
  it.each([
    [0, "CLOUD_BACKUP_ANNUAL"],
    [3, "CLOUD_BACKUP_ANNUAL_CREDIT_3"],
    [13, "CLOUD_BACKUP_ANNUAL_CREDIT_13"],
    [16, "CLOUD_BACKUP_ANNUAL_CREDIT_18"],
    [33, "CLOUD_BACKUP_ANNUAL_CREDIT_33"],
    [36, "CLOUD_BACKUP_ANNUAL_CREDIT_36"],
    [100, "CLOUD_BACKUP_ANNUAL_CREDIT_36"],
  ])("credits at least the $%i contributed", async (contributed, productId) => {
    const offer = await getBackupOffer(createStore([]), contributed);
    expect(offer.productId).toBe(productId);
  });

  it("fails clearly when the product is not on sale", async () => {
    await expect(getBackupOffer(createStore([], []), 0)).rejects.toThrow(
      "isn't available",
    );
  });
});

describe("getContributedTotal", () => {
  const amounts = (...prices: number[]) => prices.map((price) => ({ price }));

  it("counts a contribution seen by both sources once", () => {
    expect(getContributedTotal(amounts(13), amounts(13))).toBe(13);
  });

  it("keeps contributions only one source knows about", () => {
    expect(getContributedTotal(amounts(3, 9), [])).toBe(12);
    expect(getContributedTotal([], amounts(6, 6))).toBe(12);
    expect(getContributedTotal(amounts(3, 13), amounts(13, 13))).toBe(29);
  });
});
