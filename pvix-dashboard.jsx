import { useState, useEffect, useMemo } from "react";

// ---- Mock pVIX engine (self-contained) ----

const MARKETS = [
  { s: "SOL-PERP", base: 185, oi: 320 },
  { s: "BTC-PERP", base: 88500, oi: 450 },
  { s: "ETH-PERP", base: 2050, oi: 280 },
  { s: "DOGE-PERP", base: 0.175, oi: 45 },
  { s: "SUI-PERP", base: 3.65, oi: 40 },
  { s: "WIF-PERP", base: 0.55, oi: 30 },
  { s: "BONK-PERP", base: 0.000019, oi: 25 },
  { s: "JUP-PERP", base: 0.52, oi: 35 },
  { s: "LINK-PERP", base: 14.5, oi: 25 },
  { s: "AVAX-PERP", base: 22, oi: 20 },
  { s: "BNB-PERP", base: 610, oi: 35 },
  { s: "TIA-PERP", base: 3.8, oi: 18 },
  { s: "APT-PERP", base: 8.2, oi: 15 },
  { s: "RNDR-PERP", base: 5.2, oi: 15 },
  { s: "1MPEPE-PERP", base: 8.5, oi: 18 },
  { s: "JTO-PERP", base: 2.8, oi: 12 },
];

const REGIMES = {
  calm: { fr: [2, 8], basis: [-5, 5], oi: [-2, 3], liq: 1, pv: 0.5 },
  trending: { fr: [8, 25], basis: [10, 40], oi: [3, 12], liq: 2, pv: 1.5 },
  volatile: { fr: [20, 60], basis: [-80, 80], oi: [-15, 20], liq: 5, pv: 3.5 },
  crisis: { fr: [-80, 100], basis: [-200, 200], oi: [-25, 30], liq: 15, pv: 7 },
};

const rand = (a, b) => a + Math.random() * (b - a);
const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function generateData(regime) {
  const p = REGIMES[regime];
  const totalOi = MARKETS.reduce((s, m) => s + m.oi, 0);
  return MARKETS.map(m => {
    const isMeme = /BONK|WIF|PEPE/.test(m.s);
    const isBtc = /BTC/.test(m.s);
    const mult = isMeme ? 1.8 : isBtc ? 0.7 : 1.0;
    const funding = rand(p.fr[0] * mult, p.fr[1] * mult) * (Math.random() > 0.3 ? 1 : -1);
    const basis = rand(p.basis[0] * mult, p.basis[1] * mult);
    const oiChange = rand(p.oi[0], p.oi[1]);
    const price = m.base * (1 + gauss() * p.pv * mult / 100);
    const f1 = clamp(Math.abs(funding) / 1.0, 0, 100);
    const f2 = clamp(Math.abs(oiChange) * 4, 0, 100);
    const f3 = clamp(Math.abs(basis) / 2, 0, 100);
    const f4 = clamp(p.liq * rand(0, 12), 0, 100);
    const f5 = clamp(p.pv * mult * rand(15, 30), 0, 100);
    const pvix = 0.30 * f1 + 0.20 * f2 + 0.20 * f3 + 0.20 * f4 + 0.10 * f5;
    return {
      s: m.s, pvix: Math.round(pvix * 10) / 10,
      w: Math.round(m.oi / totalOi * 1000) / 10,
      oi: Math.round(m.oi * (1 + oiChange / 100) * 10) / 10,
      funding: Math.round(funding * 10) / 10,
      basis: Math.round(basis * 10) / 10,
      price: price,
      c: [Math.round(f1), Math.round(f2), Math.round(f3), Math.round(f4), Math.round(f5)]
    };
  }).sort((a, b) => b.pvix - a.pvix);
}

function computeComposite(assets) {
  return Math.round(assets.reduce((s, a) => s + a.pvix * a.w / 100, 0) * 10) / 10;
}

