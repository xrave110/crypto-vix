# Deployment log

## Devnet

**Program ID:** `926UrWpsTXN4pRxkvVh9x6MZ4EUpFrjoR6DBW4KjrEmz`
**Upgrade authority:** `2MJvnQSjXVJ8CeXExFkUp9oxiiMGKWWCdbfhFVKE7tsv`
**Collateral mint (OracleState.collateral_mint):** `Ew5hVtMEFnSZVshEeCFUBagi1afuNz43LcnkvVxAfDYL` (custom test-USDC, admin is mint authority — admin can mint freely)

### Upgrade history

| Date (UTC)          | Feature                                 | Deploy tx                                                                                                                                                | Explorer                                                                                                                                                                                                               |
| ------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-04-16          | Add `close_faucet` admin instruction    | `2MGa7a4b3RPcjHHvETV8KfyGeM8fdmGxXVwwzdmAKgk73fdt5BgsLPfw1Ppc1JnyE1kDsopCUiy7TNtMB8js87Xd` | [solscan](https://solscan.io/tx/2MGa7a4b3RPcjHHvETV8KfyGeM8fdmGxXVwwzdmAKgk73fdt5BgsLPfw1Ppc1JnyE1kDsopCUiy7TNtMB8js87Xd?cluster=devnet) |

### Stale vault instances

- **FaucetState** initialized before 2026-04-16 binds to wrong mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (Circle devnet USDC). **Must be closed via `close_faucet`** and re-initialized against `Ew5hVtMEFnSZVshEeCFUBagi1afuNz43LcnkvVxAfDYL`.

### Active markets

See `/api/bets/markets` or the live dashboard at <https://vix-pi.vercel.app/markets>.
