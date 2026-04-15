import React, { useState, useEffect, useCallback } from "react";
import {
  fetchDashboard, fetchPvixHistory, fetchWeightedHistory,
  type DashboardData, type PvixHistoryPoint, type WeightedHistoryPoint, type AssetMarket,
} from "./api.js";

const POLL_MS = 10_000;

const SOURCE_COLORS: Record<string, string> = {
  hyperliquid: "#a78bfa",
  aster: "#f59e0b",
  pacifica: "#06b6d4",
};

function formatPrice(p: number): string {
  if (p >= 1000) return p.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  if (p >= 1) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 0.001) return p.toFixed(4);
  return p.toFixed(8);
}
function formatVolume(v: number): string {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}
function regimeColor(regime: string): string {
  switch (regime) {
    case "low": return "#10b981";
    case "moderate": return "#06b6d4";
    case "elevated": return "#f59e0b";
    case "high": return "#ef4444";
    case "extreme": return "#991b1b";
    default: return "#8b8fa3";
  }
}
function pvixColor(v: number): string {
  if (v < 25) return "#10b981";
  if (v < 45) return "#06b6d4";
  if (v < 65) return "#f59e0b";
  if (v < 80) return "#ef4444";
  return "#991b1b";
}
function formatTime(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}
function formatDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function formatDateTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

function PvixGauge({ value, regime }: { value: number; regime: string }) {
  const angleDeg = 180 - (Math.min(value, 100) / 100) * 180;
  const angleRad = angleDeg * Math.PI / 180;
  const color = regimeColor(regime);
  return (
    <div style={{ textAlign: "center", padding: "16px 0" }}>
      <svg viewBox="0 0 200 120" style={{ width: 200 }}>
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="#242840" strokeWidth="12" strokeLinecap="round" />
        <path d="M20 100 A80 80 0 0 1 65 30" fill="none" stroke="#10b981" strokeWidth="12" strokeLinecap="round" />
        <path d="M65 30 A80 80 0 0 1 100 20.4" fill="none" stroke="#06b6d4" strokeWidth="12" strokeLinecap="round" />
        <path d="M100 20.4 A80 80 0 0 1 135 30" fill="none" stroke="#f59e0b" strokeWidth="12" strokeLinecap="round" />
        <path d="M135 30 A80 80 0 0 1 165 60" fill="none" stroke="#ef4444" strokeWidth="12" strokeLinecap="round" />
        <path d="M165 60 A80 80 0 0 1 180 100" fill="none" stroke="#991b1b" strokeWidth="12" strokeLinecap="round" />
        <line x1="100" y1="100"
          x2={100 + 60 * Math.cos(angleRad)} y2={100 - 60 * Math.sin(angleRad)}
          stroke="#e4e7f1" strokeWidth="2.5" strokeLinecap="round"
          style={{ transition: "all 0.8s ease" }} />
        <circle cx="100" cy="100" r="5" fill="#e4e7f1" />
      </svg>
      <div style={{ fontSize: 36, fontWeight: 600, color, marginTop: -8 }}>{value.toFixed(1)}</div>
      <div style={{ display: "inline-block", padding: "3px 14px", borderRadius: 12, fontSize: 12, fontWeight: 600,
        background: color + "22", color, textTransform: "uppercase", letterSpacing: 1, marginTop: 4 }}>
        {regime}
      </div>
    </div>
  );
}

