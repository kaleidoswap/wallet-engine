# Changelog

All notable changes to `@kaleidoswap/wallet-engine` are documented here. The format
is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/) (currently in a
`1.0.0-beta` pre-release line).

## [Unreleased]

## [1.0.0-beta.119] - 2026-12-29

### Added

- `ArkadeWdkAdapter` takes `derivation`. `'BIP86_HARDENED'` opens the same
  wallet as `ArkadeAdapter`; the default, `'WDK_COMPAT'`, is unchanged. The two
  hold separate funds, so persist the choice per wallet and give each its own
  `storage`.
- `decodePsbtMeta` also returns every output (amount, script and, when a network
  is given, address), the input and output totals, the fee, and whether the PSBT
  proves the input amounts (`inputAmountsVerified`).
- `QuoteRequest.maxFromAmount` refuses a quote above that input.
- `RgbLibWasmAdapter.hasUnsavedState()` tells whether the last change reached
  storage; `persistState()` writes it again.

### Changed

- The optional `kaleidoswap` peer accepts 0.20.x as well as 0.18.x and 0.19.x.
  No engine API changes, and swaps already on record keep working. With 0.20 a
  maker `baseUrl` must use HTTPS, except on a loopback host.
- **Breaking:** a swap quote requested by `toAmount` alone requires
  `maxFromAmount` (`MAX_FROM_AMOUNT_REQUIRED`).
- **Breaking:** chain swap creation requires a source-chain `refundAddress`.
  Older records need an explicit source address before refunding.
- Payment limits include the Lightning funding fee budget on Arkade and Spark.
- RGB-L1 sends and previews require exact positive safe integers in base units.
- **Behaviour change:** a policy with `maxAmountSat` now applies to `signPsbt`,
  against the total of the PSBT's inputs. A PSBT over the limit, or whose
  inputs do not prove their amounts, is refused. A non-taproot input needs
  `nonWitnessUtxo`; for a taproot input `witnessUtxo` is enough.
- A grant with `protocols` requires the request to name one of them.
- `parseUnifiedReceiveURI` matches parameter names case-insensitively, honours
  `req-` on the parameters it supports, and returns null for a URI that
  requires any other parameter or repeats `amount`. The router offers no route
  for such a URI.
- `disconnect()` cancels a `connect()` still in progress, which then rejects,
  and overlapping `connect()` calls keep only the latest. A session's invoice
  lookups, caches and swap funding are dropped with it.
- `BarkAdapter` reports an Ark payment as `pending` after submission, confirms a
  Lightning payment only with a matching preimage, checks a new invoice against
  the requested amount, and refuses `feeRate` on `sendBtcOnchain`.
- **Behaviour change:** `RgbAdapter` and `RlnWdkAdapter` refuse `maxFeeSats`,
  which the node cannot apply. Both take the asset terms of a payment in either
  spelling and refuse terms the invoice contradicts.
- A swap quote is bound to `toAmount` when the request names one, and may name
  only that. Swap records carry their `maker`; a status lookup at another maker
  is refused (`SWAP_MAKER_MISMATCH`), and a finished swap stays finished.
- Records of older releases name no maker: their token is sent only when the
  caller passes it, and they stay in `listIncompleteSwaps()`.
- `RgbAdapter.getConnectionInfo` reports the node's network when the host
  configured none.
- **Behaviour change:** `BoltzChainSwap.listPending()` keeps a broadcast claim or
  refund (`settlementPending`) until it is seen confirmed. `sync` checks it, and
  `claim` / `refund` build it again when the chain does not know it.
- A chain swap funded with the wrong amount becomes `refundable` at the next
  `sync`, from the maker's `paymentStatus`.
- Creating a chain swap under an id already on record is refused
  (`SWAP_ID_CONFLICT`). Configured claim guards also reach the SDK.
- Spark invoices encode the expiry they report, one hour by default. Spark
  on-chain withdrawals through `sendPayment` honour `maxFeeSats`.
- The Arkade adapters refuse `feeRate` on `sendBtcOnchain`, which they cannot
  apply. `ArkadeAdapter` selects coins from the SDK's spendable set.
- Esplora responses are limited to 16 MiB, and amounts display at most 255
  fractional digits.

### Fixed

- `ArkadeAdapter` uses the configured `eventSource`.
- Chain swap refunds use the credential of the swap and fall back to the script
  path. Lockups funded after a swap failed are listed as refundable.
- Lightning over Arkade: funding re-reads the swap record, a cancelled send with
  a funded lockup can be refunded, and funding markers of older releases are kept.
- `SparkWdkAdapter` reports expired and returned transfers as `failed`.

## [1.0.0-beta.118] - 2026-12-23

### Added

- RGB-L1: `RgbLibWasmAdapter.createRgbInvoice` takes `quota`,
  `receiveAmountPolicy` and `encryption`. Invalid values are refused, and
  `Exact` / `AtLeast` need a positive amount. Defaults are unchanged.

### Changed

- The optional `kaleidoswap` peer accepts 0.19.x as well as 0.18.x
  (`^0.18.0 || ^0.19.0`). No engine API changes. For hosts that move to 0.19:
  its Arkade Intents venue accepts `@arkade-os/sdk` up to 0.5.21 and
  `@arkade-os/swap` up to 0.1.23, and on `signet` the SDK's default Bitcoin
  Esplora, which `BoltzChainSwap` broadcasts through when `bitcoinEsploraUrl`
  is not set, is `https://esplora.mutinynet.kaleidoswap.com`.

### Fixed

- `ArkadeWdkAdapter` delegates again when `delegatorUrl` is set. Since the move
  to `@arkade-os/sdk` 0.5 it skipped the delegator, connected with the
  non-delegate address and left out the balance at the delegate one. Connecting
  now fails when delegation is configured and the SDK cannot provide it.

## [1.0.0-beta.117] - 2026-12-22

### Changed

- Spark token sends to an invoice require its token and amount to match the
  request, and refuse sats invoices.
- Lightning on Arkade: a stored send quote is reused only for the same invoice
  amount, and a receive must credit at least the requested amount.

### Fixed

- `ArkadeAdapter.getPaymentStatus` finds transactions by their Arkade,
  commitment or boarding ID. Unsettled sends stay `pending`, also in history.
- The legacy Arkade swap store is kept while a chain swap has no recorded user
  refund.

## [1.0.0-beta.116] - 2026-12-18

### Added

- RGB on-chain: the `allowBfaOnMainnet` connect option holds, receives and
  sends BFA assets on mainnet, with the `evmChains` it needs, through
  rgb-lib-wasm's `allowRecklessSchemas`. IFA stays off mainnet. Off by default.

### Removed

- **Breaking:** `KaleidoswapSwap` and the `@kaleidorg/wdk-protocol-swap-kaleidoswap`
  peer. `RlnWdkAdapter` no longer quotes or executes maker swaps:
  `supportsSwaps()` is `false` and the `makerUrl` / `maxQuoteSlippageBps`
  options are gone. `RgbAdapter` keeps its swap path.
- **Breaking:** the Flashnet AMM client (`flashnetClientManager`, `isFlashnetError`),
  the `@flashnet/sdk` type re-exports, the pool/swap simulation types and
  `FLASHNET_API_URL`, together with the `@flashnet/sdk` peer. Flashnet deprecated
  its AMM pools. `…/adapters/flashnet` now exports only the Orchestra client;
  the USDB constants stay in the main barrel.

### Changed

- **Breaking:** the RLN WDK module is `@kaleidoswap/wdk-wallet-rln` 1.0.0-beta.6
  (was `@kaleidorg/wdk-wallet-rln`). It targets RGB Lightning Node v0.11.
- The engine builds with TypeScript 7.1 (the native compiler). Emitted
  JavaScript is unchanged; declaration files differ only in quote style and
  member order.

## [1.0.0-beta.115] - 2026-12-17

### Fixed

- **Arkade Esplora 429 reconnect storm:** force lightweight HTTP stats polling (`forcePolling: true`, `pollingInterval: 60_000`) on `EsploraProvider` in `ArkadeClientManager` and `createArkadeSdkWallet` so public Esplora hosts (e.g. `mempool.arkade.sh`) do not rate-limit WebSocket handshakes with HTTP 429.
- **RGB-L1 production logs:** route all warning/error logs in `RgbLibWasmAdapter` through the injected `log` proxy (`getLogger()` from `ports`) instead of `console.*`, so per-transfer refresh failures survive production builds.

## [1.0.0-beta.114] - 2026-12-15

### Changed

- **Breaking:** pass `grantId` to `new ProtocolManager({ policy, grantId })`
  instead of calling `setActiveGrant()`. Hosts should create a separate manager
  for each caller. Omit `grantId` for an unscoped manager.
- **Breaking:** router results are read-only metadata. Use
  `manager.sendPaymentVia(route.protocol, request)` for a selected payment.
  `resolveByCapability()` now returns protocol names.
- **Breaking:** pass the connected wallet to Arkade Intents
  `isInitialized(wallet)`, `getVenue(wallet)` and `getStore(wallet)`.
  A different wallet receives no venue or store.
- Payment checks use the selected protocol throughout decoding. Swap execution
  retains the approved quote and Spark WDK checks withdrawal fees before sending.

## [1.0.0-beta.113] - 2026-12-11

### Added

- RGB on-chain: BFA burns (capability `asRgbBurnOperations`).
  `burnRgbAsset({ assetId, amount, burnReason, feeRate, minConfirmations })`
  burns and broadcasts, committing a 32-byte `burnReason`; `previewBurnRgbAsset`
  returns the PSBT summary and fee without signing; `getRgbBurnConsignment`
  returns the consignment of this wallet's burn in a given transaction, the
  proof a bridge verifies. `amount` is a canonical u64 decimal string and a
  fractional fee rate is rounded up.

## [1.0.0-beta.112] - 2026-12-11

### Changed

- RGB on-chain instant offers: with rgb-lib-wasm builds that hold a purchase
  back until the history of the tokens bought is at the safe height (from
  1.0.0-ks.18), `completeInstantOfferPurchase` returns
  `waitingSafeHeight: true` instead of reporting the purchase as broadcast.
  `refreshBalances` accepts its stored consignment again, so the TX goes out
  once the history is deep enough; its coins stay reserved until then, also
  across a restart. Builds that broadcast at once behave as before.

## [1.0.0-beta.111] - 2026-12-11

### Added

- RGB on-chain: `getReceivedMintForInvoice(invoice)` (capability
  `asRgbMintReceiptOperations`) returns a checked BFA mint bound to the exact
  invoice this wallet issued, for WebRGB `getReceivedMint`. It refreshes the
  incoming receive, ties rgb-lib's checked mint to the received consignment by
  its `opid` and takes `assetId` from the inspected consignment, never from the
  invoice. `null` while no mint is ready; `INVALID_REQUEST` for a malformed,
  foreign, expired, other-network or mismatched-asset invoice;
  `TRANSFER_FAILED` for a failed receive. Exposed only when the bindings can
  inspect a consignment.

### Fixed

- RGB on-chain: `getReceivedMint` reads the array rgb-lib-wasm returns. An
  empty array was taken as a mint, so every recipient looked like it had one.

## [1.0.0-beta.110] - 2026-12-04

### Fixed

- RGB on-chain: witness sends and HTLC locks pass the witness amount and the
  blinding to rgb-lib-wasm as u64 values (Number / BigInt) rather than decimal
  strings, and an HTLC lock recipient carries the `encryption` the binding
  requires (`Unsupported` when the lock has no transport endpoints).

## [1.0.0-beta.109] - 2026-12-04

### Added

- RGB on-chain: `acceptRgbHtlcLock` takes an optional `assetSchema` (`Nia`,
  `Ifa` or `Bfa`; default `Nia`), so a lock of a BFA asset such as bridged USDT
  is checked against its own schema.

## [1.0.0-beta.108] - 2026-12-04

### Changed

- RGB on-chain, on rgb-lib-wasm builds with out-of-band HTLC locks: the lock's
  consignment and output are read back with `getOutOfBandTransfer`, an HTLC
  payout goes to a fresh colored-keychain address (`getColoredAddress`) that
  the spend's apply credits, so `provideRgbHtlcReceive` has nothing to hand
  over, and `acceptRgbHtlcLock` leaves registering the asset to
  `acceptHtlcConsignment`. Builds without these bindings keep the previous
  behaviour.

## [1.0.0-beta.107] - 2026-12-03

### Fixed

- RGB on-chain: `fundRgbHtlcLock` sends a lock with no transport endpoints as a
  donation, so it is broadcast at send end instead of waiting for an ACK that
  an out-of-band recipient never sends. A lock with a proxy still waits for its
  ACK.
- RGB on-chain: `acceptRgbHtlcLock` passes the lock output (`lockVout`, now
  required with `consignment`) and the witness recipient to
  `acceptHtlcConsignment`, which pins the transfer to that output, and registers
  the accepted consignment as bytes.

## [1.0.0-beta.106] - 2026-12-03

### Added

- RGB on-chain: `rgbHtlcLockConsignment({ assetId, lockTxid })` reads the
  consignment and HTLC output of a lock this wallet funded back from its own
  send record, so a host can hand a proxy-free lock to the maker, or refund
  it, after losing the funding answer. Offered only on builds with the
  consignment and script bindings.

### Fixed

- RGB on-chain: `fundRgbHtlcLock` fills a missing consignment or output from
  the send record when the binding's send result does not carry them.

## [1.0.0-beta.105] - 2026-12-03

### Changed

- The `kaleidoswap` peer is now `^0.18.0`.
- RGB HTLC locks take the maker's consignment directly: `fundRgbHtlcLock`
  defaults to no transport endpoints and forwards an optional `vout` and
  `consignment`, and `acceptRgbHtlcLock` accepts a base64 `consignment`. A
  `consignmentEndpoint` still works.

