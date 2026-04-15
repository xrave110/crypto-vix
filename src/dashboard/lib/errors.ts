const ERROR_COPY: Record<string, string> = {
  Unauthorized: "You don't have permission for this action.",
  TooSoonToUpdate: "Oracle was just updated — try again in a few minutes.",
  MathOverflow: "Math overflow — refresh and retry with a smaller amount.",
  WrongCollateralMint: "Collateral token mismatch.",
  TradingClosed: "Trading for this market has closed.",
  WrongSide: "Bet parameters mismatched — refresh and retry.",
  WrongVault: "Vault account mismatch.",
  MarketAlreadySettled: "This market is already settled — redeem instead.",
  MarketNotExpired: "This market hasn't expired yet.",
  MarketNotSettled: "This market needs to be settled first.",
  StaleOracle: "Oracle data too old for settlement — keeper will retry shortly.",
  WrongTreasury: "Treasury mismatch.",
  FeeTooHigh: "Requested fee exceeds the protocol cap.",
  AlreadyCaptured: "Settlement snapshot already captured.",
  TradingStillOpen: "Trading is still open — wait until trading close.",
  NotCaptured: "Settlement snapshot missing — keeper will handle this shortly.",
  VoidGraceNotElapsed: "Void grace period hasn't elapsed yet.",
  CaptureStillViable: "Oracle is still fresh — settle instead of void.",
};

export function humanizeAnchorError(e: unknown): string {
  if (!e) return "Unknown error.";
  const msg = String((e as any)?.message ?? e);
  if (/User rejected|WalletSignTransactionError|rejected the request/i.test(msg)) {
    return "Your wallet rejected the transaction.";
  }
  if (/insufficient.*lamport|insufficient funds for fee/i.test(msg)) {
    return "Not enough SOL for transaction fees.";
  }
  const code = (e as any)?.error?.errorCode?.code as string | undefined;
  if (code && ERROR_COPY[code]) return ERROR_COPY[code];
  for (const name of Object.keys(ERROR_COPY)) {
    if (msg.includes(name)) return ERROR_COPY[name];
  }
  if (/timeout|network/i.test(msg)) {
    return "Network is slow — your transaction may still confirm. Check the explorer.";
  }
  return "Something went wrong. Copy the error for support: " + msg.slice(0, 120);
}

export function explorerTxUrl(sig: string): string {
  const cluster = (import.meta.env.VITE_SOLANA_RPC_URL as string | undefined)?.includes("mainnet")
    ? ""
    : "?cluster=devnet";
  return `https://solscan.io/tx/${sig}${cluster}`;
}
