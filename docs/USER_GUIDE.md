# pVIX — User Guide

A walkthrough of the live dashboard at <https://vix-pi.vercel.app/>, based on real screenshots of the deployed app.

## Before you start

- **Wallet:** a Solana wallet extension (Phantom, Solflare, Backpack) set to **Devnet**.
- **Devnet SOL:** a small amount (≈0.05 SOL) for transaction fees. Get it from `solana airdrop 2 --url devnet` or <https://faucet.solana.com/>.
- **Devnet USDC:** the betting collateral, mint `Ew5hVtMEFnSZVshEeCFUBagi1afuNz43LcnkvVxAfDYL`. **You don't need to source this yourself** — the app has a built-in faucet on the Markets page that hands out 1 USDC per wallet per hour (see section 2).

Everything below works without a wallet in read-only mode; connecting is only required to place bets, claim from the faucet, or view your portfolio.

---

## 1 — Dashboard (landing page)

URL: <https://vix-pi.vercel.app/>

![Dashboard](screenshots/01-dashboard.png)

**What you're looking at, top to bottom:**

1. **Navigation bar** — `Dashboard · Markets · Portfolio` tabs on the left, `Select Wallet` button on the right.
2. **Header KPIs (four cards):**
   - **24h Notional Volume** — aggregated perp volume across Hyperliquid + Aster + Pacifica for the tracked assets.
   - **Avg abs funding rate** — average absolute funding across sources; high = leverage stress.
   - **Total OI** — summed open interest in USD.
   - **Avg basis** — average perp-vs-spot spread in basis points.
3. **Volume-weighted Price / pVIX chart (left)** — shows the composite price trajectory of the basket against pVIX.
4. **OI-Weighted Avg Basis chart (right)** — basis divergence over time, one of the fear factors.
5. **pVIX Gauge (bottom-left dial)** — the headline number. The color band and "ELEVATED / LOW / HIGH / EXTREME" label tells you the current fear regime at a glance.
6. **pVIX History (bottom-center line chart)** — the index over time so you can see where "now" sits relative to recent days.
7. **Per-Asset Table (bottom):** rows for **BTC / ETH / SOL / BNB / XRP** with price, OI, OI-share bars, funding, and mini volume bars. Gives you the breakdown behind the composite.

**How to use it:**
- Glance at the gauge → read the current regime.
- Cross-check the history chart → is pVIX spiking or mean-reverting?
- Inspect the per-asset table → is fear broad-based, or driven by one asset?

---

## 2 — Markets (list of tradeable binary-options markets)

URL: <https://vix-pi.vercel.app/markets>

![Markets list](screenshots/02-markets.png)

### Devnet USDC faucet (top of the page)

Above the market cards there's a **Devnet faucet** strip that hands out 1 USDC per wallet per hour. It's a real on-chain instruction (`claim_faucet`) against a program-owned vault — no off-chain drip, no centralized dispenser.

**How to use it:**

1. Connect a wallet (**Select Wallet** top-right).
2. The strip shows: `1.00 USDC per claim · vault <X> USDC · <N> claims by you`.
3. Click **Claim 1 USDC** → sign the transaction in your wallet.
4. Within a few seconds the tx confirms and 1 USDC lands in your wallet's ATA.
5. The button switches to `Next claim in 59m 58s` — the cooldown clock runs locally and refreshes when it hits zero.

**Mechanics:**

- Each wallet gets a per-claim PDA (`seeds = ["claim", <your_pubkey>]`) tracking `last_claim` and `claim_count`.
- Claims within the 1-hour cooldown are rejected on-chain with `FaucetCooldownActive`.
- If the vault runs dry (no more USDC), the button shows **Vault empty** — the program rejects with `FaucetEmpty` until an admin tops it up.
- The USDC you receive is the exact same mint the markets accept (`Ew5hVtMEFnSZ…`), so you can go straight from claiming to betting.

**Typical first-time flow:** open <https://vix-pi.vercel.app/markets> → connect wallet → airdrop ~0.05 devnet SOL for fees → click **Claim 1 USDC** → open any market → bet it.