### Fixed

- RGB-L1: `sendBtcOnchain` and `createRgbUtxos` release the inputs their begin
  call reserved when signing fails or the network rejects the broadcast, so they
  are spendable again right away. A failure that may have left the transaction
  on the network keeps the reservation.

## [1.0.0-beta.104] - 2026-12-03

### Changed

- RGB on-chain needs `@kaleidoswap/rgb-lib-wasm` `^1.0.0-ks.10`, the fork
  rebased on upstream dev, which the host injects under the
  `@utexo/rgb-lib-wasm` name (the peer range is unchanged: npm has no ks
  release under that name). The wallet is created with `Wallet.create`, invoices are decoded with
  `Invoice`, the EVM chains go online as a `Map`, receives take the
  `Whatever` amount policy (the requested amount stays a hint), the VSS backup
  calls go through the backup store API with the signing key as bytes, and a
  file backup is restored into the open wallet with `restoreBackupInto`. The
  adapter's own methods do not change.

### Fixed

- An RGB on-chain wallet keeps checking an incoming transaction until it
  confirms: the bitcoin that came with a received asset no longer stays
  pending after the asset settles.
- A wallet saved by rgb-lib-wasm 1.0.0-ks.9 or older opens with what it held
  (rgb-lib-wasm moves it to its new IndexedDB key).

## [1.0.0-beta.103] - 2026-12-02

### Changed

- The package moves to the `@kaleidoswap` npm scope: install
  `@kaleidoswap/wallet-engine`. `@kaleidorg/wallet-engine` stops receiving
  releases and will be deprecated.
- The Liquid peer is now `@kaleidoswap/wdk-wallet-liquid` `^1.0.0-beta.12`, the
  new name of `@kaleidorg/wdk-wallet-liquid`. The engine still uses a loader the
  host registered under the old name.

## [1.0.0-beta.102] - 2026-12-02

### Changed

- The swap SDK peer is now `kaleidoswap` `^0.17.0`, the new name of
  `@kaleidorg/swap-sdk`. The engine loads `kaleidoswap` and
  `kaleidoswap/arkade`, and still uses a loader the host registered under the
  old names.

## [1.0.0-beta.101] - 2026-12-01

### Fixed

- RGB-L1 (wasm): sending a UDA with the amount assignment a send form passes
  (`{ type: 'Fungible', value: 1 }`) was refused; it is now sent as the
  non-fungible assignment.

## [1.0.0-beta.100] - 2026-12-01

### Added

- RGB UDA and CFA (collectible) assets: both RGB adapters list them, tagged
  with `metadata.schema`, the UDA token (media and attachments by digest) and
  the CFA media. RGB-L1 (wasm) issues them with `issueAssetUda` /
  `issueAssetCfa`, sends and receives a UDA as a non-fungible assignment, and
  returns stored media bytes with `getAssetMedia`. All of it is feature-detected
  on the rgb-lib-wasm build; RGB-L1 needs `@kaleidorg/rgb-lib-wasm` 1.0.0-ks.8.

## [1.0.0-beta.99] - 2026-12-01

### Fixed

- Arkade: connecting failed on every attempt since 1.0.0-beta.95 with
  "Pass either `service` or `operatorProvider`/`indexerProvider`/`onchainProvider`,
  not both". The wallet is now built with an explicit operator provider.

## [1.0.0-beta.98] - 2026-11-30

### Added

- RGB-L1 (wasm) instant offers: a listing package carries the asset's media
  files (`media`), passed to the buyer's wallet, which checks them against
  the contract. Needs `@kaleidorg/rgb-lib-wasm` 1.0.0-ks.6.

### Fixed

- RGB-L1 (wasm) instant offers: the coins a begun purchase reserves are
  released when it is aborted, when the spend limit refuses it, and on
  connect for a purchase a restart left behind.
- RGB-L1 (wasm) instant offers: the move that puts tokens on their own output,
  and the cancel, broadcast when sent instead of on a later refresh.

### Tests

- A live suite for instant offers between two wasm wallets
  (`test/integration/rgb-instant-offers.signet.integration.test.ts`, opt-in with
  `RUN_INSTANT_OFFER_TESTS=1`): issue, list, buy, the same-wallet refusal, a
  cancel raced by a buyer, the sale on the seller and the settled purchase.

## [1.0.0-beta.97] - 2026-11-30

### Added

- RGB-L1 (wasm): instant offers, pre-signed RGB sales, as the optional
  `IRgbInstantOfferOperations` group (`asRgbInstantOfferOperations`). A seller
  lists an output holding exactly the amount of one NIA asset, cancels it by
  moving the tokens back, and sold offers settle on refresh. A buyer's purchase
  is begun (every listing check, the spend limit and the market fee cap run
  here), then completed or aborted; only the PSBT the adapter built is signed.
  The methods exist only on an rgb-lib-wasm build with the instant-offer
  bindings (`@kaleidorg/rgb-lib-wasm` 1.0.0-ks.5 and later).

## [1.0.0-beta.96] - 2026-11-29

### Changed

- The optional `@utexo/rgb-lib-wasm` peer now requires `^1.0.0-beta.7`.
  1.0.0-beta.6 is withdrawn upstream and no longer satisfies the range. The
  adapter calls none of the APIs beta.7 removes.

## [1.0.0-beta.95] - 2026-11-27

### Added

- WDK: `sealWdkModuleRegistry()` and `isWdkModuleRegistrySealed()`, exported
  from the WDK subpaths. After the host seals the registry,
  `registerWdkModule` throws. Hosts should seal it once their boot-time
  registrations are done and before any wallet connects.

### Changed

