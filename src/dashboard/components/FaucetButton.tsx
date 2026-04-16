import React, { useCallback, useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { SystemProgram, Transaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { buildProgram, COLLATERAL_MINT } from "../lib/anchor";
import {
  claimRecordPda,
  faucetPda,
  faucetVaultPda,
  fetchFaucetClaimStatus,
  fetchFaucetState,
  fmtCountdownSec,
  type FaucetClaimStatus,
  type FaucetState,
} from "../lib/faucet";
import { explorerTxUrl, humanizeAnchorError } from "../lib/errors";

export default function FaucetButton() {
  const { connection } = useConnection();
  const wallet = useWallet();
  const [faucet, setFaucet] = useState<FaucetState | null>(null);
  const [status, setStatus] = useState<FaucetClaimStatus | null>(null);
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));
  const [msg, setMsg] = useState<string | null>(null);
  const [lastSig, setLastSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await fetchFaucetState();
      setFaucet(s);
      if (wallet.publicKey && s) {
        const c = await fetchFaucetClaimStatus(wallet.publicKey.toBase58());
        setStatus(c);
      } else {
        setStatus(null);
      }
    } catch (e: any) {
      setMsg(`Faucet unavailable: ${e.message ?? e}`);
    }
  }, [wallet.publicKey]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 60_000);
    return () => clearInterval(id);
  }, [refresh]);

  const claim = useCallback(async () => {
    if (!wallet.publicKey || !wallet.signTransaction || !faucet) return;
    setBusy(true);
    setMsg("Preparing claim…");
    try {
      const program = buildProgram(connection, wallet as any);
      const faucetAcc = faucetPda();
      const vault = faucetVaultPda();
      const claimRec = claimRecordPda(wallet.publicKey);
      const claimerAta = getAssociatedTokenAddressSync(COLLATERAL_MINT, wallet.publicKey);

      const claimIx = await program.methods
        .claimFaucet()
        .accounts({
          faucet: faucetAcc,
          faucetVault: vault,
          claimRecord: claimRec,
          claimerTokenAccount: claimerAta,
          claimer: wallet.publicKey,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
        } as never)
        .instruction();

      const tx = new Transaction();
      tx.add(
        createAssociatedTokenAccountIdempotentInstruction(
          wallet.publicKey,
          claimerAta,
          wallet.publicKey,
          COLLATERAL_MINT,
        ),
      );
      tx.add(claimIx);

      const { blockhash } = await connection.getLatestBlockhash();
      tx.recentBlockhash = blockhash;
      tx.feePayer = wallet.publicKey;

      setMsg("Awaiting wallet signature…");
      const signed = await wallet.signTransaction(tx);
      setMsg("Sending transaction…");
      const sig = await connection.sendRawTransaction(signed.serialize());
      setMsg("Confirming…");
      await connection.confirmTransaction(sig, "confirmed");
      setLastSig(sig);
      setMsg(`Claimed ${(faucet.dripAmount / 1e6).toFixed(2)} USDC`);
      refresh();
    } catch (e) {
      setMsg(humanizeAnchorError(e));
    } finally {
      setBusy(false);
    }
  }, [wallet, connection, faucet, refresh]);

  if (!faucet) {
    return (
      <div style={box()}>
        <span style={{ color: "#8b8fa3", fontSize: 13 }}>Faucet not initialized</span>
      </div>
    );
  }

  const drip = (faucet.dripAmount / 1e6).toFixed(2);
  const vaultBal = (faucet.vaultBalance / 1e6).toFixed(2);
  const empty = faucet.vaultBalance < faucet.dripAmount;

  if (!wallet.connected) {
    return (
      <div style={box()}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div>
            <div style={{ fontWeight: 600 }}>Devnet faucet</div>
            <div style={{ fontSize: 12, color: "#8b8fa3" }}>
              {drip} USDC · vault {vaultBal} USDC · {faucet.totalClaims} claims
            </div>
          </div>
          <div style={{ flex: 1 }} />
          <WalletMultiButton />
        </div>
      </div>
    );
  }

  const remaining = status ? status.nextClaimAt - now : 0;
  const ready = !status || status.ready || remaining <= 0;
  const disabled = busy || empty || !ready;

  return (
    <div style={box()}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontWeight: 600 }}>Devnet faucet</div>
          <div style={{ fontSize: 12, color: "#8b8fa3" }}>
            {drip} USDC per claim · vault {vaultBal} USDC
            {status && status.claimCount > 0
              ? ` · ${status.claimCount} claim${status.claimCount === 1 ? "" : "s"} by you`
              : ""}
          </div>
        </div>
        <div style={{ flex: 1 }} />
        <button
          onClick={claim}
          disabled={disabled}
          style={{
            padding: "10px 20px",
            background: empty ? "#444" : "#7b5cff",
            color: "#fff",
            border: "none",
            borderRadius: 8,
            fontWeight: 600,
            cursor: disabled ? "not-allowed" : "pointer",
            opacity: disabled ? 0.5 : 1,
          }}
        >
          {empty
            ? "Vault empty"
            : ready
              ? `Claim ${drip} USDC`
              : `Next claim in ${fmtCountdownSec(remaining)}`}
        </button>
      </div>
      {msg && (
        <div style={{ marginTop: 10, fontSize: 12, color: "#8b8fa3" }}>
          {msg}
          {lastSig && (
            <>
              {" — "}
              <a
                href={explorerTxUrl(lastSig)}
                target="_blank"
                rel="noreferrer"
                style={{ color: "#06b6d4" }}
              >
                view tx ↗
              </a>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function box(): React.CSSProperties {
  return {
    background: "#0f1220",
    border: "1px solid #1a1d2e",
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
  };
}
