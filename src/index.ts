// pVIX — main entry point
// Starts both the data collector and API server
// Usage: SOLANA_RPC_URL=https://... tsx src/index.ts
//   or:  tsx src/index.ts --demo

import { getDb, closeDb } from "./db/schema.js";

console.log("[pvix] Starting pVIX system...");
console.log("[pvix] Initializing database...");
getDb();
console.log("[pvix] Database ready at data/pvix.db");

// Start collector in a child process
const mode = process.argv.includes("--demo") || !process.env.SOLANA_RPC_URL ? "--demo" : "";
console.log(`[pvix] Mode: ${mode || "live"}`);

console.log("");
console.log("To run all components:");
console.log("  1. Collector:  npm run collect -- --demo     (or remove --demo for live Drift data)");
console.log("  2. API server: npm run api");
console.log("  3. Dashboard:  npm run dev:dashboard");
console.log("");
console.log("Then open http://localhost:5173");

closeDb();
