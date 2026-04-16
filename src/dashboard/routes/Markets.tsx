import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchMarkets, computeOdds, fmtCountdown, regimeFromBps, type OnchainMarket } from "../lib/bets";
import FaucetButton from "../components/FaucetButton";

export default function Markets() {
  const [markets, setMarkets] = useState<OnchainMarket[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetchMarkets()
        .then((m) => {
          if (!cancelled) { setMarkets(m); setErr(null); setLoading(false); }
        })
        .catch((e) => {
          if (!cancelled) { setErr(String(e.message ?? e)); setLoading(false); }
        });
    };
    load();
    const id = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  return (
    <div style={{ padding: 24 }}>
      <FaucetButton />
      {loading ? (
        <Pad>Loading markets…</Pad>
      ) : err ? (
        <Pad>Error: {err}</Pad>
      ) : markets.length === 0 ? (
        <Pad>No markets yet. The next market will be created at the monthly cadence.</Pad>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 16 }}>
          {markets.map((m) => <MarketCard key={m.marketId} m={m} />)}
        </div>
      )}
    </div>
  );
}

function MarketCard({ m }: { m: OnchainMarket }) {
  const { impliedYes } = computeOdds(m);
  const strike = m.strikeBps / 100;
  const regime = regimeFromBps(m.strikeBps);
  const status = m.settled ? (m.winningSide === 2 ? "void" : "settled") : Date.now() / 1000 > m.expiry ? "awaiting settle" : "live";
  return (
    <Link to={`/markets/${m.marketId}`} style={{ textDecoration: "none", color: "inherit" }}>
      <div style={{ background: "#0f1220", border: "1px solid #1a1d2e", borderRadius: 12, padding: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12 }}>
          <div style={{ fontSize: 13, color: "#8b8fa3" }}>Market #{m.marketId}</div>
          <div style={{ fontSize: 11, color: regime.color }}>{status}</div>
        </div>
        <div style={{ fontSize: 32, fontWeight: 600, color: regime.color }}>
          {strike.toFixed(2)}
        </div>
        <div style={{ fontSize: 12, color: "#8b8fa3", marginBottom: 16 }}>strike pVIX</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, fontSize: 13 }}>
          <div>
            <div style={{ color: "#8b8fa3" }}>YES</div>
            <div style={{ color: "#10b981", fontWeight: 500 }}>
              {impliedYes == null ? "—" : `${(impliedYes * 100).toFixed(0)}%`}
            </div>
          </div>
          <div>
            <div style={{ color: "#8b8fa3" }}>Expires</div>
            <div>{fmtCountdown(m.expiry)}</div>
          </div>
          <div>
            <div style={{ color: "#8b8fa3" }}>Pool</div>
            <div>${(m.totalCollateral / 1e6).toFixed(2)}</div>
          </div>
          <div>
            <div style={{ color: "#8b8fa3" }}>Fee</div>
            <div>{(m.feeBps / 100).toFixed(2)}%</div>
          </div>
        </div>
      </div>
    </Link>
  );
}

function Pad({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 48, color: "#8b8fa3", textAlign: "center" }}>{children}</div>;
}
