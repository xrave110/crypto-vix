import React, { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Transaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  getAccount,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { BN, buildProgram, COLLATERAL_MINT, marketPdas, SIDE_HIGHER } from "../lib/anchor";
import { fetchMarket, computeOdds, fmtCountdown, regimeFromBps, type OnchainMarket } from "../lib/bets";
import { humanizeAnchorError, explorerTxUrl } from "../lib/errors";

export default function MarketDetail() {
  const { id = "" } = useParams();
  const [market, setMarket] = useState<OnchainMarket | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetchMarket(id)
        .then((m) => !cancelled && setMarket(m))
        .catch((e) => !cancelled && setErr(String(e.message ?? e)));
    load();
    const t = setInterval(load, 30_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [id]);

  if (err) return <Pad>Error: {err}</Pad>;
  if (!market) return <Pad>Loading market…</Pad>;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 360px", gap: 24, padding: 24 }}>
      <div>
        <MarketHeader m={market} />
        <MarketStats m={market} />
      </div>
      <BetPanel market={market} />
    </div>
  );
}

function MarketHeader({ m }: { m: OnchainMarket }) {
  const strike = m.strikeBps / 100;
  const regime = regimeFromBps(m.strikeBps);
  const tradingClose = m.expiry - 60 * 60;
  const closed = Date.now() / 1000 >= tradingClose;
  return (
    <div style={{ background: "#0f1220", border: "1px solid #1a1d2e", borderRadius: 12, padding: 24, marginBottom: 16 }}>
      <div style={{ fontSize: 13, color: "#8b8fa3", marginBottom: 4 }}>Market #{m.marketId}</div>
      <div style={{ fontSize: 48, fontWeight: 600, color: regime.color }}>{strike.toFixed(2)}</div>
      <div style={{ color: "#8b8fa3", marginBottom: 16 }}>strike pVIX (closes in {fmtCountdown(tradingClose)})</div>
      {m.settled ? (
        <div style={{ padding: 12, background: "#1a1d2e", borderRadius: 8 }}>
          Settled: {m.winningSide === 2 ? "VOID (refund 1:1)" : m.winningSide === 0 ? "HIGHER wins" : "LOWER wins"}
          {" · "}settlement pVIX {(m.settlementPvix / 100).toFixed(2)}
        </div>
      ) : closed ? (
        <div style={{ padding: 12, background: "#1a1d2e", borderRadius: 8 }}>Trading closed. Awaiting settlement.</div>
      ) : null}
    </div>
  );
}

function MarketStats({ m }: { m: OnchainMarket }) {
  const { impliedYes, yesMultiplier, noMultiplier } = computeOdds(m);
  const row = (k: string, v: string) => (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #1a1d2e" }}>
      <span style={{ color: "#8b8fa3" }}>{k}</span>
      <span>{v}</span>
    </div>
  );
  return (
    <div style={{ background: "#0f1220", border: "1px solid #1a1d2e", borderRadius: 12, padding: 24 }}>
      {row("YES supply", `${(m.yesSupply / 1e6).toFixed(2)} USDC`)}
      {row("NO supply", `${(m.noSupply / 1e6).toFixed(2)} USDC`)}
      {row("Total pool", `$${(m.totalCollateral / 1e6).toFixed(2)}`)}
      {row("Implied YES probability", impliedYes == null ? "—" : `${(impliedYes * 100).toFixed(1)}%`)}
      {row("Pays on YES win", yesMultiplier == null ? "—" : `${yesMultiplier.toFixed(2)}×`)}
      {row("Pays on NO win", noMultiplier == null ? "—" : `${noMultiplier.toFixed(2)}×`)}
      {row("Fee", `${(m.feeBps / 100).toFixed(2)}%`)}
      {row("Expiry", new Date(m.expiry * 1000).toLocaleString())}
    </div>
  );
}

