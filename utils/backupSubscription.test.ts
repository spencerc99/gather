// ABOUTME: Verifies who counts as a backup subscriber, online and offline, and which price they see.
// ABOUTME: Uses an in-memory App Store in place of StoreKit.
import { describe, expect, it } from "@jest/globals";
import {
  BackupContributorProductId,
  BackupProductId,
  BackupSubscription,
  ContributorPriceCutoff,
  SubscriptionStore,
  checkSubscription,
  getBackupOffer,
} from "./backupSubscription";

const now = new Date("2027-01-10T00:00:00Z");
const daysFromNow = (days: number) => now.getTime() + days * 86_400_000;
const subscribed = (expiresAt: number): BackupSubscription => ({
  productId: BackupProductId,
  expiresAt,
});

function createStore(
  active: BackupSubscription[] | "offline",
  offerIds = [BackupProductId, BackupContributorProductId],
  contributionDates: Date[] = [],
): SubscriptionStore {
  return {
    getOffers: async () =>
      offerIds.map((productId) => ({
        productId,
        localizedPrice: productId === BackupProductId ? "$36" : "$18",
      })),
    getContributionDates: async () => contributionDates,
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
  const beforeCutoff = new Date(ContributorPriceCutoff.getTime() - 1);

  it("gives past contributors half off", async () => {
    const store = createStore([]);
    expect((await getBackupOffer(store, [])).localizedPrice).toBe("$36");
    expect((await getBackupOffer(store, [beforeCutoff])).localizedPrice).toBe(
      "$18",
    );
  });

  it("recognizes contributors the device has no record of", async () => {
    const store = createStore([], undefined, [beforeCutoff]);
    expect((await getBackupOffer(store, [])).localizedPrice).toBe("$18");
  });

  it("charges full price when every contribution came after the cutoff", async () => {
    const store = createStore([], undefined, [ContributorPriceCutoff]);
    expect(
      (await getBackupOffer(store, [ContributorPriceCutoff])).localizedPrice,
    ).toBe("$36");
  });

  it("fails clearly when the product is not on sale", async () => {
    await expect(getBackupOffer(createStore([], []), [])).rejects.toThrow(
      "isn't available",
    );
  });
});
