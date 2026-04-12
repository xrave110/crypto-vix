import { useState, useEffect, useCallback } from "react";
import { fetchDashboard, fetchPvixHistory, fetchWeightedHistory, type DashboardData, type PvixHistoryPoint, type WeightedHistoryPoint } from "./api.js";

const POLL_MS = 10_000;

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
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatDate(ts: number): string {
  const d = new Date(ts * 1000);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatDateTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

// --- Gauge component ---
function PvixGauge({ value, regime }: { value: number; regime: string }) {
  // Needle angle: 0 = left (180°), 100 = right (0°)
  // Map value 0-100 to angle 180°-0° (sweep from left to right)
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
        <line
          x1="100" y1="100"
          x2={100 + 60 * Math.cos(angleRad)}
          y2={100 - 60 * Math.sin(angleRad)}
          stroke="#e4e7f1" strokeWidth="2.5" strokeLinecap="round"
          style={{ transition: "all 0.8s ease" }}
        />
        <circle cx="100" cy="100" r="5" fill="#e4e7f1" />
      </svg>
      <div style={{ fontSize: 36, fontWeight: 600, color, marginTop: -8, transition: "color 0.5s" }}>
        {value.toFixed(1)}
      </div>
      <div style={{
        display: "inline-block", padding: "3px 14px", borderRadius: 12,
        fontSize: 12, fontWeight: 600, background: color + "22", color,
        textTransform: "uppercase", letterSpacing: 1, marginTop: 4,
      }}>
        {regime}
      </div>
    </div>
  );
}

// --- Chart with axes ---
function PvixChart({ data, timestamps }: { data: number[]; timestamps: number[] }) {
  if (data.length < 2) {
    return <div style={{ color: "#8b8fa3", fontSize: 12, padding: 20, textAlign: "center" }}>Not enough data points yet</div>;
  }

  const padLeft = 45;
  const padRight = 10;
  const padTop = 10;
  const padBottom = 32;
  const W = 500;
  const H = 130;
  const chartW = W - padLeft - padRight;
  const chartH = H - padTop - padBottom;

  const rawMin = Math.min(...data);
  const rawMax = Math.max(...data);
  const range = rawMax - rawMin || 10;
  const min = rawMin - range * 0.1;
  const max = rawMax + range * 0.1;

  const toX = (i: number) => padLeft + (i / (data.length - 1)) * chartW;
  const toY = (v: number) => padTop + chartH - ((v - min) / (max - min)) * chartH;

  const pts = data.map((v, i) => `${toX(i)},${toY(v)}`).join(" ");
  const last = data[data.length - 1];
  const color = pvixColor(last);

  // Y-axis ticks (5 ticks)
  const yTicks: number[] = [];
  const step = (max - min) / 4;
  for (let i = 0; i <= 4; i++) yTicks.push(min + step * i);

  // X-axis labels: pick ~5 evenly spaced timestamps
  const xLabelCount = Math.min(5, timestamps.length);
  const xLabels: { i: number; label: string }[] = [];
  for (let j = 0; j < xLabelCount; j++) {
    const idx = Math.round((j / (xLabelCount - 1)) * (timestamps.length - 1));
    const ts = timestamps[idx];
    // Show date if range > 1 day, else time
    const spanHours = (timestamps[timestamps.length - 1] - timestamps[0]) / 3600;
    xLabels.push({ i: idx, label: spanHours > 48 ? formatDate(ts) : formatTime(ts) });
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block" }}>
      {/* Grid lines + Y labels */}
      {yTicks.map((v, i) => (
        <g key={i}>
          <line x1={padLeft} y1={toY(v)} x2={W - padRight} y2={toY(v)} stroke="#242840" strokeWidth="0.5" />
          <text x={padLeft - 6} y={toY(v) + 3} textAnchor="end" fontSize="9" fill="#8b8fa3">{v.toFixed(1)}</text>
        </g>
      ))}

      {/* Y-axis label */}
      <text x="8" y={padTop + chartH / 2} textAnchor="middle" fontSize="8" fill="#8b8fa3"
        transform={`rotate(-90, 8, ${padTop + chartH / 2})`}>pVIX</text>

      {/* X labels */}
      {xLabels.map(({ i, label }) => (
        <text key={i} x={toX(i)} y={H - 4} textAnchor="middle" fontSize="9" fill="#8b8fa3">{label}</text>
      ))}

      {/* X-axis label */}
      <text x={padLeft + chartW / 2} y={H + 1} textAnchor="middle" fontSize="8" fill="#5a5e73">Time</text>

      {/* Line */}
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx={toX(data.length - 1)} cy={toY(last)} r="3" fill={color} />

      {/* Current value label */}
      <text x={toX(data.length - 1) - 4} y={toY(last) - 6} textAnchor="end" fontSize="10" fontWeight="600" fill={color}>
        {last.toFixed(1)}
      </text>
    </svg>
  );
}