function getRegimeLabel(v) {
  if (v < 25) return { label: "LOW", color: "#059669", bg: "#D1FAE5" };
  if (v < 45) return { label: "MODERATE", color: "#0891B2", bg: "#CFFAFE" };
  if (v < 65) return { label: "ELEVATED", color: "#D97706", bg: "#FEF3C7" };
  if (v < 80) return { label: "HIGH", color: "#DC2626", bg: "#FEE2E2" };
  return { label: "EXTREME", color: "#991B1B", bg: "#FEE2E2" };
}

function getStrategy(v) {
  if (v < 25) return "Sell vol — collect funding, gamma scalp short side. IL-free LP strategies thrive. PT yields at baseline.";
  if (v < 45) return "Balanced positioning. Monitor for regime shifts. Consider building PT positions as discounts widen.";
  if (v < 65) return "Reduce leveraged LP exposure, increase PT fixed yield allocation. Principal-protected notes become attractive — larger 'free option' budget.";
  if (v < 80) return "Defensive mode. Maximize PT for safe yield. Close gamma scalp longs. Contrarian: accumulate distressed assets with PT yield buffer.";
  return "Crisis — capital preservation via PT. Historical mean-reversion suggests temporary. Prepare to deploy aggressively when pVIX drops below 50.";
}

const COMP_NAMES = ["Funding", "OI accel", "Basis", "Liqs", "Real. vol"];
const COMP_WEIGHTS = ["30%", "20%", "20%", "20%", "10%"];

function CompBar({ value, width = 60 }) {
  const pct = Math.min(value, 100);
  const color = pct < 30 ? "#059669" : pct < 60 ? "#D97706" : "#DC2626";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <div style={{ width, height: 6, borderRadius: 3, background: "var(--color-border-tertiary)", overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", borderRadius: 3, background: color, transition: "width 0.6s ease" }} />
      </div>
      <span style={{ fontSize: 11, color: "var(--color-text-secondary)", minWidth: 22, textAlign: "right" }}>{Math.round(value)}</span>
    </div>
  );
}

function PvixGauge({ value }) {
  const r = getRegimeLabel(value);
  const angle = Math.min(value, 100) / 100 * 180 - 90;
  return (
    <div style={{ textAlign: "center" }}>
      <svg viewBox="0 0 200 120" style={{ width: 220 }}>
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="var(--color-border-tertiary)" strokeWidth="12" strokeLinecap="round" />
        <path d="M20 100 A80 80 0 0 1 65 30" fill="none" stroke="#059669" strokeWidth="12" strokeLinecap="round" />
        <path d="M65 30 A80 80 0 0 1 100 20.4" fill="none" stroke="#0891B2" strokeWidth="12" strokeLinecap="round" />
        <path d="M100 20.4 A80 80 0 0 1 135 30" fill="none" stroke="#D97706" strokeWidth="12" strokeLinecap="round" />
        <path d="M135 30 A80 80 0 0 1 165 60" fill="none" stroke="#DC2626" strokeWidth="12" strokeLinecap="round" />
        <path d="M165 60 A80 80 0 0 1 180 100" fill="none" stroke="#991B1B" strokeWidth="12" strokeLinecap="round" />
        <line x1="100" y1="100" x2={100 + 60 * Math.cos(angle * Math.PI / 180)} y2={100 + 60 * Math.sin(angle * Math.PI / 180) * -1}
          stroke="var(--color-text-primary)" strokeWidth="2.5" strokeLinecap="round" style={{ transition: "all 0.8s ease" }} />
        <circle cx="100" cy="100" r="5" fill="var(--color-text-primary)" />
      </svg>
      <div style={{ fontSize: 36, fontWeight: 500, marginTop: -10, color: r.color, transition: "color 0.5s" }}>{value}</div>
      <div style={{ display: "inline-block", padding: "3px 14px", borderRadius: 12, fontSize: 12, fontWeight: 500, background: r.bg, color: r.color, marginTop: 4 }}>{r.label}</div>
      <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 6 }}>Expected daily move: ~{(value * 0.8 / Math.sqrt(365)).toFixed(1)}%</div>
    </div>
  );
}

