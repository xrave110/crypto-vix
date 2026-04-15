import React, { useCallback, useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Transaction, PublicKey } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { BN, buildProgram, COLLATERAL_MINT, marketPdas } from "../lib/anchor";
import { fetchPositions, type PositionRow } from "../lib/bets";
import { humanizeAnchorError, explorerTxUrl } from "../lib/errors";

export default function Portfolio() {
  const { connection } = useConnection();
  const wallet = useWallet();
  const [positions, setPositions] = useState<PositionRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    if (!wallet.publicKey) return;
    setLoading(true);
    fetchPositions(wallet.publicKey.toBase58())
      .then((ps) => { setPositions(ps); setErr(null); })
      .catch((e) => setErr(String(e.message ?? e)))
      .finally(() => setLoading(false));
  }, [wallet.publicKey]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);

  if (!wallet.connected) {
    return (
      <div style={{ padding: 48, textAlign: "center" }}>
        <div style={{ marginBottom: 16, color: "#8b8fa3" }}>Connect to see your bets.</div>
        <WalletMultiButton />
      </div>
    );
  }

  if (loading && positions.length === 0) return <Pad>Loading positions…</Pad>;
  if (err) return <Pad>Error: {err}</Pad>;
  if (positions.length === 0) return <Pad>No active bets. Head to Markets to place one.</Pad>;

  return (
    <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12 }}>
      {positions.map((p) => <PositionCard key={p.market.marketId} p={p} onRefresh={load} />)}
    </div>
  );
}

function PositionCard({ p, onRefresh }: { p: PositionRow; onRefresh: () => void }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const [status, setStatus] = useState<string | null>(null);
  const [sig, setSig] = useState<string | null>(null);

  const market = p.market;
  const strike = market.strikeBps / 100;

  const hasYes = p.yesBalance > 0;
  const hasNo = p.noBalance > 0;
  const userWonYes = market.settled && market.winningSide === 0 && hasYes;
  const userWonNo = market.settled && market.winningSide === 1 && hasNo;
  const userWon = userWonYes || userWonNo;
  const userLost = market.settled && market.winningSide !== 2 && !userWon && (hasYes || hasNo);
  const voided = market.settled && market.winningSide === 2;

  const redeemable = userWon || voided;

  const redeem = useCallback(async (side: "yes" | "no") => {
    if (!wallet.publicKey || !wallet.signTransaction) return;
    const amount = side === "yes" ? p.yesBalance : p.noBalance;
    if (amount <= 0) return;
    try {
      setStatus("Preparing redeem…");
      const program = buildProgram(connection, wallet as any);
      const { market: marketPda, yesMint, noMint, vault } = marketPdas(market.marketId);
      const burnMint = side === "yes" ? yesMint : noMint;
      const sideAta = getAssociatedTokenAddressSync(burnMint, wallet.publicKey);
      const usdcAta = getAssociatedTokenAddressSync(COLLATERAL_MINT, wallet.publicKey);

      const ix = await program.methods
        .redeem(new BN(market.marketId), new BN(amount))
        .accounts({
          market: marketPda,
          vault,
          burnMint,
          userTokenAccount: sideAta,
          userCollateralAccount: usdcAta,
          user: wallet.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as never)
        .instruction();

      const tx = new Transaction();
      tx.add(createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, usdcAta, wallet.publicKey, COLLATERAL_MINT));
      tx.add(ix);
      const { blockhash } = await connection.getLatestBlockhash();
      tx.recentBlockhash = blockhash;
      tx.feePayer = wallet.publicKey;

      setStatus("Awaiting signature…");
      const signed = await wallet.signTransaction(tx);
      setStatus("Sending…");
      const s = await connection.sendRawTransaction(signed.serialize());
      await connection.confirmTransaction(s, "confirmed");
      setSig(s);
      setStatus("Redeemed");
      onRefresh();
    } catch (e: unknown) {
      setStatus(humanizeAnchorError(e));
    }
  }, [wallet, connection, market, p.yesBalance, p.noBalance, onRefresh]);

  const stateLabel = userWon ? "WON" : userLost ? "LOST" : voided ? "VOIDED" : p.state;
  const stateColor = userWon ? "#10b981" : userLost ? "#ef4444" : voided ? "#f59e0b" : "#8b8fa3";

  return (
    <div style={{ background: "#0f1220", border: "1px solid #1a1d2e", borderRadius: 12, padding: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
        <div>
          <div style={{ fontSize: 13, color: "#8b8fa3" }}>Market #{market.marketId}</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>Strike {strike.toFixed(2)}</div>
        </div>
        <div style={{ color: stateColor, fontSize: 13, fontWeight: 500 }}>{stateLabel}</div>
      </div>
      <div style={{ display: "flex", gap: 20, fontSize: 13, color: "#8b8fa3", marginBottom: 12 }}>
        {hasYes && <div>YES: {(p.yesBalance / 1e6).toFixed(2)}</div>}
        {hasNo && <div>NO: {(p.noBalance / 1e6).toFixed(2)}</div>}
      </div>
      {redeemable && hasYes && (userWonYes || voided) && (
        <button onClick={() => redeem("yes")} style={redeemBtn}>Redeem YES</button>
      )}
      {redeemable && hasNo && (userWonNo || voided) && (
        <button onClick={() => redeem("no")} style={redeemBtn}>Redeem NO</button>
      )}
      {status && <div style={{ marginTop: 8, fontSize: 12 }}>{status}</div>}
      {sig && (
        <a href={explorerTxUrl(sig)} target="_blank" rel="noreferrer" style={{ display: "block", marginTop: 4, fontSize: 12, color: "#06b6d4" }}>
          View on Solscan ↗
        </a>
      )}
    </div>
  );
}

const redeemBtn: React.CSSProperties = {
  padding: "8px 16px", background: "#10b981", color: "#050710",
  border: "none", borderRadius: 6, fontWeight: 600, cursor: "pointer", marginRight: 8,
};

function Pad({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 48, color: "#8b8fa3", textAlign: "center" }}>{children}</div>;
}
