import { Connection, PublicKey } from "@solana/web3.js";
import {
  DriftClient,
  PerpMarkets,
  initialize,
  BulkAccountLoader,
  convertToNumber,
  PRICE_PRECISION,
  QUOTE_PRECISION,
  FUNDING_RATE_BUFFER_PRECISION,
  BASE_PRECISION,
} from "@drift-labs/sdk";
import { TRACKED_MARKETS, type MarketSnapshot, type MarketSymbol } from "../engine/types.js";

// Map Drift market indices for mainnet-beta
const DRIFT_ENV = "mainnet-beta" as const;

export async function createDriftConnection(rpcUrl: string): Promise<{
  connection: Connection;
  driftClient: DriftClient;
}> {
  const connection = new Connection(rpcUrl, "confirmed");

  const sdkConfig = initialize({ env: DRIFT_ENV });

  const bulkAccountLoader = new BulkAccountLoader(connection, "confirmed", 10_000);

  const driftClient = new DriftClient({
    connection,
    env: DRIFT_ENV,
    accountSubscription: {
      type: "polling",
      accountLoader: bulkAccountLoader,
    },
  });

  await driftClient.subscribe();
  return { connection, driftClient };
}

export async function fetchDriftSnapshots(
  driftClient: DriftClient,
): Promise<MarketSnapshot[]> {
  const now = Math.floor(Date.now() / 1000);
  const snapshots: MarketSnapshot[] = [];

  for (const market of TRACKED_MARKETS) {
    try {
      const perpMarket = driftClient.getPerpMarketAccount(market.driftIndex);
      if (!perpMarket) continue;

      const amm = perpMarket.amm;

      // Oracle price
      const oracleData = driftClient.getOracleDataForPerpMarket(market.driftIndex);
      const oraclePrice = oracleData ? convertToNumber(oracleData.price, PRICE_PRECISION) : 0;

      // Mark price (last mark TWAP)
      const markPrice = convertToNumber(amm.lastMarkPriceTwap, PRICE_PRECISION);

      // Funding rate — annualized
      const lastFundingRate = convertToNumber(amm.lastFundingRate, FUNDING_RATE_BUFFER_PRECISION);
      const fundingRateAnnualized = lastFundingRate * 24 * 365 * 100; // to annual %

      // OI
      const longBase = convertToNumber(amm.baseAssetAmountLong, BASE_PRECISION);
      const shortBase = convertToNumber(amm.baseAssetAmountShort.abs(), BASE_PRECISION);
      const oiBase = longBase + shortBase;
      const oiUsd = oiBase * oraclePrice;

      // Volume 24h — use cumulative volume from perp market stats
      const volume24h = perpMarket.amm.volume24H
        ? convertToNumber(perpMarket.amm.volume24H, QUOTE_PRECISION)
        : 0;

      // Liquidation fee
      const totalLiqFee = convertToNumber(amm.totalLiquidationFee, QUOTE_PRECISION);

      snapshots.push({
        symbol: market.symbol as MarketSymbol,
        timestamp: now,
        oraclePrice,
        markPrice,
        fundingRate: fundingRateAnnualized,
        openInterestUsd: oiUsd,
        volume24hUsd: volume24h,
        totalLiquidationFee: totalLiqFee,
        baseAssetAmountLong: longBase,
        baseAssetAmountShort: shortBase,
      });
    } catch (err) {
      console.error(`Failed to fetch ${market.symbol}:`, err);
    }
  }

  return snapshots;
}

export async function disconnectDrift(driftClient: DriftClient) {
  await driftClient.unsubscribe();
}