function AssetRow({ asset, rank, expanded, onToggle }) {
  const pvColor = asset.pvix >= 60 ? "#DC2626" : asset.pvix >= 40 ? "#D97706" : "#059669";
  const fColor = asset.funding > 0 ? "#059669" : "#DC2626";
  return (
    <>
      <tr onClick={onToggle} style={{ cursor: "pointer", transition: "background 0.2s" }}
        onMouseEnter={e => e.currentTarget.style.background = "var(--color-background-secondary)"}
        onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
        <td style={{ padding: "8px 6px", fontSize: 12, color: "var(--color-text-secondary)" }}>{rank}</td>
        <td style={{ padding: "8px 6px", fontSize: 13, fontWeight: 500, color: "var(--color-text-primary)" }}>{asset.s.replace("-PERP", "")}</td>
        <td style={{ padding: "8px 6px", fontSize: 14, fontWeight: 500, color: pvColor, textAlign: "right" }}>{asset.pvix}</td>
        <td style={{ padding: "8px 6px", fontSize: 12, textAlign: "right", color: "var(--color-text-secondary)" }}>${asset.oi}M</td>
        <td style={{ padding: "8px 6px", fontSize: 12, textAlign: "right", color: "var(--color-text-secondary)" }}>{asset.w}%</td>
        <td style={{ padding: "8px 6px", fontSize: 12, textAlign: "right", color: fColor }}>
          {asset.funding > 0 ? "+" : ""}{asset.funding}%
        </td>
        <td style={{ padding: "8px 6px", fontSize: 12, textAlign: "right", color: "var(--color-text-secondary)" }}>
          {asset.basis > 0 ? "+" : ""}{asset.basis}bp
        </td>
        <td style={{ padding: "8px 2px" }}>
          <div style={{ display: "flex", gap: 2 }}>
            {asset.c.map((v, i) => (
              <div key={i} style={{ width: 16, height: 16, borderRadius: 3, background: v < 30 ? "#D1FAE5" : v < 60 ? "#FEF3C7" : "#FEE2E2", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <span style={{ fontSize: 8, fontWeight: 500, color: v < 30 ? "#059669" : v < 60 ? "#92400E" : "#991B1B" }}>{Math.round(v)}</span>
              </div>
            ))}
          </div>
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={8} style={{ padding: "4px 6px 12px 30px", borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 8 }}>
              {COMP_NAMES.map((name, i) => (
                <div key={i}>
                  <div style={{ fontSize: 10, color: "var(--color-text-secondary)", marginBottom: 3 }}>{name} ({COMP_WEIGHTS[i]})</div>
                  <CompBar value={asset.c[i]} width={80} />
                </div>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// ---- History for sparkline ----
function genHistory(regime, n = 60) {
  const hist = [];
  const regimes = regime === "calm" ? ["calm","calm","calm"] : regime === "trending" ? ["calm","trending","trending"] : regime === "volatile" ? ["calm","trending","volatile"] : ["trending","volatile","crisis"];
  for (let i = 0; i < n; i++) {
    const r = regimes[Math.min(Math.floor(i / n * regimes.length), regimes.length - 1)];
    const d = generateData(r);
    hist.push(computeComposite(d));
  }
  return hist;
}

function Sparkline({ data, width = 280, height = 50 }) {
  const min = Math.min(...data) - 2;
  const max = Math.max(...data) + 2;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * width},${height - ((v - min) / (max - min)) * height}`).join(" ");
  const last = data[data.length - 1];
  const lx = width;
  const ly = height - ((last - min) / (max - min)) * height;
  const color = last < 25 ? "#059669" : last < 45 ? "#0891B2" : last < 65 ? "#D97706" : "#DC2626";
  return (
    <svg viewBox={`0 0 ${width} ${height + 4}`} style={{ width: "100%" }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx={lx} cy={ly} r="3" fill={color} />
    </svg>
  );
}

export default function PVIXDashboard() {
  const [regime, setRegime] = useState("volatile");
  const [expandedIdx, setExpandedIdx] = useState(null);
  const [tick, setTick] = useState(0);

  // Regenerate data every 4 seconds
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 4000);
    return () => clearInterval(timer);
  }, []);

  const assets = useMemo(() => generateData(regime), [regime, tick]);
  const composite = useMemo(() => computeComposite(assets), [assets]);
  const history = useMemo(() => genHistory(regime), [regime]);

  const topFear = assets.slice(0, 3);
  const topCalm = [...assets].sort((a, b) => a.pvix - b.pvix).slice(0, 3);

  return (
    <div style={{ maxWidth: 720, fontFamily: "var(--font-sans)" }}>

      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
        <div style={{ fontSize: 16, fontWeight: 500, color: "var(--color-text-primary)" }}>pVIX dashboard</div>
        <div style={{ fontSize: 11, color: "var(--color-text-secondary)", background: "var(--color-background-secondary)", padding: "2px 10px", borderRadius: 10 }}>
          Drift Protocol
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
          {Object.keys(REGIMES).map(r => (
            <button key={r} onClick={() => { setRegime(r); setExpandedIdx(null); }}
              style={{ padding: "4px 10px", fontSize: 11, borderRadius: 6, border: regime === r ? "1.5px solid var(--color-text-info)" : "0.5px solid var(--color-border-tertiary)", background: regime === r ? "var(--color-background-info)" : "transparent", color: regime === r ? "var(--color-text-info)" : "var(--color-text-secondary)", cursor: "pointer", fontWeight: regime === r ? 500 : 400, textTransform: "capitalize" }}>
              {r}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "200px 1fr", gap: 16, marginBottom: 16 }}>
        <div style={{ background: "var(--color-background-secondary)", borderRadius: 12, padding: "16px 12px" }}>
          <PvixGauge value={composite} />
        </div>
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 8 }}>
            {topFear.map(a => (
              <div key={a.s} style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "8px 10px" }}>
                <div style={{ fontSize: 10, color: "var(--color-text-secondary)" }}>Highest vol</div>
                <div style={{ fontSize: 14, fontWeight: 500, color: "#DC2626" }}>{a.s.replace("-PERP", "")}</div>
                <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>pVIX: {a.pvix}</div>
              </div>
            ))}
          </div>
          <div style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "8px 12px" }}>
            <div style={{ fontSize: 10, color: "var(--color-text-secondary)", marginBottom: 4 }}>Composite pVIX — 60 period history</div>
            <Sparkline data={[...history, composite]} />
          </div>
        </div>
      </div>

      <div style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "var(--color-text-secondary)", lineHeight: 1.6 }}>
        <span style={{ fontWeight: 500, color: "var(--color-text-primary)" }}>Strategy signal: </span>
        {getStrategy(composite)}
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "left" }}>#</th>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "left" }}>Asset</th>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "right" }}>pVIX</th>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "right" }}>OI</th>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "right" }}>Weight</th>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "right" }}>Funding</th>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "right" }}>Basis</th>
              <th style={{ padding: "6px", fontSize: 11, fontWeight: 500, color: "var(--color-text-secondary)", textAlign: "left" }}>F1|F2|F3|F4|F5</th>
            </tr>
          </thead>
          <tbody>
            {assets.map((a, i) => (
              <AssetRow key={a.s} asset={a} rank={i + 1} expanded={expandedIdx === i} onToggle={() => setExpandedIdx(expandedIdx === i ? null : i)} />
            ))}
          </tbody>
        </table>
      </div>

      <div style={{ marginTop: 16, fontSize: 11, color: "var(--color-text-secondary)", lineHeight: 1.5 }}>
        <span style={{ fontWeight: 500 }}>Formula:</span> pVIX = 0.30×F1(funding) + 0.20×F2(OI accel) + 0.20×F3(basis) + 0.20×F4(liqs) + 0.10×F5(realized vol) — OI-weighted across 16 perp markets.
        Data refreshes every 4s. Click any row to expand component breakdown.
      </div>
    </div>
  );
}