// --- Generic time-series chart with axes ---
function TimeSeriesChart({ data, timestamps, label, color, formatVal }: {
  data: number[]; timestamps: number[]; label: string; color: string;
  formatVal: (v: number) => string;
}) {
  if (data.length < 2) {
    return <div style={{ color: "#8b8fa3", fontSize: 12, padding: 20, textAlign: "center" }}>Not enough data points yet</div>;
  }

  const padLeft = 65;
  const padRight = 10;
  const padTop = 10;
  const padBottom = 32;
  const W = 500;
  const H = 120;
  const chartW = W - padLeft - padRight;
  const chartH = H - padTop - padBottom;

  const rawMin = Math.min(...data);
  const rawMax = Math.max(...data);
  const range = rawMax - rawMin || rawMax * 0.1 || 1;
  const min = rawMin - range * 0.1;
  const max = rawMax + range * 0.1;

  const toX = (i: number) => padLeft + (i / (data.length - 1)) * chartW;
  const toY = (v: number) => padTop + chartH - ((v - min) / (max - min)) * chartH;

  const pts = data.map((v, i) => `${toX(i)},${toY(v)}`).join(" ");
  const last = data[data.length - 1];

  // Y-axis ticks
  const yTicks: number[] = [];
  const step = (max - min) / 4;
  for (let i = 0; i <= 4; i++) yTicks.push(min + step * i);

  // X-axis labels
  const xLabelCount = Math.min(5, timestamps.length);
  const xLabels: { i: number; label: string }[] = [];
  const spanHours = (timestamps[timestamps.length - 1] - timestamps[0]) / 3600;
  for (let j = 0; j < xLabelCount; j++) {
    const idx = Math.round((j / (xLabelCount - 1)) * (timestamps.length - 1));
    xLabels.push({ i: idx, label: spanHours > 48 ? formatDate(timestamps[idx]) : formatTime(timestamps[idx]) });
  }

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
      {xLabels.map(({ i, label: l }) => (
        <text key={i} x={toX(i)} y={H - 4} textAnchor="middle" fontSize="9" fill="#8b8fa3">{l}</text>
      ))}
      <text x={padLeft + chartW / 2} y={H + 1} textAnchor="middle" fontSize="8" fill="#5a5e73">Time</text>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx={toX(data.length - 1)} cy={toY(last)} r="3" fill={color} />
      <text x={toX(data.length - 1) - 4} y={toY(last) - 6} textAnchor="end" fontSize="10" fontWeight="600" fill={color}>
        {formatVal(last)}
      </text>
    </svg>
  );
}

// --- Factor bar ---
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