### Market cards

Each card represents one on-chain binary-options market on a pVIX strike.

**Fields on the card:**
- **Market #…** — on-chain market id (click the card to open details).
- **45.00 / strike pVIX** — the strike. "Will pVIX be above 45 at expiry?"
- **live** — market is still open for betting.
- **YES 53%** — current market-implied probability of YES winning (derived from pool shares).
- **Expires 29d 15h** — time remaining until settlement.
- **Pool $234.00** — total USDC in the market vault.
- **Fee 0.50%** — protocol fee skimmed from the winning pool at settlement.

Click any card to open its detail page.

---

## 3 — Market detail (where you place a bet)

URL: `/markets/:id` — e.g. <https://vix-pi.vercel.app/markets/1776244582>

![Market detail](screenshots/04-market-detail.png)

**Left column — market stats:**
- **Strike** (big number, top) — the pVIX level you're betting above/below.
- **YES supply / NO supply** — total YES and NO tokens minted so far (each backed 1:1 by USDC).
- **Total pool** — USDC in the vault.
- **Implied YES probability** — `YES_supply / (YES_supply + NO_supply)`, i.e. the crowd's current odds.
- **Pays on YES win / NO win** — payout multiplier if your side wins (after fee). `1.88×` means 1 USDC on YES returns 1.88 USDC if YES settles in the money.
- **Fee** — settlement fee taken from the winning pool.
- **Expiry** — the exact settlement timestamp.

**Right column — bet panel:**
- Without a wallet: shows `Connect a wallet to place a bet` + `Select Wallet` button.
- With a wallet connected: shows the YES/NO toggle, amount input, and confirm button.

**How to place a bet:**
1. Click **Select Wallet** (top-right) and choose your wallet.
2. Approve the connection.
3. Decide your side:
   - **YES** — you think pVIX will be **above** the strike at expiry.
   - **NO** — you think pVIX will be **at or below** the strike at expiry.
4. Enter the USDC amount. You receive 1 YES (or 1 NO) token per 1 USDC deposited.
5. Confirm the transaction in your wallet.
6. Your new position appears under **Portfolio**.

**Economics reminder:**
- Before expiry, implied probability = crowd consensus. As more USDC flows to one side, the multiplier for the opposite side goes up — contrarian bets pay more.
- At expiry, the on-chain oracle reading determines the winner. Winners redeem their tokens for a pro-rata share of the pool minus fee. Ties void the market and refund 1:1.

---

## 4 — Portfolio (your positions)

URL: <https://vix-pi.vercel.app/portfolio>

![Portfolio empty](screenshots/03-portfolio.png)

Without a wallet connected, this page shows a prompt to **Select Wallet**.

**Once connected** (not pictured here), the portfolio lists:
- Every market you hold YES or NO tokens in
- Your token balance per side
- Current implied P&L based on live pool state
- A **Redeem** button for any settled market where your side won
- A **Refund** button for voided/tied markets

**Redeeming after a win:**
1. Wait until the market has expired **and** been settled (settlement is permissionless — anyone, including the protocol keeper, can trigger it).
2. Open **Portfolio**.
3. Find the settled market, confirm your side won.
4. Click **Redeem** → sign the transaction → USDC lands in your wallet.

Formula: `payout = your_tokens × pool_after_fee / winning_supply`.

---

## Typical user flow end-to-end

