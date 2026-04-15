import Fastify from "fastify";
import { getLatestPvix } from "../db/queries.js";
import { buildProgram, loadConfig, oraclePda, pvixToBps, regimeToU8 } from "./client.js";

const PUSH_INTERVAL_MS = 3_600_000;

const health = {
  startedAt: Date.now(),
  lastPushAt: 0,
  lastPushBps: 0,
  lastError: null as string | null,
  pushCount: 0,
};

async function pushOnce(): Promise<void> {
  const cfg = loadConfig();
  const program = buildProgram(cfg);
  const pda = oraclePda(cfg.programId);

  const latest = getLatestPvix();
  if (!latest) {
    console.log("[pusher] no pVIX row in DB yet, skipping");
    return;
  }

  const bps = pvixToBps(latest.compositeSmoothed);
  const regime = regimeToU8(latest.regime);

  try {
    const sig = await program.methods
      .updatePvix(bps, regime)
      .accounts({ oracle: pda, authority: cfg.admin.publicKey } as never)
      .rpc();
    console.log(
      `[pusher] pushed pvix=${latest.compositeSmoothed.toFixed(2)} (${bps} bps) regime=${latest.regime} tx=${sig}`
    );
    health.lastPushAt = Date.now();
    health.lastPushBps = bps;
    health.pushCount++;
    health.lastError = null;
  } catch (e: any) {
    const msg = e?.error?.errorCode?.code ?? e?.message ?? String(e);
    if (msg.includes("TooSoonToUpdate")) {
      console.log("[pusher] skip: on-chain rate-limit (<55min since last update)");
    } else {
      console.error("[pusher] push failed:", msg);
      health.lastError = String(msg);
    }
  }
}

async function startHealthServer(): Promise<void> {
  const port = Number(process.env.PUSHER_HEALTH_PORT ?? 3092);
  const app = Fastify({ logger: false });
  app.get("/health", async () => ({
    ok: true,
    ...health,
    staleMs: health.lastPushAt ? Date.now() - health.lastPushAt : null,
  }));
  await app.listen({ host: "0.0.0.0", port });
  console.log(`[pusher] health server on :${port}`);
}

async function main() {
  const once = process.argv.includes("--once");
  if (!once) await startHealthServer();
  await pushOnce();
  if (once) return;
  setInterval(pushOnce, PUSH_INTERVAL_MS);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