function TimeSeriesChart({ data, timestamps, label, color, formatVal }: {
  data: number[]; timestamps: number[]; label: string; color: string;
  formatVal: (v: number) => string;
}) {
  if (data.length < 2) return <div style={{ color: "#8b8fa3", fontSize: 12, padding: 20, textAlign: "center" }}>Not enough data points yet</div>;
  const padLeft = 65, padRight = 10, padTop = 10, padBottom = 32;
  const W = 500, H = 120;
  const chartW = W - padLeft - padRight, chartH = H - padTop - padBottom;
  const rawMin = Math.min(...data), rawMax = Math.max(...data);
  const range = rawMax - rawMin || rawMax * 0.1 || 1;
  const min = rawMin - range * 0.1, max = rawMax + range * 0.1;
  const toX = (i: number) => padLeft + (i / (data.length - 1)) * chartW;
  const toY = (v: number) => padTop + chartH - ((v - min) / (max - min)) * chartH;
  const pts = data.map((v, i) => `${toX(i)},${toY(v)}`).join(" ");
  const last = data[data.length - 1];
  const yTicks = [0, 1, 2, 3, 4].map((i) => min + (max - min) / 4 * i);
  const xLabelCount = Math.min(5, timestamps.length);
  const spanHours = (timestamps[timestamps.length - 1] - timestamps[0]) / 3600;
  const xLabels = Array.from({ length: xLabelCount }, (_, j) => {
    const idx = Math.round((j / (xLabelCount - 1)) * (timestamps.length - 1));
    return { i: idx, label: spanHours > 48 ? formatDate(timestamps[idx]) : formatTime(timestamps[idx]) };
  });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block" }}>
      {yTicks.map((v, i) => (
        <g key={i}>
          <line x1={padLeft} y1={toY(v)} x2={W - padRight} y2={toY(v)} stroke="#242840" strokeWidth="0.5" />
          <text x={padLeft - 6} y={toY(v) + 3} textAnchor="end" fontSize="8" fill="#8b8fa3">{formatVal(v)}</text>
        </g>
      ))}
      <text x="10" y={padTop + chartH / 2} textAnchor="middle" fontSize="8" fill="#5a5e73"
        transform={`rotate(-90, 10, ${padTop + chartH / 2})`}>{label}</text>
      {xLabels.map(({ i, label: l }) => <text key={i} x={toX(i)} y={H - 4} textAnchor="middle" fontSize="9" fill="#8b8fa3">{l}</text>)}
      <text x={padLeft + chartW / 2} y={H + 1} textAnchor="middle" fontSize="8" fill="#5a5e73">Time</text>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx={toX(data.length - 1)} cy={toY(last)} r="3" fill={color} />
      <text x={toX(data.length - 1) - 4} y={toY(last) - 6} textAnchor="end" fontSize="10" fontWeight="600" fill={color}>{formatVal(last)}</text>
    </svg>
  );
}

function FactorBar({ value, label, weight }: { value: number; label: string; weight: string }) {
  const pct = Math.min(value, 100);
  const color = pct < 30 ? "#10b981" : pct < 60 ? "#f59e0b" : "#ef4444";
  return (
    <div style={{ flex: 1, minWidth: 100 }}>
      <div style={{ fontSize: 10, color: "#8b8fa3", marginBottom: 3 }}>{label} ({weight})</div>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <div style={{ flex: 1, height: 6, borderRadius: 3, background: "#242840", overflow: "hidden" }}>
          <div style={{ width: `${pct}%`, height: "100%", borderRadius: 3, background: color, transition: "width 0.6s ease" }} />
        </div>
        <span style={{ fontSize: 11, color: "#8b8fa3", minWidth: 22, textAlign: "right" }}>{Math.round(value)}</span>
      </div>
    </div>
  );
}

function WeightedCard({ title, value, subtitle, color }: { title: string; value: string; subtitle: string; color: string }) {
  return (
    <div style={{ background: "#1a1d2e", borderRadius: 10, padding: "14px 16px", flex: 1, minWidth: 180 }}>
      <div style={{ fontSize: 10, color: "#8b8fa3", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 22, fontWeight: 600, color, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      <div style={{ fontSize: 10, color: "#5a5e73", marginTop: 4 }}>{subtitle}</div>
    </div>
  );
}

// --- Per-source OI bar in the table ---
function SourceStack({ market }: { market: AssetMarket }) {
  if (market.sources.length === 0) return null;
  const total = market.openInterestUsd;
  return (
    <div style={{ display: "flex", gap: 2, alignItems: "center" }}>
      {market.sources.map((s) => {
        const pct = total > 0 ? (s.openInterestUsd / total) * 100 : 0;
        return (
          <div key={s.source} title={`${s.source}: ${formatVolume(s.openInterestUsd)} OI (${pct.toFixed(1)}%)`}
            style={{
              width: Math.max(8, pct * 0.8), height: 10, borderRadius: 2,
              background: SOURCE_COLORS[s.source] ?? "#666", cursor: "help",
            }} />
        );
      })}
    </div>
  );
}

// --- Source legend ---
function SourceLegend({ sources }: { sources: string[] }) {
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", fontSize: 11, color: "#8b8fa3" }}>
      <span>Sources:</span>
      {sources.map((s) => (
        <span key={s} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ width: 10, height: 10, borderRadius: 2, background: SOURCE_COLORS[s] ?? "#666" }} />
          <span style={{ textTransform: "capitalize" }}>{s}</span>
        </span>
      ))}
    </div>
  );
}