1. **Dashboard** — check the gauge. Is pVIX at 47 (elevated)? Do you think it's going higher?
2. **Markets** — find a market with a strike close to your view. Strike 45, 29 days left, YES is 53%.
3. **Market detail** — you think YES will win (pVIX stays elevated). 1 USDC on YES pays 1.88 USDC.
4. **Connect wallet** → enter 20 USDC on YES → sign.
5. **Portfolio** — confirm 20 YES tokens in your position.
6. **Wait** for expiry + settlement.
7. **Redeem** if you won. Enjoy the payout or roll it into the next month's market.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Select Wallet` does nothing | Make sure a Solana wallet extension is installed and unlocked. |
| Wallet connects but all balances are 0 | Switch your wallet network to **Devnet**. |
| "Insufficient funds" when placing a bet | You need devnet USDC + a small amount of devnet SOL for gas. Airdrop SOL, then use the **Devnet faucet** button on the Markets page to claim 1 USDC. |
| Faucet button shows `Next claim in …` | You already claimed within the last hour. Wait for the countdown or use a second wallet. |
| Faucet button shows `Vault empty` | The faucet vault needs to be re-funded by the admin. The vault holds a finite balance; claims drain it 1 USDC at a time. |
| Transaction fails with `TooSoonToUpdate` | That's the oracle rate-limit (55-min cooldown); it's harmless and doesn't affect betting. |
| Portfolio empty after confirming a bet | Give it ~10 seconds — the API polls on an interval. Refresh if needed. |
| Market shows `live` past its expiry | Settlement is permissionless but not instant — it triggers once any transaction (keeper or otherwise) calls `settle_market`. Your position is safe. |

---

## Real on-chain examples (devnet)

These are real `place_bet` transactions executed against Market #1776244582 (strike 45 pVIX, expiry 2026-05-15). Open them in an explorer to see the actual USDC → vault transfer and YES/NO token mint in action:

| When (UTC)          | Bettor           | Size     | Tx                                                                                                                                                                                                                 |
| ------------------- | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-04-15 15:25:01 | `DhCAaTtz…HiieY` | 2 USDC   | [2Qm3VRpk…RmKUsQ](https://solscan.io/tx/2Qm3VRpk7SF1hcqB5fAaDDLC8zYqKEzzA2Ak7evYLg5nSw5g83eMxwPapGmd8Fb2jPgPges1TTgaY6jKtkRmKUsQ?cluster=devnet)   |
| 2026-04-15 16:25:36 | `DhCAaTtz…HiieY` | 10 USDC  | [3G3DYG2C…fuCAvTN](https://solscan.io/tx/3G3DYG2CJ4yZGfPoCfnG8uwfeRNaS8M7WZg1W5bxzwKGUpZJdCLueoynxrVWT333UmDqs4hjh2vsEV612fuCAvTN?cluster=devnet) |
| 2026-04-15 17:18:13 | `DhCAaTtz…HiieY` | 2 USDC   | [36s1xPqT…r3YnAB5](https://solscan.io/tx/36s1xPqTkikLpfyyUjxjZZGFEtu3KGeTZwwgj8VtRkbh8kc4nYvgUsd5q8RDTsmWECvMZ6Q9KNhK7Y2XBr3YnAB5?cluster=devnet) |

**What each tx demonstrates:**

- Program invoked: `926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz` (pVIX program)
- Instruction: `PlaceBet`
- Token transfers: USDC leaves the bettor's ATA and lands in the market vault (`5mVGk5EWsnzr…`); the program mints an equal amount of YES (or NO) SPL tokens into the bettor's ATA — 1:1 collateral backing.
- Compute: ~11,000 CU per bet — a tiny fraction of the 200k tx budget, meaning cheap fees and fast confirmation.
- ATA creation is idempotent, so new users who've never held YES/NO tokens pay only ATA rent on their first bet.

Use these as a reference: if you place a bet yourself, your tx will look structurally identical on Solscan.

---

## Reference

- **Live app:** <https://vix-pi.vercel.app/>
- **Devnet program id:** `926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz`
- **Devnet USDC mint (used by markets + faucet):** `Ew5hVtMEFnSZVshEeCFUBagi1afuNz43LcnkvVxAfDYL` (custom test-USDC, 6 decimals)
- **Faucet:** 1 USDC per wallet per hour, dispensed by the program via the `claim_faucet` instruction.
- **Explorer:** <https://explorer.solana.com/address/926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz?cluster=devnet>
- **Product overview:** [PRODUCT_OVERVIEW.md](PRODUCT_OVERVIEW.md)
