// ABOUTME: Reads and buys the backup subscription through StoreKit 2.
// ABOUTME: Calls react-native-iap's StoreKit 2 module directly so contributions keep using StoreKit 1.
import { NativeModules } from "react-native";
import type { IosModulePropsSk2 } from "react-native-iap/lib/typescript/src/modules/iosSk2";
import type { TransactionSk2 } from "react-native-iap/lib/typescript/src/types/appleSk2";
import { BackupSubscription, SubscriptionStore } from "./backupSubscription";

function requireStoreKit(): IosModulePropsSk2 {
  const storeKit = NativeModules.RNIapIosSk2 as IosModulePropsSk2 | undefined;
  if (!storeKit) {
    throw new Error("Subscriptions need the iOS app");
  }
  return storeKit;
}

function toSubscription(transaction: TransactionSk2): BackupSubscription {
  return {
    productId: transaction.productID,
    expiresAt: transaction.expirationDate ?? null,
  };
}

const ContributionProductPattern = /^SUPPORT(\d+)$/;

/** The native module only answers for products it has loaded. */
async function loadProducts(productIds: string[]) {
  const products = (await requireStoreKit().getItems(productIds)).filter(
    (product) => productIds.includes(String(product.id)),
  );
  if (products.length === 0) {
    throw new Error("The App Store returned no backup subscriptions");
  }
  return products;
}

export const subscriptionStore: SubscriptionStore = {
  async getOffers(productIds) {
    const products = await loadProducts(productIds);
    // Apple allows one introductory price per person across the whole group.
    const canUseIntroPrice = await requireStoreKit().isEligibleForIntroOffer(
      products[0].subscription.subscriptionGroupID,
    );
    return products.map(({ id, displayPrice, subscription }) => {
      const intro = canUseIntroPrice ? subscription.introductoryOffer : null;
      return {
        productId: String(id),
        yearlyPrice: displayPrice,
        firstYear: intro
          ? {
              price: intro.displayPrice,
              isFree: intro.paymentMode === "freeTrial",
            }
          : null,
      };
    });
  },

  async getContributions() {
    // Includes contributions only on iOS 18 and later, where Info.plist's
    // SKIncludeConsumableInAppPurchaseHistory applies.
    const transactions = await requireStoreKit().getAvailableItems(
      false,
      false,
    );
    return transactions.flatMap(({ productID, revocationDate }) => {
      const match = ContributionProductPattern.exec(productID);
      return match && !revocationDate ? [{ price: Number(match[1]) }] : [];
    });
  },

  async getActiveSubscriptions(productIds) {
    await loadProducts(productIds);
    const transactions = await requireStoreKit().getAvailableItems(false, true);
    return transactions
      .filter((transaction) => productIds.includes(transaction.productID))
      .map(toSubscription);
  },

  async purchase(productId) {
    await loadProducts([productId]);
    let transaction: TransactionSk2;
    try {
      transaction = await requireStoreKit().buyProduct(
        productId,
        false,
        undefined,
        -1,
        // The native signature needs a dictionary even without an offer.
        {} as Parameters<IosModulePropsSk2["buyProduct"]>[4],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "E_USER_CANCELLED") {
        return null;
      }
      throw error;
    }
    try {
      await requireStoreKit().finishTransaction(String(transaction.id));
    } catch (error) {
      // They have paid; StoreKit offers an unfinished transaction again later.
      console.warn("Could not finish the subscription transaction", error);
    }
    return toSubscription(transaction);
  },

  async sync() {
    await requireStoreKit().sync();
  },
};