// --- Main App ---
export default function App() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [history, setHistory] = useState<PvixHistoryPoint[]>([]);
  const [weightedHistory, setWeightedHistory] = useState<WeightedHistoryPoint[]>([]);
  const [expandedAsset, setExpandedAsset] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, h, w] = await Promise.all([fetchDashboard(), fetchPvixHistory(7), fetchWeightedHistory(7)]);
      setData(d);
      setHistory(h);
      setWeightedHistory(w);
      setLastUpdate(new Date());
      setError(null);
    } catch (err: any) {
      setError(err.message ?? "Failed to fetch data");
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (error && !data) {
    return (
      <div style={{ padding: 40, textAlign: "center" }}>
        <h2 style={{ color: "#ef4444", marginBottom: 8 }}>Connection Error</h2>
        <p style={{ color: "#8b8fa3" }}>{error}</p>
        <p style={{ color: "#8b8fa3", marginTop: 8, fontSize: 13 }}>
          Start the API: <code style={{ color: "#e4e7f1" }}>npm run api</code>, then collect data: <code style={{ color: "#e4e7f1" }}>npm run collect -- --once</code>
        </p>
      </div>
    );
  }

  if (!data) return <div style={{ padding: 40, textAlign: "center", color: "#8b8fa3" }}>Loading pVIX data...</div>;

  const { pvix, markets } = data;
  const sortedMarkets = [...markets].sort((a, b) => b.openInterestUsd - a.openInterestUsd);
  const factorMap = new Map((pvix?.factors ?? []).map((f) => [f.asset, f]));

  // OI-weighted aggregates
  const totalOi = markets.reduce((s, m) => s + m.openInterestUsd, 0);
  const totalPerpVol = markets.reduce((s, m) => s + m.perpVolume24h, 0);
  const totalSpotVol = markets.reduce((s, m) => s + m.spotVolume24h, 0);
  const weightedAvgPrice = totalOi > 0
    ? markets.reduce((s, m) => s + m.spotPrice * (m.openInterestUsd / totalOi), 0) : 0;
  const weightedAvgPerpVol = totalOi > 0
    ? markets.reduce((s, m) => s + m.perpVolume24h * (m.openInterestUsd / totalOi), 0) : 0;

  const sourcesActive = Array.from(new Set(markets.flatMap((m) => m.sources.map((s) => s.source))));

  return (
    <div>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20, flexWrap: "wrap" }}>
        <h1 style={{ fontSize: 20, fontWeight: 600 }}>pVIX Dashboard</h1>
        <span style={{ fontSize: 11, color: "#8b8fa3", background: "#1a1d2e", padding: "3px 10px", borderRadius: 10 }}>
          {sourcesActive.length} perp sources · {markets.length} assets
        </span>
        <SourceLegend sources={sourcesActive} />
        {lastUpdate && <span style={{ marginLeft: "auto", fontSize: 11, color: "#8b8fa3" }}>Updated {lastUpdate.toLocaleTimeString()}</span>}
        {error && <span style={{ fontSize: 11, color: "#f59e0b" }}>Reconnecting...</span>}
      </div>

      {/* Weighted cards */}
      <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <WeightedCard title="OI-Weighted Avg Price" value={`$${formatPrice(weightedAvgPrice)}`}
          subtitle="Weighted by total OI across sources" color="#e4e7f1" />
        <WeightedCard title="OI-Weighted Avg Perp Vol (24h)" value={formatVolume(weightedAvgPerpVol)}
          subtitle={`Total perp volume: ${formatVolume(totalPerpVol)}`} color="#06b6d4" />
        <WeightedCard title="Total Spot Volume (24h)" value={formatVolume(totalSpotVol)}
          subtitle="From CoinGecko, across 5 assets" color="#a78bfa" />
        <WeightedCard title="Total Open Interest" value={formatVolume(totalOi)}
          subtitle={`Across ${sourcesActive.length} perp DEX sources`} color="#f59e0b" />
      </div>

      {/* Historical charts */}
      {weightedHistory.length >= 2 && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 20 }}>
          <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 16 }}>
            <div style={{ fontSize: 11, color: "#8b8fa3", marginBottom: 8 }}>
              OI-Weighted Avg Price — {weightedHistory.length} points
            </div>
            <TimeSeriesChart data={weightedHistory.map((w) => w.weightedPrice)} timestamps={weightedHistory.map((w) => w.timestamp)}
              label="Price (USD)" color="#e4e7f1" formatVal={(v) => `$${formatPrice(v)}`} />
          </div>
          <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 16 }}>
            <div style={{ fontSize: 11, color: "#8b8fa3", marginBottom: 8 }}>
              OI-Weighted Avg Perp Volume — {weightedHistory.length} points
            </div>
            <TimeSeriesChart data={weightedHistory.map((w) => w.weightedVolume)} timestamps={weightedHistory.map((w) => w.timestamp)}
              label="Volume (USD)" color="#06b6d4" formatVal={formatVolume} />
          </div>
        </div>
      )}

      {/* Gauge + history */}
      <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 16, marginBottom: 20 }}>
        <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 12, position: "relative" }}>
          {pvix && pvix.factors.some((f) => f.warmup === 1) && (
            <div style={{ position: "absolute", top: 8, right: 8, fontSize: 9,
              background: "#f59e0b22", color: "#f59e0b", padding: "2px 6px", borderRadius: 4, fontWeight: 600 }}>
              WARMUP
            </div>
          )}
          {pvix ? (
            <>
              <PvixGauge value={pvix.compositeSmoothed} regime={pvix.regime} />
              <div style={{ textAlign: "center", fontSize: 10, color: "#5a5e73", marginTop: -8 }}>
                raw: <span style={{ color: "#8b8fa3" }}>{pvix.composite.toFixed(1)}</span> · smoothed (EMA α=0.3)
              </div>
            </>
          ) : (
            <div style={{ textAlign: "center", padding: "40px 0", color: "#8b8fa3", fontSize: 13 }}>
              Waiting for pVIX computation...
              <div style={{ fontSize: 11, marginTop: 8 }}>Run the collector first</div>
            </div>
          )}
        </div>
        <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 16 }}>
          <div style={{ fontSize: 11, color: "#8b8fa3", marginBottom: 8 }}>
            pVIX History (7 days) — {history.length} points
            {pvix && <span style={{ float: "right" }}>Last computed: {formatDateTime(pvix.timestamp)}</span>}
          </div>
          <TimeSeriesChart data={history.map((h) => h.compositeSmoothed)} timestamps={history.map((h) => h.timestamp)}
            label="pVIX (smoothed)" color={pvix ? regimeColor(pvix.regime) : "#06b6d4"} formatVal={(v) => v.toFixed(1)} />
        </div>
      </div>

      {/* Market table */}
      <div style={{ background: "#1a1d2e", borderRadius: 12, overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #2a2e45" }}>
              {["#", "Asset", "Price", "24h %", "Spot Vol", "Perp Vol", "Total OI", "OI by Source", "Funding", "pVIX", "F1·F2·F3·F5·F6"].map((h) => (
                <th key={h} style={{
                  padding: "10px 8px", fontSize: 11, fontWeight: 500, color: "#8b8fa3",
                  textAlign: h === "#" || h === "Asset" ? "left" : h === "Factors" || h === "OI by Source" ? "center" : "right",
                }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedMarkets.map((m, i) => {
              const factor = factorMap.get(m.asset);
              const isExpanded = expandedAsset === m.asset;
              const changeColor = m.change24h >= 0 ? "#10b981" : "#ef4444";
              const fundColor = m.oiWeightedFunding >= 0 ? "#10b981" : "#ef4444";
              const mpvix = factor?.pvix ?? 0;
              const pColor = pvixColor(mpvix);

              return (
                <React.Fragment key={m.asset}>
                  <tr onClick={() => setExpandedAsset(isExpanded ? null : m.asset)}
                    style={{ cursor: "pointer", borderBottom: isExpanded ? "none" : "1px solid #1a1d2e" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "#242840")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                    <td style={{ padding: "10px 8px", fontSize: 12, color: "#8b8fa3" }}>{i + 1}</td>
                    <td style={{ padding: "10px 8px", fontSize: 13, fontWeight: 600 }}>{m.asset}</td>
                    <td style={{ padding: "10px 8px", fontSize: 13, fontWeight: 500, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>${formatPrice(m.spotPrice)}</td>
                    <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: changeColor, fontWeight: 500 }}>
                      {m.change24h >= 0 ? "+" : ""}{m.change24h.toFixed(1)}%
                    </td>
                    <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: "#8b8fa3" }}>{formatVolume(m.spotVolume24h)}</td>
                    <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: "#8b8fa3" }}>{formatVolume(m.perpVolume24h)}</td>
                    <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: "#8b8fa3" }}>{formatVolume(m.openInterestUsd)}</td>
                    <td style={{ padding: "10px 8px", textAlign: "center" }}><SourceStack market={m} /></td>
                    <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: fundColor }}>
                      {m.oiWeightedFunding >= 0 ? "+" : ""}{m.oiWeightedFunding.toFixed(1)}%
                    </td>
                    <td style={{ padding: "10px 8px", fontSize: 14, fontWeight: 600, textAlign: "right", color: pColor }}>{mpvix.toFixed(1)}</td>
                    <td style={{ padding: "10px 4px", textAlign: "center" }}>
                      {factor && (
                        <div style={{ display: "flex", gap: 2, justifyContent: "center" }}>
                          {[factor.f1Funding, factor.f2OiAccel, factor.f3Basis, factor.f5RealizedVol, factor.f6Volume].map((v, j) => (
                            <div key={j} style={{
                              width: 18, height: 18, borderRadius: 3,
                              background: v < 30 ? "#10b98122" : v < 60 ? "#f59e0b22" : "#ef444422",
                              display: "flex", alignItems: "center", justifyContent: "center",
                            }}>
                              <span style={{ fontSize: 8, fontWeight: 600, color: v < 30 ? "#10b981" : v < 60 ? "#f59e0b" : "#ef4444" }}>
                                {Math.round(v)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                  {isExpanded && (
                    <tr>
                      <td colSpan={11} style={{ padding: "8px 20px 16px 40px", borderBottom: "1px solid #2a2e45", background: "#151827" }}>
                        {factor && (
                          <div style={{ marginBottom: 12 }}>
                            <div style={{ fontSize: 10, color: "#8b8fa3", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>
                              pVIX Factors — Asset: {m.asset}, OI weight: {(factor.oiWeight * 100).toFixed(1)}%
                            </div>
                            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                              <FactorBar value={factor.f1Funding} label="Funding" weight="30%" />
                              <FactorBar value={factor.f2OiAccel} label="OI Accel" weight="25%" />
                              <FactorBar value={factor.f3Basis} label="Basis" weight="25%" />
                              <FactorBar value={factor.f5RealizedVol} label="Realized Vol" weight="10%" />
                              <FactorBar value={factor.f6Volume} label="Volume z-score" weight="10%" />
                            </div>
                          </div>
                        )}
                        <div style={{ fontSize: 10, color: "#8b8fa3", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>
                          Per-Source Breakdown ({m.sources.length} sources)
                        </div>
                        <table style={{ width: "100%", fontSize: 12, borderCollapse: "collapse" }}>
                          <thead>
                            <tr style={{ color: "#8b8fa3" }}>
                              <th style={{ textAlign: "left", padding: "4px 8px" }}>Source</th>
                              <th style={{ textAlign: "right", padding: "4px 8px" }}>Oracle Price</th>
                              <th style={{ textAlign: "right", padding: "4px 8px" }}>Mark Price</th>
                              <th style={{ textAlign: "right", padding: "4px 8px" }}>Funding (ann.)</th>
                              <th style={{ textAlign: "right", padding: "4px 8px" }}>OI</th>
                              <th style={{ textAlign: "right", padding: "4px 8px" }}>Volume 24h</th>
                            </tr>
                          </thead>
                          <tbody>
                            {m.sources.map((s) => (
                              <tr key={s.source}>
                                <td style={{ padding: "4px 8px", display: "flex", alignItems: "center", gap: 6 }}>
                                  <span style={{ width: 8, height: 8, borderRadius: 2, background: SOURCE_COLORS[s.source] ?? "#666" }} />
                                  <span style={{ textTransform: "capitalize" }}>{s.source}</span>
                                </td>
                                <td style={{ textAlign: "right", padding: "4px 8px", fontVariantNumeric: "tabular-nums" }}>${formatPrice(s.oraclePrice)}</td>
                                <td style={{ textAlign: "right", padding: "4px 8px", fontVariantNumeric: "tabular-nums" }}>${formatPrice(s.markPrice)}</td>
                                <td style={{ textAlign: "right", padding: "4px 8px", color: s.fundingRate >= 0 ? "#10b981" : "#ef4444" }}>
                                  {s.fundingRate >= 0 ? "+" : ""}{s.fundingRate.toFixed(1)}%
                                </td>
                                <td style={{ textAlign: "right", padding: "4px 8px", color: "#8b8fa3" }}>{formatVolume(s.openInterestUsd)}</td>
                                <td style={{ textAlign: "right", padding: "4px 8px", color: "#8b8fa3" }}>{formatVolume(s.volume24hUsd)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div style={{ marginTop: 16, fontSize: 11, color: "#8b8fa3", lineHeight: 1.6 }}>
        <b>Sources:</b> Hyperliquid (own L1 CLOB), Aster (BNB Chain / multi-chain), Pacifica (Solana).
        <b> Formula:</b> pVIX = 0.30×F1(funding) + 0.25×F2(OI accel) + 0.25×F3(basis) + 0.10×F5(realized vol) + 0.10×F6(volume z-score)
        — F4 (liquidation) decommissioned (no public liq feed). EMA(α=0.3) smoothed.
        OI-weighted across {markets.length} assets aggregated from {sourcesActive.length} perp DEXes.
        Spot prices from CoinGecko. Data in SQLite, refreshes every 10s.
      </div>
    </div>
  );
}

