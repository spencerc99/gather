// ABOUTME: Verifies who counts as a backup subscriber, online and offline, and which price they see.
// ABOUTME: Uses an in-memory App Store in place of StoreKit.
import { describe, expect, it } from "@jest/globals";
import {
  BackupContributorProductId,
  BackupProductId,
  BackupSubscription,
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
): SubscriptionStore {
  return {
    getOffers: async () =>
      offerIds.map((productId) => ({
        productId,
        localizedPrice: productId === BackupProductId ? "$36" : "$30",
      })),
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
  it("gives contributors the lower price", async () => {
    const store = createStore([]);
    expect((await getBackupOffer(store, false)).localizedPrice).toBe("$36");
    expect((await getBackupOffer(store, true)).localizedPrice).toBe("$30");
  });

  it("fails clearly when the product is not on sale", async () => {
    await expect(getBackupOffer(createStore([], []), false)).rejects.toThrow(
      "isn't available",
    );
  });
});
