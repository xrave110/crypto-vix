import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import App from "./App.js";
import Header from "./components/Header";

const WalletProviders = lazy(() => import("./components/WalletProviders"));
const Markets = lazy(() => import("./routes/Markets"));
const MarketDetail = lazy(() => import("./routes/MarketDetail"));
const Portfolio = lazy(() => import("./routes/Portfolio"));

function Fallback() {
  return <div style={{ padding: 48, color: "#8b8fa3", textAlign: "center" }}>Loading…</div>;
}

function RouterApp() {
  return (
    <BrowserRouter>
      <Suspense fallback={<Fallback />}>
        <WalletProviders>
          <Header />
          <Routes>
            <Route path="/" element={<App />} />
            <Route path="/markets" element={<Markets />} />
            <Route path="/markets/:id" element={<MarketDetail />} />
            <Route path="/portfolio" element={<Portfolio />} />
          </Routes>
        </WalletProviders>
      </Suspense>
    </BrowserRouter>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterApp />
  </StrictMode>
);
