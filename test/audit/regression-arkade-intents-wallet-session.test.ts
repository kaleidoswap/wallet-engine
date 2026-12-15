/**
 * Task 1: Arkade Intents owns a venue bound to an IWallet. A second wallet that
 * arrived while the module load was pending used to share the first wallet's
 * promise and inherit its signing venue.
 */
import { afterEach, describe, expect, it } from "vitest";
import { registerWdkModule } from "../../src/adapters/wdk/moduleLoader";
import { arkadeIntentsClientManager } from "../../src/lib/arkade-intents-client-manager";
import { ArkadeIntentsLightning } from "../../src/lib/arkade-intents-lightning";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("ArkadeIntentsClientManager wallet-session guard", () => {
  afterEach(async () => {
    await arkadeIntentsClientManager.dispose();
  });

  it("does not serve wallet A's in-flight venue to wallet B", async () => {
    const firstLoad = deferred();
    const constructed: Array<{ wallet: unknown }> = [];
    let loads = 0;

    class FakeVenue {
      constructor(readonly options: { wallet: unknown }) {
        constructed.push(options);
      }
    }

    registerWdkModule("kaleidoswap/arkade", async () => {
      loads += 1;
      if (loads === 1) await firstLoad.promise;
      return { ArkadeIntentsVenue: FakeVenue };
    });

    const walletA = { id: "wallet-a" } as never;
    const walletB = { id: "wallet-b" } as never;
    let closedA = 0;
    let closedB = 0;
    const initA = arkadeIntentsClientManager.initialize(walletA, {
      arkServerUrl: "https://ark.example",
      transport: { close: () => (closedA += 1) },
      store: {},
    });
    const initB = arkadeIntentsClientManager.initialize(walletB, {
      arkServerUrl: "https://ark.example",
      transport: { close: () => (closedB += 1) },
      store: {},
    });

    firstLoad.resolve();
    await Promise.all([initA, initB]);

    expect(loads).toBe(2);
    expect(constructed.map(({ wallet }) => wallet)).toEqual([walletB, walletA]);
    expect(
      (arkadeIntentsClientManager.getVenue(walletB) as unknown as FakeVenue).options.wallet,
    ).toBe(walletB);
    expect(arkadeIntentsClientManager.isInitialized(walletA)).toBe(false);
    expect(arkadeIntentsClientManager.getVenue(walletA)).toBeNull();
    expect(arkadeIntentsClientManager.getStore(walletA)).toBeNull();
    expect(closedA).toBe(1);
    expect(closedB).toBe(0);
  });

  it("switches the live venue and store to the helper's wallet", async () => {
    class FakeVenue {
      constructor(readonly options: { wallet: unknown }) {}

      async reconcile() {
        return {
          settled: [],
          refunded: [],
          cancelled: [],
          needsRecovery: [],
          pending: [],
          errors: [],
        };
      }
    }

    registerWdkModule("kaleidoswap/arkade", async () => ({ ArkadeIntentsVenue: FakeVenue }));
    const walletA = { id: "wallet-a" } as never;
    const walletB = { id: "wallet-b" } as never;
    await arkadeIntentsClientManager.initialize(walletA, {
      arkServerUrl: "https://ark.example",
      transport: {},
      store: {},
    });

    const storeB = { listFundingMarkers: async () => new Map() } as never;
    let current = walletB;
    const intentsB = new ArkadeIntentsLightning({
      config: { transport: {}, reconcileIntervalMs: 0 },
      getWallet: () => current,
      fund: async () => "txid",
      getNetwork: async () => "mutinynet",
      arkServerUrl: "https://ark.example",
      store: storeB,
    });

    expect(intentsB.isAvailable()).toBe(false);
    expect(await intentsB.reconcile()).toBeNull();
    expect(await Promise.all([intentsB.start(), intentsB.start()])).toEqual([true, true]);
    expect(arkadeIntentsClientManager.isInitialized(walletB)).toBe(true);
    expect(
      (arkadeIntentsClientManager.getVenue(walletB) as unknown as FakeVenue).options.wallet,
    ).toBe(walletB);
    expect(arkadeIntentsClientManager.getStore(walletB)).toBe(storeB);
    expect(arkadeIntentsClientManager.getVenue(walletA)).toBeNull();
    expect(arkadeIntentsClientManager.getStore(walletA)).toBeNull();
    current = walletA;
    expect(intentsB.isAvailable()).toBe(false);
    await expect(intentsB.getSwap("q")).rejects.toMatchObject({ code: "SESSION_SUPERSEDED" });
    intentsB.stop();
  });
});