// --- Weighted average card ---
function WeightedCard({ title, value, subtitle, color }: { title: string; value: string; subtitle: string; color: string }) {
  return (
    <div style={{ background: "#1a1d2e", borderRadius: 10, padding: "14px 16px", flex: 1, minWidth: 180 }}>
      <div style={{ fontSize: 10, color: "#8b8fa3", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 22, fontWeight: 600, color, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      <div style={{ fontSize: 10, color: "#5a5e73", marginTop: 4 }}>{subtitle}</div>
    </div>
  );
}

// --- Main App ---
export default function App() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [history, setHistory] = useState<PvixHistoryPoint[]>([]);
  const [weightedHistory, setWeightedHistory] = useState<WeightedHistoryPoint[]>([]);
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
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
          Make sure the API server is running: <code style={{ color: "#e4e7f1" }}>npm run api</code>
        </p>
        <p style={{ color: "#8b8fa3", fontSize: 13 }}>
          And the collector has run at least once: <code style={{ color: "#e4e7f1" }}>npm run collect -- --demo --once</code>
        </p>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={{ padding: 40, textAlign: "center", color: "#8b8fa3" }}>
        Loading pVIX data...
      </div>
    );
  }

  const { pvix, markets } = data;
  const sortedMarkets = [...markets].sort((a, b) => b.volume24h - a.volume24h);

  // Build factor lookup from pvix.factors
  const factorMap = new Map((pvix?.factors ?? []).map((f) => [f.symbol, f]));

  // OI-weighted averages
  const totalOi = markets.reduce((s, m) => s + m.openInterestUsd, 0);
  const totalVol = markets.reduce((s, m) => s + m.volume24h, 0);
  const totalDriftVol = markets.reduce((s, m) => s + m.driftVolume24h, 0);
  const weightedAvgPrice = totalOi > 0
    ? markets.reduce((s, m) => s + m.spotPrice * (m.openInterestUsd / totalOi), 0)
    : 0;
  const weightedAvgVolume = totalOi > 0
    ? markets.reduce((s, m) => s + m.volume24h * (m.openInterestUsd / totalOi), 0)
    : 0;
  const weightedAvgDriftVol = totalOi > 0
    ? markets.reduce((s, m) => s + m.driftVolume24h * (m.openInterestUsd / totalOi), 0)
    : 0;

  return (
    <div>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20 }}>
        <h1 style={{ fontSize: 20, fontWeight: 600 }}>pVIX Dashboard</h1>
        <span style={{ fontSize: 11, color: "#8b8fa3", background: "#1a1d2e", padding: "3px 10px", borderRadius: 10 }}>
          Drift Protocol
        </span>
        {lastUpdate && (
          <span style={{ marginLeft: "auto", fontSize: 11, color: "#8b8fa3" }}>
            Updated {lastUpdate.toLocaleTimeString()}
          </span>
        )}
        {error && <span style={{ fontSize: 11, color: "#f59e0b" }}>Reconnecting...</span>}
      </div>

      {/* Weighted average cards row */}
      <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <WeightedCard
          title="OI-Weighted Avg Price"
          value={`$${formatPrice(weightedAvgPrice)}`}
          subtitle="Weighted by open interest across 16 markets"
          color="#e4e7f1"
        />
        <WeightedCard
          title="OI-Weighted Avg Volume (24h)"
          value={formatVolume(weightedAvgVolume)}
          subtitle={`Total spot volume: ${formatVolume(totalVol)}`}
          color="#06b6d4"
        />
        <WeightedCard
          title="OI-Weighted Avg Drift Vol (24h)"
          value={formatVolume(weightedAvgDriftVol)}
          subtitle={`Total Drift perp volume: ${formatVolume(totalDriftVol)}`}
          color="#a78bfa"
        />
        <WeightedCard
          title="Total Open Interest"
          value={formatVolume(totalOi)}
          subtitle={`Across ${markets.length} perp markets`}
          color="#f59e0b"
        />
      </div>

      {/* Weighted Price & Volume charts */}
      {weightedHistory.length >= 2 && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 20 }}>
          <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 16 }}>
            <div style={{ fontSize: 11, color: "#8b8fa3", marginBottom: 8 }}>
              OI-Weighted Avg Price — {weightedHistory.length} data points
            </div>
            <TimeSeriesChart
              data={weightedHistory.map((w) => w.weightedPrice)}
              timestamps={weightedHistory.map((w) => w.timestamp)}
              label="Price (USD)"
              color="#e4e7f1"
              formatVal={(v) => `$${formatPrice(v)}`}
            />
          </div>
          <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 16 }}>
            <div style={{ fontSize: 11, color: "#8b8fa3", marginBottom: 8 }}>
              OI-Weighted Avg Volume (24h) — {weightedHistory.length} data points
            </div>
            <TimeSeriesChart
              data={weightedHistory.map((w) => w.weightedVolume)}
              timestamps={weightedHistory.map((w) => w.timestamp)}
              label="Volume (USD)"
              color="#06b6d4"
              formatVal={formatVolume}
            />
          </div>
        </div>
      )}

      {/* Gauge + Chart row */}
      <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 16, marginBottom: 20 }}>
        {/* Gauge */}
        <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 12 }}>
          {pvix ? (
            <PvixGauge value={pvix.composite} regime={pvix.regime} />
          ) : (
            <div style={{ textAlign: "center", padding: "40px 0", color: "#8b8fa3", fontSize: 13 }}>
              Waiting for pVIX computation...
              <div style={{ fontSize: 11, marginTop: 8 }}>Run the collector first</div>
            </div>
          )}
        </div>

        {/* History chart with axes */}
        <div style={{ background: "#1a1d2e", borderRadius: 12, padding: 16 }}>
          <div style={{ fontSize: 11, color: "#8b8fa3", marginBottom: 8 }}>
            pVIX History (7 days) — {history.length} data points
            {pvix && <span style={{ float: "right" }}>Last computed: {formatDateTime(pvix.timestamp)}</span>}
          </div>
          <PvixChart data={history.map((h) => h.composite)} timestamps={history.map((h) => h.timestamp)} />
        </div>
      </div>

      {/* Market table */}
      <div style={{ background: "#1a1d2e", borderRadius: 12, overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #2a2e45" }}>
              {["#", "Market", "Price", "24h %", "Volume 24h", "Drift Vol", "OI", "Funding", "pVIX", "Factors"].map((h) => (
                <th key={h} style={{
                  padding: "10px 8px", fontSize: 11, fontWeight: 500,
                  color: "#8b8fa3", textAlign: h === "#" || h === "Market" ? "left" : "right",
                  ...(h === "Factors" ? { textAlign: "center" as const } : {}),
                }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedMarkets.map((m, i) => {
              const factor = factorMap.get(m.symbol);
              const isExpanded = expandedSymbol === m.symbol;
              const changeColor = m.change24h >= 0 ? "#10b981" : "#ef4444";
              const fundColor = m.fundingRate >= 0 ? "#10b981" : "#ef4444";
              const mpvix = factor?.pvix ?? 0;

              return (
                <MarketRow
                  key={m.symbol}
                  rank={i + 1}
                  symbol={m.symbol}
                  price={m.spotPrice}
                  change24h={m.change24h}
                  volume24h={m.volume24h}
                  driftVolume={m.driftVolume24h}
                  oi={m.openInterestUsd}
                  funding={m.fundingRate}
                  pvix={mpvix}
                  factor={factor}
                  expanded={isExpanded}
                  onToggle={() => setExpandedSymbol(isExpanded ? null : m.symbol)}
                  changeColor={changeColor}
                  fundColor={fundColor}
                />
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Footer */}
      <div style={{ marginTop: 16, fontSize: 11, color: "#8b8fa3", lineHeight: 1.6 }}>
        <b>Formula:</b> pVIX = 0.30×F1(funding) + 0.20×F2(OI accel) + 0.20×F3(basis) + 0.20×F4(liqs) + 0.10×F5(realized vol)
        — OI-weighted across {markets.length} Drift perp markets.
        Prices from CoinGecko. Volume includes both spot (CoinGecko) and on-chain Drift perp volume.
        Data stored in SQLite, refreshes every 10s.
      </div>
    </div>
  );
}

function MarketRow({
  rank, symbol, price, change24h, volume24h, driftVolume, oi,
  funding, pvix, factor, expanded, onToggle, changeColor, fundColor,
}: {
  rank: number; symbol: string; price: number; change24h: number;
  volume24h: number; driftVolume: number; oi: number; funding: number;
  pvix: number; factor: any; expanded: boolean; onToggle: () => void;
  changeColor: string; fundColor: string;
}) {
  const pColor = pvixColor(pvix);
  return (
    <>
      <tr
        onClick={onToggle}
        style={{ cursor: "pointer", borderBottom: expanded ? "none" : "1px solid #1a1d2e" }}
        onMouseEnter={(e) => (e.currentTarget.style.background = "#242840")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <td style={{ padding: "10px 8px", fontSize: 12, color: "#8b8fa3" }}>{rank}</td>
        <td style={{ padding: "10px 8px", fontSize: 13, fontWeight: 600 }}>
          {symbol.replace("-PERP", "")}
          <span style={{ fontSize: 10, color: "#8b8fa3", marginLeft: 4 }}>PERP</span>
        </td>
        <td style={{ padding: "10px 8px", fontSize: 13, fontWeight: 500, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
          ${formatPrice(price)}
        </td>
        <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: changeColor, fontWeight: 500 }}>
          {change24h >= 0 ? "+" : ""}{change24h.toFixed(1)}%
        </td>
        <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: "#8b8fa3" }}>
          {formatVolume(volume24h)}
        </td>
        <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: "#8b8fa3" }}>
          {formatVolume(driftVolume)}
        </td>
        <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: "#8b8fa3" }}>
          {formatVolume(oi)}
        </td>
        <td style={{ padding: "10px 8px", fontSize: 12, textAlign: "right", color: fundColor }}>
          {funding >= 0 ? "+" : ""}{funding.toFixed(1)}%
        </td>
        <td style={{ padding: "10px 8px", fontSize: 14, fontWeight: 600, textAlign: "right", color: pColor }}>
          {pvix.toFixed(1)}
        </td>
        <td style={{ padding: "10px 4px", textAlign: "center" }}>
          {factor && (
            <div style={{ display: "flex", gap: 2, justifyContent: "center" }}>
              {[factor.f1Funding, factor.f2OiAccel, factor.f3Basis, factor.f4Liquidation, factor.f5RealizedVol].map((v: number, i: number) => (
                <div key={i} style={{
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
      {expanded && factor && (
        <tr>
          <td colSpan={10} style={{ padding: "8px 20px 16px 40px", borderBottom: "1px solid #2a2e45", background: "#151827" }}>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <FactorBar value={factor.f1Funding} label="Funding" weight="30%" />
              <FactorBar value={factor.f2OiAccel} label="OI Accel" weight="20%" />
              <FactorBar value={factor.f3Basis} label="Basis" weight="20%" />
              <FactorBar value={factor.f4Liquidation} label="Liquidations" weight="20%" />
              <FactorBar value={factor.f5RealizedVol} label="Realized Vol" weight="10%" />
            </div>
            <div style={{ marginTop: 8, fontSize: 11, color: "#8b8fa3" }}>
              OI weight: {(factor.oiWeight * 100).toFixed(1)}% — Market pVIX: {factor.pvix.toFixed(1)}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
