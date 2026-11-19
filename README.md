# Kakya Trade — Token Launchpad & DeFi Suite on Ink Chain

**Kakya Trade** is a pump.fun-style token launchpad and DeFi suite on
[Ink Chain](https://inkonchain.com) (OP Stack L2 by Kraken, gas token ETH).
Anyone can launch a token for **0.0015 ETH**, trade it on a bonding curve,
swap it, earn **0.03% of every trade** as its creator, and earn referral
rewards. No team allocation, no minting after launch.

Live site (GitHub Pages, free): **https://habib54y.github.io/ink-launchpad/**
Developer: **Novel Promi** — X [@novelp99](https://x.com/novelp99) —
[khannovel37@gmail.com](mailto:khannovel37@gmail.com)

## What is built

### Contracts (`src/`, Foundry + OpenZeppelin v5)
| File | What it does |
|---|---|
| `LaunchToken.sol` | ERC-20, fixed supply 1,000,000,000 (18 decimals), minted once to the Launchpad at launch. No mint/burn after. |
| `Launchpad.sol` | Bonding curve + factory + swap + vault + referrals + rewards. `createToken` (0.0015 ETH fee), `buy` / `buyWithBalance`, `sell` / `sellToBalance`, `swapTokenForToken`, `deposit` / `withdraw`, `setReferrer`, `claimFees`, `getPrice`, `getTokenInfo`, `getProfile`, `pointsOf`. Creator fee 0.03% (3 bps) on every buy/sell/swap leg; referrer gets 20% of the launch fee and 20% of the creator fee (creator keeps 80%). Points: launch +100, trade +10, referral launch +25, referral trade +5. ReentrancyGuard everywhere; fees fall back to a claimable balance so a rejecting recipient never bricks a trade; launch fee capped at 0.01 ETH (owner-settable). |
| `Perps.sol` | Simplified isolated-margin ETH perps: long/short, up to 5x leverage, 5% maintenance margin, 1% liquidation reward, open interest capped by the liquidity pool. **Local testing only — see the oracle note below.** |
| `Oracle.sol` | `IPriceOracle` + `MockOracle` (testing only) + `ChainlinkOracleAdapter` (staleness-checked; deploy only with a verified feed address). |

### Frontend (`site/`, static — no build step)
Single-page app, ethers v6 via CDN, mobile-first, neon green/black.
Tabs: **Launchpad** (create + trade), **Swap**, **Trade** (perps),
**Rewards**, **Referrals**, **Profile**, **Contact**.
Works read-only without a wallet; trading needs MetaMask on Ink mainnet
(57073) or Ink Sepolia (763373). All URLs relative — works on GitHub Pages
and on a custom domain later. Contract addresses come from
`site/deployments.json`. Local testing: open the site with
`?network=anvil` while a local node runs on port 8545.

Branding uses the supplied artwork (`site/assets/`): header logo, favicon,
hero image.

### Deploy scripts (`deploy/`)
`./deploy/deploy.sh <anvil|ink-sepolia|ink>` — deploys from `.env`
(`PRIVATE_KEY`, optional `FEE_RECIPIENT`), writes
`deployments/<network>.json`, merges addresses into
`site/deployments.json`, best-effort Blockscout verification. **Ink mainnet
refuses to deploy unless `ALLOW_MAINNET=1` is set.** Perps (with the mock
oracle) is deployed **only on Anvil**.

### End-to-end check (`e2e-anvil.sh`)
Runs the full flow against a local Anvil node with `cast`: create, buy,
sell, swap, vault, referral splits, points, perps open/close/liquidate.

## Verified results (2026-11-19, local Anvil, fresh chain)

- `forge build` clean (lint warnings only); `forge test`: **45 tests passed,
  0 failed** (30 Launchpad + 15 Perps).
- `e2e-anvil.sh`: **all 21 checks passed**. Highlights:
  - Launchpad `0x5FbDB2315678afecb367f032d93F642f64180aa3`,
    Perps `0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0`,
    MockOracle `0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512`.
  - Token KAK `0xa16E02E87b7454126E5E10d957A927A7F5B5d2be` (creator
    `0x7099…79C8`); fee recipient got exactly 0.0015 ETH; supply exactly
    1,000,000,000.
  - Buy 0.1 ETH → 3,321,265,768,703,423,956,900,953 wei tokens; price
    30,000,000,000 → 30,200,273,133 wei/token; creator fee **exactly
    0.03% = 30,000,000,000,000 wei**.
  - Sell half → price fell to 30,099,886,716; creator fee
    +15,020,443,442,317 wei; trader points 20 (2 trades).
  - Swap KAK→MEM: MEM balance 1,663,395,173,075,793,548,649,025 →
    2,491,831,306,682,307,939,906,302 wei.
  - Vault: deposit 0.5 ETH → withdraw 0.2 → balance 0.3 ETH.
  - Referral: referrer got 20% of launch fee (0.0003 ETH), platform 80%
    (0.0012 ETH); referral count 1.
  - Perps: long 0.5 ETH collateral, $1,000 size at mock $3,000 → price
    +20% → PnL +$200 → close paid +0.5555 ETH (net of gas). Price crash
    to $1,200 → position liquidatable → liquidation closed it.
- Frontend (Playwright, mobile viewport, `?network=anvil`): **0 console
  errors, 0 failed requests**; the 3 real tokens (KAK, MEM, REF) render
  with price and market cap; hero/logo render.

## How to run it locally

```bash
cp .env.example .env          # Anvil test key only — NEVER a real key
anvil --port 8545             # local node (separate terminal)
./deploy/deploy.sh anvil      # deploys Launchpad + Perps (mock oracle)
./e2e-anvil.sh                # full on-chain verification (21 checks)
python3 -m http.server 8080 --directory site
# open http://127.0.0.1:8080/?network=anvil
```

## Deploying to Ink Sepolia / Ink mainnet

```bash
# .env: PRIVATE_KEY=<your funded wallet key>, FEE_RECIPIENT=<your wallet>
./deploy/deploy.sh ink-sepolia
ALLOW_MAINNET=1 ./deploy/deploy.sh ink   # mainnet only with the guard set
```

## What the site owner must provide for mainnet

1. **A funded wallet** — its private key goes in `.env` as `PRIVATE_KEY`
   (never commit it); its address should be `FEE_RECIPIENT` so the 0.0015
   ETH launch fees go to the owner.
2. **FormSubmit one-time activation** — the contact form POSTs to
   FormSubmit; the owner must click the confirmation link FormSubmit emails
   to khannovel37@gmail.com once, or the form stays inactive (the mailto
   fallback always works).
3. **Twitter developer app keys** — X login is UI + PKCE scaffolding only
   (`site/twitter.js`); it needs the owner's Twitter app client ID and a
   backend token-exchange endpoint to actually work.
4. **A verified oracle before perps go live** — see below.

## Perps: what is safe and what is not

**Perps mechanics are proven locally (mock oracle) but are NOT safe to ship
on mainnet as-is.** Pyth does not support Ink (their docs list Ink / Ink
Sepolia as no longer supported; the old contract address is dead), and no
verified Chainlink ETH/USD feed address for Ink could be found (Chainlink
does operate on Ink — its Flags registry lists it — but the feed address
could not be verified). Deploying perps with an unverified or mock oracle
would let anyone move the price and drain the pool. **Do not deploy Perps
to Ink mainnet until a verified Chainlink ETH/USD feed address (or another
trustworthy oracle) exists.** The deploy script enforces this: perps is
Anvil-only. The Trade tab shows the same warning and disables perps on Ink
networks.

## Scaffolding-only (not real functionality)

- **Twitter connect** — UI + OAuth PKCE flow only; needs the owner's
  Twitter developer app keys + a backend token exchange.
- **Email in profile** — stored in the browser's localStorage only; no
  verification email is sent (that needs a backend).

## Security notes

- No function can drain user funds or mint tokens after launch.
- The launch fee is capped at 0.01 ETH; the fee recipient is owner-settable.
- Fees are pushed with a pull fallback (`pendingFees` + `claimFees()`), so a
  creator/recipient that rejects ETH never bricks a trade.
- `.env` (private keys) is git-ignored. The key in `.env.example` is the
  public Anvil test key — test funds only, never use it on mainnet.
