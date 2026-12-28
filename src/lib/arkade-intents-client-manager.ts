/** Wallet-bound Arkade Intents venue with host-supplied RFQ transport. */

import type { IWallet } from "@arkade-os/sdk";
import { loadWdkModule, resolveWdkModuleName } from "../adapters/wdk/moduleLoader";
import { ArkadeIntentsStore, type ArkadeIntentsRecord } from "../swap/arkade-intents-store";
import { log } from "./log";
import { WalletSessionGuard, type SessionAttempt } from "./wallet-session";

/** The venue module's subpath — also the module-loader registry key. */
const VENUE_MODULE = "kaleidoswap/arkade";
/** The subpath under the package's name up to 0.16. */
const LEGACY_VENUE_MODULES = ["@kaleidorg/swap-sdk/arkade"] as const;

/**
 * Structural view of the venue the engine relies on. Canonical types live in
 * `kaleidoswap/arkade`; hosts wanting full typing import and cast.
 */
export interface ArkadeIntentsVenueLike {
  prepareLightningSend(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  prepareLightningReceive(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  notifyFunded(id: string, fundingTxid?: string): Promise<ArkadeIntentsRecord>;
  claimReceive(id: string, options?: Record<string, unknown>): Promise<ArkadeIntentsRecord>;
  refundSend(id: string): Promise<ArkadeIntentsRecord>;
  prepareAssetSwap(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  notifyAssetSwapFunded(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  cancelAssetSwap(fundingTxid: string): Promise<Record<string, unknown>>;
  reconcile(): Promise<{
    settled: string[];
    refunded: string[];
    cancelled: string[];
    needsRecovery: string[];
    failed?: string[];
    pending: string[];
    errors: { id: string; error: unknown }[];
  }>;
}

export interface ArkadeIntentsInitOptions {
  /** The Arkade server the venue derives contracts against. */
  arkServerUrl: string;
  /**
   * RFQ transport from the pinned solver's card. Opaque to the engine; closed
   * best-effort on dispose.
   */
  transport: unknown;
  /**
   * Override the platform-storage-backed record store. Without it the venue
   * gets a store scoped to this wallet and `network`.
   */
  store?: unknown;
  /** The Ark server's network; read from `wallet.arkProvider.getInfo()` when absent. */
  network?: string;
  /**
   * Ecosystem `AssetSwapRepository` enabling the intra-Arkade asset-swap route
   * (e.g. `IndexedDbAssetSwapRepository` from `@arkade-os/swap`).
   */
  assetSwapRepository?: unknown;
}

/** Load `kaleidoswap/arkade` through the host-injectable module loader. */
export function loadArkadeIntentsModule(): Promise<any> {
  return loadWdkModule(resolveWdkModuleName(VENUE_MODULE, LEGACY_VENUE_MODULES), () => {
    // Non-literal on purpose — see the module doc. Hosts register a
    // loader; this fallback covers node/Vite where the subpath resolves.
    const specifier = VENUE_MODULE;
    return import(/* @vite-ignore */ specifier);
  });
}

/** The platform store scoped to this wallet and network. Throws when either is unknown. */
async function defaultStore(wallet: IWallet, network?: string): Promise<ArkadeIntentsStore> {
  const resolved =
    network ||
    String(
      (await (wallet as { arkProvider?: { getInfo?: () => Promise<{ network?: string }> } }).arkProvider?.getInfo?.())
        ?.network ?? "",
    );
  if (!resolved) {
    throw new Error("Arkade Intents needs the Ark network to scope its swap records");
  }
  return ArkadeIntentsStore.forWallet(wallet, resolved);
}

/** The guard's single slot: the wallet-bound venue handshake. */
const VENUE_SLOT = "venue";

class ArkadeIntentsClientManager {
  #venue: ArkadeIntentsVenueLike | null = null;
  /** The record store the live venue was built with. */
  #venueStore: unknown = null;
  /** The wallet whose signing capability the live venue holds. */
  #venueWallet: IWallet | null = null;
  /** The wallet of the latest initialization, for `disposeFor` while it is pending. */
  #pendingWallet: IWallet | null = null;
  private transport: unknown = null;
  /** Bind fund-moving venue operations to the wallet that initialized them. */
  private readonly session = new WalletSessionGuard({ name: "ArkadeIntentsClientManager" });

  /** Share same-wallet initialization and discard stale attempts after disposal. */
  async initialize(wallet: IWallet, options: ArkadeIntentsInitOptions): Promise<void> {
    if (!wallet) throw new Error("Arkade Intents requires a connected wallet");
    if (this.isInitialized(wallet)) return;
    this.#pendingWallet = wallet;
    if (this.#venue) {
      this.releaseVenue(this.#venue);
    }
    return this.session.begin(VENUE_SLOT, wallet, (attempt) =>
      this._doInitialize(wallet, options, attempt),
    );
  }

  private async _doInitialize(
    wallet: IWallet,
    options: ArkadeIntentsInitOptions,
    attempt: SessionAttempt,
  ): Promise<void> {
    attempt.mark();
    try {
      const mod = await loadArkadeIntentsModule();
      const store = options.store ?? (await defaultStore(wallet, options.network));
      const venue = new mod.ArkadeIntentsVenue({
        wallet,
        arkServerUrl: options.arkServerUrl,
        transport: options.transport,
        store,
        assetSwapRepository: options.assetSwapRepository,
      }) as ArkadeIntentsVenueLike;
      if (!(await attempt.claim(() => this.closeTransport(options.transport)))) return;
      this.#venue = venue;
      this.#venueStore = store;
      this.#venueWallet = wallet;
      this.transport = options.transport;
      log.info("[ArkadeIntentsClientManager] Initialized");
    } catch (error) {
      if (attempt.isCurrent) {
        this.#venue = null;
        this.#venueStore = null;
        this.#venueWallet = null;
        this.transport = null;
      }
      log.warn("[ArkadeIntentsClientManager] Initialization failed:", error);
      throw error;
    }
  }

  isInitialized(wallet: IWallet): boolean {
    return this.#venue !== null && this.#venueWallet === wallet;
  }

  /** Return the live venue only to the wallet it was initialized with. */
  getVenue(wallet: IWallet): ArkadeIntentsVenueLike | null {
    if (!this.#venue) {
      throw new Error("Arkade Intents venue not initialized. Call initialize() first.");
    }
    return this.#venueWallet === wallet ? this.#venue : null;
  }

  /** The wallet's live venue store, or null when it does not own the venue. */
  getStore(wallet: IWallet): unknown {
    return this.#venue && this.#venueWallet === wallet ? this.#venueStore : null;
  }

  /** Dispose the venue, or its pending initialization, only when it is this wallet's. */
  async disposeFor(wallet: IWallet): Promise<void> {
    if (this.#venueWallet === wallet || this.#pendingWallet === wallet) await this.dispose();
  }

  async dispose(): Promise<void> {
    this.#pendingWallet = null;
    this.session.invalidate();
    if (!this.#venue && !this.transport) return;
    // The venue holds no timers or sockets; the transport may (a Nostr
    // relay pool keeps a live subscription). Close is best-effort — the
    // interface doesn't require one.
    this.closeTransport(this.transport);
    this.#venue = null;
    this.#venueStore = null;
    this.#venueWallet = null;
    this.transport = null;
    log.info("[ArkadeIntentsClientManager] Disposed");
  }

  /** Release only the venue instance observed by the wallet-switch caller. */
  private releaseVenue(expected: ArkadeIntentsVenueLike): void {
    if (!this.session.releaseIf(this.#venue, expected)) return;
    this.closeTransport(this.transport);
    this.#venue = null;
    this.#venueStore = null;
    this.#venueWallet = null;
    this.transport = null;
  }

  private closeTransport(transport: unknown): void {
    try {
      (transport as { close?: () => void } | null)?.close?.();
    } catch (error) {
      log.warn("[ArkadeIntentsClientManager] Transport close failed:", error);
    }
  }
}

export const arkadeIntentsClientManager = new ArkadeIntentsClientManager();