- **Breaking:** `@arkade-os/sdk` moves to the 0.5 line (peer `^0.5.0`)
  and `@kaleidorg/swap-sdk` to 0.15 (peer `^0.15.0`) — the two move
  together because swap 0.0.x, which 0.14 pins, cannot run against
  arkade 0.5. The adapter deltas: `sendBitcoin` is gone, so BTC sends
  to an Arkade address go through `send` (`recipients`, with the
  pre-selected BTC-only VTXOs as `selectedVtxos`), the coin filter is
  `canSpendOffchain`, the wallet config takes the operator via
  `service: { operatorUrl }` and the chain read via an explicit
  `EsploraProvider`, and the delegator surface is renamed delegate
  (`getDelegateManager`, `RestDelegateProvider`). The swap venue's
  public surface is unchanged (swap-sdk#182), so the intents seam moves
  on peer ranges alone.

### Fixed

- Spark: an on-chain withdrawal whose fee quote exceeds 10% of the amount
  plus 5,000 sat is refused before the withdrawal is submitted.
- Bark: `payLightning` checks the invoice's network and expiry, refuses
  sub-satoshi amounts and a caller amount that differs from the invoice's
  fixed amount, and reports the amount actually paid.
- Arkade: the VTXO lifecycle helper loads `@arkade-os/sdk` lazily, so the
  root barrel no longer imports it.

## [1.0.0-beta.94] - 2026-11-24

### Added

- RGB-L1: `IRgbPreviewOperations` (part of `IProtocolAdapter`). `previewSendAsset`,
  `previewSendBtc` and `previewCreateRgbUtxos` run the begin call as a dry run and
  return the exact fee, inputs and outputs; nothing is saved, reserved, signed or
  broadcast. `inspectRgbPsbt` summarizes a PSBT with the wallet's own inputs and
  outputs marked, and fails on a missing or invalid amount. `importRgbAsset`
  imports an asset from a transfer consignment.
- RGB-L1: `sendAsset`, `sendBtcOnchain`, `createRgbUtxos` and `refreshBalances`
  accept an `AbortSignal` that stops the sync and the begin call. A broadcast
  cannot be aborted.

## [1.0.0-beta.93] - 2026-11-24

### Changed

- RGB-L1: the adapter targets `@utexo/rgb-lib-wasm` 1.0.0-beta.5 (peer range
  `^1.0.0-beta.5`). Wallets and backups written by beta.4 do not open in
  beta.5; the host resets the local store when `WasmWallet.create` fails with a
  persistence error.

### Fixed

- Arkade: asset-carrying VTXOs are kept out of the BTC balance.
- RGB-L1: the rgb-lib wallet is freed on disconnect.

## [1.0.0-beta.92] - 2026-11-20

### Security

- Bark (browser): `payLightning` validates the invoice the way the React
  Native adapter does: network, expiry, sub-satoshi amounts, and a caller
  amount that conflicts with the invoice's fixed amount are rejected before
  anything is sent.
- Spark: on-chain withdrawals refuse a fee quote above the amount × 10% +
  5000 sats.
- WDK: the module registry is sealed once the host has booted; later
  registrations throw instead of replacing a loaded SDK module.

## [1.0.0-beta.91] - 2026-11-18

### Added

- RGB on-chain: `getReceivedMint(recipientId)` on the new `IRgbMintOperations`
  group (narrowed with `asRgbMintOperations`) returns the BFA mint a wallet
  received and checked, while its transfer waits for the lock on the
  bridge's EVM chain, so a host can show that wait.

## [1.0.0-beta.90] - 2026-11-18

### Fixed

- RGB on-chain: the `evmChains` connect option reaches rgb-lib-wasm in the
  bindings' camel-case shape. In 1.0.0-beta.89 any configured chain made
  going online fail with "missing field `rpcUrl`".

## [1.0.0-beta.89] - 2026-11-18

### Added

- RGB on-chain (`RgbLibWasmAdapter`) supports the BFA (bridged fungible
  asset) schema on the test networks: BFA assets are listed, received and
  sent like NIA and IFA. The new `evmChains` connect option names the EVM
  chains whose mint locks the wallet checks for received BFA mints; it is
  ignored on mainnet, and an unusable endpoint makes the wallet go online
  without EVM chains instead of failing to connect.

### Fixed

- A go-online consistency failure of RGB on-chain is reported as
  `ProtocolError` code `INCONSISTENT` again; rgb-lib-wasm 1.0 words the
  error differently, so it surfaced as a generic error.

### Changed

- The engine develops against `@arkade-os/sdk` 0.4.79, the 0.4-line tip
  (the same build `@arkade-os/swap` 0.0.25 pins). The peer range is
  unchanged — `^0.4.72` already admits it. The 0.5 move stays gated on
  the swap platform (swap-sdk#181).

## [1.0.0-beta.88] - 2026-11-12

### Changed

- **Breaking:** `@buildonspark/spark-sdk` moves to 0.15 (peer `^0.15.0`).
  The evaluation recorded under beta.86 misread the node bundle's
  minified exports as a service-object rewrite — the wallet's flat
  method surface survives intact in 0.15. One API change reaches the
  engine: the owner-keyed token query is now
  `queryTokenTransactionsWithFilters`, keyed by the wallet's spark
  address instead of `ownerPublicKeys`. The adapter's wallet seam is
  typed against the SDK now, so future drift fails the build instead of
  surfacing at runtime.

## [1.0.0-beta.87] - 2026-11-12

### Changed

- Test tooling moves to vitest 5 / vite 8. The suite passes unchanged
  (1439 tests); the CI drops its Node 20 lane (EOL, and vitest 5 needs
  Node >= 22.12) for Node 22 and 24. The React dev pin (bark-native
  type-check only) moves to 19.3.1, still within react-native 0.81's
  `^19.1.0` peer.

## [1.0.0-beta.86] - 2026-11-11

### Changed

- The engine develops and tests against `kaleido-sdk` 0.1.23, and the peer
  range becomes `^0.1.23`: `client.rln.listTransfers` takes an `asset_filter`
  (`AssetFilter::Id`) instead of the removed `asset_id` field, so older
  `kaleido-sdk` minors no longer work with the engine.
- Dependency lockfile refresh within declared ranges (`@scure/base` 2.4.0,
  `@scure/btc-signer` 2.4.1, `fast-check` 4.10.2, `tsx` 4.23.15). Floors are
  unchanged.
- `@scure/bip32` and `@scure/bip39` move to the 2.x line (`^2.4.0`): the
  APIs the engine uses are unchanged, and the bip39 wordlist import goes
  through the package's new `exports` map
  (`@scure/bip39/wordlists/english.js`).
- Bark moves to 0.27 (`@secondts/bark` peer `^0.27.0`,
  `@secondts/bark-react-native` peer `0.27.0`). `sendOnchain` returns the
  offboard `{ txid }` (bark's `OffboardResult` narrowed at the port
  boundary) and `sendArkoorPayment` resolves to bark's movement id. The
  React Native backend passes bark 0.27's new positional arguments
  (`bolt11Invoice` token/expirySecs, `payLightningInvoice` /
  `payLightningOffer` retryForSecs) as undefined, so SDK defaults apply.
- The WDK stack develops against `@tetherto/wdk-wallet` 1.0.0-beta.26 and
  `@tetherto/wdk-wallet-spark` 1.0.0-beta.31. The Spark WDK adapter's
  account surface is unchanged; wdk-wallet-spark 0.31 keeps its own exact
  nested `wdk-wallet` beta.17 / `spark-sdk` 0.10.0 pins, which the
  adapter's dynamic-load seam already tolerates.
- Evaluated and deliberately not taken: `@buildonspark/spark-sdk` 0.15.
  Its `SparkWallet` replaces the flat per-call methods the adapter's
  runtime seam is written against with service objects
  (`TransferService`, `SwapService`, …), so the bump is an adapter
  rewrite to be validated against live nodes, not a dependency refresh.
  The peer range stays `^0.7.10`.

## [1.0.0-beta.85] - 2026-11-11

### Fixed

- `RgbLibWasmAdapter.sendAsset` returns `{ txid, batchTransferIdx, entropy }`
  with `entropy` as a decimal string. rgb-lib-wasm 1.0.0-beta.4 added the
  commitment entropy to the send result as a BigInt, which a host's message
  transport cannot serialize, so a send that went out reached the caller as a
  failed reply.

## [1.0.0-beta.84] - 2026-11-11

### Changed

- The engine develops and tests against `@kaleidorg/swap-sdk` 0.14.1, the
  current patch release. The peer range is unchanged.
- **Breaking:** `RgbLibWasmAdapter` needs `@utexo/rgb-lib-wasm` 1.0.0-beta.4
  (peer range `^1.0.0-beta.4`), which speaks the RGB proxy protocol 1.0 only
  and cannot load wallets or backups saved by beta.3.
  - `sendAsset` needs the recipient's invoice (`invoice`, or an invoice in
    `recipient`/`recipientId`): the send copies the recipient's public key,
    encryption and expiration from it. A bare recipient id is refused with
    `INVALID_REQUEST`, and an invoice that expires within ten minutes with
    `INVOICE_EXPIRED`.
  - A send names the wallet's first transport endpoint as its own proxy, so
    `transportEndpoints` is required to send.
  - A witness send cannot choose its blinding.
  - `connect` runs rgb-lib's consistency check, a full scan, unless the new
    `skipConsistencyCheck` option is set. A store that disagrees with the chain
    fails with `INCONSISTENT`.
  - The HTLC methods need PSBT-operation bindings that no 1.0 build ships yet.
    Without them they are absent after `connect`, so `asRgbHtlcOperations`
    returns `null`.

## [1.0.0-beta.83] - 2026-11-09

### Added

- `LiquidWdkAdapter.fundLiquidPset`: pays the L-BTC network fee of a caller-built Liquid PSET (an L-USDT swap claim or refund) and signs only this wallet's inputs. Needs a `@kaleidorg/wdk-wallet-liquid` build that provides it; older accounts report `NOT_SUPPORTED`.
- `RgbLibWasmAdapter.fundRgbHtlcLock`: locks an RGB asset in a swap HTLC with a witness send to the counterparty's recipient, sealed with its blinding. The blinding is a u64 decimal string and reaches rgb-lib unrounded; `sendAsset` narrows it to a JS number, which changes values above 2^53.

## [1.0.0-beta.82] - 2026-11-09

### Changed

- The `@kaleidorg/swap-sdk` peer range admits 0.14 (`^0.12.0 || ^0.14.0`), and
  the engine develops and tests against 0.14.0. The engine does not use the
  `PayThroughClient` option that release makes required.

## [1.0.0-beta.81] - 2026-11-06

### Changed

- `LiquidWdkAdapter` fee rates are sat/vB on both sides of the adapter, like
  every other adapter's: `getFeeRates()` converts lwk's sat/kvB figures (never
  below the 0.1 sat/vB network minimum), and `sendAsset` / `sendBtcOnchain`
  convert an explicit `feeRate` to sat/kvB once, clamped to lwk's 100 sat/kvB
  floor.
- `LiquidWdkAdapter.sendBtcOnchain` takes `sendMax: true` for an explicit
  drain (requires `@kaleidorg/wdk-wallet-liquid` with `transfer({ sendMax })`)
  and reports the amount the recipient actually received in `amount`.
- `TransactionType` gains `'self'`: `LiquidWdkAdapter.listTransactions` maps
  lwk's `redeposit` to it (amount = the fee). A transaction the chain has not
  dated yet is dated by when the adapter first saw it, stable across listings.

- `@utexo/wdk-wallet-rgb` is no longer declared as an optional peer or
  installed for development: the package is not on the npm registry.
  `RgbLibWdkAdapter` still loads it through the WDK module loader when the
  host provides it (`registerWdkModule`), as before.
- The `@kaleidorg/wdk-wallet-liquid` optional peer is `^1.0.0-beta.11`, which
  `sendBtcOnchain({ sendMax })` and the reported `amount` rely on.

### Fixed

- `LiquidWdkAdapter.disconnect()` (and the teardown a re-`connect()` performs)
  stops admitting lwk operations, waits for the one in flight, and only then
  disposes the account and manager.
- `RlnWdkAdapter.sendBtcOnchain` resolves an accepted `/sendbtc` that came
  back without a txid by reading the node's history: it returns the txid of
  the new send whose net debit matches the requested amount plus a plausible
  fee (`txidRecovered: true`, `status: 'pending'`) and otherwise
  throws `SEND_ACCEPTED_NO_TXID` with `details.ambiguous = true`, which
  callers treat as pending.

## [1.0.0-beta.80] - 2026-10-29

### Changed

- Chain swap creation requires an explicit minimum destination lockup amount and trusted destination-chain data. See the README migration notes.
- Spark BTC payments validate native invoice terms before dispatch.

### Fixed
- **Security (Spark Lightning sends):** a send is `confirmed` only when the SSP
  returns a 32-byte preimage whose SHA-256 equals the payment hash of the
  invoice that was sent. A success status with an empty or unrelated preimage
  is reported as `pending` without a preimage, and a polled
  `LightningSendRequest` for another request id or another invoice is ignored
  (`getPaymentStatus` reports it as not found / `unknown`). Both `SparkAdapter`
  and `SparkWdkAdapter` now refuse to dispatch a BOLT11 whose payment hash
  cannot be decoded (`INVALID_INVOICE`), since its settlement could never be
  proven. Security review 2026-10-28, finding 16.

- **Security (chain swaps): a claim no longer trusts the maker.** `BoltzChainSwap`
  used the maker's status strings and `height()` as proof of chain events:
  `transaction.server.confirmed` opened the claim, `transaction.claimed` set
  `userLockupSpent` and waived every guard, and the timeout was checked against
  the maker's tip. A lying maker could have the wallet reveal the preimage against
  an unconfirmed, replaceable lockup. Before any claim the engine now reads the
  maker lockup from a trusted chain-data provider and checks that it pays the
  swap script for the agreed amount at `minLockupConfirmations` depth (default
  1), evaluates the timeout against the provider's tip, and pins the claim to the
  verified transaction (`claimLockup`). `userLockupSpent` is set only once the
  provider shows a spend of our lockup whose witness carries the preimage.
  `sync()` keeps the maker's statuses as hints: `server_locked` is reached only
  with chain backing. (Security review 2026-10-28, finding 12.)
- **Breaking (chain swaps):** without a trusted provider for the destination
  chain, `claim()` fails closed with `NO_CHAIN_DATA`. Set `chainData` (an
  `IChainDataProvider`) or `bitcoinEsploraUrl` / `liquidEsploraUrl` on
  `BoltzChainSwapConfig`; the URLs build an `EsploraChainDataProvider`. The named
  opt-out `allowUnverifiedClaims: true` restores the previous maker-trusting
  behaviour and must not be used in production. `allowZeroConf: true` waives only
  the depth check.

### Added

- `IChainDataProvider` port (`tipHeight`, `getTransaction`, `getOutspend`) and
  `EsploraChainDataProvider` (`@kaleidorg/wallet-engine/swap`) over the Esplora
  HTTP API.

- **Security (policy):** `lightning:`-prefixed invoices and the spend cap now go
  through one shared normaliser (`stripLightningScheme`) used by the policy and
  both Arkade adapters, so the policy always decodes the invoice the adapter
  pays; an amount-bearing invoice overrides a caller-supplied `amount`.
  (Security review 2026-10-28, finding 13.)
- **Security (policy):** send and keysend now authorise an attached RGB asset
  (`assetId`/`assetAmount`, runtime `asset_id`/`asset_amount`, or the terms an
  RGB Lightning invoice encodes) in raw base units through `maxAmountByAsset`,
  which `CapabilityGrant` now supports too. A policy or grant that sets any cap
  denies non-BTC assets it does not list (`AMOUNT_UNKNOWN`); conflicting
  spellings or caller terms that contradict the invoice are refused
  (`ASSET_MISMATCH`); an RGB invoice the node cannot decode fails closed.
  (Security review 2026-10-28, finding 15.)
- **Security (policy, Spark):** the per-transaction cap now covers
  `principal + maxFeeSats` for Spark Lightning sends (caller value, legacy
  `maxFee` alias or the 1000-sat default), with safe-integer arithmetic that
  fails closed on overflow. Native `SparkAdapter` honours the documented
  `maxFeeSats` field; both Spark adapters refuse a malformed fee budget.
  Callers under a cap should bound `maxFeeSats` explicitly.
  (Security review 2026-10-28, finding 17.)
### Security

- Native Spark, RGB, Arkade and browser Bark adapters are now bound to the
  client their own `connect()` installed on the shared manager singleton
  (security review 2026-10-28, finding 14). Each manager's `initialize()`
  returns an ownership token and exposes `ownsSession(token)`; after
  `connect(A)` on one instance and `connect(B)` on another, the first instance
  reports `isConnected() === false`, every operation (send, keysend, sign,
  swap, claim, balance) rejects with `ErrorCode.SESSION_SUPERSEDED`, and its
  `disconnect()` only forgets its own binding instead of tearing down the
  wallet the other instance owns. A `connect()` that is superseded mid-handshake
  now rejects instead of resolving without a wallet. Custom `BarkClient`
  implementations must return the token from `initialize()` and implement
  `ownsSession()`.
- Native Arkade: a failed direct re-connect clears the previous wallet's
  config (adapter and manager) and `signMessage()` requires a live, owned
  session, so a torn-down wallet can no longer keep signing (finding 18). A
  `connect()` that fails after the wallet was installed tears that wallet down
  again.

## [1.0.0-beta.79] - 2026-10-27

### Changed

- **Breaking (RGB on-chain):** `network: 'signet'` is now the public signet (rgb-lib `Signet`). Mutinynet is `'mutinynet'` (or `'signetcustom'`, rgb-lib `SignetCustom`); existing Mutinynet wallets keep their data.

## [1.0.0-beta.78] - 2026-10-20

### Added
- `sparkAddressNetwork(address)` and `ClassifiedDestination.sparkNetwork`: the
  spark-sdk network (`MAINNET`/`TESTNET`/`REGTEST`/`SIGNET`/`LOCAL`) a Spark
  address belongs to, so a host can refuse a Spark send to another network.
- `cleanupLegacyArkadeSwapsDb()`: deletes the old Boltz IndexedDB store
  (`kaleidoswap-arkade-swaps`) when it is absent or holds only final swaps, and
  keeps it with a warning when a swap may still hold funds in a VHTLC.
  `ArkadeAdapter.connect()` runs it once per process; it no-ops without
  `indexedDB`.
- Two-step Arkade Lightning API on `IArkadeOperations`:
  `quoteLightningSend(invoice, { maxFeeSats? })` persists a quote and moves
  nothing (fund amount, solver fee, ceiling, `validUntil`, `refundLocktime`);
  `executeLightningSend(quoteId)` funds an approved quote and returns
  `pending`. Funding happens at most once per quote: concurrent calls join the
  one in flight, and a funding marker (then the funding txid) is claimed
  before any value moves, so a retry, a second tab or a restart never funds the
  same lockup twice. Contexts sharing one storage (an extension popup and its
  service worker) claim the marker under the Web Locks API; a host without it
  and with more than one funding context must fund from one of them. A funding
  call that throws may have broadcast, so its quote is never funded again
  either: `reconcile` reads the lockup, moves the swap to `funded` (and so
  refundable) when anything landed there, and ends it `cancelled` once the
  lockup is still empty 15 minutes past `validUntil`
  (`UNKNOWN_LOCKUP_GRACE_SECONDS`, the venue's own grace); ask the payee for a
  new invoice. `reconcile` drops the marker of a swap that settled, refunded
  or failed, and such an invoice no longer reads as in progress. The
  quote must have `FUNDING_MARGIN_SECONDS` (30 s) left, and the fee is
  re-checked against `fundAmountSats` (the caller's `maxFeeSats`, else the
  ceiling approved at quote time, else `intents.maxFeeBps`). When the hand-off
  to the venue (`notifyFunded`) fails after funding, the record still moves to
  `funded` with its txid, and `reconcile` and `refundLightningSend` treat any
  funded marker as funded, so a lost hand-off never leaves a lockup without a
  refund path. Also `getLightningSwap`, `listLightningSwaps`,
  `refundLightningSend` and `reconcileLightningSwaps` (for host schedulers such
  as an MV3 alarm). Swap status is `quoted`, `pending`, `settled`, `refunded`,
  `cancelled`, `failed` or `needs_recovery`; funding is never `confirmed`.
- `ArkadeIntentsRefusalError` (`code: 'INTENTS_REFUSED'`): the solver's
  `reason` plus `kind` (`below_minimum`, `above_maximum`, `no_capacity`,
  `out_of_range`, `already_quoted`, `other`) and, when known, `limit` / `actual` / `unit`. Limits
  come from the solver's signed card (`GET /v1/card`), since `@arkade-os/swap`
  drops them for `amount_out_of_range` / `exposure_cap`. Other errors:
  `INVOICE_NETWORK_MISMATCH`, `INVOICE_EXPIRED`, `INVALID_AMOUNT`,
  `FEE_TOO_HIGH`, `QUOTE_EXPIRED`, `QUOTE_USED`, `NOT_CONFIGURED`, `CONFIG`.
- `ArkadeIntentsConfig.covclaimdPubkey` (optional, 66 hex) lets the solver's
  claim daemon claim receives while the wallet is offline.
- Arkade Lightning refunds: `refundLightningSend` returns a swap the solver
  already settled or refunded, and otherwise pushes the trader's own refund
  (trader + Ark operator) once `refund_locktime` has passed. Before that it
  fails `REFUND_NOT_YET` with `refundAvailableAt` (the KaleidoSwap maker quotes
  about 25 h and does not refund an Arkade lockup itself when its Lightning
  payment fails). A double refund pushes once; settled, unfunded and receive
  swaps fail `ALREADY_SETTLED`, `NOTHING_TO_REFUND` and `NOT_REFUNDABLE`. Swaps
  carry `refundAvailableAt`, and `recoveryHint` when `needs_recovery`.
  `REFUND_MTP_LAG_SECONDS` is exported.
- Re-quoting an invoice is idempotent: a still-valid quote is returned
  instead of asking the solver again (which answers `quote_conflict`, since it
  keeps one swap per payment hash). An expired quote fails as an
  `already_quoted` refusal, an invoice in flight or paid fails
  `INVOICE_IN_PROGRESS` / `INVOICE_ALREADY_PAID` (never paid twice), and one
  of this wallet's own receive invoices fails `SELF_PAYMENT`. The solver's
  `quote_conflict` maps to `kind: 'already_quoted'` with a clear message.
- `ARKADE_LIGHTNING_OPERATIONS`, `CONDITIONAL_OPERATIONS` and
  `liveOperationAvailable` in `capabilities/operations`.

### Changed
- **Breaking:** the optional `@kaleidorg/swap-sdk` peer range is `^0.12.0`
  only (it was `^0.1.1 || ^0.3.0 || ^0.7.0 || ^0.10.0 || ^0.11.0 || ^0.12.0`),
  and the engine is tested against 0.12. No earlier release is safe with the Arkade venue: on
  `@arkade-os/swap` 0.0.21 and later the 0.10 venue never claims a receive and
  throws on every send refund (`contracts.getContractsWithVtxos is not a
  function`), which the manager swallows, and before 0.12 the venue cancels a
  `prepared` swap as soon as its deadline passes with an `unknown` lockup read,
  so a late funding or a lagging indexer strands it as cancelled. 0.12 waits
  15 minutes on that read first. Hosts on any earlier swap-sdk, chain swaps
  included, must move to 0.12.
- **Breaking:** `ArkadeAdapter.capabilities` and `ArkadeWdkAdapter.capabilities`
  are getters instead of readonly fields, since the Lightning operations come
  and go with the venue. Code that assigns or spreads the property at
  construction time sees the list of that moment.
- **Breaking:** `sendPayment({ invoice: bolt11 })` on ARKADE returns `pending`
  without a preimage. The payment settles later; follow it with
  `getPaymentStatus(paymentHash)`.
- **Breaking:** `createInvoice({ layer: 'BTC_LN' })` on ARKADE needs Arkade
  Intents (`ArkadeConfig.intents`, or a venue the host initialized) and fails
  `NOT_CONFIGURED` without one.
- Lightning on Arkade runs over Arkade Intents in both directions, on both
  Arkade adapters. Set `ArkadeConfig.intents` (`{}` takes the defaults: the
  KaleidoSwap signet maker on mutinynet/signet, a 3% fee ceiling, a 30 s
  reconcile loop) to start the venue on connect; without it, a venue the host
  initialized through `arkadeIntentsClientManager` is used.
  - `sendPayment({ invoice: bolt11 })` quotes, checks the solver fee against
    `maxFeeSats` (or `intents.maxFeeBps`), funds the lockup and returns
    `pending` with the BOLT11 payment hash, the funding txid and the fee. The
    call itself is the approval; the manager's spending policy still applies
    to the invoice amount. `getPaymentStatus(paymentHash)` follows the swap.
  - `createInvoice({ layer: 'BTC_LN' })` returns the solver's BOLT11 for exactly
    the requested amount (never an Ark address); the solver fee comes off the
    sats credited on Arkade and is bounded by the fee ceiling (a quote that
    does not state the credited amount is refused). It arms the
    claim watcher. Claims and refunds run while
    connected and resume after a restart from the persisted records.
  - Invoices must match the Ark network (`lntbs` on mutinynet/signet, `lnbc`
    on mainnet), carry an amount and be unexpired. An empty or unknown Ark
    network refuses every invoice.
  - ARKADE declares `supportsLightning` and the `BTC_LN` layer again. The
    adapters list `lightning-send` / `lightning-receive` only while a venue is
    live, and the router checks that live list before offering ARKADE as a
    direct BOLT11 route or a `BTC_LN` receive.
- Arkade Intents records are stored per wallet and Ark network
  (`arkade:intents:<network>:<walletId>:…`, the wallet id being the identity's
  x-only pubkey), so two wallets on one host never see or fund each other's
  quotes. Each scoped store copies, once, the unscoped records of earlier
  releases that belong to its wallet (the identity key on the trader's leg of
  the record's VHTLC) into its scope, keeps the unscoped keys, and never funds
  a copied quote. A record no wallet on the host owns stays unscoped. `arkadeIntentsClientManager.initialize` takes an optional
  `network` for its default store (else it reads `arkProvider.getInfo()`).

### Removed
- **Breaking:** the Arkade Boltz swap integration. Boltz has retired its Ark
  service, and Lightning on Arkade now runs over Arkade Intents. Gone:
  the `@arkade-os/boltz-swap` optional peer, `arkadeSwapsClientManager` and
  `ArkadeSwapsInitOptions` (from `adapters/arkade` and `adapters/native`),
  `ArkadeConfig.boltzSwapsEnabled`, the `swapProviderUrl` passthrough,
  `createArkadeLightningInvoice` (also dropped from `IArkadeOperations`), and the
  `ArkadeWdkAdapter` ops `waitForLightningPayment`, `getLightningLimits` and
  `getLightningFees`. The BTC <-> L-BTC chain swaps (`BoltzChainSwap`,
  `boltzSwapClientManager`) are unaffected.
- **Breaking:** the engine has no refund path left for Arkade Boltz swaps.
  `cleanupLegacyArkadeSwapsDb()` keeps a `kaleidoswap-arkade-swaps` store that
  may still hold funds in a VHTLC, but nothing in the engine reads it any
  more: a host with such swaps must refund them with a release before this
  one (or the Boltz tooling) before upgrading.

### Fixed
- Liquid Testnet USDt (`LIQUID_TESTNET_USDT_ASSET_ID`) is now a known asset: `listAssets`
  and `getAssetBalance` report ticker `USDt`, name `Tether USD` and precision 8
  instead of a truncated-id ticker and default metadata.
- `classifyDestination` recognises a Spark address only when it is valid
  bech32m with a spark-sdk HRP and an identity-key payload holding a valid
  public key. A Spark address with an extra or changed character used to be
  classified as `SPARK` from its prefix; it is now `UNKNOWN`. The HRP list now
  matches the SDK: `sparks`/`sps` (signet), `spt` (testnet) and legacy `sp`
  (mainnet) were missing. A BIP352 Silent Payment address (`sp1q…`) is still
  never read as Spark.
- `SparkAdapter.decodeInvoice` and `SparkWdkAdapter.decodeInvoice` validate the
  BOLT11 checksum, signature, network (from the adapter's configured network)
  and expiry, and return the real payment hash and expiry. A corrupted invoice
  used to be shown as payable for whatever amount its prefix encoded; it now
  throws a `ProtocolError` with code `INVALID_INVOICE`, `NETWORK_MISMATCH` or
  `INVOICE_EXPIRED`. Both now need a connected wallet to decode a BOLT11
  (`NOT_CONNECTED`), since the network check uses the wallet's network rather
  than assuming mainnet. Uppercase spark-sdk network names are accepted, `local`
  is checked as regtest, and any other network fails with `UNKNOWN_NETWORK`.
  Invoice networks follow spark-sdk: a signet wallet takes `lnsb` invoices and a
  testnet wallet takes `lntb` and `lntbs`.
- `ProtocolManager` reads the spend-cap amount from a checksum-verified BOLT11.
  An invoice that fails to decode has no known amount, so any cap denies it
  (`AMOUNT_UNKNOWN`), and a sub-satoshi amount rounds up rather than down. A
  `lightning:` URI prefix no longer hides the invoice amount from the cap.

## [1.0.0-beta.77] - 2026-10-20

### Added
- The RGB-L1 wasm account claims RGB held in a swap HTLC, which is how a
  Lightning → USDT-RGB reverse swap pays out. A new capability group,
  `IRgbHtlcOperations` (`asRgbHtlcOperations()`), is implemented on
  `RgbLibWasmAdapter`: accept the counterparty's lock consignment, give a
  witness payout address, color the HTLC spend, and mark, apply, provide or
  abort the operation rgb-lib records. Nothing here broadcasts; the host
  builds and signs the spend. Needs an rgb-lib-wasm build with the PSBT
  operation API (`@kaleidorg/rgb-lib-wasm` 1.0.0-ks.1 or later); on
  `@utexo/rgb-lib-wasm` 1.0.0-beta.3 the methods are absent.

### Changed
- The optional `@kaleidorg/swap-sdk` peer range also accepts `^0.11.0` and
  `^0.12.0`.

## [1.0.0-beta.76] - 2026-10-06

### Added
- Bark (React Native) pays BOLT12 offers: `sendPayment` routes `lno1…` to the
  new `payLightningOffer` on the Bark wallet port and waits for the outcome,
  since the payment hash is only known once the offer's invoice is paid. A
  fixed-amount offer is paid at its own amount; its fee comes from history.

### Changed
- Chain swaps work with `@kaleidorg/swap-sdk` 0.10. The optional peer range
  widens to `^0.1.1 || ^0.3.0 || ^0.7.0 || ^0.10.0`. swap-sdk 0.9.0 renamed
  `BoltzClient` to `SwapClient` and the claim/refund `boltzBaseUrl` field to
  `makerBaseUrl`, with no aliases, so the engine now picks whichever client
  the loaded SDK exports and sends only the field name that version reads.
  Hosts on 0.7.x keep working unchanged. A host that also uses
  `@kaleidorg/swap-sdk/arkade` on 0.10 needs `@arkade-os/sdk >=0.4.74` and
  `@arkade-os/swap ^0.0.20`, which that SDK's own peer ranges require.

## [1.0.0-beta.75] - 2026-10-02

### Fixed
- Spark `sendPayment` to a Bitcoin address (both adapters) withdraws on-chain
  again. spark-sdk's `isValidSparkAddress` throws on non-Spark input instead
  of returning false, so the Spark-address branch aborted the send with
  "Invalid Spark address prefix" before it reached the withdrawal.
- Static deposit claims treat the SSP's "Transaction not found." (and the
  SDK's "No such mempool or blockchain transaction") as awaiting rather than
  an error while the deposit tx is still unseen.

## [1.0.0-beta.74] - 2026-10-02

### Changed
- Spark on-chain receive (`getReceiveAddress('BTC')`) returns the wallet's
  static deposit address instead of a fresh single-use one. It is reusable, so
  a second deposit to the same address is no longer stranded.
  `claimSparkL1Deposit` and `sweepSparkL1Deposits` claim it through the SSP
  quote (`claimStaticDepositWithMaxFee`, capped at 5,000 sats) once the deposit
  has the SSP's confirmations, and keep claiming single-use addresses issued
  before this change.

### Fixed
- Spark `getPaymentStatus` resolves Lightning sends through the SSP send
  request. It used to look them up as transfers, never found them, and left
  callers polling a payment that had already settled.
- Paying a BOLT11 invoice this Spark wallet already submitted no longer fails
  with the operator's raw `ALREADY_EXISTS` error. The adapter returns the
  earlier attempt's status and preimage, or, when that attempt failed, says the
  invoice cannot be paid again and a new one is needed.

## [1.0.0-beta.73] - 2026-10-01

### Added
- React Native Bark adapter at `adapters/bark-react-native`, backed by the
  optional `@secondts/bark-react-native@0.25.0` peer. Registers with
  ProtocolManager as BARK and shares domain behavior with the browser adapter.
- On-device wallet lifecycle, BDK funding, boarding, Ark/BOLT11 payments,
  payment status, fee estimates, categorized balances and history, explicit
  offboarding, delegated VTXO refresh, exit preparation/progression and recovery.
- Native SDK compatibility checks, import isolation and operation/lifecycle
  regression tests. Test dependencies match Rate's React 19.1 / RN 0.81 line.

### Fixed
- Bark fee caps are rejected before payment when the SDK cannot enforce them.
- Native payment results distinguish unavailable fees with `feeKnown: false`;
  Lightning settlement requires a matching preimage. Uncertain native sends
  are never retried automatically.
- Bark history separates payment amounts from fee-inclusive balance deltas and
  preserves pending send direction before the delta settles.
- BARK participates in BOLT11 and Bitcoin destination routing. Direct Ark
  addresses still require explicit account selection because Arkade shares
  their prefix.

Native device linking and funded signet flows remain unverified in this release;
unit tests mock native execution. Hosts must authorize lifecycle operations and
provide persistent private storage and continuous wallet backups.

## [1.0.0-beta.72] - 2026-09-21

Boarding for Bark: the rail that funds the account from on-chain.

### Added
- **`IBarkOperations`** — `boardFundingAddress`, `boardAmount`, `boardAll`,
  `pendingBoards` and `boardingTerms`, narrowed with `asBarkOperations`. Kept
  apart from `IArkadeOperations` because the two Arks agree on almost nothing
  below the name: bark boards a named amount into a pending board that
  confirms into a VTXO, and prices the round itself. `boardAmount` refuses
  anything under the server's own minimum rather than letting the server
  reject it, and `boardingTerms` gives a host the minimum and the confirmation
  count it has to show before asking for money.

## [1.0.0-beta.71] - 2026-09-21

Second's Ark (bark) joins the engine as its own protocol, and both Ark adapters
stop trusting the address prefix.

### Added
- **BARK: Second's Ark, as its own protocol.** `@kaleidorg/wallet-engine/adapters/bark`
  exports `BarkAdapter` and `barkClientManager` over `@secondts/bark` (optional
  peer), with `BARK` in `ProtocolType` and `BTC_BARK` in `Layer`. Distinct from
  ARKADE: different servers, no interop. BTC only — no assets, no channels, no
  native swaps — but Lightning send and receive run through the Ark server's own
  gateway, so the account reaches LN with no swap provider in the path. Two
  binding traps are handled and pinned by tests: bark reaches IndexedDB through
  `web_sys::window()` (an `instanceof Window` check no service worker passes, so
  the manager names the missing alias instead of failing inside the wasm), and
  `Wallet.open` does not check the mnemonic against the stored database (so the
  config carries an explicit per-wallet `dbName`). The wallet opens with
  `runDaemon: false` and `runMaintenance()` replaces bark's own loop for hosts
  that get evicted, refreshing through `refreshVtxosDelegated` so a round
  completes whether or not the host is alive when it starts.

### Fixed
- **Ark addresses route by SDK validation, not by prefix.** Arkade and bark both
  mint `ark1`/`tark1` addresses, so the HRP cannot say which server an address
  belongs to, and sending to the wrong one loses the money rather than failing.
  The payloads differ (Arkade 65 bytes, bark 75) and each SDK's validator rejects
  the other's, so `ArkadeAdapter` now asks `isValidArkAddress` and `BarkAdapter`
  asks the loaded bindings' `validateArkAddress`. The destination router still
  classifies the whole HRP as `arkade` — it is SDK-free by design — so a spending
  adapter must validate.

## [1.0.0-beta.70] - 2026-09-17

Liquid moves to LWK 0.19. A dependency release: the engine holds no direct LWK
dependency, and the only code change is one type correction.

### Changed
- `@kaleidorg/wdk-wallet-liquid` bumped to 1.0.0-beta.9, which moves Liquid to
  LWK 0.19 (`lwk_node`/`lwk_wasm` 0.19.0). Additive upstream release apart from
  one field: `inspectPset` inputs now report `sighash` as optional, undefined
  when LWK cannot resolve the spent output, where 0.18 always answered
  SIGHASH_ALL. Hosts that bundle `lwk_wasm` themselves must move to 0.19.0.

## [1.0.0-beta.69] - 2026-09-15

A correctness release for one regression in beta.68: Arkade settings passed
nested under `arkadeConfig` were dropped, which for a host that nests its
`storage` means in-memory repositories and VTXO state lost on every restart.
Nothing else in beta.68 is affected, and a host passing settings at the top
level never was.

### Fixed
- **Arkade settings nested under `arkadeConfig` are read again.** The SDK-direct
  rewrite (#87) read `storage`, `delegatorUrl`, `delegationEnabled`,
  `boltzSwapsEnabled` and `eventSource` only at the top level of the connect
  config, while the adapter it replaced accepted either shape — it spread
  `arkadeConfig` wholesale into `Wallet.create`. A host passing them nested,
  which Rate does, silently lost them: a dropped `storage` falls back to
  in-memory repositories and loses VTXO state on every app restart. Every
  passthrough now reads both shapes, top level first.

## [1.0.0-beta.68] - 2026-09-15

Corrections and coverage on top of beta.67. The one thing here a consumer can
observe is the dependency removal: beta.67's notes claimed `@arkade-os/wdk` was
no longer a peer and it was still declared, so installs still pulled it and the
nested `@arkade-os/sdk` 0.4.35 with it. Nothing else changes runtime behaviour.

### Added
- **`RgbLibWdkAdapter.listUnspents()` and `countFreeColorableSlots()`** — the
  only way to answer "can this wallet receive or spend an RGB allocation right
  now". `createRgbUtxos` cannot: it broadcasts a transaction whose outputs are
  unusable until they confirm.

### Build
- **A dispatchable workflow moves npm dist-tags** (`.github/workflows/dist-tag.yml`).
  `latest` is what a bare `npm install` resolves to, and it drifts: it sat on
  `1.0.0-beta.4` for months, then on `beta.63` while `beta` moved on. Fixing it
  needed someone with npm credentials at a keyboard, which is why it kept not
  happening. The token is already here for `publish.yml`; this makes using it a
  dispatch. It refuses a version that is not published, and cannot publish
  anything — `npm publish --tag` can only set a tag at publish time, so moving
  one afterwards is `npm dist-tag add` or nothing.

- **`@arkade-os/wdk` is actually removed now.** beta.67's notes said it was "no
  longer a peer"; it was still declared as an optional peer and a devDependency,
  while nothing in `src/` imported it. The claim that hosts could drop it was
  true — the engine stopped using it in #87 — but the manifest still asked for
  it, so `npm ls` and a fresh install still pulled it, and with it a nested
  `@arkade-os/sdk` 0.4.35. Removed from `peerDependencies`,
  `peerDependenciesMeta` and `devDependencies`; both lockfiles now carry zero
  references to it.

### Tests
- **The RGB-L1 suite covers both receive modes and stops guessing about
  colorable UTXOs.** A blinded recipient needs a free colorable UTXO; a witness
  recipient needs none, because the sender creates the output — so witness is
  the mode that works for a wallet that has never held RGB, and both are now
  exercised. Preconditions wait for `createRgbUtxos` to confirm instead of
  assuming it is instant, which is what left the transfer test passing or
  failing on what earlier runs happened to leave on-chain.

## [1.0.0-beta.67] - 2026-09-15

Arkade settlement. VTXOs were never being renewed on any Node host, so they
reached their batch expiry and the server swept them — while the adapter
reported `connected: true` throughout and every other call kept working. Three
separate causes, each fixed here, and the funds already lost to it came back.

Items marked **BREAKING** change behaviour a host can observe; each carries its
migration note. The peer floor moves to `@arkade-os/sdk` `^0.4.72` and
`@arkade-os/wdk` is no longer a peer at all.

### Changed
- **BREAKING (peer): the Arkade adapter is built on `@arkade-os/sdk` directly.**
  `@arkade-os/wdk` is no longer used by any code path. It hard-pins
  `@arkade-os/sdk` at exactly `0.4.35`, which held the Arkade path behind
  everything the SDK learned since — including per-connection `EventSource`
  injection, which is what settlement needs. `arkade-os/wallet`, the reference
  wallet, uses the SDK directly too.
  - **The `@arkade-os/sdk` peer floor rises to `^0.4.72`.** Below it,
    `RestArkProvider`'s `eventSource` option does not exist and is silently
    ignored — and silently ignored here means settlement stops and VTXOs
    expire, which is the failure this change exists to end. `@arkade-os/wdk` is
    no longer a peer at all; hosts can drop it.
  - **Addresses do not change.** Identities derive `WDK_COMPAT`
    (`lib/arkade-identity`), verified byte-identical to what the WDK built for
    the live wallets — same `tark1…`, same `tb1p…` boarding address.
  - Providers are explicit (`arkProvider`, `indexerProvider`, `onchainProvider`)
    rather than the deprecated URL fields, which is also the only way to pass an
    SSE transport per connection instead of mutating a global.
  - Boltz swaps are constructed by the adapter, so the opt-in from #81 finally
    applies here: the swap manager's reconnecting WebSocket starts only when
    `boltzSwapsEnabled` is set. The WDK always started one.
  - `onboard`/`offboard` no longer mix versions — they handed a 0.4.35 `Wallet`
    to a `Ramps` resolved from the top-level 0.4.72, 37 patch releases apart, on
    the path that moves funds on-chain.
  - `executeProtocolOperation` routes its own allowlist, split by owner: the
    Lightning operations belong to the swaps client, the rest to the wallet.
  - The class name and import path are unchanged. A rename is a migration hosts
    would make for no behavioural gain.

  Measured on the live wallets: `invalid scalar: out of range` — the
  two-wallet-per-process SDK bug tracked in #74, which 0.4.35 still had —
  **drops to zero**, and Alice's Arkade spendable balance went from 1,422,628 to
  3,010,524 as her boarding funds finally settled.

- **`sweepSparkL1Deposits()` takes an optional window.** It costs one
  `get_utxos_for_address` per unused single-use deposit address, and Spark issues
  a new address on every receive, so a host sweeping on a timer paid for the
  whole (growing) set every tick. Pass `{ limit }` — and the previous result's
  `nextOffset` — to walk the set a slice per sweep; the window wraps, so a
  rotating caller still covers every address. The result gains `addressesTotal`
  and `nextOffset`. Calling it with no options is unchanged: full scan,
  `nextOffset: 0`.

### Added
- **`RgbLibWdkAdapter.issueAssetNia`**, matching the contract
  `RgbLibWasmAdapter` shipped in #76 — same parameters, same guarantees, so a
  host feature-detecting one API gets the same behaviour from either backing.
  The bindings underneath disagree (the native one takes an options object, the
  wasm one positional arguments), which is why the difference belongs in the
  adapter rather than at every call site. An answer with no asset id is a
  failure, not a hollow success: rgb-lib can return one when the wallet has
  nothing to colour.
- **Live RGB-L1 issuance and transfer tests** (#88). The suite's header had
  claimed transfers were gated behind `RUN_SEND_TESTS` for months while no such
  test existed and the flag was never read there, so NIA issuance and the
  consignment exchange — the part that actually breaks — had no coverage at all.
  The issuance test reuses an asset either wallet already holds — keyed on
  `total`, since a sender's unconfirmed change reads `available: 0` while it
  still owns nearly the whole supply — and issues when neither does, which is
  every run on CI's ephemeral data directory and rarely on a persistent local
  one. `RGB_FORCE_ISSUANCE=1` forces the issuing path. A shortfall in spendable
  assignments skips the way a drained wallet does, including rgb-lib's own
  `InsufficientAssignments` refusal. The transfer follows whoever holds the asset and
  returns it in teardown, so the suite stays runnable whichever way the last run
  left the balance.

- **`lib/arkade-identity`** names the two incompatible Arkade derivations the
  engine already shipped. `ArkadeAdapter` derives `m/86'/{coin}'/0'/0/0` and
  `ArkadeWdkAdapter` derives `m/86'/{coin}/0'/0/{index}` — the coin-type level
  is hardened in one and not the other, so the same mnemonic opens two
  different wallets with two different address sets and nothing says so. A host
  that switched adapters would find an empty wallet and its funds in the
  derivation it left. The choice is now explicit (`WDK_COMPAT` /
  `BIP86_HARDENED`) and the WDK values are frozen in tests, verified
  byte-identical against the live wallets.

### Fixed
- **`listTransactions({ asset: 'BTC' })` answers the same on Liquid whether or
  not the policy asset is known** (#73). Every adapter but Liquid labels its
  bitcoin row `id: 'BTC'`; Liquid labels L-BTC with the policy-asset hex, which
  is the better answer and stays. But the filter compared ids exactly, so a
  BTC-scoped query returned L-BTC rows only while the adapter could *not*
  identify the policy asset — its fallback labels them `'BTC'` — and dropped
  them once it could. The same wallet, the same rows, a different answer
  depending on adapter state.

  `'BTC'` is the engine's protocol-neutral bitcoin id (`isBtcAssetId`), so it
  now matches any row on a bitcoin layer as well as an exact id. Filtering on
  the policy asset itself is unchanged, and a BTC filter still does not sweep
  up L-USDT.

- **Arkade VTXOs are renewed again, and the funds that had already expired came
  back.** `ArkadeWdkAdapter` declared `delegatorUrl` and `delegationEnabled` in
  its config type and read neither — the live suite had been passing a delegator
  URL on every connect for months and the adapter dropped it. The delegator
  settles on the wallet's behalf, so VTXOs are renewed whether or not this
  process is around to join a round; that is the durable answer to #83, and a
  better one than the `EventSource` flag alone.
  - The delegator is wired through `Wallet.create` (the WDK spreads its config
    straight through), using the canonical `delegateProvider` rather than the
    deprecated `delegatorProvider` alias. On by default once a URL is set: the
    failure mode of not delegating is funds expiring.
  - **`ArkadeConfig.storage`** — the WDK substitutes in-memory repositories
    whenever `storage` is absent and we never passed any, so every wallet
    rebuilt its wallet *and contract* rows on each connect. The contract rows
    are what the deprecated-signer migration reads. Now IndexedDB where the
    runtime has it, in-memory with a stated warning where it does not.
  - **`runVtxoLifecycle()`** on the adapter drives the existing
    `runArkadeVtxoLifecycle` — renew, recover, boarding-expiry, delegate —
    which nothing had been calling on this path.
  - `getConnectionInfo().degraded` now covers storage and "no delegator and no
    way to settle for yourself" alongside the missing `EventSource`.

  Measured on the live mutinynet wallets: Bob's 76 stranded VTXOs renewed in one
  transaction and his balance went from **0 spendable of 1,596,449 to fully
  spendable**; the Arkade suite went from a permanently skipped send to 5/5
  passing.

- **Arkade settlement now works on Node, which means VTXOs stop expiring.**
  `@arkade-os/sdk` reaches the Ark server's event stream through the global
  `EventSource`, and it needs that stream to *complete a settle*, not merely to
  observe one. Node has `EventSource` only behind `--experimental-eventsource`,
  so on any Node host the SDK's periodic settle threw `EventSource is not
  defined` on every poll, no VTXO was ever renewed, and the server swept the
  funds at batch expiry — while the adapter reported `connected: true`
  throughout. Measured on mutinynet over one 65-second poll window: 115 errors
  without it, 1 with it (a round-timing error that retries).
  - `ArkadeConfig.eventSource` accepts an implementation (`eventsource` from
    npm, `undici`'s, your own); the adapter installs it globally, which is
    where the SDK looks, and never overwrites one the runtime already has.
  - When there is none, the adapter says so **once** at connect instead of 57
    times a poll from inside the SDK, and `getConnectionInfo()` reports
    `degraded: [...]` — because `connected` alone let a host believe its funds
    were safe while the batch expiry ran down.
  - Browsers and React Native are unaffected: they have the global.

- **BREAKING: the Arkade adapter no longer starts the Boltz swaps client on
  connect.** `ArkadeSwaps.create({ swapManager: true })` opens a WebSocket to the
  Boltz Ark endpoint and reconnects for the life of the session; a host that
  reaches Lightning another way paid for that loop just by connecting, filling
  the console with `WebSocket connection timeout`. Set `boltzSwapsEnabled: true`
  on `ArkadeConfig` to keep the old behaviour — everything that calls into
  `arkadeSwapsClientManager` needs it. Hosts that never touch that client need
  no change.

### Build
- **The postcss override is now enforced, not just declared** (#61). It lived in
  package.json's `pnpm.overrides`, which npm ignores entirely and pnpm drops in
  v11 — and both install paths are in CI (`pnpm install --frozen-lockfile` in
  ci/publish, `npm ci` in integration), so the pin held only by the accident of
  a committed lockfile. It is now declared once per package manager: top-level
  `overrides` for npm, `pnpm-workspace.yaml` for pnpm.
  `check:lockfiles` asserts the two declarations agree **and** that both
  lockfiles resolved to them, because a pin that is declared and not applied is
  worth no more than no pin at all.

### Tests
- **The live send tests put the sats back.** Every send test ran one way, Alice
  to Bob, so each run left Alice short by the amount and a fee and nothing ever
  returned it — she was the only wallet that paid and so the only wallet that
  emptied, on a schedule set by how often CI ran. Teardown now sends the amount
  back, only when a send happened and never failing the suite, which makes a run
  cost its two fees instead of a wallet. `RETURN_TEST_FUNDS=0` opts out.
- **The Arkade and RGB-L1 suites use our own Mutinynet indexer.** The public
  `mutinynet.com/api` answers CI with a plain nginx 429 — our GitLab and GitHub
  runners share one box, so one egress IP carries everyone's requests — and
  `@utexo/rgb-sdk` renders that as "Failed to establish online connection",
  which is how the RGB-L1 red went unread for weeks. `esplora.signet.kaleidoswap.com`
  is the same chain (MutinyWallet/electrs `--signet-magic`), tip for tip.
  `connectRgbL1` also gained the `withRetry` that Spark and Liquid already had.
  Override with `MUTINYNET_ESPLORA_URL`, `ARKADE_ESPLORA_URL` or `RGB_INDEXER_URL`.
- **Live-suite failures print their whole `cause` chain.** `@utexo/rgb-sdk`
  wraps every `goOnline` failure as `Failed to establish online connection` and
  hangs rgb-lib's actual reason off `cause`, so the suite reported an
  unreachable network whatever the truth was — and that is how the RGB-L1 red
  kept getting waved through as "mutinynet is flapping again" while the
  endpoint was answering in 240ms.
- **`print-funding-addresses` prints balances next to the addresses**, which is
  the half that says whether a top-up is needed at all. It also documents
  `--silent=false`: vitest hides console output from passing tests, and every
  test in that file passes by design.

## [1.0.0-beta.66] - 2026-09-13

Security audit remediation (#71). Items marked **BREAKING** change behaviour a
host can observe; each carries its migration note.

### Build
- **`@kaleidorg/swap-sdk` peer range accepts `^0.7.0`** (#80), the line that
  carries the Arkade Intents corridor client in the core and
  `kaleidoswapHttpTransport` on `./arkade`. Nothing the engine calls changed
  shape; the venue's new `failed` phase is terminal for the store already.
  The dev pin moves to 0.7.0 and `@arkade-os/sdk` to `^0.4.71`, the floor
  that venue declares.
- **`check:lockfiles` derives peer-only nodes from edges** (#80) instead of
  npm's `peer` flag, which follows traversal order and flipped on 22
  unrelated entries during the bump.

### Security
- **Wallet identity is enforced across every singleton client manager.** The
  Spark, Arkade, Arkade-swaps, Flashnet and Arkade Intents managers could hand
  wallet B's session a client built for wallet A (spending A's funds), or let an
  SDK handshake that outlived a teardown re-install itself and bring a "locked"
  wallet back live and signing. The guard is now one module
  (`src/lib/wallet-session.ts`: generation counter + in-flight slot keyed by
  wallet identity) adopted by every wallet-scoped manager.
- **Maker quotes are validated against the request.** A returned pair that
  differs from the requested pair throws `QUOTE_ASSET_MISMATCH`; a from-leg
  outside tolerance throws `QUOTE_AMOUNT_DIVERGENCE`; both legs must be positive
  safe integers (`BAD_AMOUNT`). The request's asset IDs are authoritative on both
  swap paths — the maker's echo is never trusted.
- **Swap quotes cannot be executed twice or concurrently** (`SWAP_IN_FLIGHT`,
  `SWAP_ALREADY_EXECUTED`), and a recovery record is persisted *before*
  execution so a failure between `initSwap` and `executeSwap` no longer strands
  an untrackable live swap.
- **Flashnet history backfill verifies wallet ownership.** Server-nominated swap
  hashes are recorded as outgoing only after Spark proves every spent token
  output belonged to the active wallet.
- **Policy bypasses closed:** a `['BIP21']`-scoped grant can no longer pay an
  arbitrary Lightning invoice via an embedded rail (every rail a BIP321 URI
  carries is checked); the policy evaluates the amount the invoice *encodes*,
  not the caller's declared amount; a `bitcoin:` URI address is validated so a
  Liquid address no longer routes as a Bitcoin L1 send; RGB assets resolve by
  contract id, not issuer-chosen ticker; no signing for a host-locked wallet;
  quote expiry fails closed on a missing or non-finite `expires_at` on both RGB
  swap backends.
- **Boltz chain-swap responses are bound to the approved spend.** A maker funding
  amount that differs from the requested satoshis is rejected, and empty claim
  or refund broadcast transaction IDs no longer count as success.
- Non-canonical zbase32 signature lengths are rejected; nsec/hex-rooted wallets
  (the default Arkade type) can now sign on every signing path.

### Changed
- **BREAKING: non-BTC swaps are denied unless the asset has a cap.** The spend
  cap is sat-denominated but was compared against the raw base-unit
  `fromAmount` of whatever asset the quote named. `executeSwap` now fails closed
  for a non-BTC from-asset with no `maxAmountByAsset` entry (`AMOUNT_UNKNOWN`);
  above its cap uses `AMOUNT_OVER_GLOBAL_LIMIT`. **Migration:** list each
  swappable asset in `SigningPolicy.maxAmountByAsset`.
- **BREAKING: maker from-leg divergence beyond `maxQuoteSlippageBps` is
  rejected.** Default 100 bps (1%); `0` requires an exact match. A host that
  previously accepted any maker adjustment now rejects beyond 1%.
- **BREAKING: `RgbLibWasmAdapter.getBtcBalance()` reports vanilla sats only.**
  Colored (RGB-allocated) sats are no longer summed in, matching the other
  backends — BTC balances may decrease by that amount. They remain visible in
  `getRgbDetailedBalance()`; spending one as plain BTC destroys the allocation.
- **BREAKING: `listTransactions` is newest-first on every adapter**, and
  `offset`/`limit` apply *after* ordering, so page 1 is the newest page
  everywhere. Spark now honours `limit` (5 used to return 16). Hosts persisting
  positional cursors must reset them.
- **BREAKING: `TransactionStatus` gains `'unknown'`.** `getPaymentStatus`
  returns it when the status lookup itself *throws*, instead of `'pending'`
  (which made pollers wait forever on an already-failed payment). An answered
  lookup with no matching payment still returns `'pending'`. **Migration:** add
  the case to exhaustive switches; pollers should stop and surface a retry.
- **BREAKING: `disconnectAll()` rejects** with `DISCONNECT_INCOMPLETE` when any
  adapter teardown fails or times out. Every adapter is still attempted first. A
  rejection means the wallet is **not** locked — do not present it as locked,
  and do not blind-retry (the adapters that succeeded are already down).
- **`connect()` tears down a live session first.** One extra `disconnect()` per
  reconnect; `isConnected()` inside an adapter's `connect()` is now always false.
- **RGB node methods throw `NOT_CONNECTED`** when only a node URL is configured
  and the adapter has not completed `connect()`; this applies to reads as well as
  money methods.
- **BOLT12 offers are no longer `direct` routes.** Nothing could pay one, and the
  Spark/Arkade gates forwarded `lno1…` to BOLT11-only or on-chain methods (lite
  mode auto-paid that). Offers still appear in `.routes`, never as `direct`.
- **`SendRoute.adapter` / `ReceiveRoute.adapter` are deprecated** — direct calls
  bypass every policy gate. `resolveUnifiedSend().best` is a ranking hint, not
  an authorization; authorize and execute through the manager.
- `asRgbOperations()` verifies every promised method and throws naming the
  missing one instead of returning a partial handle.
- RGB history renders at each asset's own precision and can now fail on a
  metadata lookup; test doubles for the rln client must implement
  `getAssetMetadata`.
- Some calls now throw instead of returning success-shaped junk: sends with no
  transaction id, contentless broadcasts, malformed maker quotes, and list stubs
  that answered "empty" while disconnected.
- Internal cleanup centralizes RGB connection checks and default fee selection;
  audit-history comments are trimmed to the shortest load-bearing rationale.
- **BREAKING: `CreateQuoteParams` requires `attemptId`.** Generate it once with
  `createOrchestraQuoteAttemptId()` for each intentional quote and reuse it for
  retries. The quote idempotency key hashes canonical request content plus that
  attempt; `submitOrder` remains a pure content hash of the deposit proof.

### Added
- **`maxQuoteSlippageBps?: number`** on `KaleidoswapSwapConfig` and the RGB
  adapter config. Invalid values fail with `BAD_QUOTE_TOLERANCE`.
- **`maxAmountByAsset?: Record<string, string>`** on `SigningPolicy` — per-asset
  base-unit caps as decimal strings, compared with `BigInt`. Global surface, not
  a grant field; BTC continues to use `maxAmountSat`.
- **Swap recovery:** `listIncompleteSwaps()` and `resumeSwap(identifier,
  accessToken?)` on `ProtocolManager`, narrowed via `asSwapRecoveryOperations`.
- **`createOrchestraQuoteAttemptId()`** uses the injected
  `IRuntimeProvider.randomBytes` port; no platform RNG is accessed directly.
- `refreshBalances()` exposes per-protocol refresh outcomes instead of
  swallowing a failed leg.
- `prepare` hook: `npm install` from a git dependency now produces `dist/`.
  Registry installs are unchanged; the build is skipped when TypeScript is
  absent.

### Fixed
- Adapters no longer report success on failure: a contentless SDK send yielded
  `{ paymentHash: '', status: 'confirmed' }`; a failing history endpoint was
  swallowed, silently dropping every Lightning payment from the list.
- WDK BTC transaction rows now carry their domain asset, so an asset-scoped
  history query retains RLN, native/wasm RGB-L1, Arkade and metadata-poor Liquid
  activity instead of silently returning an empty list.
- Lightning result mappings now follow the declared SDK shapes: Spark uses
  `expiresAt`, request `id`, `createdAt`, decoded invoice amount and settlement
  fee; Arkade reads settlement from transaction history; RLN derives invoice
  payment hashes from BOLT11, reads wrapped payment status and `amt_msat`, stops
  probing undeclared send-response amount/fee/preimage fields, and never exposes
  a receiver `payment_secret` as a settlement preimage.
- Spark WDK direct sends read `TransactionResult.hash` and remain pending until
  observed; Spark token sends no longer report a sats transfer's id, and invoice
  status lookup failures no longer report `pending`.
- Arkade keeps Lightning preimages out of `paymentHash`.
- RGB: `created_at` converted from seconds to ms; mainnet fee floor applied on
  the three paths that bypassed it and adapter defaults now share one policy;
  invoice expiry is derived from the invoice's own `timestamp` on both node
  backends; payment results prefer the encoded invoice amount over a stale caller
  amount; a real `future: 0` balance is preserved; BTC pending aligns with the
  owned-vs-unsettled delta; the documented `jwt` node credential is forwarded;
  an unrecognised RGB network fails closed; node access is revoked when
  `connect()` fails.
- Lowercase `btc` is classified consistently by RGB adapters, swap policy and
  the manager, so it uses satoshi caps instead of the non-BTC `AMOUNT_UNKNOWN`
  path.
- Liquid: L-BTC no longer lists twice when the policy asset is unknown, and
  history infers an unambiguous policy asset from fee deltas during a network-info
  outage.
- Orchestra status lookups reject a wrapped null order instead of returning an
  undefined status.
- Arkade: `refreshBalances()` actually refreshes; `InvoiceRequest.layer` is
  honoured so a `BTC_LN` request returns a bolt11; undecodable invoice input is
  rejected; the incoming-funds listener slot is claimed before the awaited
  subscribe.
- Unified receive: BIP21 amounts parsed with a decimal grammar; the address is
  percent-encoded in the generated URI.
- Millisatoshi rendering standardized; lossy Spark token amount conversion is
  rejected.

## [1.0.0-beta.65] - 2026-08-22

### Added
- **`LiquidAdapterConfig.secretsStore`** — forwards a host-supplied durable
  store for confidential Liquid outputs' unblinding data through to
  `wdk-wallet-liquid` (requires `@kaleidorg/wdk-wallet-liquid` 1.0.0-beta.8+).
  A confidential output's asset, amount and blinding factors are not
  determined by the descriptor, so restoring the mnemonic alone doesn't
  reconstruct them — a host that can receive confidential outputs should
  record what it unblinds. `LiquidSecretsStore` and
  `LiquidOutputSecretsRecord` are exported from `./adapters/wdk`.

## [1.0.0-beta.64] - 2026-08-20

### Added
- **Transport-neutral Lightning payment contract** (`./lightning`) with two
  optional adapters: `./lightning/nwc` over Nostr Wallet Connect and
  `./lightning/rln` talking to an rgb-lightning-node directly. The contract
  describes paying and looking up invoices without naming a transport, so a
  host can swap providers without touching call sites. Both adapters are
  separate entry points, so neither SDK is pulled into the root barrel.
- **`examples/tour` — a runnable five-minute tour** (`npm run example:tour`).
  Drives the real router, capability manifest, unified receive and lite
  aggregation against in-memory stub adapters: no node, no credentials, no
  network, no protocol SDKs. `MemoAdapter` now takes an optional
  `{ protocol, balanceSat }` so one stub can stand in for any protocol in the
  manifest (default stays `BTC`, so existing use is unchanged).
- **`AGENTS.md`** — the architectural invariants and the add-a-protocol recipe,
  written for coding agents working in this repo.

### Fixed
- **BOLT11 invoices declaring an unsupported mandatory feature are rejected.**
  The `9` (features) field was parsed but its bits were never checked. BOLT 9
  makes even bits mandatory — a payer that does not understand one must not
  pay — so even bits outside a named allowlist (`var_onion_optin`,
  `payment_secret`, `basic_mpp`) now fail validation instead of being handed to
  a provider that would fail opaquely mid-payment. Odd bits stay ignorable, and
  a duplicated `9` field is rejected like every other duplicated field.
- **NWC lookups require an explicit transaction type.** `lookupInvoice` and
  `lookupPayment` both call NIP-47 `lookup_invoice` and were distinguished only
  by a `type` check that tolerated the field's absence, so one untyped response
  satisfied both — an incoming transaction could be reported as a settled send.

## [1.0.0-beta.63] - 2026-08-13

### Added
- **Arkade Intents client manager** (`arkadeIntentsClientManager`, exported
  from `adapters/arkade` and `adapters/native`): owns an `ArkadeIntentsVenue`
  from `@kaleidorg/swap-sdk/arkade` (>= 0.3.0) — the Arkade Intents RFQ routes
  (`arkade:BTC ↔ lightning:BTC` plus the intra-Arkade asset-swap covenant).
  Host-initialized after the Arkade adapter connects (the RFQ transport comes
  from the pinned solver's card, a product decision the engine doesn't own);
  the adapter's `disconnect()` disposes it defensively before the wallet tears
  down. The venue module resolves through the WDK module loader under the
  subpath key `@kaleidorg/swap-sdk/arkade`, so the peer stays optional and RN
  hosts can inject a static require. The venue requires the host's
  `@arkade-os/sdk` to be on the >= 0.4.60 line (`VHTLC.ScriptV2`).
- **`ArkadeIntentsStore`** (exported from `./swap`): the venue's
  persist-before-fund record store over the platform `IStorageProvider` seam
  (`arkade:intents:swap:*` keys), so corridor recovery records survive
  service-worker eviction and app restarts on every host.
- `@kaleidorg/swap-sdk` peer range widened to `^0.1.1 || ^0.3.0`.
- **BTC ↔ L-BTC chain swaps** over `@kaleidorg/swap-sdk`.

### Changed
- `kaleido-sdk` bumped to 0.1.18 (RLN 0.9.0 unlock change).

## [1.0.0-beta.57] - 2026-07-15

### Changed
- **`IProtocolAdapter` decomposed into capability-group interfaces.** The flat
  70-method contract is now `ICoreProtocolAdapter` (the ~24 universal members)
  recomposed with `Partial<…>` of named groups — `IKeysendOperations`,
  `ISigningOperations`, `IOnchainOperations`, `IRgbOperations`,
  `IBackupOperations`, `ISparkOperations`, `IArkadeOperations`,
  `ISwapOperations`, `IExtensibleAdapter`. Structurally identical to the old
  interface (every group method stays optional on `IProtocolAdapter`), so all
  existing `implements`/call sites are unaffected. A new adapter can now
  `implements ICoreProtocolAdapter & IRgbOperations` for stronger typing, and
  callers can narrow with `asRgbOperations(adapter)` / `asSwapOperations(…)` /
  etc. instead of optional-chaining across the whole surface.
- **`ProtocolConfig` opened for third-party protocols.** Now accepts any
  `BaseProtocolConfig & Record<string, unknown>` in addition to the known
  first-party configs, so a third-party adapter can define and pass its own
  config without editing the engine's union.

## [1.0.0-beta.56] - 2026-07-14

Security track: hardens the highest-severity input surface and adds a
first-class, opt-in policy layer for fund-moving/signing operations.

### Added
- **Signing/spend policy engine** (`src/policy`): `evaluatePolicy`/`enforcePolicy`,
  pure and I/O-free. Enforces per-transaction spend limits (global + per-grant),
  destination allowlists (exact match or by classified destination kind), and
  per-app capability grants. Default-allow (a policy only ever tightens);
  `mode: 'deny'` requires an explicit matching grant. Wired into
  `ProtocolManager` as opt-in (`config.policy` + `setActiveGrant()`) — gates
  `sendPayment`/`payKeysend`/`executeSwap`/`signMessage` and throws
  `PolicyError` on denial. No policy configured ⇒ unchanged behavior.
  Exported from the root barrel.

### Testing
- Property-based fuzzing (`fast-check`) of `classifyDestination` — the
  destination classifier is the highest-severity input surface, since a wrong
  classification misroutes funds to the wrong chain. Verifies it never throws,
  is deterministic, and never cross-classifies a valid Spark/Arkade/Liquid
  address as a different protocol. Regression guards lock the documented
  fund-misrouting hazards (`sp1…` Silent Payments vs Spark, `lntbs1…` signet
  BOLT11, `lq1…` Liquid vs BTC on-chain).

## [1.0.0-beta.55] - 2026-07-13

Upstreams fixes/features that were previously carried as a patch in the
browser extension, so every consumer gets them.

### Fixed
- **RGB-L1 (wasm) wallet creation crashed on mainnet.** rgb-lib rejects the IFA
  (inflatable) schema on mainnet (`CannotUseIfaOnMainnet`), so declaring it made
  `WasmWallet.create` throw before the wallet could open. IFA is now gated to the
  test networks; mainnet is NIA-only until rgb-lib whitelists IFA.
- **Outbound RGB-LN payment status never resolved.** `getPaymentStatus` queried
  the node's invoice-status endpoint, which only knows INBOUND invoices — so a
  withdraw poll timed out even after the payment settled. It now reads the sent
  payment from `list_payments` (keyed by `payment_hash`) and never throws
  (unknown/failed lookup → `pending`).

### Added
- **Arkade HD-wallet mode** (`ArkadeConfig.walletMode: 'static' | 'hd'`). `'hd'`
  uses an HD-capable `MnemonicIdentity`, rotates receive addresses across
  `…/0/N`, runs a gap-limit `restore()` scan on connect, and uses a separate
  IndexedDB store. Requires a BIP-39 mnemonic (nsec/hex secrets stay single-key).
  Default remains `'static'` (backward-compatible, legacy store name).
- `RgbConfig.mnemonic?` — the WDK RLN adapter derives its signing seed on-device.

### Fixed (packaging)
- Corrected the `@utexo/rgb-lib-wasm` peer-dependency range (`^1.0.0-beta.3`;
  was mistakenly `^0.3.0` in beta.54).

## [1.0.0-beta.54] - 2026-07-13

First changelog entry since beta.31; covers the security, packaging, and
release-tooling work landed across beta.32–beta.54.

### Changed
- **BREAKING: protocol SDKs are now optional `peerDependencies`.** Only
  `@noble/*` and `@scure/*` remain hard dependencies. Every protocol SDK
  (`@buildonspark/spark-sdk`, `@arkade-os/*`, `@flashnet/sdk`,
  `@tetherto/wdk-wallet-spark`, `@kaleidorg/wdk-wallet-rln`,
  `@kaleidorg/wdk-wallet-liquid`, `@kaleidorg/wdk-protocol-swap-kaleidoswap`,
  `@utexo/wdk-wallet-rgb`, `@utexo/rgb-lib-wasm`, `kaleido-sdk`) is an optional
  peer — install only the ones whose adapters you use. Importing the root barrel
  pulls in no protocol SDK; each adapter lazy-loads its SDK in `connect()`.
  **Migration:** add the SDKs for your adapters to your own `package.json` (see
  the adapter→package table in the README). Also declares the previously
  undeclared (phantom) `@utexo/rgb-lib-wasm`.

### Security
- **A locked wallet can no longer sign.** `BaseWdkAdapter.disconnect()` now
  clears the retained mnemonic, and `signPsbt`/`signMessage` assert the adapter
  is connected — previously, after `disconnectAll()` (the lock path) a held
  adapter could still sign PSBTs/messages with the root key.
- **Fail-loud secret resolution.** A bad-checksum `nsec` or invalid BIP-39 phrase
  in the Spark/Arkade client managers no longer silently derives a valid-but-
  different (empty) wallet — it throws.
- **RLN escape-hatch hardening.** `changePassword`/`restore` removed from the
  allowlist; node-side `signMessage` now honors the LNURL-auth phishing guard.
- **Destination classifier** no longer throws on malformed percent-encoding in a
  BIP21 `lightning=` parameter (a hostile QR classified, not a crash).
- Spark/Arkade `getConfig()` now redacts the mnemonic.

### Fixed
- **Swap execution is bound to the approved quote.** `executeSwap` enforces the
  approved quote's expiry before ordering and rejects a fill that degrades past a
  slippage bound (`maxSlippageBps`, default 1%) — the maker re-quotes internally
  and was never bound to the user-approved quote.

### Dependencies
- Pinned `kaleido-sdk` to `0.1.11` (0.1.12+ removed the swap-order API the legacy
  `RgbAdapter` uses).

### Tooling
- Live integration suite (Spark/Liquid/Arkade/RGB-L1 on test networks) with real
  Alice→Bob sends, triggered on adapter-touching PRs + manual dispatch.
- Release pipeline now gated on `npm test` + a bare-Node package-import check.

## [1.0.0-beta.31] - 2026-07-01

### Fixed
- **RGB-L1 BTC on-chain balance reads 0 after unlock.** On restore from a *thin*
  BDK snapshot (no revealed SPKs — the state left when an MV3 service-worker
  teardown interrupts rgb-lib-wasm's async IndexedDB save), an incremental `sync`
  can only re-query already-revealed SPKs and cannot rediscover on-chain BTC, so
  the balance shows 0 despite real funds. `connect()` now runs a one-time
  recovery: after an incremental sync, if BTC still reads 0 it runs `fullScan`
  (BIP44 stop-gap) to rebuild the UTXO set from the indexer, then `flush()` so the
  recovered state persists (normal incremental sync suffices thereafter). Both
  calls are version-guarded (no-op on `@utexo/rgb-lib-wasm ≤ beta.2`, which lacks
  `fullScan`/`flush`) and best-effort so a scan failure never blocks connect.
  Requires `@utexo/rgb-lib-wasm ≥ 1.0.0-beta.3`.

## [1.0.0-beta.30] - 2026-07-01

### Added
- **RGB wallet-state backup on the WASM (RGB-L1) adapter.** RGB is stateful —
  allocations/consignments can't be rebuilt from the seed — so state must be
  backed up after every settled transfer. Surfaced the rgb-lib backup/VSS
  primitives on `RgbLibWasmAdapter` (and as optional `IProtocolAdapter` hooks):
  - Local encrypted file: `backup(password)` (existing), `restoreBackup({ backupBytes, password })`,
    `backupInfo()` (→ `{ required }`, "changed since last backup").
  - Cloud (VSS): `configureVssBackup({ serverUrl, storeId, signingKeyHex })`,
    `disableVssBackup()`, `vssBackup()` (→ `{ serverVersion }`),
    `vssBackupInfo()` (→ `{ backupExists, serverVersion, backupRequired }`),
    `vssRestoreBackup()`. rgb-lib encrypts client-side, so the VSS server only
    stores ciphertext; the store is versioned (optimistic concurrency).
  All calls route through the serialized account queue (rgb-lib-wasm is
  single-threaded) and normalize BigInt → number so results survive the
  extension's service-worker structured-clone boundary.

## [1.0.0-beta.29] - 2026-06-30

### Fixed
- **RGB-L1 sends failing with "Insufficient total assignments" despite a
  non-zero balance.** The WASM adapter now runs a `sync` + `refresh` immediately
  before `sendBegin` (and before `createUtxosBegin`). rgb-lib's `send` only
  spends *settled* allocations it knows about locally; after a service-worker
  restart or IndexedDB restore the received transfer had not been promoted to
  settled, so the spend saw zero spendable allocations even though the balance
  UI (which polls `refreshBalances`) showed funds.

### Added
- **Durable persistence via `flush()`.** Every state-mutating WASM operation
  (`refresh`, `blindReceive`/`witnessReceive`, `createUtxos`, `sendAsset`,
  `sendBtcOnchain`, transfer maintenance) now durably commits to IndexedDB
  before returning. Version-guarded: a no-op on `@utexo/rgb-lib-wasm@1.0.0-beta.2`
  (where `flush()` is absent), active once the bindings are bumped.
- **Missing `IProtocolAdapter` RGB hooks now implemented on the WASM adapter:**
  `listRgbUnspents()` (→ `listUnspents`), `estimateRgbFee(blocks)`
  (→ `getFeeEstimation`), and `getRgbDetailedBalance()` (vanilla/colored split).
- **Transfer maintenance + metadata helpers:** `getInvoiceStatus({ invoice })`,
  `getAssetMetadata(assetId)`, `failRgbTransfers()` and `deleteRgbTransfers()`
  to clear stuck pending transfers that hold allocations.

## [1.0.0-beta.28] - 2026-06-30

### Fixed
- **RGB-L1 withdraw routing and BTC balance parity with rgb-lib clients.** The
  WASM adapter now sends RGB recipient maps using the same snake_case fields as
  the desktop rgb-lib flow while keeping the wasm camelCase aliases, uses plain
  numeric `{ Fungible: amount }` assignments for sends, and exposes the
  spendable BTC total across both vanilla and colored on-chain buckets so
  RGB-L1 wallets do not show a misleading zero when funds are held in colored
  UTXOs.

## [1.0.0-beta.27] - 2026-06-30

### Fixed
- **RGB-L1 BTC balance, BTC history, and RGB sends.** The WASM adapter now reads
  flat BTC balance aliases (`confirmed`/`available`/`unconfirmed`) in addition
  to the `vanilla` split, normalizes BTC transaction amount aliases and signed
  amounts for history, and builds rgb-lib recipient maps with the required
  `assignment` field for RGB asset withdrawals.

## [1.0.0-beta.26] - 2026-06-30

### Fixed
- **RGB-L1 balances and activity after unlock.** `rgbAssetBalance` now accepts
  the raw rgb-lib/WASM balance aliases (`total`/`available`/`pending`) and
  BigInt/string values, while preserving the detailed RGB fields
  (`settled`/`future`/`spendable`) that the extension uses for expanded balance
  views. The WASM adapter also normalizes asset records whose balance fields are
  flattened onto the asset object, so RGB assets no longer collapse to 0 after a
  detail balance refresh.

## [1.0.0-beta.22] - 2026-06-29

### Fixed
- **Destination classifier missed several real Spark address HRPs.** The Spark
  matcher only covered `spark`/`sparkrt`/`sprt`/`spt`, so testnet (`sparkt1`),
  local/signet (`sparkl1`), and the legacy `spl1` forms fell through to
  `UNKNOWN` — a misclassification that breaks Spark routing for those networks.
  The set is now `spark`/`sparkt`/`sparkrt`/`sparkl`/`spl`/`sprt`, matching the
  `@buildonspark/spark-sdk` address encoder. `sp1` remains excluded on purpose:
  it is the BIP352 Silent Payments HRP, and matching it as Spark would misroute
  funds. Added coverage for every HRP plus a Silent-Payments fail-closed test.

## [1.0.0-beta.21] - 2026-06-27

### Fixed
- **RgbCore: received RGB assets showed a 0 balance.** `rgbAssetBalance`/
  `rgbNiaAsset` collapsed the balance with `spendable ?? settled`, which returns
  0 when `spendable` is present-but-zero — exactly the case for a just-received
  asset (it has a real `settled`/`future` balance but isn't spendable yet). Now
  the owned total uses `future || settled || spendable` (skipping zeros),
  `available` = spendable, `pending` = incoming.

## [1.0.0-beta.20] - 2026-06-27

### Fixed
- **RgbLibWasmAdapter: serialize all wasm calls.** rgb-lib-wasm is
  single-threaded and not reentrant — when a second op started while an async one
  (refresh/sync/send/receive) was mid-flight (e.g. opening an asset detail that
  fires balance + transfers + transactions at once), its thread-locals corrupted
  and it panicked ("Lazy instance has previously been poisoned" → `RuntimeError:
  unreachable`), after which every call traps. The wallet handle is now wrapped in
  a queue so calls never overlap; all wallet methods are async and awaited.

## [1.0.0-beta.19] - 2026-06-26

### Fixed
- **RgbLibWasmAdapter: scope the IndexedDB store by rgb-lib network.** rgb-lib
  panics (`RuntimeError: unreachable`) when a wallet store created under one
  `BitcoinNetwork` is reopened under another — e.g. after the beta.18 Signet →
  SignetCustom change. The `dataDir` now derives from the rgb-lib network
  (`rgb-l1-signetcustom`, `rgb-l1-regtest`, …) instead of the host network
  label, so each network gets its own store and the same network stays
  persistent. Addresses are derivation-identical, so on-chain funds re-appear
  after a sync.

## [1.0.0-beta.18] - 2026-06-26

### Fixed
- **RgbLibWasmAdapter: map signet → `SignetCustom` (Mutinynet).** KaleidoSwap's
  signet is the custom signet (Mutinynet); its recipient IDs are network-tagged
  `SignetCustom` and won't validate against a standard `Signet` wallet (RLN
  rejected sends with "recipient ID is for a different network"). `toRgbNetwork`
  now maps `signet` (and the `signetcustom`/`customsignet`/`mutinynet` aliases)
  to rgb-lib's `SignetCustom`.

## [1.0.0-beta.17] - 2026-06-26

### Fixed
- **`RgbLibWasmAdapter.getReceiveAddress` returned an empty BTC address.** A
  truthy `"BTC"` asset id was treated as RGB (blinded invoice) → empty
  `BTC_ADDRESS` / "bitcoin:" QR. Only `rgb:…` ids now produce a blinded invoice;
  `"BTC"`/empty return the on-chain `getAddress()`.
- **RGB receive "could not serialize message".** The raw rgb-lib-wasm receive
  result carried `BigInt`/wasm-bound values that break chrome structured-clone.
  `receiveRgb` now returns a plain object with `invoice`/`recipient_id` and
  `Number`-coerced `expirationTimestamp`/`batchTransferIdx` (witness + blinded).

## [1.0.0-beta.16] - 2026-06-26

### Fixed
- **`RgbLibWasmAdapter` RGB receive** — the blinded/witness receive built an
  invalid `Assignment` ("invalid type expected enum Assignment"): it passed a
  `BigInt` (rgb-lib-wasm wants a plain number) and `null` for no-amount (the enum
  needs the unit string `"Any"`). Receive now sends `{ Fungible: <number> }` or
  `"Any"`, and honors the `witness` flag (`witnessReceive` vs `blindReceive`) +
  the host-supplied `{ type, value }` assignment from `createRgbInvoice`.

## [1.0.0-beta.15] - 2026-06-26

### Added
- **Lean `./adapters/wdk/wasm-rgb` subpath export.** Exposes only
  `RgbLibWasmAdapter` + `registerWdkModule`/`hasWdkModule`, with no static
  reference to the other WDK adapters or `createWdkRegistry`. The full
  `./adapters/wdk` barrel statically re-exports every adapter, transitively
  pulling heavy/native deps (`lwk_wasm`, `sodium-native`,
  `@utexo/wdk-wallet-rgb`, `@arkade-os/wdk`) that a browser / MV3 service-worker
  host can't resolve. Importing from this lean entry lets such a host bundle
  just the wasm RGB-L1 backing (+ the injected `@utexo/rgb-lib-wasm`).

## [1.0.0-beta.14] - 2026-06-25

### Added
- **`RgbLibWasmAdapter` — node-less RGB-L1 via `@utexo/rgb-lib-wasm`.** A
  browser/WASM backing for the `RGB_L1` protocol, sibling to the native
  `RgbLibWdkAdapter`. Wraps the wasm-bindgen (web-target) `WasmWallet`
  (IndexedDB-persisted) onto the same `IProtocolAdapter` contract, reusing
  `RgbCore` so asset/balance shape cannot drift from the native/RLN backings.
  Unlike the native `@utexo/wdk-wallet-rgb` (filesystem `dataDir` + Node/Bare
  runtime), this loads in a browser / MV3 service worker — using only
  fetch/crypto/WebAssembly + IndexedDB — making self-custodial RGB-L1 possible
  without an rgb-lightning-node. Runtime-agnostic: the host injects an
  already-wasm-initialized module via
  `registerWdkModule('@utexo/rgb-lib-wasm', …)`; the adapter never touches
  fetch/URLs. Implements the begin→`signPsbt`→end flow for
  `sendAsset`/`sendBtcOnchain`/`createRgbUtxos`, `blindReceive` for RGB
  invoices; Lightning operations report `NOT_SUPPORTED`.
- `createWdkRegistry` gains `rgbL1Backing: 'native' | 'wasm'` (default
  `'native'`, preserving existing behavior) to choose the RGB_L1 backing.

## [1.0.0-beta.13] - 2026-06-23

### Security
- **Destination classifier hardened to fail closed.** Matchers are now strict and
  anchored: arbitrary text (e.g. `Hello`, `VToken`, `not-an-address`) no longer
  misclassifies as a Liquid/BTC destination. Ambiguous legacy base58 Liquid
  prefixes were dropped, and `LIQUID` was removed from on-chain BTC candidate
  lists (it cannot settle a Bitcoin L1 address).
- **Router `direct`/`best` verified against the capability manifest.** A route is
  only marked directly payable when the protocol actually supports the
  destination's surface; `best` is always a genuinely-direct route or `null`.
- **`executeProtocolOperation` gated by per-adapter allowlists.** Caller-supplied
  operation strings can no longer reach arbitrary account methods or prototype
  members (`constructor`, `__proto__`, …).
- **Money coercion guards.** Swap amount fields fail closed on non-finite values
  or magnitudes past `Number.MAX_SAFE_INTEGER`; parsed receive amounts reject
  `NaN`/negative/non-finite.
- Pinned `optionalDependencies` (`@arkade-os/sdk`, `@buildonspark/spark-sdk`,
  `@flashnet/sdk`) from floating `"*"` to caret ranges.

### Added
- **Multi-rail unified send routing** — `CrossProtocolRouter.resolveUnifiedSend(uri,
  { preference })` parses a BIP21/BIP321 URI carrying several rails at once
  (BOLT12 offer, BOLT11, Spark/Arkade/Liquid addresses, RGB invoice, on-chain),
  matches each to the connected protocols that can settle it, and ranks them by a
  user `RoutePreference` (per-asset layer ranking) falling back to a Lightning-first
  default (`DEFAULT_RAIL_ORDER`). `.best` is the lite-mode auto-route; advanced mode
  gets the full ranked list. A plain (non-`bitcoin:`) string falls back to
  single-rail `resolveSend`. BOLT12 offers (`lno1…`) are now classified. BIP353
  (₿user@domain) is deferred — resolve it to a BIP321 URI in the host first.
- **RGB-L1 protocol** — a new `RGB_L1` protocol type and `RgbLibWdkAdapter`
  backed by local rgb-lib (`@utexo/wdk-wallet-rgb`): on-chain BTC + RGB assets,
  no Lightning/channels/swaps. Described once in the capability manifest; the
  router, unified receive, and lite aggregation pick it up with no other changes.
  Opt-in (not in `createWdkRegistry`'s default set; install `@utexo/wdk-wallet-rgb`
  separately). The node-backed `RGB` (RGB-LN) path is unchanged.
- `receiveMethodsOf(params)` — enumerate the payment methods present in a unified
  receive URI so consumers can surface a choice instead of auto-paying one.
- Test safety net for the pure core (destination classifier, disclosure, bolt11,
  unified receive, router, RGB translation, swap amount guards, escape hatches).
- CI now runs the test suite (Node 20 & 22) and a production-dependency audit.
- `SECURITY.md`, `CONTRIBUTING.md`, and `examples/minimal-adapter`.

### Changed
- **Renamed the node-backed `RGB` protocol to `RGB_LN`** — the RGB rail is now
  always qualified: `RGB_LN` (RGB over an rgb-lightning-node, with Lightning +
  swaps) and `RGB_L1` (on-chain RGB via rgb-lib). There is no bare `RGB`
  `ProtocolType` anymore. Both the native `RgbAdapter` and the WDK `RlnWdkAdapter`
  now report `protocolName: 'RGB_LN'`; capability/operations manifest keys, the
  destination classifier candidates, and `createWdkRegistry` were updated to match.
- Introduced `BaseWdkAdapter` — the five WDK adapters (Spark, Liquid, RGB/RLN,
  RGB-L1, Arkade) now share connection lifecycle (`isConnected`/`disconnect`),
  the connected-guard, `supportsSwaps`, `version`, and the allowlisted escape
  hatch, removing ~170 lines of duplicated boilerplate. Native adapters untouched.
- Extracted shared, transport-agnostic RGB translation helpers into
  `adapters/wdk/RgbCore.ts` (one source of truth for RGB asset/balance/status
  mapping; reused by the node-backed adapter and future RGB-L1 adapter).
- `KaleidoswapSwap` now uses thin typed response shapes so a renamed/missing
  money field is a compile error rather than a silent `NaN`; the executed `price`
  is carried through `executeSwap` (previously dropped to `0`).
- `ProtocolManager.findAsset` runs connected adapters in parallel with a
  per-protocol timeout; `withTimeout` clears its timer on settle.

## [1.0.0-beta.12]
- Renamed the package to `@kaleidorg/wallet-engine` (from
  `@kaleidorg/wallet-protocols`).

## [1.0.0-beta.11]
- Ported rate-extension's `ProtocolManager` hardening.

## [1.0.0-beta.10]
- Emit Node-ESM-valid relative import specifiers in the build.

## [1.0.0-beta.9] and earlier
- Adapter-free main barrel with opt-in sub-path exports; `kaleido-sdk` as an
  optional peer; real platform-port seam + injectable logger; contract superset
  and `RgbConfig` reconciliation. See git history for details.