function BetPanel({ market }: { market: OnchainMarket }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const [side, setSide] = useState<0 | 1>(SIDE_HIGHER as 0);
  const [amountUsdc, setAmountUsdc] = useState("10");
  const [status, setStatus] = useState<string | null>(null);
  const [lastSig, setLastSig] = useState<string | null>(null);
  const [usdcBalance, setUsdcBalance] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const tradingClose = market.expiry - 60 * 60;
  const closed = Date.now() / 1000 >= tradingClose || market.settled;

  useEffect(() => {
    if (!wallet.publicKey) { setUsdcBalance(null); return; }
    let cancelled = false;
    const load = async () => {
      try {
        const ata = getAssociatedTokenAddressSync(COLLATERAL_MINT, wallet.publicKey!);
        const acc = await getAccount(connection, ata);
        if (!cancelled) setUsdcBalance(Number(acc.amount));
      } catch {
        if (!cancelled) setUsdcBalance(0);
      }
    };
    load();
    const id = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [wallet.publicKey, connection, lastSig]);

  const amount = Math.floor(parseFloat(amountUsdc || "0") * 1e6);
  const extraYes = side === 0 ? amount : 0;
  const extraNo = side === 1 ? amount : 0;
  const before = computeOdds(market);
  const after = computeOdds(market, extraYes, extraNo);
  const beforeMult = side === 0 ? before.yesMultiplier : before.noMultiplier;
  const afterMult = side === 0 ? after.yesMultiplier : after.noMultiplier;

  const placeBet = useCallback(async () => {
    if (busy) return;
    if (!wallet.publicKey || !wallet.signTransaction) return;
    if (amount <= 0) { setStatus("Enter an amount > 0"); return; }
    if (closed) { setStatus("Market is closed"); return; }
    setBusy(true);
    try {
      setStatus("Preparing transaction…");
      const program = buildProgram(connection, wallet as any);
      const { market: marketPda, yesMint, noMint, vault } = marketPdas(market.marketId);
      const sideMint = side === 0 ? yesMint : noMint;

      const sideAta = getAssociatedTokenAddressSync(sideMint, wallet.publicKey);
      const usdcAta = getAssociatedTokenAddressSync(COLLATERAL_MINT, wallet.publicKey);

      const betIx = await program.methods
        .placeBet(new BN(market.marketId), side, new BN(amount))
        .accounts({
          market: marketPda,
          vault,
          mintToIssue: sideMint,
          userTokenAccount: sideAta,
          userCollateralAccount: usdcAta,
          user: wallet.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as never)
        .instruction();

      const tx = new Transaction();
      tx.add(createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, usdcAta, wallet.publicKey, COLLATERAL_MINT));
      tx.add(createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, sideAta, wallet.publicKey, sideMint));
      tx.add(betIx);

      const { blockhash } = await connection.getLatestBlockhash();
      tx.recentBlockhash = blockhash;
      tx.feePayer = wallet.publicKey;

      setStatus("Awaiting wallet signature…");
      const signed = await wallet.signTransaction(tx);
      setStatus("Sending transaction…");
      const sig = await connection.sendRawTransaction(signed.serialize(), {
        skipPreflight: false,
        maxRetries: 3,
      });
      setStatus("Confirming…");
      await connection.confirmTransaction(sig, "confirmed");
      setLastSig(sig);
      setStatus("Bet placed");
    } catch (e: unknown) {
      setStatus(humanizeAnchorError(e));
    } finally {
      setBusy(false);
    }
  }, [busy, wallet, connection, market, side, amount, closed]);

  if (!wallet.connected) {
    return (
      <div style={{ background: "#0f1220", border: "1px solid #1a1d2e", borderRadius: 12, padding: 24 }}>
        <div style={{ marginBottom: 16, color: "#8b8fa3" }}>Connect a wallet to place a bet.</div>
        <WalletMultiButton />
      </div>
    );
  }

  return (
    <div style={{ background: "#0f1220", border: "1px solid #1a1d2e", borderRadius: 12, padding: 24 }}>
      <div style={{
        display: "flex", justifyContent: "space-between", alignItems: "center",
        padding: "8px 12px", background: "#050710", border: "1px solid #1a1d2e",
        borderRadius: 8, marginBottom: 16, fontSize: 13,
      }}>
        <span style={{ color: "#8b8fa3" }}>Your USDC</span>
        <span style={{ fontWeight: 600 }}>
          {usdcBalance == null ? "…" : `${(usdcBalance / 1e6).toFixed(2)} USDC`}
        </span>
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <button
          onClick={() => setSide(0)}
          style={sideBtn(side === 0, "#10b981")}
          disabled={closed}
        >HIGHER</button>
        <button
          onClick={() => setSide(1)}
          style={sideBtn(side === 1, "#ef4444")}
          disabled={closed}
        >LOWER</button>
      </div>
      <label style={{ display: "block", fontSize: 12, color: "#8b8fa3", marginBottom: 4 }}>Amount (USDC)</label>
      <input
        value={amountUsdc}
        onChange={(e) => setAmountUsdc(e.target.value)}
        disabled={closed}
        style={{
          width: "100%", padding: "10px 12px", border: "1px solid #1a1d2e",
          background: "#050710", color: "#e6e8f0", borderRadius: 8, marginBottom: 16,
        }}
      />
      {parseFloat(amountUsdc) > 0 && parseFloat(amountUsdc) < 1 && (
        <div style={{ fontSize: 12, color: "#f59e0b", marginBottom: 8 }}>
          ⚠ Thin market — bets under $1 USDC have low liquidity.
        </div>
      )}
      <div style={{ fontSize: 13, color: "#8b8fa3", marginBottom: 16, lineHeight: 1.6 }}>
        <div>Current payout: {beforeMult == null ? "—" : `${beforeMult.toFixed(2)}×`}</div>
        <div>After your bet: {afterMult == null ? "—" : `${afterMult.toFixed(2)}×`}</div>
      </div>
      <button
        onClick={placeBet}
        disabled={closed || amount <= 0 || busy}
        style={{
          width: "100%", padding: 12, background: side === 0 ? "#10b981" : "#ef4444",
          color: "#050710", border: "none", borderRadius: 8, fontWeight: 600,
          cursor: closed || amount <= 0 || busy ? "not-allowed" : "pointer",
          opacity: closed || amount <= 0 || busy ? 0.4 : 1,
        }}
      >{busy ? "Processing…" : `Bet ${side === 0 ? "HIGHER" : "LOWER"} ${parseFloat(amountUsdc || "0").toFixed(2)} USDC`}</button>
      {status && <div style={{ marginTop: 12, fontSize: 13 }}>{status}</div>}
      {lastSig && (
        <a href={explorerTxUrl(lastSig)} target="_blank" rel="noreferrer" style={{ display: "block", marginTop: 8, fontSize: 12, color: "#06b6d4" }}>
          View on Solscan ↗
        </a>
      )}
    </div>
  );
}

const sideBtn = (active: boolean, color: string): React.CSSProperties => ({
  flex: 1, padding: "10px 0", background: active ? color : "transparent",
  color: active ? "#050710" : color, border: `1px solid ${color}`,
  borderRadius: 8, fontWeight: 600, cursor: "pointer",
});

function Pad({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 48, color: "#8b8fa3", textAlign: "center" }}>{children}</div>;
}
