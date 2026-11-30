# Interactive RGB swap: cross-wallet test on signet

A page that plays the market between the wallet engine (running in the page) and
the UniSat extension, through UniSat's seven "pure P2P" steps, in both directions:

- **A**: KaleidoSwap sells, UniSat buys. The page builds UniSat's draft from its
  coins, as rgbp2p.trade does.
- **B**: UniSat sells, KaleidoSwap buys. The wallet engine builds the draft.

Public signet only. The test wallet's mnemonic is kept in this browser's
`localStorage`; don't put real funds on it.

## Setup

1. Build rgb-lib-wasm with the swap calls (branch `ks/feat/p2p-swaps` of
   `kaleidoswap/rgb-lib-wasm`) for the web and copy the package here:

   ```bash
   cd bindings/wasm && wasm-pack build --release --target web --out-dir pkg
   ```

   then copy `bindings/wasm/pkg/` to `examples/p2p-swap-signet/pkg/`.
2. `npx vite examples/p2p-swap-signet` from the repo root, and open
   http://localhost:5199 in the Chrome profile that has UniSat (1.8.4 or later,
   RGB enabled).

## Run

1. **Connect / create** the KaleidoSwap wallet, send it signet BTC (its address
   is shown), **Refresh**, then **Create RGB UTXOs** and **Issue NIA** (this fills
   the asset ID).
2. **Connect** UniSat (it switches to signet) and fund its address with signet BTC.
3. For B, UniSat needs the asset: **Send asset from KaleidoSwap to UniSat**, and
   wait until it settles in UniSat.
4. Set amount and price, then run **A** or **B**. Each step is logged. UniSat
   opens its own approval screens; the KaleidoSwap side has none here (the
   extension adds them).

What each run proves: our wallet's transfer is accepted by UniSat's validation
and transfer server; UniSat's checks pass on our coloured PSBT and on our draft;
the commitment format and the PSBT hash agree both ways; the swap TX confirms and
both wallets settle.
