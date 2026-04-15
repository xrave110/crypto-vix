import React, { Suspense, lazy } from "react";
import { Link, useLocation } from "react-router-dom";

const WalletButton = lazy(() =>
  import("@solana/wallet-adapter-react-ui").then((m) => ({ default: m.WalletMultiButton }))
);

const navLink = (active: boolean): React.CSSProperties => ({
  color: active ? "#e6e8f0" : "#8b8fa3",
  textDecoration: "none",
  padding: "8px 14px",
  borderRadius: 8,
  background: active ? "#1a1d2e" : "transparent",
  fontSize: 14,
});

export default function Header() {
  const { pathname } = useLocation();
  return (
    <header
      style={{
        display: "flex",
        alignItems: "center",
        gap: 20,
        padding: "14px 24px",
        borderBottom: "1px solid #1a1d2e",
        background: "#0a0b12",
      }}
    >
      <Link to="/" style={{ color: "#e6e8f0", textDecoration: "none", fontWeight: 600 }}>
        pVIX
      </Link>
      <nav style={{ display: "flex", gap: 4, flex: 1 }}>
        <Link to="/" style={navLink(pathname === "/")}>Dashboard</Link>
        <Link to="/markets" style={navLink(pathname.startsWith("/markets"))}>Markets</Link>
        <Link to="/portfolio" style={navLink(pathname === "/portfolio")}>Portfolio</Link>
      </nav>
      <Suspense fallback={<div style={{ width: 160, height: 36 }} />}>
        <WalletButton />
      </Suspense>
    </header>
  );
}
